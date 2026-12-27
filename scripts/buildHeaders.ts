// Post-build: copies public/_headers to dist/_headers and injects the build-time VITE_NET_BASE
// origins into the scoped /quick CSP connect-src (same-origin only when unset).
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function netOrigins(baseRaw: string | undefined): string[] {
  const raw = typeof baseRaw === 'string' ? baseRaw.trim() : '';
  if (!raw) return [];
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return [];
    const http = u.origin;
    const ws = http.startsWith('https://') ? 'wss://' + http.slice(8) : 'ws://' + http.slice(7);
    return [ws, http];
  } catch {
    return [];
  }
}

export function buildHeadersText(template: string, netBase: string | undefined): string {
  const origins = netOrigins(netBase);
  if (origins.length === 0) return template;
  const extra = ' ' + origins.join(' ');
  return template.replace(/(Content-Security-Policy:[^\n]*?connect-src 'self')([^;\n]*)/g, (_m, head: string, tail: string) => head + extra + tail);
}

const root = fileURLToPath(new URL('..', import.meta.url));
const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const pub = resolve(root, 'public/_headers');
  const dist = resolve(root, 'dist/_headers');
  const template = readFileSync(pub, 'utf8');
  const rawBase = process.env.VITE_NET_BASE;
  const origins = netOrigins(rawBase);
  if (typeof rawBase === 'string' && rawBase.trim() !== '' && origins.length === 0) {
    throw new Error('invalid VITE_NET_BASE: expected http(s) origin');
  }
  const out = buildHeadersText(template, rawBase);
  if (!existsSync(resolve(root, 'dist'))) throw new Error('dist/ missing: run vite builds before buildHeaders');
  writeFileSync(dist, out);
  console.log('buildHeaders: wrote dist/_headers' + (origins.length ? ' (worker origins injected)' : ''));
}
