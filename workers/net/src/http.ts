import { normalizeRegion, parseMode, type Mode } from '../../../src/net/config.ts';

export interface Env {
  LOBBY: DurableObjectNamespace;
  RELAY: DurableObjectNamespace;
  TICKET_SECRET?: string;
  QUICK_MATCH_MODE?: string;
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

export function originAllowed(origin: string | null, env: Env): boolean {
  if (!origin) return false;
  if (origin === PROD_ORIGIN || PREVIEW_ORIGIN.test(origin)) return true;
  const extra = (env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return extra.includes(origin);
}

export function corsHeaders(request: Request, env: Env): Record<string, string> {
  const origin = request.headers.get('Origin');
  if (!origin || !originAllowed(origin, env)) return {};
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
  return request.headers.get('Upgrade')?.toLowerCase() === 'websocket';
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
    if (key.toLowerCase().startsWith('x-gal-')) headers.delete(key);
  }
  return headers;
}
