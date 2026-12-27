export const FALLBACK_REASONS = ['webgl2', 'load', 'init'] as const;
export type FallbackReason = (typeof FALLBACK_REASONS)[number];
export const DEFAULT_RETRY_PATH = '/duel';
export const FALLBACK_RETRY_MAX_LENGTH = 4500;
export const FALLBACK_HASH_MAX_LENGTH = 4000;

export interface FallbackLocation {
  pathname: string;
  search: string;
  hash: string;
}

const UNSAFE_RETRY_CHARS = /[\u0000-\u001f\u007f\s<>"'`\\]/;

export function parseFallbackReason(raw: string | null | undefined): FallbackReason | null {
  return raw === 'webgl2' || raw === 'load' || raw === 'init' ? raw : null;
}

/** Keeps only same-origin /duel, /run or /quick path+search+hash targets; null if unsafe. */
export function sanitizeRetryTarget(raw: string | null | undefined, origin: string): string | null {
  if (typeof raw !== 'string') return null;
  if (raw.length === 0 || raw.length > FALLBACK_RETRY_MAX_LENGTH) return null;
  if (UNSAFE_RETRY_CHARS.test(raw)) return null;
  if (!raw.startsWith('/') || raw.startsWith('//')) return null;
  const rawPath = raw.split(/[?#]/, 1)[0] ?? '';
  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(rawPath);
  } catch {
    return null;
  }
  if (
    rawPath.split('/').includes('..') ||
    decodedPath.split('/').includes('..') ||
    decodedPath.includes('\\')
  ) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(raw, origin);
  } catch {
    return null;
  }
  if (parsed.origin !== origin) return null;
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password) return null;
  const pathname = parsed.pathname.replace(/\/+$/, '') || '/';
  if (pathname !== '/duel' && pathname !== '/run' && pathname !== '/quick') return null;
  if (parsed.hash.replace(/^#/, '').length > FALLBACK_HASH_MAX_LENGTH) return null;
  const target = pathname + parsed.search + parsed.hash;
  return target.length <= FALLBACK_RETRY_MAX_LENGTH ? target : null;
}

export function buildFallbackUrl(
  loc: FallbackLocation,
  reason: FallbackReason,
  origin: string,
): string {
  const code = parseFallbackReason(reason) ?? 'init';
  const retry = sanitizeRetryTarget(loc.pathname + loc.search + loc.hash, origin);
  const params = new URLSearchParams({ reason: code });
  if (retry) params.set('retry', retry);
  return `/mobile?${params.toString()}`;
}

/** Preflight probe on a throwaway canvas, released immediately. */
export function webgl2Available(): boolean {
  try {
    if (typeof WebGL2RenderingContext === 'undefined') return false;
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2');
    if (!gl) return false;
    const ext = gl.getExtension('WEBGL_lose_context') as { loseContext?: () => void } | null;
    ext?.loseContext?.();
    return true;
  } catch {
    return false;
  }
}

export function redirectToFallback(reason: FallbackReason, loc?: Location): boolean {
  const target = loc ?? (typeof location !== 'undefined' ? location : null);
  if (!target || !target.origin) return false;
  if (target.pathname === '/mobile') return false;
  const url = buildFallbackUrl(
    { pathname: target.pathname, search: target.search, hash: target.hash },
    reason,
    target.origin,
  );
  target.replace(url);
  return true;
}
