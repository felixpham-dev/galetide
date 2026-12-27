import { DEFAULT_CONFIG, validateConfig } from '../../../src/net/config.ts';
import { BASE_PROTOCOL, parseTokenProtocols, verifyToken } from '../../../src/net/tokens.ts';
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

export type { Env } from './http.ts';
export { Lobby } from './lobby.ts';
export { Relay } from './relay.ts';

const CONFIG_CHECK = validateConfig(DEFAULT_CONFIG);
if (!CONFIG_CHECK.ok) throw new Error('invalid_net_config:' + CONFIG_CHECK.reason);

const RETRY = { 'Retry-After': '60' };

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

async function handleLobby(request: Request, env: Env): Promise<Response> {
  if (request.method === 'OPTIONS') return wsOptionsResponse();
  if (request.method !== 'GET') return jsonResponse({ error: 'method_not_allowed' }, 405, { Allow: 'GET, OPTIONS' });
  if (!isWebSocketUpgrade(request)) return jsonResponse({ error: 'upgrade_required' }, 426);
  if (!originAllowed(request.headers.get('Origin'), env)) return jsonResponse({ error: 'origin_forbidden' }, 403);
  const mode = modeOf(env);
  if (mode !== 'on') return jsonResponse({ error: 'quick_unavailable', mode }, 503, RETRY);
  if (!env.TICKET_SECRET || !env.LOBBY) return jsonResponse({ error: 'server_misconfigured' }, 503, RETRY);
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
    if (pathname === '/ws/lobby') return handleLobby(request, env);
    if (pathname === '/ws/room') return handleRoom(request, env);
    return jsonResponse({ error: 'not_found' }, 404);
  },
};
