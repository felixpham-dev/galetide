import assert from 'node:assert/strict';
import {
  DEFAULT_RETRY_PATH,
  FALLBACK_HASH_MAX_LENGTH,
  FALLBACK_RETRY_MAX_LENGTH,
  buildFallbackUrl,
  parseFallbackReason,
  redirectToFallback,
  sanitizeRetryTarget,
} from '../src/deviceGate.ts';

let checks = 0;

function ok(cond: boolean, msg: string): void {
  checks++;
  assert.ok(cond, msg);
}

const ORIGIN = 'https://galetide.pages.dev';
const CHALLENGE_HASH = '#v=2&r=w72.3-100-5-3&g=AbC9_xYz-1234567890&a=1';

// --- fallback reason whitelist ---
for (const reason of ['webgl2', 'load', 'init'] as const) {
  ok(parseFallbackReason(reason) === reason, `valid fallback reason accepted: ${reason}`);
}
for (const raw of ['', 'WEBGL2', 'webgl', 'unknown', '0', ' null', 'init ', '../webgl2', null, undefined]) {
  ok(parseFallbackReason(raw) === null, `invalid fallback reason rejected: ${JSON.stringify(raw)}`);
}
ok(DEFAULT_RETRY_PATH === '/duel', 'default retry target is /duel');

// --- retry target sanitizer: safe same-origin game paths ---
const SAFE_RETRY_TARGETS: [string, string][] = [
  ['/duel', '/duel'],
  ['/run', '/run'],
  ['/quick', '/quick'],
  ['/quick/', '/quick'],
  ['/quick?debug=1#x', '/quick?debug=1#x'],
  ['/duel/', '/duel'],
  ['/run/?low=1', '/run?low=1'],
  ['/duel?seed=20261215', '/duel?seed=20261215'],
  ['/duel?debug=1&seed=20261215&low=1&practice=0&desktop=1', '/duel?debug=1&seed=20261215&low=1&practice=0&desktop=1'],
  ['/run?debug=1&desktop=1', '/run?debug=1&desktop=1'],
  [`/duel?seed=20261215${CHALLENGE_HASH}`, `/duel?seed=20261215${CHALLENGE_HASH}`],
  ['/duel?seed=1#r=w72.3-100-5-3', '/duel?seed=1#r=w72.3-100-5-3'],
  ['/duel?seed=1&x=%E2%9A%93', '/duel?seed=1&x=%E2%9A%93'],
];
for (const [raw, expected] of SAFE_RETRY_TARGETS) {
  ok(sanitizeRetryTarget(raw, ORIGIN) === expected, `safe retry target preserved: ${raw}`);
}
ok(sanitizeRetryTarget('/duel/./?seed=1', ORIGIN) === '/duel?seed=1', 'dot segment normalized before whitelist');
ok(
  sanitizeRetryTarget('/duel?seed=1&next=' + encodeURIComponent('https://evil.example'), ORIGIN)?.startsWith('/duel?seed=1') === true,
  'query params cannot redirect the retry path',
);

// --- retry target sanitizer: rejects open redirects, other paths, controls, oversize ---
const UNSAFE_RETRY_TARGETS: (string | null | undefined)[] = [
  null,
  undefined,
  '',
  '///evil.example/duel',
  '//evil.example/duel',
  '/\\evil.example/duel',
  '\\\\evil.example/duel',
  'https://evil.example/duel',
  'http://galetide.pages.dev/duel',
  `${ORIGIN}/duel`,
  'javascript:alert(1)',
  'data:text/html,<script>alert(1)</script>',
  '/mobile',
  '/mobile?reason=webgl2',
  '/mobile?retry=%2Fduel',
  '/',
  '/other',
  '/duelx',
  '/runx?debug=1',
  '/quickx',
  '/quick/../mobile',
  '/quick/..%2fmobile',
  '/../duel',
  '/duel/../mobile',
  '/duel/..%2fmobile',
  '/duel/%2e%2e/run?seed=1',
  '/duel/%2E%2E/run?seed=1',
  '/duel/..%2frun?seed=1',
  '/duel/%2e%2e%2frun?seed=1',
  '/duel/%5c..%5crun',
  '/duel/%zz?seed=1',
  '/%2f%2fevil.example/duel',
  '/duel?seed=1\nHost: evil',
  '/duel?seed=1\r\nX: y',
  '/duel?seed=1\u0000x',
  '/duel?seed=1\u007fx',
  '/duel?seed=1#<img src=x onerror=alert(1)>',
  'duel?seed=1',
  '?seed=1',
  `/${'a'.repeat(FALLBACK_RETRY_MAX_LENGTH)}`,
];
for (const raw of UNSAFE_RETRY_TARGETS) {
  ok(sanitizeRetryTarget(raw, ORIGIN) === null, `unsafe retry target rejected: ${JSON.stringify(raw)}`);
}

// --- boundary length ---
const base = '/duel?seed=1';
const maxQuery = '?' + 'q'.repeat(FALLBACK_RETRY_MAX_LENGTH - base.length - 1);
ok(sanitizeRetryTarget(base + maxQuery, ORIGIN) === base + maxQuery, 'retry target at max length accepted');
ok(
  sanitizeRetryTarget(base + maxQuery + 'x', ORIGIN) === null,
  'retry target over max length rejected',
);
ok(FALLBACK_RETRY_MAX_LENGTH === 4500, 'retry max length constant is 4500');
const maxHashBody = 'h'.repeat(FALLBACK_HASH_MAX_LENGTH);
ok(
  sanitizeRetryTarget(base + '#' + maxHashBody, ORIGIN) === base + '#' + maxHashBody,
  'retry hash at max 4000 chars accepted',
);
ok(
  sanitizeRetryTarget(base + '#' + maxHashBody + 'x', ORIGIN) === null,
  'retry hash over 4000 chars rejected',
);
ok(FALLBACK_HASH_MAX_LENGTH === 4000, 'retry hash max length constant is 4000');
ok(
  sanitizeRetryTarget('/duel?q=' + 'é'.repeat(1000), ORIGIN) === null,
  'percent-encoding expansion beyond max length rejected',
);

// --- build fallback URL ---
const built = buildFallbackUrl(
  { pathname: '/duel', search: '?seed=20261215&desktop=1', hash: CHALLENGE_HASH },
  'webgl2',
  ORIGIN,
);
{
  const u = new URL(built, ORIGIN);
  ok(u.pathname === '/mobile', 'buildFallbackUrl points at /mobile');
  ok(u.searchParams.get('reason') === 'webgl2', 'buildFallbackUrl sets reason');
  ok(u.searchParams.get('retry') === `/duel?seed=20261215&desktop=1${CHALLENGE_HASH}`, 'buildFallbackUrl round-trips seed + desktop + challenge hash');
  ok(built.startsWith('/mobile?reason=webgl2&retry='), 'buildFallbackUrl encodes retry in query');
  ok(!/[\r\n]/.test(built), 'buildFallbackUrl has no raw control chars');
}
for (const reason of ['load', 'init'] as const) {
  const url = buildFallbackUrl({ pathname: '/run', search: '?low=1', hash: '' }, reason, ORIGIN);
  const u = new URL(url, ORIGIN);
  ok(u.searchParams.get('reason') === reason && u.searchParams.get('retry') === '/run?low=1', `buildFallbackUrl reason ${reason} preserves /run`);
}
ok(
  buildFallbackUrl({ pathname: '/mobile', search: '?reason=webgl2', hash: '' }, 'webgl2', ORIGIN) === '/mobile?reason=webgl2',
  'fallback build from /mobile never adds a retry loop',
);
ok(
  buildFallbackUrl({ pathname: '/other', search: '', hash: '' }, 'init', ORIGIN) === '/mobile?reason=init',
  'fallback build from unknown path omits unsafe retry',
);
ok(
  buildFallbackUrl({ pathname: '/duel', search: `?seed=1&x=${'z'.repeat(FALLBACK_RETRY_MAX_LENGTH)}`, hash: '' }, 'load', ORIGIN) ===
    '/mobile?reason=load',
  'oversized original URL omits retry instead of failing',
);
{
  const u = new URL(buildFallbackUrl({ pathname: '/duel', search: '', hash: '#h' }, 'load', ORIGIN), ORIGIN);
  ok(u.searchParams.get('retry') === '/duel#h', 'fallback build keeps hash-only fragment safely encoded');
}
{
  const url = buildFallbackUrl({ pathname: '/run/', search: '?debug=1', hash: '#x=1' }, 'load', ORIGIN);
  const u = new URL(url, ORIGIN);
  ok(u.searchParams.get('retry') === '/run?debug=1#x=1', 'fallback build normalizes trailing slash and keeps hash');
}
// retry is decoded safely by URLSearchParams and re-parsed by sanitizeRetryTarget.
{
  const url = buildFallbackUrl({ pathname: '/duel', search: '?seed=42', hash: CHALLENGE_HASH }, 'init', ORIGIN);
  const raw = new URL(url, ORIGIN).searchParams.get('retry');
  ok(sanitizeRetryTarget(raw, ORIGIN) === `/duel?seed=42${CHALLENGE_HASH}`, 'built retry survives sanitize round-trip');
}
// Every safe target also survives a fallback URL round-trip.
for (const [raw, expected] of SAFE_RETRY_TARGETS.slice(0, 6)) {
  const url = buildFallbackUrl({ pathname: expected.split('?')[0] ?? '/duel', search: expected.includes('?') ? `?${expected.split('?')[1]}` : '', hash: '' }, 'webgl2', ORIGIN);
  const parsed = new URL(url, ORIGIN);
  ok(sanitizeRetryTarget(parsed.searchParams.get('retry'), ORIGIN) === expected, `safe target round-trip: ${raw}`);
}

// --- redirectToFallback: loop guard, URL build, replace call ---
{
  const calls: string[] = [];
  const loc = {
    origin: ORIGIN,
    pathname: '/duel',
    search: '?seed=42&debug=1',
    hash: CHALLENGE_HASH,
    replace(url: string) {
      calls.push(url);
    },
  };
  ok(redirectToFallback('load', loc as unknown as Location) === true, 'redirectToFallback returns true on game paths');
  const replaced = calls[0];
  ok(
    calls.length === 1 &&
      typeof replaced === 'string' &&
      replaced.startsWith('/mobile?reason=load&retry=') &&
      new URL(replaced, ORIGIN).searchParams.get('retry') === `/duel?seed=42&debug=1${CHALLENGE_HASH}`,
    'redirectToFallback replaces with /mobile reason + sanitized retry',
  );
  let mobileCalled = false;
  const mobileLoc = {
    origin: ORIGIN,
    pathname: '/mobile',
    search: '?reason=webgl2',
    hash: '',
    replace() {
      mobileCalled = true;
    },
  };
  ok(redirectToFallback('init', mobileLoc as unknown as Location) === false, 'redirectToFallback refuses /mobile loop');
  ok(!mobileCalled, 'redirectToFallback loop guard does not call replace');
  const noOrigin = {
    origin: '',
    pathname: '/duel',
    search: '',
    hash: '',
    replace() {
      throw new Error('should not replace without origin');
    },
  };
  ok(redirectToFallback('webgl2', noOrigin as unknown as Location) === false, 'redirectToFallback needs a location origin');
  const runCalls: string[] = [];
  const runLoc = {
    origin: ORIGIN,
    pathname: '/run/',
    search: '?low=1',
    hash: '',
    replace(url: string) {
      runCalls.push(url);
    },
  };
  ok(
    redirectToFallback('init', runLoc as unknown as Location) === true &&
      runCalls.length === 1,
    'redirectToFallback rewrites /run/ once',
  );
  const runReplaced = runCalls[0];
  ok(
    typeof runReplaced === 'string' &&
      new URL(runReplaced, ORIGIN).searchParams.get('reason') === 'init' &&
      new URL(runReplaced, ORIGIN).searchParams.get('retry') === '/run?low=1',
    'redirectToFallback normalizes /run/ retry and sets reason',
  );
  const hostileCalls: string[] = [];
  const hostileLoc = {
    origin: ORIGIN,
    pathname: '/duel',
    search: `?next=${encodeURIComponent('https://evil.example')}&x=${'z'.repeat(FALLBACK_RETRY_MAX_LENGTH)}`,
    hash: '',
    replace(url: string) {
      hostileCalls.push(url);
    },
  };
  ok(
    redirectToFallback('webgl2', hostileLoc as unknown as Location) === true &&
      hostileCalls.length === 1 &&
      hostileCalls[0] === '/mobile?reason=webgl2',
    'redirectToFallback omits retry when original URL cannot round-trip safely',
  );
}

console.log(`mobilecheck: ${checks} assertions passed`);
