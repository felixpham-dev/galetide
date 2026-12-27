import { DEFAULT_CONFIG } from './config.ts';

export interface RoomTokenPayload {
  v: 1;
  r: string;
  s: 'h' | 'g';
  iat: number;
  exp: number;
  n: string;
}

export type TokenFailureReason =
  | 'malformed'
  | 'bad_signature'
  | 'bad_payload'
  | 'expired'
  | 'not_yet_valid'
  | 'wrong_room'
  | 'wrong_role'
  | 'bad_ttl'
  | 'bad_secret';

export type VerifyTokenResult =
  | { ok: true; payload: RoomTokenPayload }
  | { ok: false; reason: TokenFailureReason };

export interface SignTokenInput {
  roomId: string;
  role: 'h' | 'g';
  nowMs: number;
  nonce?: string;
  ttlS?: number;
}

export interface VerifyTokenOptions {
  nowMs: number;
  roomId?: string;
  role?: 'h' | 'g';
  ttlS?: number;
}

export const BASE_PROTOCOL = 'galetide-v1';
export const TOKEN_PROTOCOL_PREFIX = 'galetide.tok.';
const DOMAIN_PREFIX = 'galetide-room-token-v1.';
const B64URL_RE = /^[A-Za-z0-9_-]+$/;
const ROOM_ID_RE = /^[A-Za-z0-9_-]{16,64}$/;
const NONCE_RE = /^[A-Za-z0-9_-]{22}$/;
const MAX_TOKEN_CHARS = 1024;
const MAX_BODY_CHARS = 512;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function encodeBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeBase64Url(text: string): Uint8Array<ArrayBuffer> | null {
  if (typeof text !== 'string' || text.length === 0 || !B64URL_RE.test(text)) return null;
  if (text.length % 4 === 1) return null;
  try {
    const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4);
    const bin = atob(padded);
    const out = new Uint8Array(new ArrayBuffer(bin.length));
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return encodeBase64Url(out) === text ? out : null;
  } catch {
    return null;
  }
}

export function randomId(bytes = 16): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return encodeBase64Url(buf);
}

let cachedSecret = '';
let cachedKey: Promise<CryptoKey> | null = null;

function hmacKey(secret: string): Promise<CryptoKey> {
  if (cachedKey && cachedSecret === secret) return cachedKey;
  const key = crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  );
  cachedSecret = secret;
  cachedKey = key;
  key.catch(() => {
    if (cachedKey === key) {
      cachedKey = null;
      cachedSecret = '';
    }
  });
  return key;
}

async function sign(secret: string, data: string): Promise<Uint8Array<ArrayBuffer>> {
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(secret), encoder.encode(data));
  return new Uint8Array(sig);
}

export async function signToken(secret: string, input: SignTokenInput): Promise<string> {
  if (typeof secret !== 'string' || secret.length === 0) throw new Error('bad_secret');
  if (!ROOM_ID_RE.test(input.roomId)) throw new Error('bad_room');
  if (input.role !== 'h' && input.role !== 'g') throw new Error('bad_role');
  if (!Number.isSafeInteger(input.nowMs) || input.nowMs < 0) throw new Error('bad_time');
  const ttlS = input.ttlS ?? DEFAULT_CONFIG.tokenTtlS;
  if (!Number.isSafeInteger(ttlS) || ttlS < 1) throw new Error('bad_ttl');
  const nonce = input.nonce ?? randomId(16);
  if (!NONCE_RE.test(nonce)) throw new Error('bad_nonce');
  const iat = Math.floor(input.nowMs / 1000);
  const payload: RoomTokenPayload = { v: 1, r: input.roomId, s: input.role, iat, exp: iat + ttlS, n: nonce };
  const body = encodeBase64Url(encoder.encode(JSON.stringify(payload)));
  const sig = await sign(secret, DOMAIN_PREFIX + body);
  return `${body}.${encodeBase64Url(sig)}`;
}

function payloadKeysValid(obj: Record<string, unknown>): boolean {
  const keys = Object.keys(obj);
  if (keys.length !== 6) return false;
  for (const k of ['v', 'r', 's', 'iat', 'exp', 'n']) {
    if (!Object.prototype.hasOwnProperty.call(obj, k)) return false;
  }
  return true;
}

export async function verifyToken(
  secret: string,
  token: string,
  opts: VerifyTokenOptions,
): Promise<VerifyTokenResult> {
  if (typeof secret !== 'string' || secret.length === 0) return { ok: false, reason: 'bad_secret' };
  if (!opts || typeof opts.nowMs !== 'number' || !Number.isFinite(opts.nowMs) || opts.nowMs < 0) {
    return { ok: false, reason: 'malformed' };
  }
  if (typeof token !== 'string' || token.length === 0 || token.length > MAX_TOKEN_CHARS) {
    return { ok: false, reason: 'malformed' };
  }
  const dot = token.indexOf('.');
  if (dot <= 0 || dot > MAX_BODY_CHARS || dot !== token.lastIndexOf('.')) return { ok: false, reason: 'malformed' };
  const body = token.slice(0, dot);
  const sigText = token.slice(dot + 1);
  if (!B64URL_RE.test(body) || !B64URL_RE.test(sigText)) return { ok: false, reason: 'malformed' };
  const raw = decodeBase64Url(body);
  const sig = decodeBase64Url(sigText);
  if (!raw || !sig || sig.length !== 32) return { ok: false, reason: 'malformed' };
  let verified = false;
  try {
    verified = await crypto.subtle.verify('HMAC', await hmacKey(secret), sig, encoder.encode(DOMAIN_PREFIX + body));
  } catch {
    return { ok: false, reason: 'bad_signature' };
  }
  if (!verified) return { ok: false, reason: 'bad_signature' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(decoder.decode(raw));
  } catch {
    return { ok: false, reason: 'bad_payload' };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return { ok: false, reason: 'bad_payload' };
  const obj = parsed as Record<string, unknown>;
  if (!payloadKeysValid(obj)) return { ok: false, reason: 'bad_payload' };
  if (obj.v !== 1) return { ok: false, reason: 'bad_payload' };
  if (typeof obj.r !== 'string' || !ROOM_ID_RE.test(obj.r)) return { ok: false, reason: 'bad_payload' };
  if (obj.s !== 'h' && obj.s !== 'g') return { ok: false, reason: 'bad_payload' };
  if (typeof obj.n !== 'string' || !NONCE_RE.test(obj.n)) return { ok: false, reason: 'bad_payload' };
  if (typeof obj.iat !== 'number' || !Number.isSafeInteger(obj.iat) || obj.iat < 0) return { ok: false, reason: 'bad_payload' };
  if (typeof obj.exp !== 'number' || !Number.isSafeInteger(obj.exp) || obj.exp < 0) return { ok: false, reason: 'bad_payload' };
  const payload: RoomTokenPayload = { v: 1, r: obj.r, s: obj.s, iat: obj.iat, exp: obj.exp, n: obj.n };
  const nowSec = Math.floor(opts.nowMs / 1000);
  if (!Number.isFinite(nowSec) || nowSec < payload.iat) return { ok: false, reason: 'not_yet_valid' };
  if (nowSec >= payload.exp) return { ok: false, reason: 'expired' };
  const ttlS = opts.ttlS ?? DEFAULT_CONFIG.tokenTtlS;
  if (payload.exp - payload.iat !== ttlS) return { ok: false, reason: 'bad_ttl' };
  if (opts.roomId !== undefined && payload.r !== opts.roomId) return { ok: false, reason: 'wrong_room' };
  if (opts.role !== undefined && payload.s !== opts.role) return { ok: false, reason: 'wrong_role' };
  return { ok: true, payload };
}

export function encodeTokenProtocols(token: string): string {
  return `${BASE_PROTOCOL}, ${TOKEN_PROTOCOL_PREFIX}${token}`;
}

export function parseTokenProtocols(header: string | null | undefined): { ok: true; token: string } | { ok: false; reason: string } {
  if (typeof header !== 'string') return { ok: false, reason: 'missing' };
  const parts = header.split(',').map((s) => s.trim());
  if (parts.length !== 2 || parts.some((p) => p.length === 0)) return { ok: false, reason: 'extra' };
  const bases = parts.filter((p) => p === BASE_PROTOCOL);
  const tokens = parts.filter((p) => p.startsWith(TOKEN_PROTOCOL_PREFIX));
  if (bases.length !== 1) return { ok: false, reason: 'base' };
  if (tokens.length !== 1) return { ok: false, reason: 'token_count' };
  const token = tokens[0]!.slice(TOKEN_PROTOCOL_PREFIX.length);
  if (token.length < 8 || token.length > MAX_TOKEN_CHARS || !/^[A-Za-z0-9_.-]+$/.test(token)) {
    return { ok: false, reason: 'token' };
  }
  return { ok: true, token };
}
