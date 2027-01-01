import { DEFAULT_CONFIG, validateConfig } from '../../../src/net/config.ts';
import { BASE_PROTOCOL, parseTokenProtocols, verifyToken } from '../../../src/net/tokens.ts';
import {
  STATS_CACHE_MS,
  STATS_FRESH_MIN_MS,
  buildStatsSnapshot,
  dayKey,
  parseDailyCap,
  type StatsSnapshot,
} from '../../../src/net/statsCore.ts';
import {
  countryOf,
  corsHeaders,
  isWebSocketUpgrade,
  jsonResponse,
  modeOf,
  originAllowed,
  ROOM_ID_RE,
  sanitizeHeaders,
  type Env,
} from './http.ts';
import { statsCounters } from './stats.ts';

export type { Env } from './http.ts';
export { Lobby } from './lobby.ts';
export { Relay } from './relay.ts';
export { Stats } from './stats.ts';

const CONFIG_CHECK = validateConfig(DEFAULT_CONFIG);
if (!CONFIG_CHECK.ok) throw new Error('invalid_net_config:' + CONFIG_CHECK.reason);

const RETRY = { 'Retry-After': '60' };

interface StatsCacheEntry {
  at: number;
  day: string;
  cap: number;
  snapshot: StatsSnapshot;
}

// Per-isolate cache: at most one DO read pair per 10 s (coalesced while in flight); errors are never cached.
let statsCache: StatsCacheEntry | null = null;
let statsInflight: { key: string; promise: Promise<StatsSnapshot | null> } | null = null;
let statsLastFreshAt = -Infinity;
let statsLoadSeq = 0;
let statsCacheSeq = 0;

function wsOptionsResponse(): Response {
  return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
}

async function filterUpgradeResponse(resp: Response, protocol?: string): Promise<Response> {
  const ws = (resp as Response & { webSocket?: WebSocket }).webSocket;
  if (resp.status === 409) {
    // Only allowlisted Relay conflicts keep 409; any other 409 is a generic upstream failure.
    let code: 'role_taken' | 'room_full' | null = null;
    try {
      const body = (await resp.json()) as { error?: unknown };
      if (body.error === 'role_taken' || body.error === 'room_full') code = body.error;
    } catch {
      // keep generic
    }
    if (code) return jsonResponse({ error: code }, 409);
    return jsonResponse({ error: 'unavailable' }, 502, RETRY);
  }
  if (resp.status !== 101 || !ws) {
    if (resp.status === 503) {
      let code = '';
      try {
        const body = (await resp.json()) as { error?: unknown };
        if (body.error === 'daily_limit') code = 'daily_limit';
      } catch {
        // generic unavailable
      }
      if (code === 'daily_limit') {
        const retry = resp.headers.get('Retry-After') ?? '60';
        return jsonResponse({ error: 'daily_limit' }, 503, { 'Retry-After': retry });
      }
    }
    return jsonResponse({ error: 'unavailable' }, resp.status === 503 ? 503 : 502, RETRY);
  }
  const headers = new Headers();
  for (const key of ['upgrade', 'connection', 'sec-websocket-accept']) {
    const v = resp.headers.get(key);
    if (v) headers.set(key, v);
  }
  if (protocol) headers.set('sec-websocket-protocol', protocol);
  return new Response(null, { status: 101, webSocket: ws, headers });
}

async function handleGeo(request: Request, env: Env): Promise<Response> {
  const cors = corsHeaders(request, env);
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...cors, 'Cache-Control': 'no-store' } });
  if (request.method !== 'GET') {
    return jsonResponse({ error: 'method_not_allowed' }, 405, { Allow: 'GET, OPTIONS', ...cors });
  }
  const mode = modeOf(env);
  return jsonResponse({ v: 1, country: countryOf(request), mode, quick: mode === 'on' }, 200, cors);
}

async function lobbyQueueCount(env: Env): Promise<number | null> {
  if (!env.LOBBY) return null;
  try {
    const res = await env.LOBBY.get(env.LOBBY.idFromName('lobby')).fetch(
      new Request('https://lobby.internal/internal/queue-count', { method: 'GET' }),
      { signal: AbortSignal.timeout(5000) },
    );
    if (!res.ok) return null;
    const body = (await res.json()) as { waiting?: unknown };
    return typeof body.waiting === 'number' && Number.isSafeInteger(body.waiting) && body.waiting >= 0 ? body.waiting : null;
  } catch {
    return null;
  }
}

async function loadStatsSnapshot(env: Env, day: string, cap: number, now: number): Promise<StatsSnapshot | null> {
  const [counters, waiting] = await Promise.all([statsCounters(env, day, cap, now), lobbyQueueCount(env)]);
  if (!counters || waiting === null) return null;
  return buildStatsSnapshot({
    day,
    dailyCap: cap,
    matchesToday: counters.matchesToday,
    activeRooms: counters.activeRooms,
    waitingPlayers: waiting,
    fastestWinMs: counters.fastestWinMs,
  });
}

async function handleStats(request: Request, env: Env): Promise<Response> {
  const cors = corsHeaders(request, env);
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...cors, 'Cache-Control': 'no-store' } });
  if (request.method !== 'GET') {
    return jsonResponse({ error: 'method_not_allowed' }, 405, { Allow: 'GET, OPTIONS', ...cors });
  }
  const mode = modeOf(env);
  if (mode !== 'on') return jsonResponse({ error: 'quick_unavailable', mode }, 503, { ...cors, ...RETRY });
  if (!env.STATS || !env.LOBBY) return jsonResponse({ error: 'server_misconfigured' }, 503, { ...cors, ...RETRY });
  const now = Date.now();
  const cap = parseDailyCap(env.DAILY_MATCH_CAP);
  const day = dayKey(now);
  const fresh = new URL(request.url).searchParams.get('fresh') === '1';
  // A fresh refresh bypasses the 10 s cache at most once per 5 s per isolate so the public
  // endpoint cannot be looped to burn DO requests. A throttled fresh request never receives a
  // cached snapshot: it fails closed so the client retries until the throttle window passes. A
  // fresh read never joins an older in-flight load (which may predate a reserve/finish).
  const sinceFresh = now - statsLastFreshAt;
  const freshAllowed = fresh && sinceFresh >= STATS_FRESH_MIN_MS;
  const cacheValid =
    statsCache !== null &&
    statsCache.day === day &&
    statsCache.cap === cap &&
    now - statsCache.at >= 0 &&
    now - statsCache.at < STATS_CACHE_MS;
  if (fresh && !freshAllowed) {
    const retryAfter = Math.max(1, Math.ceil((STATS_FRESH_MIN_MS - Math.max(0, sinceFresh)) / 1000));
    return jsonResponse({ error: 'fresh_throttled' }, 503, { ...cors, 'Retry-After': String(retryAfter) });
  }
  if (!freshAllowed && cacheValid) return jsonResponse(statsCache!.snapshot, 200, cors);
  if (freshAllowed) statsLastFreshAt = now;
  const key = `${day}:${cap}`;
  if (!fresh && statsInflight && statsInflight.key === key) {
    const shared = await statsInflight.promise;
    if (!shared) return jsonResponse({ error: 'unavailable' }, 503, { ...cors, ...RETRY });
    return jsonResponse(shared, 200, cors);
  }
  const seq = ++statsLoadSeq;
  const promise = loadStatsSnapshot(env, day, cap, now);
  statsInflight = { key, promise };
  try {
    const snapshot = await promise;
    if (!snapshot) {
      statsCache = null;
      return jsonResponse({ error: 'unavailable' }, 503, { ...cors, ...RETRY });
    }
    if (seq >= statsCacheSeq) {
      statsCacheSeq = seq;
      statsCache = { at: Date.now(), day, cap, snapshot };
    }
    return jsonResponse(snapshot, 200, cors);
  } finally {
    if (statsInflight?.promise === promise) statsInflight = null;
  }
}

async function handleLobby(request: Request, env: Env): Promise<Response> {
  if (request.method === 'OPTIONS') return wsOptionsResponse();
  if (request.method !== 'GET') return jsonResponse({ error: 'method_not_allowed' }, 405, { Allow: 'GET, OPTIONS' });
  if (!isWebSocketUpgrade(request)) return jsonResponse({ error: 'upgrade_required' }, 426);
  if (!originAllowed(request.headers.get('Origin'), env)) return jsonResponse({ error: 'origin_forbidden' }, 403);
  const mode = modeOf(env);
  if (mode !== 'on') return jsonResponse({ error: 'quick_unavailable', mode }, 503, RETRY);
  if (!env.TICKET_SECRET || !env.LOBBY || !env.STATS) return jsonResponse({ error: 'server_misconfigured' }, 503, RETRY);
  const headers = sanitizeHeaders(request);
  headers.delete('sec-websocket-protocol');
  headers.set('x-gal-country', countryOf(request));
  const url = new URL(request.url);
  const forwarded = new Request(url.origin + '/ws/lobby', { method: 'GET', headers });
  try {
    return await filterUpgradeResponse(await env.LOBBY.get(env.LOBBY.idFromName('lobby')).fetch(forwarded));
  } catch {
    return jsonResponse({ error: 'unavailable' }, 503, RETRY);
  }
}

async function handleRoom(request: Request, env: Env): Promise<Response> {
  if (request.method === 'OPTIONS') return wsOptionsResponse();
  if (request.method !== 'GET') return jsonResponse({ error: 'method_not_allowed' }, 405, { Allow: 'GET, OPTIONS' });
  if (!isWebSocketUpgrade(request)) return jsonResponse({ error: 'upgrade_required' }, 426);
  if (!originAllowed(request.headers.get('Origin'), env)) return jsonResponse({ error: 'origin_forbidden' }, 403);
  const mode = modeOf(env);
  if (mode !== 'on') return jsonResponse({ error: 'quick_unavailable', mode }, 503, RETRY);
  const secret = env.TICKET_SECRET;
  if (!secret || !env.RELAY) return jsonResponse({ error: 'server_misconfigured' }, 503, RETRY);
  const url = new URL(request.url);
  const room = url.searchParams.get('room') ?? '';
  if (!ROOM_ID_RE.test(room)) return jsonResponse({ error: 'bad_request' }, 400);
  const parsed = parseTokenProtocols(request.headers.get('sec-websocket-protocol'));
  if (!parsed.ok) return jsonResponse({ error: 'bad_subprotocol' }, 400);
  let verified;
  try {
    verified = await verifyToken(secret, parsed.token, {
      nowMs: Date.now(),
      roomId: room,
      ttlS: DEFAULT_CONFIG.tokenTtlS,
    });
  } catch {
    return jsonResponse({ error: 'unavailable' }, 503, RETRY);
  }
  if (!verified.ok) {
    return jsonResponse({ error: verified.reason === 'expired' ? 'expired_token' : 'invalid_token' }, 401);
  }
  const role = verified.payload.s === 'h' ? 'host' : 'guest';
  const headers = sanitizeHeaders(request);
  headers.set('x-gal-room', room);
  headers.set('x-gal-role', role);
  headers.set('sec-websocket-protocol', BASE_PROTOCOL);
  url.searchParams.delete('token');
  const forwarded = new Request(url.origin + url.pathname + (url.search || ''), { method: 'GET', headers });
  try {
    return await filterUpgradeResponse(await env.RELAY.get(env.RELAY.idFromName(room)).fetch(forwarded), BASE_PROTOCOL);
  } catch {
    return jsonResponse({ error: 'unavailable' }, 503, RETRY);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.searchParams.has('token')) return jsonResponse({ error: 'token_in_query' }, 400);
    const { pathname } = url;
    if (pathname === '/api/geo') return handleGeo(request, env);
    if (pathname === '/api/stats') return handleStats(request, env);
    if (pathname === '/ws/lobby') return handleLobby(request, env);
    if (pathname === '/ws/room') return handleRoom(request, env);
    return jsonResponse({ error: 'not_found' }, 404);
  },
};
