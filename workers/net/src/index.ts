import { randomId, signToken, verifyToken } from './tokens.ts';

export interface Env {
  LOBBY: DurableObjectNamespace;
  RELAY: DurableObjectNamespace;
  TICKET_SECRET?: string;
  QUICK_MATCH_MODE?: string;
  ALLOWED_ORIGINS?: string;
  TOKEN_TTL_S?: string;
}

type Mode = 'on' | 'drain' | 'stop';
type Role = 'host' | 'guest';

const PROD_ORIGIN = 'https://galetide.pages.dev';
const PREVIEW_ORIGIN = /^https:\/\/[a-z0-9-]+\.galetide\.pages\.dev$/;
const ROOM_ID_RE = /^[A-Za-z0-9_-]{16,64}$/;
const RULESET_RE = /^[a-z0-9-]{1,64}$/;
const ENC = new TextEncoder();

function modeOf(env: Env): Mode {
  const v = (env.QUICK_MATCH_MODE ?? '').trim().toLowerCase();
  return v === 'on' || v === 'drain' ? v : 'stop';
}

function countryOf(request: Request): string {
  const c = request.cf?.country;
  return typeof c === 'string' && /^[A-Z]{2}$/.test(c) ? c : 'XX';
}

function originAllowed(origin: string | null, env: Env): boolean {
  if (!origin) return false;
  if (origin === PROD_ORIGIN || PREVIEW_ORIGIN.test(origin)) return true;
  const extra = (env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return extra.includes(origin);
}

function corsHeaders(request: Request, env: Env): Record<string, string> {
  const origin = request.headers.get('Origin');
  if (!origin || !originAllowed(origin, env)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    Vary: 'Origin',
  };
}

function jsonResponse(body: unknown, status: number, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra },
  });
}

function isWebSocketUpgrade(request: Request): boolean {
  return request.headers.get('Upgrade')?.toLowerCase() === 'websocket';
}

function tokenTtlSeconds(env: Env): number {
  const raw = Number(env.TOKEN_TTL_S ?? '60');
  return Number.isFinite(raw) && raw >= 1 && raw <= 300 ? Math.floor(raw) : 60;
}

function byteLength(text: string): number {
  return ENC.encode(text).byteLength;
}

function safeSend(ws: WebSocket, body: unknown): void {
  try {
    ws.send(JSON.stringify(body));
  } catch {
    // Peer already gone; close/error handlers clean up.
  }
}

function safeClose(ws: WebSocket, code: number, reason: string): void {
  try {
    ws.close(code, reason);
  } catch {
    // Already closed.
  }
}

interface Bucket {
  bucketTokens: number;
  bucketLast: number;
}

interface LobbyAttachment extends Bucket {
  v: 1;
  st: 'new' | 'queued' | 'pairing' | 'matched';
  reg: string;
  rs: string;
  at: number;
  seen: number;
}

interface RelayAttachment extends Bucket {
  v: 1;
  role: Role;
  room: string;
}

const LOBBY_BUCKET_MAX = 10;
const LOBBY_BUCKET_RATE = 2;
const RELAY_BUCKET_MAX = 30;
const RELAY_BUCKET_RATE = 30;

function takeToken(bucket: Bucket, now: number, max: number, ratePerSec: number): boolean {
  const elapsed = Math.max(0, now - bucket.bucketLast) / 1000;
  bucket.bucketTokens = Math.min(max, bucket.bucketTokens + elapsed * ratePerSec);
  bucket.bucketLast = now;
  if (bucket.bucketTokens < 1) return false;
  bucket.bucketTokens -= 1;
  return true;
}

function tooBig(message: string, maxBytes: number): boolean {
  // UTF-8 bytes >= UTF-16 length, so reject long strings before allocating an encoded copy.
  return message.length > maxBytes || byteLength(message) > maxBytes;
}

function readAttachment<T>(ws: WebSocket): T | null {
  try {
    const raw = ws.deserializeAttachment();
    return raw && typeof raw === 'object' ? (raw as T) : null;
  } catch {
    return null;
  }
}

async function handleGeo(request: Request, env: Env): Promise<Response> {
  const cors = corsHeaders(request, env);
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (request.method !== 'GET') {
    return jsonResponse({ error: 'method_not_allowed' }, 405, { Allow: 'GET, OPTIONS', ...cors });
  }
  return jsonResponse({ v: 1, country: countryOf(request), mode: modeOf(env) }, 200, cors);
}

async function handleLobby(request: Request, env: Env): Promise<Response> {
  if (!isWebSocketUpgrade(request)) return jsonResponse({ error: 'upgrade_required' }, 426);
  const origin = request.headers.get('Origin');
  if (!originAllowed(origin, env)) return jsonResponse({ error: 'origin_forbidden' }, 403);
  const mode = modeOf(env);
  if (mode !== 'on') return jsonResponse({ error: 'quick_unavailable', mode }, 503, { 'Retry-After': '60' });
  if (!env.TICKET_SECRET) return jsonResponse({ error: 'server_misconfigured' }, 503);
  const headers = new Headers(request.headers);
  headers.delete('x-gal-country');
  headers.set('x-gal-country', countryOf(request));
  const forwarded = new Request(request, { headers });
  const stub = env.LOBBY.get(env.LOBBY.idFromName('lobby'));
  return stub.fetch(forwarded);
}

async function handleRoom(request: Request, env: Env): Promise<Response> {
  if (!isWebSocketUpgrade(request)) return jsonResponse({ error: 'upgrade_required' }, 426);
  const origin = request.headers.get('Origin');
  if (!originAllowed(origin, env)) return jsonResponse({ error: 'origin_forbidden' }, 403);
  const mode = modeOf(env);
  if (mode !== 'on') return jsonResponse({ error: 'quick_unavailable', mode }, 503, { 'Retry-After': '60' });
  const url = new URL(request.url);
  const room = url.searchParams.get('room') ?? '';
  const token = url.searchParams.get('token') ?? '';
  if (!ROOM_ID_RE.test(room)) return jsonResponse({ error: 'bad_request' }, 400);
  if (token.length < 8 || token.length > 1024) return jsonResponse({ error: 'invalid_token' }, 401);
  const secret = env.TICKET_SECRET;
  if (!secret) return jsonResponse({ error: 'server_misconfigured' }, 503);
  const payload = await verifyToken(secret, token);
  if (!payload || payload.r !== room) return jsonResponse({ error: 'invalid_token' }, 401);
  if (payload.e <= Math.floor(Date.now() / 1000)) return jsonResponse({ error: 'expired_token' }, 401);
  const role: Role = payload.s === 'h' ? 'host' : 'guest';
  url.searchParams.delete('token');
  const headers = new Headers(request.headers);
  headers.delete('x-gal-role');
  headers.delete('x-gal-room');
  headers.set('x-gal-role', role);
  headers.set('x-gal-room', room);
  const forwarded = new Request(url.toString(), { method: 'GET', headers });
  const stub = env.RELAY.get(env.RELAY.idFromName(room));
  return stub.fetch(forwarded);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === '/api/geo') return handleGeo(request, env);
    if (pathname === '/ws/lobby') return handleLobby(request, env);
    if (pathname === '/ws/room') return handleRoom(request, env);
    return jsonResponse({ error: 'not_found' }, 404);
  },
};

export class Lobby {
  private readonly ctx: DurableObjectState;
  private readonly env: Env;

  constructor(ctx: DurableObjectState, env: Env) {
    this.ctx = ctx;
    this.env = env;
  }

  async fetch(request: Request): Promise<Response> {
    if (!isWebSocketUpgrade(request)) return jsonResponse({ error: 'upgrade_required' }, 426);
    const now = Date.now();
    let active = 0;
    for (const ws of this.ctx.getWebSockets()) {
      const att = readAttachment<LobbyAttachment>(ws);
      if (!att) continue;
      const stale =
        att.st === 'matched'
          ? now - att.at > 120_000
          : att.st === 'pairing'
            ? now - att.seen > 30_000
            : now - att.seen > 90_000;
      if (stale) {
        safeClose(ws, 1000, 'idle');
        continue;
      }
      if (att.st !== 'matched') active++;
    }
    if (active >= 2) return jsonResponse({ error: 'lobby_full' }, 503);
    const regionHeader = request.headers.get('x-gal-country') ?? 'XX';
    const region = /^[A-Z]{2}$/.test(regionHeader) ? regionHeader : 'XX';
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    server.serializeAttachment({
      v: 1,
      st: 'new',
      reg: region,
      rs: '',
      at: now,
      seen: now,
      bucketTokens: LOBBY_BUCKET_MAX,
      bucketLast: now,
    } satisfies LobbyAttachment);
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== 'string' || tooBig(message, 2048)) {
      safeClose(ws, 1009, 'too_big');
      return;
    }
    const att = readAttachment<LobbyAttachment>(ws);
    if (!att) {
      safeClose(ws, 1011, 'state');
      return;
    }
    if (!takeToken(att, Date.now(), LOBBY_BUCKET_MAX, LOBBY_BUCKET_RATE)) {
      ws.serializeAttachment(att);
      safeClose(ws, 1008, 'rate');
      return;
    }
    ws.serializeAttachment(att);
    if (modeOf(this.env) !== 'on') {
      safeClose(ws, 1012, 'unavailable');
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(message);
    } catch {
      safeClose(ws, 1008, 'bad_json');
      return;
    }
    if (!parsed || typeof parsed !== 'object') {
      safeClose(ws, 1008, 'bad_message');
      return;
    }
    const msg = parsed as Record<string, unknown>;
    att.seen = Date.now();
    if (msg.t === 'hello') {
      if (msg.v !== 1) {
        safeClose(ws, 4001, 'version');
        return;
      }
      if (att.st !== 'new' && att.st !== 'queued') {
        safeClose(ws, 1008, 'state');
        return;
      }
      att.st = 'queued';
      att.rs =
        typeof msg.rulesetHash === 'string' && RULESET_RE.test(msg.rulesetHash) ? msg.rulesetHash : 'o0-spike';
      ws.serializeAttachment(att);
      safeSend(ws, { t: 'queued', v: 1, region: att.reg, relaxAfterMs: 0, maxWaitMs: 60000 });
      await this.pair();
      return;
    }
    if (msg.t === 'poll') {
      if (att.st !== 'queued') {
        safeClose(ws, 1008, 'state');
        return;
      }
      ws.serializeAttachment(att);
      await this.pair();
      return;
    }
    if (msg.t === 'bye') {
      safeClose(ws, 1000, 'bye');
      return;
    }
    safeClose(ws, 1008, 'type');
  }

  webSocketClose(ws: WebSocket, code: number, reason: string): void {
    if (code !== 1006) {
      try {
        ws.close(code, reason);
      } catch {
        // Already closed.
      }
    }
  }

  webSocketError(ws: WebSocket): void {
    safeClose(ws, 1011, 'ws_error');
  }

  private async pair(): Promise<void> {
    const waiting: { ws: WebSocket; att: LobbyAttachment }[] = [];
    for (const ws of this.ctx.getWebSockets()) {
      const att = readAttachment<LobbyAttachment>(ws);
      if (att && att.st === 'queued' && att.rs) waiting.push({ ws, att });
    }
    if (waiting.length < 2) return;
    waiting.sort((a, b) => a.att.at - b.att.at);
    const first = waiting[0]!;
    const second = waiting.find((w) => w !== first && w.att.rs === first.att.rs);
    if (!second) return;

    // Mark synchronously before the first await so a concurrent message cannot pair them twice.
    const aAtt = first.att;
    const bAtt = second.att;
    aAtt.st = 'pairing';
    bAtt.st = 'pairing';
    first.ws.serializeAttachment(aAtt);
    second.ws.serializeAttachment(bAtt);

    const secret = this.env.TICKET_SECRET;
    if (!secret) {
      safeClose(first.ws, 1011, 'secret');
      safeClose(second.ws, 1011, 'secret');
      return;
    }
    const roomId = randomId(16);
    const exp = Math.floor(Date.now() / 1000) + tokenTtlSeconds(this.env);
    const nonce = randomId(6);
    const seedBuf = new Uint32Array(1);
    crypto.getRandomValues(seedBuf);
    const seed = seedBuf[0]! & 0x7fffffff;

    let hostToken: string;
    let guestToken: string;
    try {
      hostToken = await signToken(secret, { r: roomId, s: 'h', e: exp, n: nonce });
      guestToken = await signToken(secret, { r: roomId, s: 'g', e: exp, n: nonce });
    } catch {
      safeClose(first.ws, 1011, 'pair_failed');
      safeClose(second.ws, 1011, 'pair_failed');
      return;
    }

    const matchedAt = Date.now();
    aAtt.st = 'matched';
    aAtt.at = matchedAt;
    bAtt.st = 'matched';
    bAtt.at = matchedAt;
    try {
      first.ws.serializeAttachment(aAtt);
    } catch {
      // Socket closed while signing; safeSend below is a no-op for it.
    }
    try {
      second.ws.serializeAttachment(bAtt);
    } catch {
      // Socket closed while signing; safeSend below is a no-op for it.
    }
    const base = { t: 'matched', v: 1, roomId, rulesetHash: aAtt.rs, seed, relayPath: '/ws/room' };
    safeSend(first.ws, { ...base, role: 'host', token: hostToken, peerRegion: bAtt.reg });
    safeSend(second.ws, { ...base, role: 'guest', token: guestToken, peerRegion: aAtt.reg });
  }
}

export class Relay {
  private readonly ctx: DurableObjectState;
  private readonly env: Env;

  constructor(ctx: DurableObjectState, env: Env) {
    this.ctx = ctx;
    this.env = env;
  }

  async fetch(request: Request): Promise<Response> {
    if (!isWebSocketUpgrade(request)) return jsonResponse({ error: 'upgrade_required' }, 426);
    if (modeOf(this.env) !== 'on') return jsonResponse({ error: 'quick_unavailable', mode: modeOf(this.env) }, 503);
    const role = request.headers.get('x-gal-role');
    const room = request.headers.get('x-gal-room') ?? '';
    if (role !== 'host' && role !== 'guest') return jsonResponse({ error: 'bad_role' }, 400);
    if (!ROOM_ID_RE.test(room)) return jsonResponse({ error: 'bad_room' }, 400);
    const peers = this.ctx.getWebSockets();
    let existing: WebSocket | null = null;
    for (const ws of peers) {
      const att = readAttachment<RelayAttachment>(ws);
      if (att && att.role === role) return jsonResponse({ error: 'role_taken' }, 409);
      if (!existing) existing = ws;
    }
    if (peers.length >= 2) return jsonResponse({ error: 'room_full' }, 409);
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    server.serializeAttachment({
      v: 1,
      role,
      room,
      bucketTokens: RELAY_BUCKET_MAX,
      bucketLast: Date.now(),
    } satisfies RelayAttachment);
    this.ctx.acceptWebSocket(server);
    safeSend(server, { t: 'peer', v: 1, joined: existing !== null });
    if (existing) safeSend(existing, { t: 'peer', v: 1, joined: true });
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const att = readAttachment<RelayAttachment>(ws);
    if (!att) {
      safeClose(ws, 1011, 'state');
      return;
    }
    const mode = modeOf(this.env);
    if (mode === 'stop') {
      safeClose(ws, 1012, 'unavailable');
      return;
    }
    if (typeof message !== 'string' || tooBig(message, 8192)) {
      safeClose(ws, 1009, 'too_big');
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(message);
    } catch {
      safeClose(ws, 1008, 'bad_json');
      return;
    }
    if (!parsed || typeof parsed !== 'object') {
      safeClose(ws, 1008, 'bad_message');
      return;
    }
    const msg = parsed as Record<string, unknown>;
    const type = msg.t;

    const allowed =
      att.role === 'guest'
        ? type === 'in' || type === 'ctrl'
        : type === 'snap' || type === 'ev' || type === 'ctrl';
    if (!allowed) {
      safeClose(ws, 1008, 'type');
      return;
    }

    const ok = takeToken(att, Date.now(), RELAY_BUCKET_MAX, RELAY_BUCKET_RATE);
    ws.serializeAttachment(att);
    if (!ok) {
      safeClose(ws, 1008, 'rate');
      return;
    }

    if (type === 'ctrl' && msg.c === 'hello') {
      const peer = this.peerOf(ws);
      safeSend(ws, { t: 'peer', v: 1, joined: peer !== null });
      if (peer) safeSend(peer, { t: 'peer', v: 1, joined: true });
      return;
    }

    const peer = this.peerOf(ws);
    if (!peer) return;
    try {
      peer.send(message);
    } catch {
      safeSend(ws, { t: 'peer', v: 1, joined: false });
      safeClose(peer, 1011, 'relay_failed');
    }
  }

  webSocketClose(ws: WebSocket, code: number, reason: string): void {
    const peer = this.peerOf(ws);
    if (peer) safeSend(peer, { t: 'peer', v: 1, joined: false });
    if (code !== 1006) {
      try {
        ws.close(code, reason);
      } catch {
        // Already closed.
      }
    }
  }

  webSocketError(ws: WebSocket): void {
    const peer = this.peerOf(ws);
    if (peer) safeSend(peer, { t: 'peer', v: 1, joined: false });
    safeClose(ws, 1011, 'ws_error');
  }

  private peerOf(ws: WebSocket): WebSocket | null {
    for (const other of this.ctx.getWebSockets()) {
      if (other !== ws) return other;
    }
    return null;
  }
}
