import { DEFAULT_CONFIG } from '../../../src/net/config.ts';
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
  if (request.method !== 'GET') return jsonResponse({ error: 'method_not_allowed' }, 405, { Allow: 'GET' });
  if (!originAllowed(request.headers.get('Origin'), env)) return jsonResponse({ error: 'origin_forbidden' }, 403);
  const mode = modeOf(env);
  if (mode !== 'on') return jsonResponse({ error: 'quick_unavailable', mode }, 503, { 'Retry-After': '60' });
  if (!env.TICKET_SECRET || !env.LOBBY) return jsonResponse({ error: 'server_misconfigured' }, 503);
  const headers = sanitizeHeaders(request);
  headers.delete('sec-websocket-protocol');
  headers.set('x-gal-country', countryOf(request));
  const forwarded = new Request(request, { headers });
  try {
    return await env.LOBBY.get(env.LOBBY.idFromName('lobby')).fetch(forwarded);
  } catch {
    return jsonResponse({ error: 'unavailable' }, 503, { 'Retry-After': '60' });
  }
}

async function handleRoom(request: Request, env: Env): Promise<Response> {
  if (!isWebSocketUpgrade(request)) return jsonResponse({ error: 'upgrade_required' }, 426);
  if (request.method !== 'GET') return jsonResponse({ error: 'method_not_allowed' }, 405, { Allow: 'GET' });
  if (!originAllowed(request.headers.get('Origin'), env)) return jsonResponse({ error: 'origin_forbidden' }, 403);
  const mode = modeOf(env);
  if (mode !== 'on') return jsonResponse({ error: 'quick_unavailable', mode }, 503, { 'Retry-After': '60' });
  const secret = env.TICKET_SECRET;
  if (!secret || !env.RELAY) return jsonResponse({ error: 'server_misconfigured' }, 503);
  const url = new URL(request.url);
  const room = url.searchParams.get('room') ?? '';
  if (!ROOM_ID_RE.test(room)) return jsonResponse({ error: 'bad_request' }, 400);
  if (url.searchParams.has('token')) return jsonResponse({ error: 'token_in_query' }, 400);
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
    return jsonResponse({ error: 'unavailable' }, 503, { 'Retry-After': '60' });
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
  const forwarded = new Request(url.toString(), { method: 'GET', headers });
  try {
    return await env.RELAY.get(env.RELAY.idFromName(room)).fetch(forwarded);
  } catch {
    return jsonResponse({ error: 'unavailable' }, 503, { 'Retry-After': '60' });
  }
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
