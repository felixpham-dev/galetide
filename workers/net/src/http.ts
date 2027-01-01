import { normalizeRegion, parseMode, type Mode } from '../../../src/net/config.ts';

export interface Env {
  LOBBY: DurableObjectNamespace;
  RELAY: DurableObjectNamespace;
  STATS?: DurableObjectNamespace;
  TICKET_SECRET?: string;
  QUICK_MATCH_MODE?: string;
  DAILY_MATCH_CAP?: string;
  ALLOWED_ORIGINS?: string;
}

export const ROOM_ID_RE = /^[A-Za-z0-9_-]{16,64}$/;
const PROD_ORIGIN = 'https://galetide.pages.dev';
const PREVIEW_ORIGIN = /^https:\/\/[a-z0-9-]+\.galetide\.pages\.dev$/;

export function modeOf(env: Env): Mode {
  return parseMode(env.QUICK_MATCH_MODE);
}

export function countryOf(request: Request): string {
  return normalizeRegion(request.cf?.country);
}

function isSerializedOrigin(entry: string): boolean {
  if (entry === 'null' || entry.endsWith('/')) return false;
  try {
    const u = new URL(entry);
    return (u.protocol === 'https:' || u.protocol === 'http:') && u.origin === entry && !u.username && !u.password;
  } catch {
    return false;
  }
}

export function allowedOrigins(env: Env): string[] {
  return (env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '' && isSerializedOrigin(s));
}

export function originAllowed(origin: string | null, env: Env): boolean {
  if (!origin || origin === 'null') return false;
  if (origin === PROD_ORIGIN || PREVIEW_ORIGIN.test(origin)) return true;
  return allowedOrigins(env).includes(origin);
}

export function corsHeaders(request: Request, env: Env): Record<string, string> {
  const origin = request.headers.get('Origin');
  if (!origin || origin === 'null' || !originAllowed(origin, env)) return { Vary: 'Origin' };
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    Vary: 'Origin',
  };
}

export function jsonResponse(body: unknown, status: number, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra },
  });
}

export function isWebSocketUpgrade(request: Request): boolean {
  if (request.method !== 'GET') return false;
  if (request.headers.get('Upgrade')?.trim().toLowerCase() !== 'websocket') return false;
  const connection = request.headers.get('Connection') ?? '';
  if (!connection.toLowerCase().split(',').some((v) => v.trim() === 'upgrade')) return false;
  return request.headers.get('Sec-WebSocket-Version')?.trim() === '13';
}

export function safeSend(ws: WebSocket, body: unknown): boolean {
  try {
    ws.send(typeof body === 'string' ? body : JSON.stringify(body));
    return true;
  } catch {
    // Socket already gone.
    return false;
  }
}

// Hibernation getWebSockets() may still list CLOSING/CLOSED sockets; skip them so a stale
// attachment cannot be resurrected or conflict with live state. 0/1 are connect/open (new pair server).
export function socketUsable(ws: WebSocket): boolean {
  return ws.readyState !== 2 && ws.readyState !== 3;
}

export function safeClose(ws: WebSocket, code: number, reason: string): void {
  try {
    // WebSocket reason max is 123 UTF-8 bytes; O1 reasons are fixed short tokens.
    ws.close(code, reason);
  } catch {
    // Already closed or invalid state.
  }
}

export function sanitizeHeaders(request: Request): Headers {
  const headers = new Headers(request.headers);
  for (const key of [...headers.keys()]) {
    const lower = key.toLowerCase();
    if (lower.startsWith('x-gal-') || lower === 'sec-websocket-extensions') headers.delete(key);
  }
  return headers;
}
