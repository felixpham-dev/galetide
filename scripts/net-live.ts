import { writeFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { randomBytes } from 'node:crypto';

const DEFAULT_ORIGIN = 'https://galetide.pages.dev';
const RULESET = 'quick-v1';
const BASE_PROTOCOL = 'galetide-v1';
const TOKEN_PREFIX = 'galetide.tok.';
const ROOM_RE = /^[A-Za-z0-9_-]{16,64}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/;
const REGION_RE = /^[A-Z]{2}$/;

interface Args {
  base: string;
  origin: string;
  duration: number;
  idle: number;
  queueTimeout: number;
  out: string;
  expectMode: string;
  modeWatch: boolean;
}

function parseArgs(argv: string[]): Args {
  const args: Args = {
    base: process.env.GALETIDE_NET_BASE ?? '',
    origin: DEFAULT_ORIGIN,
    duration: 10,
    idle: 0,
    queueTimeout: 25,
    out: '',
    expectMode: '',
    modeWatch: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    const val = argv[i + 1];
    if (key === '--base' && val) args.base = val;
    else if (key === '--origin' && val) args.origin = val;
    else if (key === '--duration' && val) args.duration = Number(val);
    else if (key === '--idle' && val) args.idle = Number(val);
    else if (key === '--queue-timeout' && val) args.queueTimeout = Number(val);
    else if (key === '--out' && val) args.out = val;
    else if (key === '--expect-mode' && val) args.expectMode = val;
    else if (key === '--mode-watch') args.modeWatch = true;
    else if (key === '--help') {
      console.log('Usage: net-live --base <url> [--origin <origin>] [--duration s] [--idle s] [--queue-timeout s] [--out file] [--expect-mode on|drain|stop] [--mode-watch]');
      process.exit(0);
    } else if (key?.startsWith('--')) throw new Error(`Unknown flag: ${key}`);
  }
  args.base = args.base.replace(/\/+$/, '');
  if (!args.base) throw new Error('Missing --base or GALETIDE_NET_BASE');
  if (!Number.isFinite(args.duration) || args.duration <= 0) throw new Error('Invalid --duration');
  if (!Number.isFinite(args.idle) || args.idle < 0 || args.idle > 30) throw new Error('Invalid --idle (0-30)');
  if (!Number.isFinite(args.queueTimeout) || args.queueTimeout <= 0) throw new Error('Invalid --queue-timeout');
  if (args.expectMode && !['on', 'drain', 'stop'].includes(args.expectMode)) throw new Error('Invalid --expect-mode');
  return args;
}

type Msg = Record<string, unknown>;
type CloseInfo = { code: number; reason: string; wasClean: boolean };
type CheckStatus = 'pass' | 'fail' | 'skip';
interface Check {
  id: string;
  status: CheckStatus;
  expected: string;
  observed: string;
  note?: string;
}

class Recorder {
  checks: Check[] = [];
  add(id: string, cond: unknown, expected: string, observed: string): boolean {
    const ok = Boolean(cond);
    this.checks.push({ id, status: ok ? 'pass' : 'fail', expected, observed });
    return ok;
  }
  skip(id: string, note: string): void {
    this.checks.push({ id, status: 'skip', expected: 'skipped', observed: note, note });
  }
  count(status: CheckStatus): number {
    return this.checks.filter((c) => c.status === status).length;
  }
}

function fmtClose(ci: CloseInfo | null): string {
  return ci ? `${ci.code} ${ci.reason}` : 'no-close';
}

function closeOf(c: WsClient): string {
  return fmtClose(c.closeInfo);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function scrubTokens(text: string, tokens: string[]): string {
  let out = text;
  for (const token of tokens) {
    if (token.length > 0) out = out.split(token).join('<token>');
  }
  return out;
}

function scrubEvidence(value: unknown, tokens: string[]): unknown {
  if (typeof value === 'string') return scrubTokens(value, tokens);
  if (Array.isArray(value)) return value.map((v) => scrubEvidence(v, tokens));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = scrubEvidence(v, tokens);
    return out;
  }
  return value;
}

function safeBase(base: string): string {
  try {
    const u = new URL(base);
    const local = u.hostname === 'localhost' || /^\d{1,3}(\.\d{1,3}){3}$/.test(u.hostname) || u.hostname.startsWith('[');
    return local ? `${u.protocol}//<local>` : `${u.protocol}//${u.host}`;
  } catch {
    return '<invalid-base>';
  }
}

function safeOrigin(origin: string): string {
  try {
    const u = new URL(origin);
    return `${u.protocol}//${u.host}`;
  } catch {
    return '<invalid-origin>';
  }
}

interface WsInit {
  headers?: Record<string, string>;
  protocols?: string[];
}

class WsClient {
  private readonly ws: WebSocket;
  readonly msgs: Msg[] = [];
  private waiters: { pred: (m: Msg) => boolean; resolve: (m: Msg) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }[] = [];
  closeInfo: CloseInfo | null = null;
  errorText = '';
  sentFrames = 0;
  sentBytes = 0;
  recvFrames = 0;
  recvBytes = 0;
  private readonly openPromise: Promise<void>;

  constructor(url: string, origin: string, protocols?: string[], extraHeaders?: Record<string, string>) {
    const init: WsInit = { headers: { Origin: origin, ...(extraHeaders ?? {}) } };
    if (protocols) init.protocols = protocols;
    // undici accepts WebSocketInit ({ headers, protocols }) as the second argument; DOM types do not.
    this.ws = new WebSocket(url, init as unknown as string[]);
    this.openPromise = new Promise((resolve, reject) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout>;
      const settle = (ok: boolean, error?: Error): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (ok) resolve();
        else reject(error ?? new Error('ws open failed'));
      };
      timer = setTimeout(() => settle(false, new Error('ws open timeout')), 8000);
      this.ws.addEventListener('open', () => settle(true));
      this.ws.addEventListener('error', (event) => {
        this.errorText = String((event as { message?: unknown }).message ?? 'ws error');
        settle(false, new Error(this.errorText));
      });
      this.ws.addEventListener('close', (event) => {
        this.closeInfo = { code: event.code, reason: event.reason, wasClean: event.wasClean };
        settle(false, new Error(`ws closed ${event.code} ${event.reason}`));
        for (const w of this.waiters.splice(0)) {
          clearTimeout(w.timer);
          w.reject(new Error(`ws closed ${event.code} ${event.reason}`));
        }
      });
      this.ws.addEventListener('message', (event) => {
        if (typeof event.data !== 'string') return;
        this.recvFrames++;
        this.recvBytes += Buffer.byteLength(event.data);
        let parsed: unknown;
        try {
          parsed = JSON.parse(event.data);
        } catch {
          return;
        }
        if (!parsed || typeof parsed !== 'object') return;
        const msg = parsed as Msg;
        this.msgs.push(msg);
        for (let i = this.waiters.length - 1; i >= 0; i--) {
          const w = this.waiters[i]!;
          if (w.pred(msg)) {
            clearTimeout(w.timer);
            this.waiters.splice(i, 1);
            w.resolve(msg);
          }
        }
      });
    });
  }

  get protocol(): string {
    return this.ws.protocol;
  }

  get openNow(): boolean {
    return this.closeInfo === null && this.ws.readyState === WebSocket.OPEN;
  }

  async open(): Promise<void> {
    await this.openPromise;
  }

  waitFor(pred: (m: Msg) => boolean, timeoutMs = 8000): Promise<Msg> {
    const existing = this.msgs.find(pred);
    if (existing) return Promise.resolve(existing);
    if (this.closeInfo) return Promise.reject(new Error(`ws closed ${this.closeInfo.code} ${this.closeInfo.reason}`));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w.timer !== timer);
        reject(new Error('waitFor timeout'));
      }, timeoutMs);
      this.waiters.push({ pred, resolve, reject, timer });
    });
  }

  waitForFrom(pred: (m: Msg) => boolean, startIndex: number, timeoutMs = 8000): Promise<Msg> {
    const existing = this.msgs.slice(startIndex).find(pred);
    if (existing) return Promise.resolve(existing);
    if (this.closeInfo) return Promise.reject(new Error(`ws closed ${this.closeInfo.code} ${this.closeInfo.reason}`));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w.timer !== timer);
        reject(new Error('waitForFrom timeout'));
      }, timeoutMs);
      this.waiters.push({ pred, resolve, reject, timer });
    });
  }

  private trackSend(bytes: number): void {
    this.sentFrames++;
    this.sentBytes += bytes;
  }

  send(obj: Msg): void {
    if (this.ws.readyState !== WebSocket.OPEN) throw new Error('ws not open');
    const text = JSON.stringify(obj);
    this.ws.send(text);
    this.trackSend(Buffer.byteLength(text));
  }

  sendString(text: string): void {
    if (this.ws.readyState !== WebSocket.OPEN) throw new Error('ws not open');
    this.ws.send(text);
    this.trackSend(Buffer.byteLength(text));
  }

  sendBinary(data: ArrayBuffer): void {
    if (this.ws.readyState !== WebSocket.OPEN) throw new Error('ws not open');
    this.ws.send(data);
    this.trackSend(data.byteLength);
  }

  async waitClose(timeoutMs = 3000): Promise<CloseInfo | null> {
    const deadline = Date.now() + timeoutMs;
    while (!this.closeInfo && Date.now() < deadline) await sleep(25);
    return this.closeInfo;
  }

  async close(code = 1000, reason = 'done'): Promise<void> {
    if (this.closeInfo) return;
    try {
      this.ws.close(code, reason);
    } catch {
      return;
    }
    await this.waitClose(2000);
  }
}

interface RawResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

function rawHeaders(input: http.IncomingHttpHeaders): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(input)) {
    if (v !== undefined) out[k] = Array.isArray(v) ? v.join(', ') : String(v);
  }
  return out;
}

function rawUpgrade(base: string, path: string, extraHeaders: Record<string, string>, timeoutMs = 5000): Promise<RawResponse> {
  const u = new URL(base);
  const mod = u.protocol === 'https:' ? https : http;
  const port = u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80;
  return new Promise((resolve) => {
    let settled = false;
    const done = (status: number, headers: Record<string, string>, body = ''): void => {
      if (settled) return;
      settled = true;
      req.destroy();
      resolve({ status, headers, body });
    };
    const key = randomBytes(16).toString('base64');
    const req = mod.request({
      hostname: u.hostname,
      port,
      path,
      method: 'GET',
      timeout: timeoutMs,
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Key': key,
        'Sec-WebSocket-Version': '13',
        ...extraHeaders,
      },
    });
    req.on('upgrade', (res, socket) => {
      const headers = rawHeaders(res.headers);
      done(res.statusCode ?? 101, headers);
      socket.destroy();
    });
    req.on('response', (res) => {
      let body = '';
      res.on('data', (chunk: Buffer) => {
        if (body.length < 512) body += chunk.toString('utf8');
      });
      res.on('end', () => done(res.statusCode ?? 0, rawHeaders(res.headers), body));
    });
    req.on('error', (err) => done(0, {}, String((err as { message?: unknown }).message ?? err)));
    req.setTimeout(timeoutMs, () => done(0, {}, 'timeout'));
    req.end();
  });
}

function rawJson(res: RawResponse): Msg | null {
  try {
    const parsed: unknown = JSON.parse(res.body);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Msg) : null;
  } catch {
    return null;
  }
}

async function geoRequest(
  base: string,
  origin: string | null,
  opts: { method?: string; headers?: Record<string, string> } = {},
): Promise<{ status: number; headers: Headers; json: Record<string, unknown> | null }> {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (origin) headers.Origin = origin;
  const res = await fetch(`${base}/api/geo`, { method: opts.method ?? 'GET', headers, signal: AbortSignal.timeout(5000) });
  let json: Record<string, unknown> | null = null;
  try {
    const text = await res.text();
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) json = parsed as Record<string, unknown>;
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, json };
}

function sameKeys(obj: Msg, keys: string[]): boolean {
  const got = Object.keys(obj).sort();
  const want = [...keys].sort();
  return got.length === want.length && got.every((k, i) => k === want[i]);
}

function validQueued(msg: Msg): boolean {
  return (
    sameKeys(msg, ['v', 't', 'region', 'relaxAfterMs', 'maxWaitMs']) &&
    msg.v === 1 &&
    msg.t === 'queued' &&
    typeof msg.region === 'string' &&
    REGION_RE.test(msg.region) &&
    msg.relaxAfterMs === 15000 &&
    msg.maxWaitMs === 45000
  );
}

function validMatched(msg: Msg): boolean {
  return (
    sameKeys(msg, ['v', 't', 'roomId', 'role', 'token', 'relayPath', 'peerRegion', 'seed', 'rulesetHash']) &&
    msg.v === 1 &&
    msg.t === 'matched' &&
    typeof msg.roomId === 'string' &&
    ROOM_RE.test(msg.roomId) &&
    (msg.role === 'host' || msg.role === 'guest') &&
    typeof msg.token === 'string' &&
    msg.token.length <= 1024 &&
    TOKEN_RE.test(msg.token) &&
    msg.relayPath === '/ws/room' &&
    typeof msg.peerRegion === 'string' &&
    REGION_RE.test(msg.peerRegion) &&
    typeof msg.seed === 'number' &&
    Number.isSafeInteger(msg.seed) &&
    msg.seed >= 0 &&
    msg.seed <= 0x7fffffff &&
    msg.rulesetHash === RULESET
  );
}

function makeSnap(tick: number, ackIn: number): Msg {
  const ship = (x: number): Msg => ({
    x, y: 0, z: 0, yaw: 0, speed: 0, throttle: 0.5, rudder: 0, hull: 100, reloadPort: 0, reloadStar: 0, dead: false, sinkT: 0,
  });
  return {
    v: 1,
    t: 'snap',
    tick,
    ackIn,
    ships: [ship(0), ship(1)],
    shells: [],
    outcome: null,
    timeLeftMs: Math.max(0, 100000 - tick * 100),
  };
}

function inMsg(seq: number): Msg {
  return { v: 1, t: 'in', seq, throttle: 0.5, rudder: 0 };
}

interface PairResult {
  host: WsClient;
  guest: WsClient;
  hostMatched: Msg;
  guestMatched: Msg;
  roomId: string;
  hostToken: string;
  guestToken: string;
  matchedAt: number;
  polled: boolean;
}

async function openLobbyClient(base: string, origin: string, clients: WsClient[], extraHeaders?: Record<string, string>): Promise<WsClient> {
  const c = new WsClient(`${base.replace(/^http/, 'ws')}/ws/lobby`, origin, undefined, extraHeaders);
  clients.push(c);
  await c.open();
  return c;
}

async function runLobbyPair(
  base: string,
  origin: string,
  args: Args,
  rec: Recorder,
  clients: WsClient[],
  tokens: string[],
  expectedCountry: string,
): Promise<PairResult> {
  const forgedCountry = expectedCountry === 'US' ? 'DE' : 'US';
  const c1 = await openLobbyClient(base, origin, clients, {
    'x-gal-country': forgedCountry,
    'x-gal-role': 'host',
    'x-gal-room': 'A'.repeat(22),
  });
  c1.send({ v: 1, t: 'hello', rulesetHash: RULESET });
  const q1 = await c1.waitFor((m) => m.t === 'queued', 5000);
  if (!rec.add('lobby.hello1_queued', validQueued(q1), 'valid queued', JSON.stringify(q1).slice(0, 160))) {
    throw new Error('lobby.hello1_queued');
  }
  rec.add('lobby.forged_headers_ignored', q1.region === expectedCountry, `region ${expectedCountry}`, String(q1.region));
  if (args.idle > 0) {
    await sleep(args.idle * 1000);
    rec.add('lobby.idle_no_match', !c1.msgs.some((m) => m.t === 'matched') && !c1.closeInfo, 'no match during idle', closeOf(c1));
  }
  const lobbyStart = Date.now();
  const c2 = await openLobbyClient(base, origin, clients);
  c2.send({ v: 1, t: 'hello', rulesetHash: RULESET });
  const q2 = await c2.waitFor((m) => m.t === 'queued', 5000);
  if (!rec.add('lobby.hello2_queued', validQueued(q2), 'valid queued', JSON.stringify(q2).slice(0, 160))) {
    throw new Error('lobby.hello2_queued');
  }

  let polled = false;
  let m1: Msg | undefined;
  let m2: Msg | undefined;
  const deadline = Date.now() + args.queueTimeout * 1000;
  while (Date.now() < deadline) {
    m1 = c1.msgs.find((m) => m.t === 'matched');
    m2 = c2.msgs.find((m) => m.t === 'matched');
    if (m1 && m2) break;
    if (!polled && Date.now() - lobbyStart >= 15100) {
      polled = true;
      try {
        c1.send({ v: 1, t: 'poll' });
      } catch {
        // closed below
      }
    }
    if (c1.closeInfo) throw new Error(`lobby client1 closed ${fmtClose(c1.closeInfo)}`);
    if (c2.closeInfo) throw new Error(`lobby client2 closed ${fmtClose(c2.closeInfo)}`);
    await sleep(50);
  }
  if (!m1 || !m2) throw new Error('lobby matched timeout');
  const matchedOk = validMatched(m1) && validMatched(m2);
  rec.add('lobby.matched_valid', matchedOk, 'both matched exact schema', `keys ${Object.keys(m1).join(',')} | ${Object.keys(m2).join(',')}`);
  if (!validMatched(m1) || !validMatched(m2)) throw new Error('lobby matched schema');
  rec.add('lobby.roles_distinct', m1.role !== m2.role && (m1.role === 'host' || m1.role === 'guest'), 'host+guest', `${String(m1.role)}/${String(m2.role)}`);
  rec.add('lobby.same_room', m1.roomId === m2.roomId && m1.seed === m2.seed, 'same roomId/seed', `room ${m1.roomId === m2.roomId ? 'same' : 'diff'} seed ${m1.seed === m2.seed ? 'same' : 'diff'}`);
  const hostC = m1.role === 'host' ? c1 : c2;
  const guestC = m1.role === 'guest' ? c1 : c2;
  const hostMatched = m1.role === 'host' ? m1 : m2;
  const guestMatched = m1.role === 'host' ? m2 : m1;
  const hostToken = String(hostMatched.token);
  const guestToken = String(guestMatched.token);
  tokens.push(hostToken, guestToken);
  const matchedAt = Date.now();
  for (const c of [hostC, guestC]) {
    try {
      c.send({ v: 1, t: 'bye' });
    } catch {
      // ignore
    }
    const ci = await c.waitClose(2000);
    rec.add(`lobby.bye_${c === hostC ? 'host' : 'guest'}`, ci?.code === 1000 && ci?.reason === 'bye', '1000 bye', fmtClose(ci));
  }
  return { host: hostC, guest: guestC, hostMatched, guestMatched, roomId: String(hostMatched.roomId), hostToken, guestToken, matchedAt, polled };
}

async function runLobbyGuards(base: string, origin: string, rec: Recorder, token: string, roomId: string, clients: WsClient[]): Promise<void> {
  const badJson = await openLobbyClient(base, origin, clients);
  badJson.sendString('{');
  const bj = await badJson.waitClose(3000);
  rec.add('lobby.guard.bad_json', bj?.code === 4003 && bj.reason === 'bad_json', '4003 bad_json', fmtClose(bj));

  const big = await openLobbyClient(base, origin, clients);
  big.sendString('x'.repeat(1100));
  const bg = await big.waitClose(3000);
  rec.add('lobby.guard.oversize', bg?.code === 1009 && bg.reason === 'too_big', '1009 too_big', fmtClose(bg));

  const badRules = await openLobbyClient(base, origin, clients);
  badRules.send({ v: 1, t: 'hello', rulesetHash: 'old-ruleset' });
  const br = await badRules.waitClose(3000);
  rec.add('lobby.guard.bad_ruleset', br?.code === 4001 && br.reason === 'version', '4001 version', fmtClose(br));

  const burst = await openLobbyClient(base, origin, clients);
  burst.send({ v: 1, t: 'hello', rulesetHash: RULESET });
  await burst.waitFor((m) => m.t === 'queued', 3000);
  for (let i = 0; i < 4; i++) burst.send({ v: 1, t: 'hello', rulesetHash: RULESET });
  burst.send({ v: 1, t: 'poll' });
  const brc = await burst.waitClose(3000);
  rec.add('lobby.guard.rate', brc?.code === 4004 && brc.reason === 'rate', '4004 rate', fmtClose(brc));

  const proto = `${BASE_PROTOCOL}, ${TOKEN_PREFIX}${token}`;
  const qToken = await rawUpgrade(base, `/ws/room?room=${encodeURIComponent(roomId)}&token=${encodeURIComponent(token)}`, {
    Origin: origin,
    'Sec-WebSocket-Protocol': proto,
  });
  rec.add('guard.query_token_rejected', qToken.status === 400 && rawJson(qToken)?.error === 'token_in_query', '400 token_in_query', `status ${qToken.status} body ${qToken.body.slice(0, 80)}`);

  const noProto = await rawUpgrade(base, `/ws/room?room=${encodeURIComponent(roomId)}`, { Origin: origin });
  rec.add('guard.missing_subprotocol', noProto.status === 400 && rawJson(noProto)?.error === 'bad_subprotocol', '400 bad_subprotocol', `status ${noProto.status} body ${noProto.body.slice(0, 80)}`);

  const onlyBase = await rawUpgrade(base, `/ws/room?room=${encodeURIComponent(roomId)}`, {
    Origin: origin,
    'Sec-WebSocket-Protocol': BASE_PROTOCOL,
  });
  rec.add('guard.only_base_protocol', onlyBase.status === 400 && rawJson(onlyBase)?.error === 'bad_subprotocol', '400 bad_subprotocol', `status ${onlyBase.status} body ${onlyBase.body.slice(0, 80)}`);

  const dupProto = await rawUpgrade(base, `/ws/room?room=${encodeURIComponent(roomId)}`, {
    Origin: origin,
    'Sec-WebSocket-Protocol': `${proto}, ${BASE_PROTOCOL}`,
  });
  rec.add('guard.duplicate_protocol', dupProto.status === 400 && rawJson(dupProto)?.error === 'bad_subprotocol', '400 bad_subprotocol', `status ${dupProto.status} body ${dupProto.body.slice(0, 80)}`);

  const badTokenHeader = `${BASE_PROTOCOL}, ${TOKEN_PREFIX}${'A'.repeat(100)}.${'A'.repeat(43)}`;
  const badToken = await rawUpgrade(base, `/ws/room?room=${encodeURIComponent(roomId)}`, {
    Origin: origin,
    'Sec-WebSocket-Protocol': badTokenHeader,
  });
  rec.add('guard.bad_token', badToken.status === 401 && rawJson(badToken)?.error === 'invalid_token', '401 invalid_token', `status ${badToken.status} body ${badToken.body.slice(0, 80)}`);

  const roomMismatch = await rawUpgrade(base, `/ws/room?room=${'Z'.repeat(22)}`, {
    Origin: origin,
    'Sec-WebSocket-Protocol': proto,
  });
  rec.add('guard.room_mismatch', roomMismatch.status === 401 && rawJson(roomMismatch)?.error === 'invalid_token', '401 invalid_token', `status ${roomMismatch.status} body ${roomMismatch.body.slice(0, 80)}`);

  const extraProto = await rawUpgrade(base, `/ws/room?room=${encodeURIComponent(roomId)}`, {
    Origin: origin,
    'Sec-WebSocket-Protocol': `${proto}, extra`,
  });
  rec.add('guard.extra_protocol', extraProto.status === 400 && rawJson(extraProto)?.error === 'bad_subprotocol', '400 bad_subprotocol', `status ${extraProto.status} body ${extraProto.body.slice(0, 80)}`);

  const badRoom = await rawUpgrade(base, `/ws/room?room=short`, {
    Origin: origin,
    'Sec-WebSocket-Protocol': proto,
  });
  rec.add('guard.bad_room', badRoom.status === 400 && rawJson(badRoom)?.error === 'bad_request', '400 bad_request', `status ${badRoom.status} body ${badRoom.body.slice(0, 80)}`);

  const roomNoOrigin = await rawUpgrade(base, `/ws/room?room=${encodeURIComponent(roomId)}`, {
    'Sec-WebSocket-Protocol': proto,
  });
  rec.add('guard.room_missing_origin', roomNoOrigin.status === 403 && rawJson(roomNoOrigin)?.error === 'origin_forbidden', '403 origin_forbidden', `status ${roomNoOrigin.status} body ${roomNoOrigin.body.slice(0, 80)}`);

  const roomEvilOrigin = await rawUpgrade(base, `/ws/room?room=${encodeURIComponent(roomId)}`, {
    Origin: 'https://evil.example',
    'Sec-WebSocket-Protocol': proto,
  });
  rec.add('guard.room_evil_origin', roomEvilOrigin.status === 403 && rawJson(roomEvilOrigin)?.error === 'origin_forbidden', '403 origin_forbidden', `status ${roomEvilOrigin.status} body ${roomEvilOrigin.body.slice(0, 80)}`);
}

function validRelayedSnap(m: Msg, tick: number): boolean {
  const expected = makeSnap(tick, tick);
  return (
    sameKeys(m, Object.keys(expected)) &&
    m.v === 1 &&
    m.t === 'snap' &&
    m.tick === tick &&
    m.ackIn === tick &&
    m.outcome === null &&
    Array.isArray(m.shells) &&
    m.shells.length === 0 &&
    Array.isArray(m.ships) &&
    m.ships.length === 2 &&
    JSON.stringify(m.ships) === JSON.stringify(expected.ships) &&
    m.timeLeftMs === expected.timeLeftMs
  );
}

function validRelayedIn(m: Msg, seq: number): boolean {
  return (
    sameKeys(m, ['v', 't', 'seq', 'throttle', 'rudder']) &&
    m.v === 1 &&
    m.t === 'in' &&
    m.seq === seq &&
    m.throttle === 0.5 &&
    m.rudder === 0
  );
}

interface RelayStats {
  hz: number;
  sent: number;
  recv: number;
  bytes: number;
  closes: { role: string; code: number; reason: string }[];
  durationSec?: number;
  stoppedByMode?: boolean;
  drained?: boolean;
}

interface RoomFlowResult {
  stoppedByMode: boolean;
  drained: boolean;
}

function recordClose(relay: RelayStats, role: string, ci: CloseInfo | null): void {
  relay.closes.push({ role, code: ci?.code ?? 0, reason: ci?.reason ?? '' });
}

async function runRoomFlow(
  base: string,
  origin: string,
  pair: PairResult,
  args: Args,
  rec: Recorder,
  clients: WsClient[],
  relay: RelayStats,
): Promise<RoomFlowResult> {
  const wsBase = base.replace(/^http/, 'ws');
  const roomUrl = `${wsBase}/ws/room?room=${encodeURIComponent(pair.roomId)}`;
  const hostProtocols = [BASE_PROTOCOL, `${TOKEN_PREFIX}${pair.hostToken}`];
  const guestProtocols = [BASE_PROTOCOL, `${TOKEN_PREFIX}${pair.guestToken}`];

  const host = new WsClient(roomUrl, origin, hostProtocols);
  clients.push(host);
  await host.open();
  rec.add('room.host_protocol', host.protocol === BASE_PROTOCOL, BASE_PROTOCOL, host.protocol || '<none>');
  const hostFirstPeer = await host.waitFor((m) => m.t === 'peer', 3000);
  rec.add(
    'room.host_first_peer',
    sameKeys(hostFirstPeer, ['v', 't', 'joined']) && hostFirstPeer.v === 1 && hostFirstPeer.t === 'peer' && hostFirstPeer.joined === false,
    'peer joined:false exact',
    JSON.stringify(hostFirstPeer).slice(0, 120),
  );

  const guest = new WsClient(roomUrl, origin, guestProtocols);
  clients.push(guest);
  await guest.open();
  rec.add('room.guest_protocol', guest.protocol === BASE_PROTOCOL, BASE_PROTOCOL, guest.protocol || '<none>');
  const guestPeer = await guest.waitFor((m) => m.t === 'peer' && m.joined === true, 3000);
  const hostPeer = await host.waitFor((m) => m.t === 'peer' && m.joined === true, 3000);
  rec.add(
    'room.peer_joined',
    sameKeys(guestPeer, ['v', 't', 'joined']) &&
      sameKeys(hostPeer, ['v', 't', 'joined']) &&
      guestPeer.v === 1 &&
      guestPeer.joined === true &&
      hostPeer.v === 1 &&
      hostPeer.joined === true,
    'both peer joined:true exact',
    `${JSON.stringify(guestPeer).slice(0, 60)} / ${JSON.stringify(hostPeer).slice(0, 60)}`,
  );

  const dupHost = await rawUpgrade(base, `/ws/room?room=${encodeURIComponent(pair.roomId)}`, {
    Origin: origin,
    'Sec-WebSocket-Protocol': `${BASE_PROTOCOL}, ${TOKEN_PREFIX}${pair.hostToken}`,
  });
  rec.add('room.guard.duplicate_host', dupHost.status === 409 && rawJson(dupHost)?.error === 'role_taken', '409 role_taken', `status ${dupHost.status} body ${dupHost.body.slice(0, 80)}`);
  const dupGuest = await rawUpgrade(base, `/ws/room?room=${encodeURIComponent(pair.roomId)}`, {
    Origin: origin,
    'Sec-WebSocket-Protocol': `${BASE_PROTOCOL}, ${TOKEN_PREFIX}${pair.guestToken}`,
  });
  rec.add('room.guard.duplicate_guest', dupGuest.status === 409 && rawJson(dupGuest)?.error === 'role_taken', '409 role_taken', `status ${dupGuest.status} body ${dupGuest.body.slice(0, 80)}`);

  let idx = host.msgs.length;
  guest.send({ v: 1, t: 'ctrl', c: 'ready', loaded: true });
  const ready = await host.waitForFrom((m) => m.t === 'ctrl' && m.c === 'ready', idx, 3000);
  rec.add(
    'room.ready_forwarded',
    sameKeys(ready, ['v', 't', 'c', 'loaded']) && ready.v === 1 && ready.t === 'ctrl' && ready.c === 'ready' && ready.loaded === true,
    'host got ready exact',
    JSON.stringify(ready).slice(0, 120),
  );
  const seed = Number(pair.hostMatched.seed);
  idx = guest.msgs.length;
  host.send({ v: 1, t: 'ctrl', c: 'start', seed, rulesetHash: RULESET, tick: 0, countdownTicks: 90, hostSlot: 0 });
  const start = await guest.waitForFrom((m) => m.t === 'ctrl' && m.c === 'start', idx, 3000);
  rec.add(
    'room.start_forwarded',
    sameKeys(start, ['v', 't', 'c', 'seed', 'rulesetHash', 'tick', 'countdownTicks', 'hostSlot']) &&
      start.v === 1 &&
      start.t === 'ctrl' &&
      start.c === 'start' &&
      start.seed === seed &&
      start.rulesetHash === RULESET &&
      start.tick === 0 &&
      start.countdownTicks === 90 &&
      start.hostSlot === 0,
    'guest got start exact',
    JSON.stringify(start).slice(0, 160),
  );

  idx = host.msgs.length;
  guest.send({ v: 1, t: 'ctrl', c: 'ping', id: 7, ts: 123 });
  const ping = await host.waitForFrom((m) => m.t === 'ctrl' && m.c === 'ping', idx, 3000);
  rec.add(
    'room.ping_forwarded',
    sameKeys(ping, ['v', 't', 'c', 'id', 'ts']) && ping.v === 1 && ping.t === 'ctrl' && ping.c === 'ping' && ping.id === 7 && ping.ts === 123,
    'host got ping exact',
    JSON.stringify(ping).slice(0, 120),
  );
  idx = guest.msgs.length;
  host.send({ v: 1, t: 'ctrl', c: 'pong', id: 7, ts: 123 });
  const pong = await guest.waitForFrom((m) => m.t === 'ctrl' && m.c === 'pong', idx, 3000);
  rec.add(
    'room.pong_forwarded',
    sameKeys(pong, ['v', 't', 'c', 'id', 'ts']) && pong.v === 1 && pong.t === 'ctrl' && pong.c === 'pong' && pong.id === 7 && pong.ts === 123,
    'guest got pong exact',
    JSON.stringify(pong).slice(0, 120),
  );

  if (args.modeWatch) {
    const initial = await geoRequest(base, origin);
    const initialMode = typeof initial.json?.mode === 'string' ? initial.json.mode : '';
    let current = initialMode;
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline && current === initialMode) {
      await sleep(500);
      const g = await geoRequest(base, origin);
      current = typeof g.json?.mode === 'string' ? g.json.mode : '';
    }
    rec.add('modeWatch.changed', current !== initialMode, `geo mode changes from ${initialMode}`, `stayed ${current}`);
    if (current !== initialMode && current === 'stop') {
      try {
        guest.send({ v: 1, t: 'ctrl', c: 'ping', id: 1, ts: 1 });
      } catch {
        // ignore
      }
      const hc = await host.waitClose(5000);
      const gc = await guest.waitClose(5000);
      rec.add('modeWatch.stop_closes', hc?.code === 1012 && hc.reason === 'unavailable' && gc?.code === 1012 && gc.reason === 'unavailable', '1012 unavailable both', `${fmtClose(hc)} / ${fmtClose(gc)}`);
      const hStop = host.msgs.some((m) => m.t === 'ctrl' && m.c === 'stop');
      const gStop = guest.msgs.some((m) => m.t === 'ctrl' && m.c === 'stop');
      rec.add('modeWatch.stop_ctrl', hStop && gStop, 'ctrl stop both', `${hStop}/${gStop}`);
      recordClose(relay, 'host', hc);
      recordClose(relay, 'guest', gc);
      relay.durationSec = 0;
      relay.stoppedByMode = true;
      return { stoppedByMode: true, drained: false };
    }
    if (current !== initialMode && current === 'drain') {
      idx = host.msgs.length;
      guest.send(inMsg(1));
      const din = await host.waitForFrom((m) => m.t === 'in', idx, 3000);
      rec.add('modeWatch.drain_room_continues', validRelayedIn(din, 1), 'relayed exact in seq 1', JSON.stringify(din).slice(0, 120));
      const drainUp = await rawUpgrade(base, `/ws/room?room=${'B'.repeat(22)}`, {
        Origin: origin,
        'Sec-WebSocket-Protocol': guestProtocols.join(', '),
      });
      const drainBody = rawJson(drainUp);
      rec.add(
        'modeWatch.drain_new_503',
        drainUp.status === 503 && drainUp.headers['retry-after'] === '60' && drainBody?.error === 'quick_unavailable' && drainBody?.mode === 'drain',
        '503 quick_unavailable drain + Retry-After 60',
        `status ${drainUp.status} retry ${drainUp.headers['retry-after'] ?? '<none>'} body ${drainUp.body.slice(0, 80)}`,
      );
      relay.sent = 1;
      relay.recv = 1;
      relay.bytes = Buffer.byteLength(JSON.stringify(inMsg(1)));
      relay.durationSec = 0;
      await host.close(1000, 'done');
      await guest.close(1000, 'done');
      recordClose(relay, 'host', host.closeInfo);
      recordClose(relay, 'guest', guest.closeInfo);
      relay.drained = true;
      return { stoppedByMode: false, drained: true };
    }
  }

  const startedAt = Date.now();
  let tick = 0;
  let seq = 0;
  let sentSnaps = 0;
  let sentInputs = 0;
  const hz = 15;
  while (Date.now() - startedAt < args.duration * 1000) {
    tick++;
    seq++;
    let hostSent = false;
    let guestSent = false;
    try {
      host.send(makeSnap(tick, seq));
      hostSent = true;
    } catch {
      // closed below
    }
    try {
      guest.send(inMsg(seq));
      guestSent = true;
    } catch {
      // closed below
    }
    if (hostSent) sentSnaps++;
    if (guestSent) sentInputs++;
    if (!hostSent && !guestSent) break;
    await sleep(1000 / hz);
  }
  const drainDeadline = Date.now() + 2000;
  while (Date.now() < drainDeadline) {
    const gs = guest.msgs.filter((m) => m.t === 'snap').length;
    const hi = host.msgs.filter((m) => m.t === 'in').length;
    if (gs >= sentSnaps && hi >= sentInputs) break;
    await sleep(50);
  }
  const guestSnaps = guest.msgs.filter((m) => m.t === 'snap');
  const hostInputs = host.msgs.filter((m) => m.t === 'in');
  rec.add('room.relay_snaps', sentSnaps > 0 && guestSnaps.length === sentSnaps, `${sentSnaps} snaps`, `${guestSnaps.length}`);
  rec.add('room.relay_inputs', sentInputs > 0 && hostInputs.length === sentInputs, `${sentInputs} inputs`, `${hostInputs.length}`);
  rec.add(
    'room.relay_snap_payloads',
    guestSnaps.length === sentSnaps && sentSnaps > 0 && guestSnaps.every((m, i) => validRelayedSnap(m, i + 1)),
    'exact snap ticks/timeLeft/ships/shells/outcome',
    `${guestSnaps.length} frames`,
  );
  rec.add(
    'room.relay_in_payloads',
    hostInputs.length === sentInputs && sentInputs > 0 && hostInputs.every((m, i) => validRelayedIn(m, i + 1)),
    'exact in seq/throttle/rudder',
    `${hostInputs.length} frames`,
  );
  relay.sent = sentSnaps + sentInputs;
  relay.recv = guestSnaps.length + hostInputs.length;
  relay.bytes = host.sentBytes + guest.sentBytes;
  relay.durationSec = args.duration;

  let finGuest: WsClient = guest;
  if (Date.now() - pair.matchedAt > 50000) {
    rec.skip('room.guard.reconnect', 'token TTL may expire after long duration');
  } else {
    const reconnectGuest = async (label: string): Promise<WsClient | null> => {
      const c = new WsClient(roomUrl, origin, guestProtocols);
      clients.push(c);
      try {
        await c.open();
      } catch {
        rec.add(`room.guard.${label}`, false, 'reconnect guest', closeOf(c));
        return null;
      }
      if (!rec.add(`room.guard.${label}.proto`, c.protocol === BASE_PROTOCOL, BASE_PROTOCOL, c.protocol || '<none>')) return null;
      try {
        const peer = await c.waitFor((m) => m.t === 'peer' && m.joined === true, 3000);
        if (peer.joined !== true) {
          rec.add(`room.guard.${label}`, false, 'peer joined:true', String(peer.joined));
          return null;
        }
      } catch {
        rec.add(`room.guard.${label}`, false, 'peer notice', closeOf(c));
        return null;
      }
      return c;
    };

    await guest.close(1000, 'done');
    let g = await reconnectGuest('oversize');
    if (g) {
      g.sendString('x'.repeat(8500));
      const ci = await g.waitClose(3000);
      rec.add('room.guard.oversize', ci?.code === 1009 && ci.reason === 'too_big', '1009 too_big', fmtClose(ci));
    }
    g = await reconnectGuest('in_oversize');
    if (g) {
      g.sendString(' '.repeat(600) + JSON.stringify(inMsg(1)));
      const ci = await g.waitClose(3000);
      rec.add('room.guard.in_oversize', ci?.code === 1009 && ci.reason === 'too_big', '1009 too_big', fmtClose(ci));
    }
    g = await reconnectGuest('wrong_direction');
    if (g) {
      g.send(makeSnap(1, 0));
      const ci = await g.waitClose(3000);
      rec.add('room.guard.wrong_direction', ci?.code === 4003 && ci.reason === 'type', '4003 type', fmtClose(ci));
    }
    g = await reconnectGuest('bad_json');
    if (g) {
      g.sendString('{');
      const ci = await g.waitClose(3000);
      rec.add('room.guard.bad_json', ci?.code === 4003 && ci.reason === 'bad_json', '4003 bad_json', fmtClose(ci));
    }
    g = await reconnectGuest('binary');
    if (g) {
      const buf = new ArrayBuffer(2);
      const view = new Uint8Array(buf);
      view[0] = 123;
      view[1] = 125;
      g.sendBinary(buf);
      const ci = await g.waitClose(3000);
      rec.add('room.guard.binary', ci?.code === 4003 && ci.reason === 'protocol', '4003 protocol', fmtClose(ci));
    }
    g = await reconnectGuest('rate');
    if (g) {
      for (let i = 1; i <= 11; i++) {
        try {
          g.send({ v: 1, t: 'ctrl', c: 'ping', id: i, ts: 1 });
        } catch {
          break;
        }
      }
      const ci = await g.waitClose(4000);
      rec.add('room.guard.rate', ci?.code === 4004 && ci.reason === 'rate', '4004 rate', fmtClose(ci));
    }
    g = await reconnectGuest('final');
    finGuest = g ?? guest;
  }

  // Finish/post-finish run after reconnects: O5 rejects new joins once the room is finished.
  idx = finGuest.msgs.length;
  host.send({ v: 1, t: 'ctrl', c: 'finish', winner: 'host', reason: 'sunk', tick: tick + 1 });
  const fin = await finGuest.waitForFrom((m) => m.t === 'ctrl' && m.c === 'finish', idx, 3000);
  rec.add(
    'room.finish_forwarded',
    sameKeys(fin, ['v', 't', 'c', 'winner', 'reason', 'tick']) &&
      fin.v === 1 &&
      fin.t === 'ctrl' &&
      fin.c === 'finish' &&
      fin.winner === 'host' &&
      fin.reason === 'sunk' &&
      fin.tick === tick + 1,
    'host/sunk exact',
    JSON.stringify(fin).slice(0, 120),
  );

  // Ordering barrier: a later bye on the same sockets must arrive before we assert drops.
  const guestIdx = finGuest.msgs.length;
  const hostIdx = host.msgs.length;
  try {
    host.send({ v: 1, t: 'ctrl', c: 'finish', winner: 'guest', reason: 'timeout', tick: tick + 2 });
  } catch {
    // ignore
  }
  try {
    finGuest.send(inMsg(seq + 1));
  } catch {
    // ignore
  }
  await finGuest.close(1000, 'done');
  const left = await host.waitForFrom((m) => m.t === 'peer' && m.joined === false, hostIdx, 3000);
  const secondFin = finGuest.msgs.slice(guestIdx).some((m) => m.t === 'ctrl' && m.c === 'finish');
  const lateIn = host.msgs.slice(hostIdx).some((m) => m.t === 'in');
  rec.add('room.finish_first_wins', !secondFin && host.closeInfo === null, 'second finish dropped, host open', secondFin ? 'forwarded' : `${closeOf(host)} / ${closeOf(finGuest)}`);
  rec.add('room.post_finish_in_dropped', !lateIn && host.closeInfo === null, 'in dropped without close, host open', lateIn ? 'forwarded' : `${closeOf(host)} / ${closeOf(finGuest)}`);
  rec.add(
    'room.peer_left_notice',
    sameKeys(left, ['v', 't', 'joined']) && left.v === 1 && left.t === 'peer' && left.joined === false,
    'host got new peer joined:false exact',
    JSON.stringify(left).slice(0, 120),
  );
  const rejoinFinished = await rawUpgrade(base, `/ws/room?room=${encodeURIComponent(pair.roomId)}`, {
    Origin: origin,
    'Sec-WebSocket-Protocol': guestProtocols.join(', '),
  });
  const rejoinBody = rawJson(rejoinFinished);
  rec.add(
    'room.finish_rejoin_rejected',
    rejoinFinished.status === 503 && rejoinFinished.headers['retry-after'] === '60' && rejoinBody?.error === 'unavailable',
    '503 unavailable + Retry-After 60 for join after finish',
    `status ${rejoinFinished.status} retry ${rejoinFinished.headers['retry-after'] ?? '<none>'} body ${rejoinFinished.body.slice(0, 80)}`,
  );

  await host.close(1000, 'done');
  recordClose(relay, 'host', host.closeInfo);
  recordClose(relay, 'guest', guest.closeInfo);
  rec.add('room.host_closed', host.closeInfo !== null, 'closed', closeOf(host));
  return { stoppedByMode: false, drained: false };
}

async function main(): Promise<void> {
  let args: Args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`net-live: ${String((err as { message?: unknown }).message ?? err)}`);
    process.exit(2);
  }
  const rec = new Recorder();
  const tokens: string[] = [];
  const clients: WsClient[] = [];
  const relay: RelayStats = { hz: 15, sent: 0, recv: 0, bytes: 0, closes: [] };
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  const evOrigin = safeOrigin(args.origin);
  const evidence: Record<string, unknown> = {
    v: 1,
    ticket: 'O2',
    startedAt,
    base: safeBase(args.base),
    origin: evOrigin,
    mode: { initial: '', final: '' },
    geo: {},
    lobby: { idleSec: args.idle, relaxPolled: false },
    relay,
    guards: {},
    budget: {},
    checks: rec.checks,
  };

  let exit = 0;
  try {
    const geo = await geoRequest(args.base, args.origin);
    const baseCountry = typeof geo.json?.country === 'string' ? geo.json.country : '';
    const baseMode = typeof geo.json?.mode === 'string' ? geo.json.mode : '';
    evidence.mode = { initial: baseMode, final: baseMode };
    evidence.geo = {
      status: geo.status,
      country: baseCountry,
      mode: baseMode,
      cacheControl: geo.headers.get('cache-control'),
      cors: geo.headers.get('access-control-allow-origin'),
      corsProbe: geo.headers.get('access-control-allow-origin') === args.origin,
    };
    rec.add('geo.status', geo.status === 200, '200', String(geo.status));
    rec.add('geo.shape', geo.json?.v === 1 && REGION_RE.test(baseCountry) && ['on', 'drain', 'stop'].includes(baseMode) && typeof geo.json?.quick === 'boolean', '{v:1,country,mode,quick}', JSON.stringify(geo.json));
    rec.add('geo.quick', geo.json?.quick === (baseMode === 'on'), `quick=${baseMode === 'on'}`, String(geo.json?.quick));
    rec.add('geo.no_store', (geo.headers.get('cache-control') ?? '').includes('no-store'), 'no-store', geo.headers.get('cache-control') ?? '');
    rec.add('geo.cors', geo.headers.get('access-control-allow-origin') === args.origin, `ACAO ${evOrigin}`, geo.headers.get('access-control-allow-origin') ?? '<none>');
    rec.add('geo.vary', (geo.headers.get('vary') ?? '').toLowerCase().includes('origin'), 'Vary: Origin', geo.headers.get('vary') ?? '');

    const evil = await geoRequest(args.base, 'https://evil.example');
    rec.add('geo.evil_no_cors', !evil.headers.get('access-control-allow-origin'), 'no ACAO', evil.headers.get('access-control-allow-origin') ?? '<none>');

    const opt = await geoRequest(args.base, args.origin, { method: 'OPTIONS' });
    rec.add('geo.options', opt.status === 204 && opt.headers.get('access-control-allow-origin') === args.origin && (opt.headers.get('cache-control') ?? '').includes('no-store'), '204 + ACAO + no-store', `status ${opt.status} cc ${opt.headers.get('cache-control') ?? '<none>'}`);
    const evilOpt = await geoRequest(args.base, 'https://evil.example', { method: 'OPTIONS' });
    rec.add('geo.options_evil_no_cors', evilOpt.status === 204 && !evilOpt.headers.get('access-control-allow-origin'), '204 + no ACAO', `status ${evilOpt.status} ACAO ${evilOpt.headers.get('access-control-allow-origin') ?? '<none>'}`);

    const post = await geoRequest(args.base, args.origin, { method: 'POST' });
    rec.add(
      'geo.method_405',
      post.status === 405 && post.json?.error === 'method_not_allowed' && (post.headers.get('allow') ?? '').includes('GET'),
      '405 method_not_allowed + Allow GET',
      `status ${post.status} body ${JSON.stringify(post.json)} allow ${post.headers.get('allow') ?? '<none>'}`,
    );

    const forgedCountry = baseCountry === 'US' ? 'DE' : 'US';
    const forged = await geoRequest(args.base, args.origin, { headers: { 'x-gal-country': forgedCountry, 'CF-IPCountry': forgedCountry } });
    rec.add('geo.forged_country_ignored', forged.status === 200 && forged.json?.country === baseCountry, `country stays ${baseCountry} against ${forgedCountry}`, String(forged.json?.country));

    const noOrigin = await rawUpgrade(args.base, '/ws/lobby', {});
    rec.add('origin.missing_403', noOrigin.status === 403, '403', `status ${noOrigin.status}`);
    const evilOrigin = await rawUpgrade(args.base, '/ws/lobby', { Origin: 'https://evil.example' });
    rec.add('origin.evil_403', evilOrigin.status === 403, '403', `status ${evilOrigin.status}`);
    const nullOrigin = await rawUpgrade(args.base, '/ws/lobby', { Origin: 'null' });
    rec.add('origin.null_403', nullOrigin.status === 403 && rawJson(nullOrigin)?.error === 'origin_forbidden', '403 origin_forbidden', `status ${nullOrigin.status} body ${nullOrigin.body.slice(0, 80)}`);
    const tokenLobby = await rawUpgrade(args.base, '/ws/lobby?token=SECRET', { Origin: args.origin });
    rec.add('guard.query_token_lobby_rejected', tokenLobby.status === 400 && rawJson(tokenLobby)?.error === 'token_in_query', '400 token_in_query', `status ${tokenLobby.status} body ${tokenLobby.body.slice(0, 80)}`);
    const postWsRes = await fetch(`${args.base}/ws/lobby`, { method: 'POST', headers: { Origin: args.origin }, signal: AbortSignal.timeout(5000) });
    const postWsAllow = postWsRes.headers.get('allow') ?? '';
    const postWsText = await postWsRes.text();
    rec.add('guard.ws_post_405', postWsRes.status === 405 && postWsAllow.includes('GET, OPTIONS') && postWsText.includes('method_not_allowed'), '405 Allow GET, OPTIONS', `status ${postWsRes.status} allow ${postWsAllow} body ${postWsText.slice(0, 80)}`);
    const optsWs = await rawUpgrade(args.base, '/ws/lobby', { Origin: args.origin }, 5000);
    rec.add('guard.ws_get_upgrade_ok_or_503', optsWs.status === 101 || optsWs.status === 503, '101/503 for valid GET upgrade', `status ${optsWs.status}`);
    const noUpgradeRes = await fetch(`${args.base}/ws/lobby`, { headers: { Origin: args.origin }, signal: AbortSignal.timeout(5000) });
    const noUpgradeText = await noUpgradeRes.text();
    rec.add('guard.ws_upgrade_426', noUpgradeRes.status === 426 && noUpgradeText.includes('upgrade_required'), '426 upgrade_required', `status ${noUpgradeRes.status} body ${noUpgradeText.slice(0, 80)}`);
    if (args.expectMode && baseMode !== args.expectMode) {
      rec.add('mode.expected', false, args.expectMode, baseMode);
    } else if (baseMode !== 'on') {
      const upLobby = await rawUpgrade(args.base, '/ws/lobby', { Origin: args.origin });
      const upLobbyBody = rawJson(upLobby);
      rec.add(
        'mode.ws_503',
        upLobby.status === 503 &&
          upLobby.headers['retry-after'] === '60' &&
          upLobbyBody?.error === 'quick_unavailable' &&
          upLobbyBody?.mode === baseMode,
        `503 quick_unavailable ${baseMode} + Retry-After 60`,
        `status ${upLobby.status} retry ${upLobby.headers['retry-after'] ?? '<none>'} body ${upLobby.body.slice(0, 80)}`,
      );
      const upRoom = await rawUpgrade(args.base, `/ws/room?room=${'A'.repeat(22)}`, { Origin: args.origin });
      const upRoomBody = rawJson(upRoom);
      rec.add(
        'mode.room_503',
        upRoom.status === 503 &&
          upRoom.headers['retry-after'] === '60' &&
          upRoomBody?.error === 'quick_unavailable' &&
          upRoomBody?.mode === baseMode,
        `503 quick_unavailable ${baseMode} + Retry-After 60`,
        `status ${upRoom.status} retry ${upRoom.headers['retry-after'] ?? '<none>'} body ${upRoom.body.slice(0, 80)}`,
      );
    } else {
      const wsLobbyUrl = `${args.base.replace(/^http/, 'ws')}/ws/lobby`;
      const probe = new WsClient(wsLobbyUrl, args.origin);
      clients.push(probe);
      await probe.open();
      await sleep(150);
      rec.add('origin.allowed_ws_open', probe.openNow, 'open', probe.openNow ? 'open' : probe.closeInfo ? fmtClose(probe.closeInfo) : 'closed');
      await probe.close(1000, 'done');

      const pair = await runLobbyPair(args.base, args.origin, args, rec, clients, tokens, baseCountry);
      evidence.lobby = { ...(evidence.lobby as Record<string, unknown>), roles: [pair.hostMatched.role, pair.guestMatched.role], roomReached: true, relaxPolled: pair.polled };
      await runLobbyGuards(args.base, args.origin, rec, pair.hostToken, pair.roomId, clients);
      await runRoomFlow(args.base, args.origin, pair, args, rec, clients, relay);
      const finalGeo = await geoRequest(args.base, args.origin);
      const finalMode = typeof finalGeo.json?.mode === 'string' ? finalGeo.json.mode : '';
      evidence.mode = { initial: baseMode, final: finalMode };
    }
  } catch (err) {
    const message = String((err as { message?: unknown }).message ?? err);
    rec.add('run', false, 'complete', message);
  } finally {
    for (const c of clients) {
      try {
        await c.close(1000, 'done');
      } catch {
        // ignore
      }
    }
  }

  const failed = rec.count('fail');
  const passed = rec.count('pass');
  const skipped = rec.count('skip');
  exit = failed > 0 ? 1 : 0;
  const guardChecks = rec.checks.filter(
    (c) =>
      c.id.startsWith('guard.') ||
      c.id.startsWith('room.guard.') ||
      c.id.startsWith('origin.') ||
      c.id.startsWith('mode.') ||
      c.id.startsWith('modeWatch.'),
  );
  evidence.guards = {
    passed: guardChecks.filter((c) => c.status === 'pass').length,
    failed: guardChecks.filter((c) => c.status === 'fail').length,
    skipped: guardChecks.filter((c) => c.status === 'skip').length,
  };
  evidence.budget = {
    durationSec: args.duration,
    idleSec: args.idle,
    queueTimeoutSec: args.queueTimeout,
    wsClients: clients.length,
    relayFramesSent: relay.sent,
    relayFramesRecv: relay.recv,
  };
  evidence.durationMs = Date.now() - t0;
  evidence.ok = failed === 0;
  evidence.exit = exit;
  evidence.summary = { passed, failed, skipped };
  evidence.checks = rec.checks;
  const redacted = scrubEvidence(evidence, tokens);
  const text = JSON.stringify(redacted, null, 2);
  if (args.out) {
    try {
      writeFileSync(args.out, text + '\n');
    } catch (err) {
      console.error(`net-live: cannot write ${args.out}: ${String((err as { message?: unknown }).message ?? err)}`);
      exit = 1;
    }
  }
  console.log(`net-live: ${passed} passed, ${failed} failed, ${skipped} skipped (${args.out ? scrubTokens(args.out, tokens) : 'no --out'})`);
  if (failed > 0) {
    const failedList = rec.checks.filter((c) => c.status === 'fail').map((c) => `${c.id}: expected ${c.expected ?? ''}, got ${c.observed ?? ''}`);
    console.log('failures:\n' + scrubTokens(failedList.join('\n'), tokens));
  }
  process.exitCode = exit;
}

void main();
