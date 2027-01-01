import { DEFAULT_CONFIG, MAX_LOBBY_BYTES, normalizeRegion, parseMode, validateConfig, type Mode } from '../../../src/net/config.ts';
import { dayKey, parseDailyCap, retryAfterSeconds } from '../../../src/net/statsCore.ts';
import { parseJsonFrame, validateLobbyClientMsg, type CloseCode, type MatchedMsg } from '../../../src/net/protocol.ts';
import { randomId, signToken } from '../../../src/net/tokens.ts';
import {
  reduceLobby,
  type LobbyCtx,
  type LobbyEffect,
  type LobbyEntry,
  type LobbyEvent,
  type LobbyMatch,
  type LobbyState,
} from '../../../src/net/lobbyCore.ts';
import { jsonResponse, safeClose, safeSend, socketUsable, type Env } from './http.ts';
import { logEvent } from './obs.ts';
import { reserveMatch, statsCounters } from './stats.ts';

interface LobbyAttachment {
  v: 2;
  connId: string;
  entry?: LobbyEntry;
}

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const REGION_RE = /^[A-Z]{2}$/;

function isLobbyEntry(value: unknown, connId: string): value is LobbyEntry {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const e = value as Record<string, unknown>;
  if (e.connId !== connId) return false;
  if (e.st !== 'new' && e.st !== 'queued' && e.st !== 'matched') return false;
  if (typeof e.region !== 'string' || !REGION_RE.test(e.region)) return false;
  if (typeof e.rulesetHash !== 'string' || e.rulesetHash.length > 64) return false;
  if (e.st === 'matched' && e.rulesetHash === '') return false;
  for (const k of ['joinedAt', 'relaxAt', 'polls', 'lastSeen', 'bucketTokens', 'bucketLast']) {
    if (typeof e[k] !== 'number' || !Number.isFinite(e[k]) || e[k] < 0) return false;
  }
  if (!Number.isSafeInteger(e.polls) || (e.polls as number) > 10) return false;
  if ((e.bucketTokens as number) > DEFAULT_CONFIG.lobbyBucket.capacity) return false;
  return true;
}

function readAttachment(ws: WebSocket): LobbyAttachment | null {
  try {
    const raw = ws.deserializeAttachment();
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const o = raw as Record<string, unknown>;
    if (o.v !== 2 || typeof o.connId !== 'string' || o.connId.length === 0 || o.connId.length > 64) return null;
    if (DANGEROUS_KEYS.has(o.connId)) return null;
    if (o.entry !== undefined && !isLobbyEntry(o.entry, o.connId)) return null;
    return o as unknown as LobbyAttachment;
  } catch {
    return null;
  }
}

export class Lobby {
  private readonly ctx: DurableObjectState;
  private readonly env: Env;

  constructor(ctx: DurableObjectState, env: Env) {
    this.ctx = ctx;
    this.env = env;
    const check = validateConfig(DEFAULT_CONFIG);
    if (!check.ok) throw new Error('invalid_net_config:' + check.reason);
  }

  private mode(): Mode {
    return parseMode(this.env.QUICK_MATCH_MODE);
  }

  private ctxOf(now: number): LobbyCtx {
    return {
      now,
      config: DEFAULT_CONFIG,
      mode: this.mode(),
      makeIds: {
        roomId: () => randomId(16),
        nonce: () => randomId(16),
        seed: () => {
          const buf = new Uint32Array(1);
          crypto.getRandomValues(buf);
          return buf[0]! & 0x7fffffff;
        },
      },
    };
  }

  private load(): { entries: Record<string, LobbyEntry>; sockets: Map<string, WebSocket> } {
    const entries: Record<string, LobbyEntry> = {};
    const sockets = new Map<string, WebSocket>();
    const seen = new Map<string, { ws: WebSocket; att: LobbyAttachment }>();
    for (const ws of this.ctx.getWebSockets()) {
      if (!socketUsable(ws)) continue;
      const att = readAttachment(ws);
      if (!att) {
        safeClose(ws, 1011, 'internal');
        continue;
      }
      const prev = seen.get(att.connId);
      if (prev) {
        try {
          prev.ws.serializeAttachment({ v: 0 });
        } catch {
          // ignore
        }
        safeClose(prev.ws, 1011, 'duplicate');
      }
      seen.set(att.connId, { ws, att });
    }
    for (const [connId, { ws, att }] of seen) {
      sockets.set(connId, ws);
      if (att.entry) entries[connId] = att.entry;
    }
    return { entries, sockets };
  }

  private persist(state: LobbyState, sockets: Map<string, WebSocket>): void {
    for (const [connId, ws] of sockets) {
      if (!socketUsable(ws)) continue;
      const entry = Object.prototype.hasOwnProperty.call(state.entries, connId) ? state.entries[connId] : undefined;
      const att: LobbyAttachment = entry ? { v: 2, connId, entry } : { v: 2, connId };
      try {
        ws.serializeAttachment(att);
      } catch {
        safeClose(ws, 1011, 'internal');
      }
    }
  }

  private applyEffects(effects: LobbyEffect[], sockets: Map<string, WebSocket>): void {
    for (const e of effects) {
      const ws = sockets.get(e.connId);
      if (!ws) continue;
      if (e.t === 'send') safeSend(ws, e.msg);
      else {
        sockets.delete(e.connId);
        safeClose(ws, e.code, e.reason);
      }
    }
  }

  private drop(ws: WebSocket, connId: string, code: number, reason: string): void {
    try {
      ws.serializeAttachment({ v: 2, connId } satisfies LobbyAttachment);
    } catch {
      // already closing
    }
    safeClose(ws, code, reason);
  }

  private handleCloseEvent(connId: string): void {
    const { entries, sockets } = this.load();
    const res = reduceLobby({ entries }, { t: 'close', connId }, this.ctxOf(Date.now()));
    this.persist(res.state, sockets);
    this.applyEffects(res.effects, sockets);
  }

  async fetch(request: Request): Promise<Response> {
    const pathname = new URL(request.url).pathname;
    if (pathname === '/internal/queue-count') {
      if (request.method !== 'GET') return jsonResponse({ error: 'method_not_allowed' }, 405, { Allow: 'GET' });
      const { entries } = this.load();
      let waiting = 0;
      for (const connId of Object.keys(entries)) {
        if (entries[connId]?.st === 'queued') waiting += 1;
      }
      return jsonResponse({ waiting }, 200);
    }
    const mode = this.mode();
    if (mode !== 'on') return jsonResponse({ error: 'quick_unavailable', mode }, 503, { 'Retry-After': '60' });
    if (!this.env.TICKET_SECRET || !this.env.STATS) return jsonResponse({ error: 'server_misconfigured' }, 503, { 'Retry-After': '60' });
    const now = Date.now();
    const cap = parseDailyCap(this.env.DAILY_MATCH_CAP);
    const counters = await statsCounters(this.env, dayKey(now), cap, now);
    if (!counters) return jsonResponse({ error: 'unavailable' }, 503, { 'Retry-After': '60' });
    if (counters.matchesToday >= cap) {
      return jsonResponse({ error: 'daily_limit' }, 503, { 'Retry-After': String(retryAfterSeconds(now)) });
    }
    const { entries, sockets } = this.load();
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    const connId = randomId(16);
    sockets.set(connId, server);
    const region = normalizeRegion(request.headers.get('x-gal-country'));
    const result = reduceLobby({ entries }, { t: 'open', connId, region }, this.ctxOf(now));
    this.ctx.acceptWebSocket(server);
    this.persist(result.state, sockets);
    this.applyEffects(result.effects, sockets);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    const att = readAttachment(ws);
    if (!att) {
      safeClose(ws, 1011, 'internal');
      return;
    }
    if (!att.entry) {
      this.drop(ws, att.connId, 1011, 'internal');
      return;
    }
    const connId = att.connId;
    // Both clients may send their relax poll at ~15 s; once a pair is marked matched, a poll that
    // was already in flight must not close the socket (poll is only valid while queued).
    if (att.entry.st === 'matched' && typeof raw === 'string') {
      const peek = parseJsonFrame(raw, MAX_LOBBY_BYTES);
      if (peek.ok) {
        const peekMsg = validateLobbyClientMsg(peek.value);
        if (peekMsg.ok && peekMsg.value.t === 'poll') return;
      }
    }
    let event: LobbyEvent;
    const parsed = parseJsonFrame(raw, MAX_LOBBY_BYTES);
    const valid = parsed.ok ? validateLobbyClientMsg(parsed.value) : parsed;
    if (!parsed.ok || !valid.ok) {
      // Malformed frames go through the lobby reducer so they charge the token bucket before close.
      const code: CloseCode = !parsed.ok ? parsed.code : valid.ok ? 4003 : valid.code;
      const reason = !parsed.ok ? parsed.reason : valid.ok ? 'protocol' : valid.reason;
      event = { t: 'invalid', connId, code, reason };
    } else {
      const msg = valid.value;
      if (msg.t === 'hello') event = { t: 'hello', connId, v: msg.v, rulesetHash: msg.rulesetHash };
      else if (msg.t === 'poll') event = { t: 'poll', connId };
      else event = { t: 'bye', connId };
    }
    const now = Date.now();
    const { entries, sockets } = this.load();
    if (!sockets.has(connId)) {
      safeClose(ws, 1011, 'internal');
      return;
    }
    const result = reduceLobby({ entries }, event, this.ctxOf(now));
    this.persist(result.state, sockets);
    this.applyEffects(result.effects, sockets);
    if (event.t === 'hello' && result.state.entries[connId]?.st === 'queued') {
      logEvent('queue', { queueMs: Math.max(0, Math.round(now - att.entry.joinedAt)) });
    }
    if (result.matches.length > 0) {
      try {
        await this.sendMatches(result.matches, sockets, now);
      } catch {
        for (const m of result.matches) this.dropPair(m);
      }
    }
  }

  webSocketClose(ws: WebSocket, code: number, reason: string): void {
    const att = readAttachment(ws);
    if (att) this.handleCloseEvent(att.connId);
    if (code !== 1006) safeClose(ws, code, reason);
  }

  webSocketError(ws: WebSocket): void {
    const att = readAttachment(ws);
    if (att) this.handleCloseEvent(att.connId);
    safeClose(ws, 1011, 'ws_error');
  }

  private dropPair(m: LobbyMatch): void {
    const live = this.load();
    const h = live.sockets.get(m.hostConnId);
    const g = live.sockets.get(m.guestConnId);
    if (h) this.drop(h, m.hostConnId, 1011, 'internal');
    if (g) this.drop(g, m.guestConnId, 1011, 'internal');
  }

  private async sendMatches(matches: LobbyMatch[], sockets: Map<string, WebSocket>, now: number): Promise<void> {
    const secret = this.env.TICKET_SECRET;
    if (!secret) {
      for (const m of matches) {
        const h = sockets.get(m.hostConnId);
        const g = sockets.get(m.guestConnId);
        if (h) this.drop(h, m.hostConnId, 1011, 'internal');
        if (g) this.drop(g, m.guestConnId, 1011, 'internal');
      }
      return;
    }
    const livePair = (m: LobbyMatch): { host: WebSocket; guest: WebSocket } | null => {
      const live = this.load();
      const host = live.sockets.get(m.hostConnId);
      const guest = live.sockets.get(m.guestConnId);
      const ok =
        host !== undefined &&
        guest !== undefined &&
        live.entries[m.hostConnId]?.st === 'matched' &&
        live.entries[m.guestConnId]?.st === 'matched';
      if (!ok) {
        if (host) this.drop(host, m.hostConnId, 1011, 'internal');
        if (guest) this.drop(guest, m.guestConnId, 1011, 'internal');
        return null;
      }
      return { host, guest };
    };
    const cap = parseDailyCap(this.env.DAILY_MATCH_CAP);
    const day = dayKey(now);
    for (const m of matches) {
      let pair = livePair(m);
      if (!pair) continue;
      const reserved = await reserveMatch(this.env, m.roomId, day, cap, now);
      if (!reserved || !reserved.ok) {
        const capReached = reserved !== null && !reserved.ok;
        const closeReason = capReached ? 'daily_limit' : 'unavailable';
        const live = this.load();
        const host = live.sockets.get(m.hostConnId);
        const guest = live.sockets.get(m.guestConnId);
        for (const [ws, id] of [[host, m.hostConnId], [guest, m.guestConnId]] as const) {
          if (!ws) continue;
          if (!capReached) safeSend(ws, { v: 1, t: 'error', code: 'unavailable', msg: 'unavailable' });
          this.drop(ws, id, 1012, closeReason);
        }
        continue;
      }
      let hostToken: string;
      let guestToken: string;
      try {
        hostToken = await signToken(secret, {
          roomId: m.roomId,
          role: 'h',
          nowMs: now,
          nonce: m.nonce,
          ttlS: DEFAULT_CONFIG.tokenTtlS,
        });
        guestToken = await signToken(secret, {
          roomId: m.roomId,
          role: 'g',
          nowMs: now,
          nonce: m.nonce,
          ttlS: DEFAULT_CONFIG.tokenTtlS,
        });
      } catch {
        this.dropPair(m);
        continue;
      }
      // Re-read after await: a socket can enter CLOSING or lose its matched entry while signing.
      pair = livePair(m);
      if (!pair) continue;
      const hostMsg: MatchedMsg = {
        v: 1,
        t: 'matched',
        roomId: m.roomId,
        role: m.hostRole,
        token: hostToken,
        relayPath: '/ws/room',
        peerRegion: m.peerRegionHost,
        seed: m.seed,
        rulesetHash: m.rulesetHash,
      };
      const guestMsg: MatchedMsg = {
        v: 1,
        t: 'matched',
        roomId: m.roomId,
        role: m.guestRole,
        token: guestToken,
        relayPath: '/ws/room',
        peerRegion: m.peerRegionGuest,
        seed: m.seed,
        rulesetHash: m.rulesetHash,
      };
      const hostSent = safeSend(pair.host, hostMsg);
      const guestSent = safeSend(pair.guest, guestMsg);
      if (!hostSent || !guestSent) this.dropPair(m);
      else {
        const crossRegion = m.peerRegionHost !== m.peerRegionGuest && m.peerRegionHost !== 'XX' && m.peerRegionGuest !== 'XX';
        logEvent('match', { matchId: randomId(12), crossRegion });
      }
    }
  }
}
