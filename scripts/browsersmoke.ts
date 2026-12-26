import { spawn, type ChildProcess } from 'node:child_process';
import { constants as fsConstants } from 'node:fs';
import { access, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const DEFAULT_DIST = join(REPO_ROOT, 'dist');
const DEFAULT_OUT = join(REPO_ROOT, 'docs/captures/mobile/smoke');
const SEED = '20261215';
const PHONE_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36';
const DESKTOP_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const MOBILE_TITLE = 'GALETIDE — Desktop Only';

type ProfileName = 'phone' | 'phone-landscape' | 'phone-small' | 'tablet' | 'desktop';
type LaneKind = 'gate' | 'game' | 'notice';
type M1Scenario = 'layout' | 'duel-touch' | 'standard-reset' | 'run-touch' | 'rotation' | 'desktop-input';

interface LaneSpec {
  name: string;
  kind: LaneKind;
  profile: ProfileName;
  path: string;
  expectPath: string;
  screenshot: string;
  desktopOverride?: boolean;
  scenario?: M1Scenario;
  preScript?: string;
}

const LANES: LaneSpec[] = [
  {
    name: 'phone-duel-gate',
    kind: 'gate',
    profile: 'phone',
    path: '/duel',
    expectPath: '/mobile',
    screenshot: 'm0-phone-duel-mobile.png',
  },
  {
    name: 'phone-run-gate',
    kind: 'gate',
    profile: 'phone',
    path: '/run',
    expectPath: '/mobile',
    screenshot: 'm0-phone-run-mobile.png',
  },
  {
    name: 'phone-desktop-override',
    kind: 'game',
    profile: 'phone',
    path: `/duel?debug=1&desktop=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm0-phone-desktop1-duel.png',
    desktopOverride: true,
  },
  {
    name: 'mobile-fallback',
    kind: 'notice',
    profile: 'phone',
    path: '/mobile',
    expectPath: '/mobile',
    screenshot: 'm0-mobile-notice.png',
  },
  {
    name: 'desktop-baseline',
    kind: 'game',
    profile: 'desktop',
    path: `/duel?debug=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm0-desktop-duel-1280x720.png',
  },
  {
    name: 'm1-duel-touch',
    kind: 'game',
    profile: 'phone-landscape',
    path: `/duel?debug=1&desktop=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm1-duel-touch-844x390.png',
    desktopOverride: true,
    scenario: 'duel-touch',
  },
  {
    name: 'm1-duel-standard-reset',
    kind: 'game',
    profile: 'phone',
    path: `/duel?debug=1&desktop=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm1-duel-standard-390x844.png',
    desktopOverride: true,
    scenario: 'standard-reset',
    preScript: "try { localStorage.setItem('galetide.duel.casual.v1', '0'); } catch {}",
  },
  {
    name: 'm1-run-touch',
    kind: 'game',
    profile: 'phone-landscape',
    path: `/run?debug=1&desktop=1&seed=${SEED}`,
    expectPath: '/run',
    screenshot: 'm1-run-touch-844x390.png',
    desktopOverride: true,
    scenario: 'run-touch',
  },
  {
    name: 'm1-small-portrait',
    kind: 'game',
    profile: 'phone-small',
    path: `/duel?debug=1&desktop=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm1-duel-touch-320x568.png',
    desktopOverride: true,
    scenario: 'layout',
    preScript: "try { localStorage.setItem('galetide.duel.casual.v1', '0'); } catch {}",
  },
  {
    name: 'm1-tablet-touch',
    kind: 'game',
    profile: 'tablet',
    path: `/duel?debug=1&desktop=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm1-duel-touch-768x1024.png',
    desktopOverride: true,
    scenario: 'layout',
    preScript: "try { localStorage.setItem('galetide.duel.casual.v1', '0'); } catch {}",
  },
  {
    name: 'm1-rotation',
    kind: 'game',
    profile: 'phone',
    path: `/duel?debug=1&desktop=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm1-duel-rotation-844x390.png',
    desktopOverride: true,
    scenario: 'rotation',
    preScript: "try { localStorage.setItem('galetide.duel.casual.v1', '0'); } catch {}",
  },
  {
    name: 'm1-desktop-duel',
    kind: 'game',
    profile: 'desktop',
    path: `/duel?debug=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm1-desktop-duel.png',
    scenario: 'desktop-input',
  },
  {
    name: 'm1-desktop-run',
    kind: 'game',
    profile: 'desktop',
    path: `/run?debug=1&seed=${SEED}`,
    expectPath: '/run',
    screenshot: 'm1-desktop-run.png',
    scenario: 'desktop-input',
  },
];

interface ProfileConfig {
  ua: string;
  width: number;
  height: number;
  dpr: number;
  mobile: boolean;
  touch: number;
  platform: string;
  orientation: { type: 'portraitPrimary' | 'landscapePrimary'; angle: number };
  media: { name: string; value: string }[];
}

function profileConfig(profile: ProfileName): ProfileConfig {
  if (profile !== 'desktop') {
    const configs: Record<Exclude<ProfileName, 'desktop'>, { width: number; height: number; dpr: number; landscape: boolean }> = {
      phone: { width: 390, height: 844, dpr: 3, landscape: false },
      'phone-landscape': { width: 844, height: 390, dpr: 3, landscape: true },
      'phone-small': { width: 320, height: 568, dpr: 2, landscape: false },
      tablet: { width: 768, height: 1024, dpr: 2, landscape: false },
    };
    const phone = configs[profile];
    return {
      ua: PHONE_UA,
      width: phone.width,
      height: phone.height,
      dpr: phone.dpr,
      mobile: true,
      touch: 5,
      platform: 'Linux armv8l',
      orientation: phone.landscape
        ? { type: 'landscapePrimary', angle: 90 }
        : { type: 'portraitPrimary', angle: 0 },
      media: [
        { name: 'pointer', value: 'coarse' },
        { name: 'hover', value: 'none' },
        { name: 'any-pointer', value: 'coarse' },
        { name: 'any-hover', value: 'none' },
      ],
    };
  }
  return {
    ua: DESKTOP_UA,
    width: 1280,
    height: 720,
    dpr: 1,
    mobile: false,
    touch: 0,
    platform: 'Linux x86_64',
    orientation: { type: 'landscapePrimary', angle: 90 },
    media: [
      { name: 'pointer', value: 'fine' },
      { name: 'hover', value: 'hover' },
      { name: 'any-pointer', value: 'fine' },
      { name: 'any-hover', value: 'hover' },
    ],
  };
}

function delay(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// --- types -----------------------------------------------------------------

interface CdpMessage {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
  sessionId?: string;
}

type CdpHandler = (params: Record<string, unknown>, sessionId: string | undefined) => void;

interface CdpPending {
  resolve: (value: Record<string, unknown>) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

interface ChromeVersion {
  product: string;
  userAgent: string;
  jsVersion: string;
}

interface ChromeHandle {
  cdp: CdpClient;
  version: ChromeVersion;
  close: () => Promise<void>;
}

interface ServerRequest {
  path: string;
  status: number;
}

interface StaticServer {
  origin: string;
  beginLane: () => ServerRequest[];
  close: () => Promise<void>;
}

interface CheckResult {
  name: string;
  ok: boolean;
  detail?: string;
}

interface RequestEntry {
  path: string;
  status: number;
  type: string;
  failed?: string;
}

interface EmulationNote {
  metrics: string;
  touch: boolean;
  media: boolean;
  mediaError?: string;
}

interface PageState {
  path: string;
  search: string;
  ready: string;
  title: string;
  hasScene: boolean;
  scriptCount: number;
  hasDebug: boolean;
  h1: string | null;
}

interface DebugQuality {
  tier?: string;
  pref?: string;
  pending?: boolean | null;
  changes?: number;
  pixelRatio?: number;
  postfx?: boolean;
}

interface DebugDevice {
  viewport: { width: number; height: number; dpr: number };
  screen: { width: number; height: number };
  maxTouchPoints: number;
  coarsePointer: boolean;
  lowCores: boolean;
  gate: { mobile: boolean; desktopOverride: boolean };
  bundle: { src: string | null };
}

interface DebugTouch {
  overlay: boolean;
  scheme: string;
  steer: number;
  throttle: number | null;
  fireHeld: boolean;
  holdStartedAt: number | null;
  fireOwner: string | null;
  controls: string[];
  pointers: number;
  restartArmed: boolean;
  cameraCycle: number;
}

interface DebugSnapshotLite {
  mode: string;
  seed: number;
  t: number;
  phase: string;
  paused: boolean;
  countdown: number;
  quality?: DebugQuality;
  device?: DebugDevice;
  camera?: { mode: string; lookYaw: number; zoom: number };
  touch?: DebugTouch;
}

interface GameState {
  path: string;
  search: string;
  ready: string;
  hooks: Record<string, string> | null;
  snapshotKeys: string[];
  snapshot: DebugSnapshotLite | null;
}

interface LaneRecord {
  profile: ProfileName;
  url: string;
  expectPath: string;
  final: { path: string; search: string; ready: string };
  emulation: EmulationNote;
  checks: CheckResult[];
  requests: RequestEntry[];
  serverRequests: ServerRequest[];
  consoleErrors: string[];
  exceptions: string[];
  networkErrors: string[];
  crossOrigin: string[];
  dialogs: string[];
  crashes: string[];
  snapshot: DebugSnapshotLite | null;
  screenshot: string | null;
}

// --- CDP client ------------------------------------------------------------

class CdpClient {
  private readonly ws: WebSocket;
  private nextId = 1;
  private readonly pending = new Map<number, CdpPending>();
  private readonly handlers = new Map<string, Set<CdpHandler>>();
  private closed = false;

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener('message', (event) => this.onMessage(event));
    ws.addEventListener('close', () => this.onClose());
    ws.addEventListener('error', () => {
      // A close event follows; pending commands are rejected there.
    });
  }

  static async connect(url: string, timeoutMs = 10000): Promise<CdpClient> {
    const ws = new WebSocket(url);
    await new Promise<void>((done, fail) => {
      let settled = false;
      const finish = (err?: Error): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        ws.removeEventListener('open', onOpen);
        ws.removeEventListener('error', onError);
        ws.removeEventListener('close', onClose);
        if (err) fail(err);
        else done();
      };
      const onOpen = (): void => finish();
      const onError = (): void => finish(new Error(`CDP websocket error: ${url}`));
      const onClose = (): void => finish(new Error(`CDP websocket closed while connecting: ${url}`));
      const timer = setTimeout(() => finish(new Error(`CDP websocket open timeout: ${url}`)), timeoutMs);
      ws.addEventListener('open', onOpen);
      ws.addEventListener('error', onError);
      ws.addEventListener('close', onClose);
    });
    return new CdpClient(ws);
  }

  private onMessage(event: MessageEvent): void {
    const raw = typeof event.data === 'string' ? event.data : String(event.data);
    let msg: CdpMessage;
    try {
      msg = JSON.parse(raw) as CdpMessage;
    } catch {
      return;
    }
    if (typeof msg.id === 'number') {
      const pending = this.pending.get(msg.id);
      if (!pending) return;
      this.pending.delete(msg.id);
      clearTimeout(pending.timer);
      if (msg.error) pending.reject(new Error(`CDP error ${msg.error.code}: ${msg.error.message}`));
      else pending.resolve(msg.result ?? {});
      return;
    }
    if (typeof msg.method === 'string') {
      const set = this.handlers.get(msg.method);
      if (!set) return;
      for (const handler of set) handler(msg.params ?? {}, msg.sessionId);
    }
  }

  private onClose(): void {
    this.closed = true;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('CDP connection closed'));
    }
    this.pending.clear();
  }

  send<T extends Record<string, unknown> = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
    timeoutMs = 10000,
  ): Promise<T> {
    if (this.closed) return Promise.reject(new Error('CDP connection is closed'));
    const id = this.nextId++;
    const payload: Record<string, unknown> = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise<T>((done, fail) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        fail(new Error(`CDP timeout after ${timeoutMs}ms: ${method}`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (value) => done(value as T),
        reject: fail,
        timer,
      });
      try {
        this.ws.send(JSON.stringify(payload));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        fail(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  on(method: string, handler: CdpHandler): () => void {
    let set = this.handlers.get(method);
    if (!set) {
      set = new Set();
      this.handlers.set(method, set);
    }
    set.add(handler);
    return () => {
      set.delete(handler);
      if (set.size === 0) this.handlers.delete(method);
    };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('CDP connection closed'));
    }
    this.pending.clear();
    try {
      this.ws.close();
    } catch {
      // already closed
    }
  }
}

// --- static server ---------------------------------------------------------

function mimeFor(filePath: string): string {
  const ext = extname(filePath).toLowerCase();
  if (ext === '.js') return 'text/javascript; charset=utf-8';
  if (ext === '.css') return 'text/css; charset=utf-8';
  if (ext === '.html') return 'text/html; charset=utf-8';
  if (ext === '.json') return 'application/json; charset=utf-8';
  if (ext === '.svg') return 'image/svg+xml';
  return 'application/octet-stream';
}

const ROUTES: Record<string, string> = {
  '/': 'index.html',
  '/index.html': 'index.html',
  '/duel': 'duel.html',
  '/duel/': 'duel.html',
  '/duel.html': 'duel.html',
  '/run': 'run.html',
  '/run/': 'run.html',
  '/run.html': 'run.html',
  '/mobile': 'mobile.html',
  '/mobile/': 'mobile.html',
  '/mobile.html': 'mobile.html',
};

async function startStaticServer(distDir: string): Promise<StaticServer> {
  let current: ServerRequest[] = [];
  const assetsRoot = resolve(distDir, 'assets');

  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const method = req.method ?? 'GET';
    let pathname = '/';
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      pathname = decodeURIComponent(url.pathname);
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bad Request');
      return;
    }

    const record = (status: number): void => {
      current.push({ path: pathname, status });
    };
    const send = (status: number, body: Buffer | string, type?: string): void => {
      const buf = typeof body === 'string' ? Buffer.from(body) : body;
      const headers: Record<string, string | number> = {
        'Content-Length': buf.length,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      };
      if (type) headers['Content-Type'] = type;
      res.writeHead(status, headers);
      if (method === 'HEAD') res.end();
      else res.end(buf);
      record(status);
    };
    const send404 = async (): Promise<void> => {
      try {
        const body = await readFile(join(distDir, '404.html'));
        send(404, body, 'text/html; charset=utf-8');
      } catch {
        send(404, 'Not Found', 'text/plain; charset=utf-8');
      }
    };

    void (async (): Promise<void> => {
      if (method !== 'GET' && method !== 'HEAD') {
        send(405, 'Method Not Allowed', 'text/plain; charset=utf-8');
        return;
      }
      if (pathname === '/favicon.ico') {
        res.writeHead(204);
        res.end();
        record(204);
        return;
      }
      const mapped = ROUTES[pathname];
      if (mapped) {
        try {
          const body = await readFile(join(distDir, mapped));
          send(200, body, 'text/html; charset=utf-8');
        } catch {
          await send404();
        }
        return;
      }
      if (pathname.startsWith('/assets/')) {
        const rel = pathname.slice('/assets/'.length);
        const filePath = resolve(assetsRoot, rel);
        if (!filePath.startsWith(assetsRoot + sep)) {
          await send404();
          return;
        }
        try {
          const body = await readFile(filePath);
          send(200, body, mimeFor(filePath));
        } catch {
          await send404();
        }
        return;
      }
      await send404();
    })().catch(() => {
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Internal error');
      record(500);
    });
  });

  await new Promise<void>((done, fail) => {
    const onError = (err: Error): void => fail(err);
    server.once('error', onError);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', onError);
      done();
    });
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('static server did not bind a TCP port');
  }
  return {
    origin: `http://127.0.0.1:${address.port}`,
    beginLane: () => {
      current = [];
      return current;
    },
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    },
  };
}

// --- Chrome lifecycle ------------------------------------------------------

function chromeArgs(profileDir: string): string[] {
  return [
    '--headless=new',
    '--remote-debugging-port=0',
    '--remote-debugging-address=127.0.0.1',
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-component-update',
    '--disable-sync',
    '--disable-background-networking',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    '--disable-dev-shm-usage',
    '--disable-breakpad',
    '--password-store=basic',
    '--use-mock-keychain',
    '--mute-audio',
    '--hide-scrollbars',
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    '--ignore-gpu-blocklist',
    '--window-size=1280,720',
    'about:blank',
  ];
}

function waitForExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((done) => {
    let settled = false;
    const finish = (exited: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.off('exit', onExit);
      done(exited);
    };
    const onExit = (): void => finish(true);
    const timer = setTimeout(() => finish(false), timeoutMs);
    child.once('exit', onExit);
  });
}

async function findChrome(explicit: string | null): Promise<string> {
  const candidates: string[] = [];
  const envPath = process.env.CHROME_PATH;
  if (explicit) candidates.push(explicit);
  else if (envPath) candidates.push(envPath);
  else {
    candidates.push(
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
    );
  }
  for (const candidate of candidates) {
    try {
      await access(candidate, fsConstants.X_OK);
      return candidate;
    } catch {
      // try next
    }
  }
  throw new Error(`Chrome/Chromium not found (${candidates.join(', ')}); pass --chrome <path> or CHROME_PATH`);
}

async function launchChrome(
  chromePath: string,
  registerCleanup: (cleanup: () => Promise<void>) => void,
): Promise<ChromeHandle> {
  const profileDir = await mkdtemp(join(tmpdir(), 'galetide-smoke-'));
  let child: ChildProcess | null = null;
  let cdp: CdpClient | null = null;
  let stderr = '';
  let closed = false;

  const killTree = (signal: NodeJS.Signals): void => {
    const pid = child?.pid;
    if (!pid) return;
    try {
      process.kill(-pid, signal);
    } catch {
      // process group already gone
    }
  };

  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    if (cdp) {
      try {
        await cdp.send('Browser.close', {}, undefined, 1500);
      } catch {
        // browser may close the socket before replying
      }
      cdp.close();
    }
    if (child) {
      if (!(await waitForExit(child, 2000))) {
        killTree('SIGTERM');
        if (!(await waitForExit(child, 2000))) {
          killTree('SIGKILL');
          await waitForExit(child, 1000);
        }
      }
      child.stderr?.destroy();
    }
    let removed = false;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await rm(profileDir, { recursive: true, force: true });
        removed = true;
        break;
      } catch {
        await delay(100);
      }
    }
    if (!removed) console.error(`browsersmoke: warning: could not remove temp profile ${profileDir}`);
  };
  registerCleanup(close);

  try {
    child = spawn(chromePath, chromeArgs(profileDir), {
      detached: true,
      shell: false,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let spawnError: Error | null = null;
    child.on('error', (err) => {
      spawnError = err;
    });
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: Buffer | string) => {
      stderr = (stderr + String(chunk)).slice(-16000);
    });

    const activePortFile = join(profileDir, 'DevToolsActivePort');
    const deadline = Date.now() + 15000;
    let lastError = 'DevToolsActivePort not ready';
    while (Date.now() < deadline) {
      if (spawnError) throw spawnError;
      if (child.exitCode !== null || child.signalCode !== null) {
        throw new Error(
          `Chrome exited before debugging port was ready (code ${String(child.exitCode ?? child.signalCode)}): ${stderr.trim().slice(-600)}`,
        );
      }
      try {
        const content = await readFile(activePortFile, 'utf8');
        const lines = content.trim().split('\n');
        const port = Number(lines[0]);
        const wsPath = (lines[1] ?? '').trim();
        if (Number.isInteger(port) && port > 0 && wsPath.startsWith('/devtools/browser/')) {
          try {
            cdp = await CdpClient.connect(`ws://127.0.0.1:${port}${wsPath}`, 2000);
            break;
          } catch (err) {
            lastError = errorText(err);
            cdp = null;
          }
        }
      } catch {
        // file not written yet
      }
      await delay(100);
    }
    if (!cdp) {
      throw new Error(`timed out connecting to CDP (${lastError}): ${stderr.trim().slice(-600)}`);
    }
    const raw = await cdp.send<Record<string, unknown>>('Browser.getVersion', {}, undefined, 5000);
    const version: ChromeVersion = {
      product: String(raw.product ?? ''),
      userAgent: String(raw.userAgent ?? ''),
      jsVersion: String(raw.jsVersion ?? ''),
    };
    return { cdp, version, close };
  } catch (err) {
    await close();
    throw err;
  }
}

// --- lane event collector --------------------------------------------------

function pathOnly(urlPath: string): string {
  const idx = urlPath.indexOf('?');
  return idx === -1 ? urlPath : urlPath.slice(0, idx);
}

function isGameAsset(urlPath: string): boolean {
  return /^\/assets\/duelMain-[^/]+\.(?:js|css)$/.test(pathOnly(urlPath));
}

function isGameJs(urlPath: string): boolean {
  return /^\/assets\/duelMain-[^/]+\.js$/.test(pathOnly(urlPath));
}

function isGameCss(urlPath: string): boolean {
  return /^\/assets\/duelMain-[^/]+\.css$/.test(pathOnly(urlPath));
}

function isBootAsset(urlPath: string): boolean {
  return /^\/assets\/duelBoot-[^/]+\.js$/.test(pathOnly(urlPath));
}

function displayPath(url: string, origin: string): string {
  if (!url.startsWith(origin)) return url;
  try {
    const parsed = new URL(url);
    return parsed.pathname + parsed.search;
  } catch {
    return url;
  }
}

interface InternalRequest {
  url: string;
  method: string;
  type: string;
  status: number;
  failed: string;
}

class LaneCollector {
  readonly requests = new Map<string, InternalRequest>();
  readonly consoleErrors: string[] = [];
  readonly exceptions: string[] = [];
  readonly networkErrors: string[] = [];
  readonly crossOrigin: string[] = [];
  readonly dialogs: string[] = [];
  readonly crashes: string[] = [];
  private readonly offs: (() => void)[] = [];
  private readonly cdp: CdpClient;
  private readonly sessionId: string;
  private readonly origin: string;

  constructor(cdp: CdpClient, sessionId: string, origin: string) {
    this.cdp = cdp;
    this.sessionId = sessionId;
    this.origin = origin;
    this.attach();
  }

  private attach(): void {
    const own = (handler: CdpHandler): CdpHandler => (params, sid) => {
      if (sid === this.sessionId) handler(params, sid);
    };

    this.offs.push(
      this.cdp.on(
        'Network.requestWillBeSent',
        own((params) => {
          const req = asRecord(params.request);
          const url = typeof req.url === 'string' ? req.url : '';
          if (!url.startsWith('http://') && !url.startsWith('https://')) return;
          if (displayPath(url, this.origin) === '/favicon.ico') return;
          const id = typeof params.requestId === 'string' ? params.requestId : '';
          if (!id) return;
          if (!url.startsWith(this.origin + '/') && url !== this.origin) this.crossOrigin.push(url);
          this.requests.set(id, {
            url,
            method: typeof req.method === 'string' ? req.method : 'GET',
            type: typeof params.type === 'string' ? params.type : '',
            status: 0,
            failed: '',
          });
        }),
      ),
    );

    this.offs.push(
      this.cdp.on(
        'Network.responseReceived',
        own((params) => {
          const id = typeof params.requestId === 'string' ? params.requestId : '';
          const info = this.requests.get(id);
          if (!info) return;
          const res = asRecord(params.response);
          if (typeof res.status === 'number') info.status = res.status;
          if (info.url.startsWith(this.origin + '/') && info.status >= 400) {
            this.networkErrors.push(`HTTP ${info.status} ${displayPath(info.url, this.origin)}`);
          }
        }),
      ),
    );

    this.offs.push(
      this.cdp.on(
        'Network.loadingFailed',
        own((params) => {
          if (params.canceled === true) return;
          const id = typeof params.requestId === 'string' ? params.requestId : '';
          const info = this.requests.get(id);
          const text = typeof params.errorText === 'string' ? params.errorText : 'loading failed';
          if (info) {
            info.failed = text;
            this.networkErrors.push(`${text} ${displayPath(info.url, this.origin)}`);
          } else {
            this.networkErrors.push(text);
          }
        }),
      ),
    );

    this.offs.push(
      this.cdp.on(
        'Runtime.consoleAPICalled',
        own((params) => {
          if (params.type !== 'error' && params.type !== 'assert') return;
          const args = Array.isArray(params.args) ? params.args : [];
          const text = args
            .map((arg) => {
              const rec = asRecord(arg);
              if (typeof rec.value === 'string') return rec.value;
              if (typeof rec.value === 'number' || typeof rec.value === 'boolean') return String(rec.value);
              if (typeof rec.description === 'string') return rec.description;
              return typeof rec.type === 'string' ? rec.type : '?';
            })
            .join(' ');
          this.consoleErrors.push(text || `console.${String(params.type)}`);
        }),
      ),
    );

    this.offs.push(
      this.cdp.on(
        'Runtime.exceptionThrown',
        own((params) => {
          const details = asRecord(params.exceptionDetails);
          const exception = asRecord(details.exception);
          const base = typeof details.text === 'string' ? details.text : 'exception';
          const desc = typeof exception.description === 'string' ? exception.description : '';
          this.exceptions.push(desc ? `${base}: ${desc}` : base);
        }),
      ),
    );

    this.offs.push(
      this.cdp.on(
        'Log.entryAdded',
        own((params) => {
          const entry = asRecord(params.entry);
          if (entry.level !== 'error') return;
          const text = typeof entry.text === 'string' ? entry.text : 'log error';
          const url = typeof entry.url === 'string' ? entry.url : '';
          if (url.startsWith(this.origin) && displayPath(url, this.origin) === '/favicon.ico') return;
          this.consoleErrors.push(text);
        }),
      ),
    );

    this.offs.push(
      this.cdp.on(
        'Page.javascriptDialogOpening',
        own((params) => {
          const text = `${String(params.type ?? 'dialog')}: ${String(params.message ?? '')}`;
          this.dialogs.push(text);
          void this.cdp
            .send('Page.handleJavaScriptDialog', { accept: false }, this.sessionId, 3000)
            .catch(() => undefined);
        }),
      ),
    );

    this.offs.push(
      this.cdp.on(
        'Inspector.targetCrashed',
        own(() => {
          this.crashes.push('target crashed');
        }),
      ),
    );
  }

  dispose(): void {
    for (const off of this.offs) off();
    this.offs.length = 0;
  }

  requestList(origin: string): RequestEntry[] {
    return [...this.requests.values()].map((r) => {
      const entry: RequestEntry = {
        path: displayPath(r.url, origin),
        status: r.status,
        type: r.type,
      };
      if (r.failed) entry.failed = r.failed;
      return entry;
    });
  }
}

// --- evaluation & emulation ------------------------------------------------

async function evaluate<T>(cdp: CdpClient, sessionId: string, expression: string): Promise<T | undefined> {
  const res = await cdp.send<{
    result?: { value?: unknown };
    exceptionDetails?: { text?: string; exception?: { description?: string } };
  }>('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: false }, sessionId, 5000);
  if (res.exceptionDetails) {
    throw new Error(
      `evaluate failed: ${res.exceptionDetails.text ?? ''} ${res.exceptionDetails.exception?.description ?? ''}`.trim(),
    );
  }
  return res.result?.value as T | undefined;
}

async function tryEvaluate<T>(cdp: CdpClient, sessionId: string, expression: string): Promise<T | null> {
  try {
    const value = await evaluate<T>(cdp, sessionId, expression);
    return value === undefined ? null : value;
  } catch {
    return null;
  }
}

async function applyEmulation(cdp: CdpClient, sessionId: string, profile: ProfileName): Promise<EmulationNote> {
  const cfg = profileConfig(profile);
  await cdp.send(
    'Emulation.setDeviceMetricsOverride',
    {
      width: cfg.width,
      height: cfg.height,
      deviceScaleFactor: cfg.dpr,
      mobile: cfg.mobile,
      screenWidth: cfg.width,
      screenHeight: cfg.height,
      screenOrientation: cfg.orientation,
    },
    sessionId,
  );
  await cdp.send(
    'Emulation.setTouchEmulationEnabled',
    cfg.touch > 0 ? { enabled: true, maxTouchPoints: cfg.touch } : { enabled: false },
    sessionId,
  );
  await cdp.send(
    'Emulation.setUserAgentOverride',
    { userAgent: cfg.ua, acceptLanguage: 'en-US,en;q=0.9', platform: cfg.platform },
    sessionId,
  );
  const note: EmulationNote = { metrics: `${cfg.width}x${cfg.height}@${cfg.dpr}`, touch: cfg.touch > 0, media: true };
  try {
    await cdp.send('Emulation.setEmulatedMedia', { media: 'screen', features: cfg.media }, sessionId);
  } catch (err) {
    note.media = false;
    note.mediaError = errorText(err);
  }
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true }, sessionId);
  return note;
}

// --- page state expressions ------------------------------------------------

const PAGE_STATE_EXPR = `(() => {
  const h1 = document.querySelector('h1');
  return {
    path: location.pathname,
    search: location.search,
    ready: document.readyState,
    title: document.title,
    hasScene: document.getElementById('scene') !== null,
    scriptCount: document.scripts.length,
    hasDebug: typeof window.__galetideDebug !== 'undefined',
    h1: h1 ? h1.textContent : null,
  };
})()`;

const GAME_STATE_EXPR = `(() => {
  const d = window.__galetideDebug;
  if (!d || typeof d.snapshot !== 'function') {
    return {
      path: location.pathname,
      search: location.search,
      ready: document.readyState,
      hooks: null,
      snapshotKeys: [],
      snapshot: null,
    };
  }
  const s = d.snapshot();
  return {
    path: location.pathname,
    search: location.search,
    ready: document.readyState,
    hooks: {
      snapshot: typeof d.snapshot,
      perf: typeof d.perf,
      fx: typeof d.fx,
      fxEvent: typeof d.fxEvent,
    },
    snapshotKeys: Object.keys(s),
    snapshot: {
      mode: s.mode,
      seed: s.seed,
      t: s.t,
      phase: s.phase,
      paused: s.paused,
      countdown: s.countdown,
      quality: s.quality,
      device: s.device,
      camera: s.camera,
      touch: s.touch,
    },
  };
})()`;

// --- M1 touch scenarios -----------------------------------------------------

const TOUCH_RECT_IDS = [
  'touch-steer-left',
  'touch-steer-right',
  'touch-fire',
  'touch-boost',
  'touch-brake',
  'touch-throttle',
  'touch-pause',
  'touch-camera',
  'touch-camera-reset',
  'touch-restart',
];

interface TouchRect {
  x: number;
  y: number;
  w: number;
  h: number;
  visible: boolean;
}

interface LayoutInfo {
  viewport: { w: number; h: number };
  scrollWidth: number;
  root: { hidden: boolean; display: string } | null;
  items: Record<string, TouchRect | null>;
}

interface FullGameState {
  phase: string;
  paused: boolean;
  t: number;
  sessionTime: number;
  mode: string;
  seed: number;
  runStage: number;
  stageStarts: number;
  salvos: number;
  shotsByType: { normal: number; double: number };
  fireHeld: boolean;
  camera: { mode: string; lookYaw: number; zoom: number };
  touch: DebugTouch;
  player: { speed: number; yaw: number; x: number; z: number };
  enemy: { x: number; z: number };
  restartLabel: string | null;
}

interface TouchPointInput {
  id: number;
  x: number;
  y: number;
}

const FULL_STATE_EXPR = `(() => {
  const d = window.__galetideDebug;
  if (!d || typeof d.snapshot !== 'function') return null;
  const s = d.snapshot();
  return {
    phase: s.phase,
    paused: s.paused,
    t: s.t,
    sessionTime: s.sessionTime,
    mode: s.mode,
    seed: s.seed,
    runStage: s.runStage,
    stageStarts: s.stageStarts,
    salvos: s.salvos,
    shotsByType: s.shotsByType,
    fireHeld: s.fireHeld,
    camera: s.camera,
    touch: s.touch,
    player: { speed: s.player.speed, yaw: s.player.yaw, x: s.player.x, z: s.player.z },
    enemy: { x: s.enemy.x, z: s.enemy.z },
    restartLabel: document.getElementById('touch-restart')?.textContent ?? null,
  };
})()`;

const LAYOUT_EXPR = `(() => {
  const ids = ${JSON.stringify(TOUCH_RECT_IDS)};
  const items = {};
  for (const id of ids) {
    const el = document.getElementById(id);
    if (!el) {
      items[id] = null;
      continue;
    }
    const b = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    items[id] = {
      x: b.left,
      y: b.top,
      w: b.width,
      h: b.height,
      visible: cs.display !== 'none' && cs.visibility !== 'hidden' && b.width > 0 && b.height > 0,
    };
  }
  const root = document.getElementById('touch-controls');
  return {
    viewport: { w: window.innerWidth, h: window.innerHeight },
    scrollWidth: document.documentElement.scrollWidth,
    root: root ? { hidden: root.hidden, display: getComputedStyle(root).display } : null,
    items,
  };
})()`;

async function readFullState(cdp: CdpClient, sessionId: string): Promise<FullGameState | null> {
  return (await tryEvaluate<FullGameState>(cdp, sessionId, FULL_STATE_EXPR)) ?? null;
}

async function readLayout(cdp: CdpClient, sessionId: string): Promise<LayoutInfo | null> {
  return (await tryEvaluate<LayoutInfo>(cdp, sessionId, LAYOUT_EXPR)) ?? null;
}

async function waitForPhase(
  cdp: CdpClient,
  sessionId: string,
  phase: string,
  timeoutMs = 6000,
): Promise<FullGameState | null> {
  const deadline = Date.now() + timeoutMs;
  let state: FullGameState | null = null;
  while (Date.now() < deadline) {
    state = await readFullState(cdp, sessionId);
    if (state?.phase === phase) return state;
    await delay(80);
  }
  return null;
}

async function elementPoint(
  cdp: CdpClient,
  sessionId: string,
  selector: string,
  xFraction = 0.5,
): Promise<{ x: number; y: number } | null> {
  const expr = `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const b = el.getBoundingClientRect();
    if (b.width <= 0 || b.height <= 0) return null;
    return { x: b.left + b.width * ${xFraction}, y: b.top + b.height / 2 };
  })()`;
  return (await tryEvaluate<{ x: number; y: number }>(cdp, sessionId, expr)) ?? null;
}

function touchPoint(id: number, at: { x: number; y: number }): TouchPointInput {
  return { id, x: Math.round(at.x), y: Math.round(at.y) };
}

async function sendTouch(
  cdp: CdpClient,
  sessionId: string,
  type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel',
  points: TouchPointInput[],
): Promise<void> {
  await cdp.send(
    'Input.dispatchTouchEvent',
    {
      type,
      touchPoints: points.map((p) => ({ id: p.id, x: p.x, y: p.y, radiusX: 4, radiusY: 4, force: 1 })),
    },
    sessionId,
    5000,
  );
}

async function touchTap(
  cdp: CdpClient,
  sessionId: string,
  at: { x: number; y: number },
  holdMs = 60,
): Promise<void> {
  await sendTouch(cdp, sessionId, 'touchStart', [touchPoint(1, at)]);
  await delay(holdMs);
  await sendTouch(cdp, sessionId, 'touchEnd', []);
}

async function dispatchKey(
  cdp: CdpClient,
  sessionId: string,
  type: 'keyDown' | 'keyUp',
  code: string,
  key: string,
  vk: number,
): Promise<void> {
  await cdp.send(
    'Input.dispatchKeyEvent',
    { type, code, key, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk },
    sessionId,
    5000,
  );
}

async function keyboardDownUp(
  cdp: CdpClient,
  sessionId: string,
  code: string,
  key: string,
  vk: number,
  holdMs = 40,
): Promise<void> {
  await dispatchKey(cdp, sessionId, 'keyDown', code, key, vk);
  await delay(holdMs);
  await dispatchKey(cdp, sessionId, 'keyUp', code, key, vk);
}

async function dispatchMouse(
  cdp: CdpClient,
  sessionId: string,
  type: 'mousePressed' | 'mouseReleased',
  at: { x: number; y: number },
  pointerType: 'mouse' | 'pen' = 'mouse',
): Promise<void> {
  await cdp.send(
    'Input.dispatchMouseEvent',
    {
      type,
      x: Math.round(at.x),
      y: Math.round(at.y),
      button: 'left',
      buttons: type === 'mousePressed' ? 1 : 0,
      clickCount: 1,
      pointerType,
    },
    sessionId,
    5000,
  );
}

function checkLayout(
  check: (name: string, ok: boolean, detail?: string) => void,
  prefix: string,
  layout: LayoutInfo | null,
  scheme: 'standard' | 'casual',
): void {
  if (!layout) {
    check(`${prefix}: layout readable`, false, 'layout expression returned null');
    return;
  }
  const rootOk = !!layout.root && !layout.root.hidden && layout.root.display !== 'none';
  check(`${prefix}: touch overlay visible`, rootOk, layout.root ? JSON.stringify(layout.root) : 'missing root');
  check(
    `${prefix}: no horizontal overflow`,
    layout.scrollWidth <= layout.viewport.w,
    `scrollWidth=${layout.scrollWidth} viewport=${layout.viewport.w}`,
  );
  const within = (r: TouchRect): boolean =>
    r.x >= -0.5 && r.y >= -0.5 && r.x + r.w <= layout.viewport.w + 0.5 && r.y + r.h <= layout.viewport.h + 0.5;
  for (const id of ['touch-steer-left', 'touch-steer-right', 'touch-fire']) {
    const r = layout.items[id] ?? null;
    check(
      `${prefix}: ${id} visible 56px+ in viewport`,
      !!r && r.visible && r.w >= 56 && r.h >= 56 && within(r),
      r ? JSON.stringify(r) : 'missing',
    );
  }
  for (const id of ['touch-pause', 'touch-camera', 'touch-camera-reset', 'touch-restart']) {
    const r = layout.items[id] ?? null;
    check(
      `${prefix}: ${id} visible 44px+ in viewport`,
      !!r && r.visible && r.w >= 44 && r.h >= 44 && within(r),
      r ? JSON.stringify(r) : 'missing',
    );
  }
  if (scheme === 'standard') {
    const slider = layout.items['touch-throttle'] ?? null;
    check(
      `${prefix}: standard throttle slider visible 56px+`,
      !!slider && slider.visible && slider.w >= 56 && slider.h >= 56 && within(slider),
      slider ? JSON.stringify(slider) : 'missing',
    );
    check(
      `${prefix}: casual buttons hidden in standard`,
      !layout.items['touch-boost']?.visible && !layout.items['touch-brake']?.visible,
      `${JSON.stringify(layout.items['touch-boost'])} ${JSON.stringify(layout.items['touch-brake'])}`,
    );
  } else {
    for (const id of ['touch-boost', 'touch-brake']) {
      const r = layout.items[id] ?? null;
      check(
        `${prefix}: ${id} visible 56px+ in viewport`,
        !!r && r.visible && r.w >= 56 && r.h >= 56 && within(r),
        r ? JSON.stringify(r) : 'missing',
      );
    }
    check(`${prefix}: throttle slider hidden in casual`, !layout.items['touch-throttle']?.visible);
  }
  const fire = layout.items['touch-fire'];
  const restart = layout.items['touch-restart'];
  if (fire && restart) {
    const overlap =
      fire.x < restart.x + restart.w &&
      fire.x + fire.w > restart.x &&
      fire.y < restart.y + restart.h &&
      fire.y + fire.h > restart.y;
    check(
      `${prefix}: restart separated from fire`,
      !overlap && fire.y > restart.y + restart.h,
      `fire=${JSON.stringify(fire)} restart=${JSON.stringify(restart)}`,
    );
  }
}

async function prepareShot(cdp: CdpClient, sessionId: string): Promise<void> {
  await evaluate(
    cdp,
    sessionId,
    `(() => {
      const d = window.__galetideDebug;
      d?.setHull?.(100, 100);
      d?.setShips?.(0, 0, 0, 60, 0, Math.PI);
      d?.setReloads?.(0, 0, 999, 999);
    })()`,
  );
}

async function waitForSalvos(
  cdp: CdpClient,
  sessionId: string,
  prevSalvos: number,
  timeoutMs = 3000,
): Promise<FullGameState | null> {
  const deadline = Date.now() + timeoutMs;
  let state: FullGameState | null = null;
  while (Date.now() < deadline) {
    state = await readFullState(cdp, sessionId);
    if (state && state.salvos > prevSalvos && !state.fireHeld) return state;
    await delay(60);
  }
  return state;
}

async function waitForTAdvance(
  cdp: CdpClient,
  sessionId: string,
  prevT: number,
  delta = 0.08,
  timeoutMs = 2000,
): Promise<FullGameState | null> {
  const deadline = Date.now() + timeoutMs;
  let state: FullGameState | null = null;
  while (Date.now() < deadline) {
    state = await readFullState(cdp, sessionId);
    if (state && state.t >= prevT + delta) return state;
    await delay(60);
  }
  return state;
}

async function waitForTouchCleared(
  cdp: CdpClient,
  sessionId: string,
  timeoutMs = 1500,
): Promise<FullGameState | null> {
  const deadline = Date.now() + timeoutMs;
  let state: FullGameState | null = null;
  while (Date.now() < deadline) {
    state = await readFullState(cdp, sessionId);
    if (state && !state.fireHeld && state.touch.pointers === 0) return state;
    await delay(60);
  }
  return state;
}

interface ScenarioResult {
  screenshotWidth?: number;
  screenshotHeight?: number;
}

async function runScenario(
  cdp: CdpClient,
  sessionId: string,
  spec: LaneSpec,
  check: (name: string, ok: boolean, detail?: string) => void,
): Promise<ScenarioResult> {
  const scenario = spec.scenario;
  if (!scenario) return {};

  if (scenario === 'layout') {
    const state = await readFullState(cdp, sessionId);
    const layout = await readLayout(cdp, sessionId);
    check('layout: debug state readable', !!state);
    if (state) {
      check('layout: touch overlay flag true', state.touch.overlay === true);
      check('layout: scheme is standard', state.touch.scheme === 'standard', state.touch.scheme);
    }
    checkLayout(check, 'layout', layout, 'standard');
    return {};
  }

  if (scenario === 'duel-touch') {
    const racing = await waitForPhase(cdp, sessionId, 'racing');
    check('duel-touch: reached racing phase', !!racing, racing ? `t=${racing.t}` : 'timeout');
    if (!racing) return {};
    check('duel-touch: mode is duel', racing.mode === 'duel', racing.mode);
    check('duel-touch: overlay visible', racing.touch.overlay === true);
    check('duel-touch: default scheme casual', racing.touch.scheme === 'casual', racing.touch.scheme);
    checkLayout(check, 'duel-touch', await readLayout(cdp, sessionId), 'casual');

    const steerLeft = await elementPoint(cdp, sessionId, '#touch-steer-left');
    const steerRight = await elementPoint(cdp, sessionId, '#touch-steer-right');
    const fire = await elementPoint(cdp, sessionId, '#touch-fire');
    const boost = await elementPoint(cdp, sessionId, '#touch-boost');
    const brake = await elementPoint(cdp, sessionId, '#touch-brake');
    const layout = await readLayout(cdp, sessionId);
    const canvasPoint = layout ? { x: layout.viewport.w / 2, y: layout.viewport.h * 0.45 } : null;
    check(
      'duel-touch: control points resolved',
      !!steerLeft && !!steerRight && !!fire && !!boost && !!brake && !!canvasPoint,
    );
    if (!steerLeft || !steerRight || !fire || !boost || !brake || !canvasPoint) return {};

    await prepareShot(cdp, sessionId);
    const beforeCombo = await readFullState(cdp, sessionId);
    await sendTouch(cdp, sessionId, 'touchStart', [touchPoint(0, steerLeft), touchPoint(1, fire)]);
    await delay(150);
    const combo = await readFullState(cdp, sessionId);
    check(
      'duel-touch: steer-left + fire simultaneous active',
      !!combo &&
        combo.touch.steer === 1 &&
        combo.touch.fireHeld === true &&
        combo.touch.fireOwner === 'touch' &&
        combo.touch.pointers === 2 &&
        combo.touch.controls.includes('steer-left') &&
        combo.touch.controls.includes('fire') &&
        combo.fireHeld === true,
      combo ? JSON.stringify(combo.touch) : 'missing',
    );
    await sendTouch(cdp, sessionId, 'touchEnd', []);
    const afterCombo = beforeCombo
      ? await waitForSalvos(cdp, sessionId, beforeCombo.salvos)
      : await readFullState(cdp, sessionId);
    check(
      'duel-touch: two-pointer release clears state',
      !!afterCombo &&
        afterCombo.touch.steer === 0 &&
        afterCombo.touch.fireHeld === false &&
        afterCombo.fireHeld === false &&
        afterCombo.touch.pointers === 0,
      afterCombo ? JSON.stringify(afterCombo.touch) : 'missing',
    );
    check(
      'duel-touch: two-pointer release queues one salvo',
      !!beforeCombo &&
        !!afterCombo &&
        afterCombo.salvos === beforeCombo.salvos + 1 &&
        afterCombo.shotsByType.normal + afterCombo.shotsByType.double ===
          beforeCombo.shotsByType.normal + beforeCombo.shotsByType.double + 1,
      beforeCombo && afterCombo
        ? `salvos ${beforeCombo.salvos}->${afterCombo.salvos} normal ${beforeCombo.shotsByType.normal}->${afterCombo.shotsByType.normal} double ${beforeCombo.shotsByType.double}->${afterCombo.shotsByType.double}`
        : 'missing',
    );

    const beforeSteer = await readFullState(cdp, sessionId);
    await sendTouch(cdp, sessionId, 'touchStart', [touchPoint(0, steerLeft)]);
    await delay(350);
    const steering = await readFullState(cdp, sessionId);
    await sendTouch(cdp, sessionId, 'touchEnd', []);
    await delay(100);
    const afterSteer = await readFullState(cdp, sessionId);
    const yawDelta =
      beforeSteer && steering ? Math.abs(steering.player.yaw - beforeSteer.player.yaw) : 0;
    check(
      'duel-touch: steer hold changes heading',
      yawDelta > 0.01,
      `yawDelta=${yawDelta.toFixed(4)}`,
    );
    check(
      'duel-touch: steer release returns neutral',
      !!steering &&
        steering.touch.steer === 1 &&
        !!afterSteer &&
        afterSteer.touch.steer === 0 &&
        afterSteer.touch.pointers === 0,
    );

    await sendTouch(cdp, sessionId, 'touchStart', [touchPoint(0, steerRight)]);
    await delay(120);
    const rightHeld = await readFullState(cdp, sessionId);
    await sendTouch(cdp, sessionId, 'touchEnd', []);
    await delay(100);
    const rightReleased = await readFullState(cdp, sessionId);
    check(
      'duel-touch: steer-right gives -1 then releases',
      !!rightHeld && rightHeld.touch.steer === -1 && !!rightReleased && rightReleased.touch.steer === 0,
      rightHeld ? JSON.stringify(rightHeld.touch) : 'missing',
    );

    await sendTouch(cdp, sessionId, 'touchStart', [touchPoint(0, boost)]);
    await delay(150);
    const boostHeld = await readFullState(cdp, sessionId);
    await sendTouch(cdp, sessionId, 'touchEnd', []);
    await delay(100);
    const boostReleased = await readFullState(cdp, sessionId);
    check(
      'duel-touch: casual boost holds throttle 1',
      !!boostHeld && boostHeld.touch.throttle === 1 && boostHeld.touch.controls.includes('boost'),
      boostHeld ? JSON.stringify(boostHeld.touch) : 'missing',
    );
    check(
      'duel-touch: casual boost release returns cruise',
      !!boostReleased && boostReleased.touch.throttle === null && boostReleased.touch.pointers === 0,
      boostReleased ? JSON.stringify(boostReleased.touch) : 'missing',
    );

    await sendTouch(cdp, sessionId, 'touchStart', [touchPoint(0, brake)]);
    await delay(120);
    const brakeHeld = await readFullState(cdp, sessionId);
    await sendTouch(cdp, sessionId, 'touchEnd', []);
    await delay(100);
    const brakeReleased = await readFullState(cdp, sessionId);
    check(
      'duel-touch: casual brake holds throttle 0',
      !!brakeHeld && brakeHeld.touch.throttle === 0,
      brakeHeld ? JSON.stringify(brakeHeld.touch) : 'missing',
    );
    check(
      'duel-touch: casual brake release returns cruise',
      !!brakeReleased && brakeReleased.touch.throttle === null,
      brakeReleased ? JSON.stringify(brakeReleased.touch) : 'missing',
    );

    await prepareShot(cdp, sessionId);
    const beforeTap = await readFullState(cdp, sessionId);
    await touchTap(cdp, sessionId, fire, 25);
    const afterTap = beforeTap
      ? await waitForSalvos(cdp, sessionId, beforeTap.salvos)
      : await readFullState(cdp, sessionId);
    check(
      'duel-touch: tap fire queues single',
      !!beforeTap &&
        !!afterTap &&
        afterTap.salvos === beforeTap.salvos + 1 &&
        afterTap.shotsByType.normal === beforeTap.shotsByType.normal + 1 &&
        afterTap.shotsByType.double === beforeTap.shotsByType.double,
      beforeTap && afterTap
        ? `normal ${beforeTap.shotsByType.normal}->${afterTap.shotsByType.normal} double ${beforeTap.shotsByType.double}->${afterTap.shotsByType.double}`
        : 'missing',
    );

    await prepareShot(cdp, sessionId);
    const beforeHold = await readFullState(cdp, sessionId);
    await sendTouch(cdp, sessionId, 'touchStart', [touchPoint(0, fire)]);
    await delay(520);
    const holding = await readFullState(cdp, sessionId);
    await sendTouch(cdp, sessionId, 'touchEnd', []);
    const afterHold = beforeHold
      ? await waitForSalvos(cdp, sessionId, beforeHold.salvos)
      : await readFullState(cdp, sessionId);
    check(
      'duel-touch: hold fire keeps fireHeld',
      !!holding && holding.fireHeld === true && holding.touch.fireHeld === true,
      holding ? JSON.stringify(holding.touch) : 'missing',
    );
    check(
      'duel-touch: 520ms hold releases double',
      !!beforeHold &&
        !!afterHold &&
        afterHold.shotsByType.double === beforeHold.shotsByType.double + 1 &&
        afterHold.shotsByType.normal === beforeHold.shotsByType.normal &&
        afterHold.fireHeld === false &&
        afterHold.touch.fireHeld === false,
      beforeHold && afterHold
        ? `normal ${beforeHold.shotsByType.normal}->${afterHold.shotsByType.normal} double ${beforeHold.shotsByType.double}->${afterHold.shotsByType.double}`
        : 'missing',
    );

    await prepareShot(cdp, sessionId);
    const beforeCancel = await readFullState(cdp, sessionId);
    await evaluate(
      cdp,
      sessionId,
      `(() => {
        window.__m1LostCancel = [];
        document.addEventListener('lostpointercapture', (e) => {
          window.__m1LostCancel.push(e.pointerId);
        }, { capture: true, once: true });
      })()`,
    );
    await sendTouch(cdp, sessionId, 'touchStart', [touchPoint(0, fire)]);
    await delay(120);
    const cancelling = await readFullState(cdp, sessionId);
    await sendTouch(cdp, sessionId, 'touchCancel', []);
    const afterCancel = cancelling
      ? await waitForTAdvance(cdp, sessionId, cancelling.t, 0.1)
      : await readFullState(cdp, sessionId);
    const lostCancel = await tryEvaluate<number[]>(cdp, sessionId, 'window.__m1LostCancel');
    check(
      'duel-touch: touchCancel releases capture without shot',
      !!cancelling &&
        cancelling.fireHeld === true &&
        !!afterCancel &&
        afterCancel.fireHeld === false &&
        afterCancel.touch.fireHeld === false &&
        afterCancel.touch.pointers === 0 &&
        afterCancel.salvos === beforeCancel?.salvos &&
        Array.isArray(lostCancel) &&
        lostCancel.length === 1,
      beforeCancel && afterCancel
        ? JSON.stringify({
            salvos: [beforeCancel.salvos, afterCancel.salvos],
            fireHeld: cancelling?.fireHeld,
            afterFire: afterCancel?.fireHeld,
            afterPointers: afterCancel.touch.pointers,
            lostCancel,
          })
        : 'missing',
    );

    await prepareShot(cdp, sessionId);
    await evaluate(
      cdp,
      sessionId,
      `(() => {
        window.__m1LostPointerId = null;
        document.getElementById('touch-fire')?.addEventListener(
          'pointerdown',
          (e) => {
            window.__m1LostPointerId = e.pointerId;
          },
          { capture: true, once: true },
        );
      })()`,
    );
    const beforeLost = await readFullState(cdp, sessionId);
    await sendTouch(cdp, sessionId, 'touchStart', [touchPoint(0, fire)]);
    await delay(120);
    const lostHeld = await readFullState(cdp, sessionId);
    const lostId = await tryEvaluate<number | null>(cdp, sessionId, 'window.__m1LostPointerId');
    const lostCapture = await tryEvaluate<Record<string, unknown>>(
      cdp,
      sessionId,
      `(() => {
        const el = document.getElementById('touch-fire');
        const id = window.__m1LostPointerId;
        try {
          const before = el?.hasPointerCapture?.(id);
          el?.releasePointerCapture?.(id);
          return { before, after: el?.hasPointerCapture?.(id) };
        } catch (err) {
          return { error: String(err) };
        }
      })()`,
    );
    // Chrome 152 headless flips hasPointerCapture on releasePointerCapture but emits no
    // lostpointercapture, so fire a non-bubbling synthetic event to exercise the capture handler.
    await evaluate(
      cdp,
      sessionId,
      `document.getElementById('touch-fire')?.dispatchEvent(
        new PointerEvent('lostpointercapture', {
          pointerId: window.__m1LostPointerId,
          bubbles: false,
          cancelable: true,
        }),
      )`,
    );
    const afterLost = await waitForTouchCleared(cdp, sessionId);
    await sendTouch(cdp, sessionId, 'touchEnd', []);
    const afterLostCleanup = lostHeld
      ? await waitForTAdvance(cdp, sessionId, lostHeld.t, 0.1)
      : await readFullState(cdp, sessionId);
    check(
      'duel-touch: lostpointercapture cancels fire without shot',
      typeof lostId === 'number' &&
        !!lostHeld &&
        lostHeld.fireHeld === true &&
        lostHeld.touch.fireHeld === true &&
        (lostCapture?.before === true || lostCapture?.error !== undefined) &&
        !!afterLost &&
        afterLost.fireHeld === false &&
        afterLost.touch.fireHeld === false &&
        afterLost.touch.pointers === 0 &&
        !!afterLostCleanup &&
        afterLostCleanup.fireHeld === false &&
        afterLostCleanup.salvos === beforeLost?.salvos,
      beforeLost && afterLostCleanup
        ? JSON.stringify({
            lostId,
            lostCapture,
            heldFire: lostHeld?.fireHeld,
            afterFire: afterLost?.fireHeld,
            afterPointers: afterLost?.touch.pointers,
            salvos: [beforeLost.salvos, afterLostCleanup.salvos],
          })
        : 'missing',
    );

    const beforeCanvas = await readFullState(cdp, sessionId);
    await sendTouch(cdp, sessionId, 'touchStart', [touchPoint(0, canvasPoint)]);
    await delay(80);
    const canvasHeld = await readFullState(cdp, sessionId);
    await sendTouch(cdp, sessionId, 'touchEnd', []);
    const afterCanvas = canvasHeld
      ? await waitForTAdvance(cdp, sessionId, canvasHeld.t, 0.1)
      : await readFullState(cdp, sessionId);
    check(
      'duel-touch: canvas touch does not fire',
      !!canvasHeld &&
        canvasHeld.fireHeld === false &&
        !!afterCanvas &&
        afterCanvas.salvos === beforeCanvas?.salvos &&
        afterCanvas.touch.controls.length === 0,
      JSON.stringify({
        heldFire: canvasHeld?.fireHeld,
        afterFire: afterCanvas?.fireHeld,
        beforeSalvos: beforeCanvas?.salvos,
        afterSalvos: afterCanvas?.salvos,
        controls: afterCanvas?.touch.controls,
        touchFire: afterCanvas?.touch.fireHeld,
      }),
    );
    return {};
  }

  if (scenario === 'standard-reset') {
    const racing = await waitForPhase(cdp, sessionId, 'racing');
    check('standard: reached racing phase', !!racing);
    if (!racing) return {};
    check('standard: scheme is standard', racing.touch.scheme === 'standard', racing.touch.scheme);
    checkLayout(check, 'standard', await readLayout(cdp, sessionId), 'standard');

    const slider30 = await elementPoint(cdp, sessionId, '#touch-throttle', 0.3);
    const slider80 = await elementPoint(cdp, sessionId, '#touch-throttle', 0.8);
    check('standard: slider points resolved', !!slider30 && !!slider80);
    if (!slider30 || !slider80) return {};

    await sendTouch(cdp, sessionId, 'touchStart', [touchPoint(0, slider30)]);
    await delay(80);
    const sliderDown = await readFullState(cdp, sessionId);
    await sendTouch(cdp, sessionId, 'touchMove', [touchPoint(0, slider80)]);
    await delay(80);
    const sliderMoved = await readFullState(cdp, sessionId);
    await sendTouch(cdp, sessionId, 'touchEnd', []);
    await delay(100);
    const sliderReleased = await readFullState(cdp, sessionId);
    check(
      'standard: slider drag sets throttle ~0.3->0.8',
      !!sliderDown &&
        !!sliderMoved &&
        sliderDown.touch.throttle !== null &&
        Math.abs(sliderDown.touch.throttle - 0.3) <= 0.08 &&
        sliderMoved.touch.throttle !== null &&
        Math.abs(sliderMoved.touch.throttle - 0.8) <= 0.08,
      sliderDown && sliderMoved
        ? `down=${JSON.stringify(sliderDown.touch.throttle)} moved=${JSON.stringify(sliderMoved.touch.throttle)}`
        : 'missing',
    );
    check(
      'standard: throttle persists after release',
      !!sliderReleased &&
        sliderReleased.touch.throttle !== null &&
        Math.abs(sliderReleased.touch.throttle - 0.8) <= 0.08 &&
        sliderReleased.touch.pointers === 0,
      sliderReleased ? JSON.stringify(sliderReleased.touch) : 'missing',
    );

    const steerLeft = await elementPoint(cdp, sessionId, '#touch-steer-left');
    if (steerLeft) {
      await sendTouch(cdp, sessionId, 'touchStart', [touchPoint(0, steerLeft)]);
      await delay(80);
      const held = await readFullState(cdp, sessionId);
      await sendTouch(cdp, sessionId, 'touchCancel', []);
      await delay(120);
      const cancelled = await readFullState(cdp, sessionId);
      check(
        'standard: touchCancel clears steer without stuck',
        !!held && held.touch.steer === 1 && !!cancelled && cancelled.touch.steer === 0 && cancelled.touch.pointers === 0,
        cancelled ? JSON.stringify(cancelled.touch) : 'missing',
      );

      await sendTouch(cdp, sessionId, 'touchStart', [touchPoint(0, steerLeft)]);
      await delay(80);
      const beforeBlur = await readFullState(cdp, sessionId);
      await evaluate(cdp, sessionId, "window.dispatchEvent(new Event('blur'))");
      await delay(100);
      const afterBlur = await readFullState(cdp, sessionId);
      await sendTouch(cdp, sessionId, 'touchEnd', []);
      await delay(60);
      check(
        'standard: window blur cancels held steer',
        !!beforeBlur &&
          beforeBlur.touch.steer === 1 &&
          !!afterBlur &&
          afterBlur.touch.steer === 0 &&
          afterBlur.touch.controls.length === 0,
        afterBlur ? JSON.stringify(afterBlur.touch) : 'missing',
      );
    }

    const pause = await elementPoint(cdp, sessionId, '#touch-pause');
    const resumeVisible = `(() => {
      const pause = document.getElementById('duel-pause');
      const root = document.getElementById('touch-controls');
      const resume = document.getElementById('resume-btn');
      return {
        pauseHidden: pause ? pause.hidden : null,
        rootDisplay: root ? getComputedStyle(root).display : null,
        resume: resume ? resume.getBoundingClientRect().toJSON() : null,
      };
    })()`;
    if (pause) {
      await touchTap(cdp, sessionId, pause);
      await delay(140);
      const paused = await readFullState(cdp, sessionId);
      const overlay = await tryEvaluate<{ pauseHidden: boolean; rootDisplay: string }>(cdp, sessionId, resumeVisible);
      check(
        'standard: touch pause opens overlay and clears input',
        !!paused &&
          paused.paused === true &&
          paused.touch.pointers === 0 &&
          paused.touch.steer === 0 &&
          !paused.fireHeld,
        paused ? JSON.stringify({ paused: paused.paused, touch: paused.touch }) : 'missing',
      );
      check(
        'standard: touch overlay hidden under pause overlay',
        !!overlay && overlay.pauseHidden === false && overlay.rootDisplay === 'none',
        overlay ? JSON.stringify(overlay) : 'missing',
      );
      await evaluate(cdp, sessionId, "document.getElementById('resume-btn')?.click()");
      await delay(140);
      const resumed = await readFullState(cdp, sessionId);
      const resumedOverlay = await tryEvaluate<{ pauseHidden: boolean; rootDisplay: string }>(cdp, sessionId, resumeVisible);
      check(
        'standard: resume restores touch overlay',
        !!resumed &&
          resumed.paused === false &&
          !!resumedOverlay &&
          resumedOverlay.pauseHidden === true &&
          resumedOverlay.rootDisplay !== 'none',
        resumed ? JSON.stringify({ paused: resumed.paused, overlay: resumedOverlay }) : 'missing',
      );

      await touchTap(cdp, sessionId, pause);
      await delay(100);
      await evaluate(cdp, sessionId, "document.getElementById('setting-casual')?.click()");
      await delay(80);
      await evaluate(cdp, sessionId, "document.getElementById('resume-btn')?.click()");
      await delay(120);
      const toggled = await readFullState(cdp, sessionId);
      const toggledLayout = await readLayout(cdp, sessionId);
      check(
        'standard: pause casual toggle keeps current-attempt controls consistent',
        !!toggled &&
          toggled.touch.scheme === 'standard' &&
          toggledLayout?.items['touch-throttle']?.visible === true &&
          toggledLayout?.items['touch-boost']?.visible === false,
        toggled
          ? JSON.stringify({
              scheme: toggled.touch.scheme,
              slider: toggledLayout?.items['touch-throttle']?.visible,
              boost: toggledLayout?.items['touch-boost']?.visible,
            })
          : 'missing',
      );
      await touchTap(cdp, sessionId, pause);
      await delay(100);
      await evaluate(cdp, sessionId, "document.getElementById('setting-casual')?.click()");
      await delay(80);
      await evaluate(cdp, sessionId, "document.getElementById('resume-btn')?.click()");
      await delay(120);
    }

    const cameraBtn = await elementPoint(cdp, sessionId, '#touch-camera');
    const cameraResetBtn = await elementPoint(cdp, sessionId, '#touch-camera-reset');
    if (cameraBtn && cameraResetBtn) {
      const beforeCam = await readFullState(cdp, sessionId);
      await touchTap(cdp, sessionId, cameraBtn);
      await delay(100);
      const cycled = await readFullState(cdp, sessionId);
      await touchTap(cdp, sessionId, cameraResetBtn);
      await delay(100);
      const resetCam = await readFullState(cdp, sessionId);
      check(
        'standard: touch camera cycles mode',
        !!beforeCam &&
          !!cycled &&
          cycled.camera.mode !== beforeCam.camera.mode &&
          cycled.touch.cameraCycle === beforeCam.touch.cameraCycle + 1,
        beforeCam && cycled
          ? `${beforeCam.camera.mode}->${cycled.camera.mode} cycle=${cycled.touch.cameraCycle}`
          : 'missing',
      );
      check(
        'standard: touch camera reset returns chase',
        !!resetCam && resetCam.camera.mode === 'chase' && resetCam.camera.lookYaw === 0 && resetCam.camera.zoom === 1,
        resetCam ? JSON.stringify(resetCam.camera) : 'missing',
      );
    }

    const restartBtn = await elementPoint(cdp, sessionId, '#touch-restart');
    if (restartBtn) {
      const beforeRestart = await readFullState(cdp, sessionId);
      await touchTap(cdp, sessionId, restartBtn);
      const armed = await readFullState(cdp, sessionId);
      check(
        'standard: first restart tap arms confirm only',
        !!beforeRestart &&
          !!armed &&
          armed.touch.restartArmed === true &&
          armed.stageStarts === beforeRestart.stageStarts &&
          armed.restartLabel === 'CONFIRM?',
        armed ? `armed=${armed.touch.restartArmed} label=${armed.restartLabel} stageStarts=${armed.stageStarts}` : 'missing',
      );
      await touchTap(cdp, sessionId, restartBtn);
      const restarted = await readFullState(cdp, sessionId);
      check(
        'standard: second restart tap restarts',
        !!beforeRestart &&
          !!restarted &&
          restarted.stageStarts === beforeRestart.stageStarts + 1 &&
          restarted.touch.restartArmed === false &&
          restarted.restartLabel === 'RESTART' &&
          restarted.phase === 'countdown',
        restarted
          ? JSON.stringify({
              stageStarts: restarted.stageStarts,
              phase: restarted.phase,
              armed: restarted.touch.restartArmed,
              label: restarted.restartLabel,
            })
          : 'missing',
      );
    }
    return {};
  }

  if (scenario === 'run-touch') {
    const racing = await waitForPhase(cdp, sessionId, 'racing');
    check('run-touch: reached racing phase', !!racing);
    if (!racing) return {};
    check('run-touch: mode is run', racing.mode === 'run', racing.mode);
    check('run-touch: overlay visible', racing.touch.overlay === true);
    check('run-touch: scheme is standard', racing.touch.scheme === 'standard', racing.touch.scheme);
    checkLayout(check, 'run-touch', await readLayout(cdp, sessionId), 'standard');

    const slider70 = await elementPoint(cdp, sessionId, '#touch-throttle', 0.7);
    const steerRight = await elementPoint(cdp, sessionId, '#touch-steer-right');
    const fire = await elementPoint(cdp, sessionId, '#touch-fire');
    const pause = await elementPoint(cdp, sessionId, '#touch-pause');
    const camera = await elementPoint(cdp, sessionId, '#touch-camera');
    const cameraReset = await elementPoint(cdp, sessionId, '#touch-camera-reset');
    const restart = await elementPoint(cdp, sessionId, '#touch-restart');
    check(
      'run-touch: control points resolved',
      !!slider70 && !!steerRight && !!fire && !!pause && !!camera && !!cameraReset && !!restart,
    );
    if (!slider70 || !steerRight || !fire || !pause || !camera || !cameraReset || !restart) return {};

    await sendTouch(cdp, sessionId, 'touchStart', [touchPoint(0, slider70)]);
    await delay(60);
    await sendTouch(cdp, sessionId, 'touchEnd', []);
    await delay(80);
    const throttle = await readFullState(cdp, sessionId);
    check(
      'run-touch: slider sets persistent throttle',
      !!throttle && throttle.touch.throttle !== null && Math.abs(throttle.touch.throttle - 0.7) <= 0.08,
      throttle ? JSON.stringify(throttle.touch) : 'missing',
    );

    await prepareShot(cdp, sessionId);
    const beforeCombo = await readFullState(cdp, sessionId);
    await sendTouch(cdp, sessionId, 'touchStart', [touchPoint(0, steerRight), touchPoint(1, fire)]);
    await delay(140);
    const combo = await readFullState(cdp, sessionId);
    await sendTouch(cdp, sessionId, 'touchEnd', []);
    const afterCombo = beforeCombo
      ? await waitForSalvos(cdp, sessionId, beforeCombo.salvos)
      : await readFullState(cdp, sessionId);
    check(
      'run-touch: steer-right + fire simultaneous active',
      !!combo &&
        combo.touch.steer === -1 &&
        combo.touch.fireHeld === true &&
        combo.touch.pointers === 2 &&
        combo.fireHeld === true,
      combo ? JSON.stringify(combo.touch) : 'missing',
    );
    check(
      'run-touch: release queues one salvo and clears state',
      !!beforeCombo &&
        !!afterCombo &&
        afterCombo.touch.steer === 0 &&
        afterCombo.fireHeld === false &&
        afterCombo.salvos === beforeCombo.salvos + 1 &&
        afterCombo.shotsByType.normal + afterCombo.shotsByType.double ===
          beforeCombo.shotsByType.normal + beforeCombo.shotsByType.double + 1,
      beforeCombo && afterCombo
        ? `salvos ${beforeCombo.salvos}->${afterCombo.salvos}`
        : 'missing',
    );

    await touchTap(cdp, sessionId, pause);
    await delay(140);
    const paused = await readFullState(cdp, sessionId);
    check(
      'run-touch: pause touch opens pause overlay',
      !!paused && paused.paused === true && paused.touch.pointers === 0,
      paused ? JSON.stringify({ paused: paused.paused, touch: paused.touch }) : 'missing',
    );
    await evaluate(cdp, sessionId, "document.getElementById('resume-btn')?.click()");
    await delay(140);
    const resumed = await readFullState(cdp, sessionId);
    check('run-touch: resume closes pause', !!resumed && resumed.paused === false);

    const beforeCam = await readFullState(cdp, sessionId);
    await touchTap(cdp, sessionId, camera);
    await delay(100);
    const cycled = await readFullState(cdp, sessionId);
    await touchTap(cdp, sessionId, cameraReset);
    await delay(100);
    const resetCam = await readFullState(cdp, sessionId);
    check(
      'run-touch: camera cycle and reset work',
      !!beforeCam &&
        !!cycled &&
        cycled.camera.mode !== beforeCam.camera.mode &&
        !!resetCam &&
        resetCam.camera.mode === 'chase' &&
        resetCam.touch.cameraCycle === beforeCam.touch.cameraCycle + 1,
      cycled && resetCam ? `${beforeCam?.camera.mode}->${cycled.camera.mode}->${resetCam.camera.mode}` : 'missing',
    );

    const beforeRestart = await readFullState(cdp, sessionId);
    await touchTap(cdp, sessionId, restart);
    const armed = await readFullState(cdp, sessionId);
    await touchTap(cdp, sessionId, restart);
    const afterRestart = await readFullState(cdp, sessionId);
    check(
      'run-touch: restart confirms current stage only',
      !!beforeRestart &&
        !!armed &&
        armed.touch.restartArmed === true &&
        armed.stageStarts === beforeRestart.stageStarts &&
        !!afterRestart &&
        afterRestart.touch.restartArmed === false &&
        afterRestart.stageStarts === beforeRestart.stageStarts + 1 &&
        afterRestart.runStage === beforeRestart.runStage &&
        (afterRestart.phase === 'countdown' || afterRestart.phase === 'racing'),
      beforeRestart && afterRestart
        ? JSON.stringify({
            armed: armed?.touch.restartArmed,
            stageStarts: [beforeRestart.stageStarts, afterRestart.stageStarts],
            runStage: afterRestart.runStage,
            phase: afterRestart.phase,
            afterArmed: afterRestart.touch.restartArmed,
          })
        : 'missing',
    );
    return {};
  }

  if (scenario === 'rotation') {
    const before = await readFullState(cdp, sessionId);
    check('rotation: initial state readable', !!before);
    if (!before) return {};
    checkLayout(check, 'rotation-portrait', await readLayout(cdp, sessionId), 'standard');
    const steerLeft = await elementPoint(cdp, sessionId, '#touch-steer-left');
    if (steerLeft) {
      await sendTouch(cdp, sessionId, 'touchStart', [touchPoint(0, steerLeft)]);
      await delay(100);
    }
    const rotatedHold = await readFullState(cdp, sessionId);
    await cdp.send(
      'Emulation.setDeviceMetricsOverride',
      {
        width: 844,
        height: 390,
        deviceScaleFactor: 3,
        mobile: true,
        screenWidth: 844,
        screenHeight: 390,
        screenOrientation: { type: 'landscapePrimary', angle: 90 },
      },
      sessionId,
    );
    await evaluate(cdp, sessionId, "window.dispatchEvent(new Event('orientationchange'))");
    await delay(350);
    if (steerLeft) await sendTouch(cdp, sessionId, 'touchEnd', []);
    await delay(100);
    const after = await readFullState(cdp, sessionId);
    const layout = await readLayout(cdp, sessionId);
    check(
      'rotation: steer cancelled on orientationchange',
      !!rotatedHold &&
        rotatedHold.touch.steer === 1 &&
        !!after &&
        after.touch.steer === 0 &&
        after.touch.pointers === 0,
      after ? JSON.stringify(after.touch) : 'missing',
    );
    check(
      'rotation: viewport rotated to 844x390',
      !!layout && layout.viewport.w === 844 && layout.viewport.h === 390,
      layout ? JSON.stringify(layout.viewport) : 'missing',
    );
    checkLayout(check, 'rotation-landscape', layout, 'standard');
    return { screenshotWidth: 844 * 3, screenshotHeight: 390 * 3 };
  }

  if (scenario === 'desktop-input') {
    const racing = await waitForPhase(cdp, sessionId, 'racing');
    check('desktop: reached racing phase', !!racing);
    if (!racing) return {};
    const expectedMode = spec.expectPath === '/run' ? 'run' : 'duel';
    check('desktop: mode matches route', racing.mode === expectedMode, racing.mode);
    check('desktop: touch overlay flag false', racing.touch.overlay === false);
    const layout = await readLayout(cdp, sessionId);
    check(
      'desktop: touch overlay hidden in DOM',
      !!layout && !!layout.root && (layout.root.hidden || layout.root.display === 'none'),
      layout?.root ? JSON.stringify(layout.root) : 'missing',
    );

    await keyboardDownUp(cdp, sessionId, 'Escape', 'Escape', 27);
    await delay(140);
    const paused = await readFullState(cdp, sessionId);
    await keyboardDownUp(cdp, sessionId, 'Escape', 'Escape', 27);
    await delay(140);
    const resumed = await readFullState(cdp, sessionId);
    check(
      'desktop: Escape toggles pause',
      !!paused && paused.paused === true && !!resumed && resumed.paused === false,
      paused && resumed ? `paused=${paused.paused}->${resumed.paused}` : 'missing',
    );

    const beforeCam = await readFullState(cdp, sessionId);
    await keyboardDownUp(cdp, sessionId, 'KeyC', 'c', 67);
    await delay(100);
    const cycled = await readFullState(cdp, sessionId);
    await keyboardDownUp(cdp, sessionId, 'KeyV', 'v', 86);
    await delay(100);
    const resetCam = await readFullState(cdp, sessionId);
    check(
      'desktop: C cycles and V resets camera',
      !!beforeCam &&
        !!cycled &&
        cycled.camera.mode !== beforeCam.camera.mode &&
        !!resetCam &&
        resetCam.camera.mode === 'chase' &&
        resetCam.camera.lookYaw === 0 &&
        resetCam.camera.zoom === 1,
      beforeCam && cycled && resetCam
        ? `${beforeCam.camera.mode}->${cycled.camera.mode}->${resetCam.camera.mode}`
        : 'missing',
    );

    await prepareShot(cdp, sessionId);
    const beforeSpace = await readFullState(cdp, sessionId);
    await dispatchKey(cdp, sessionId, 'keyDown', 'Space', ' ', 32);
    await delay(100);
    const spaceHeld = await readFullState(cdp, sessionId);
    await dispatchKey(cdp, sessionId, 'keyUp', 'Space', ' ', 32);
    const afterSpace = beforeSpace
      ? await waitForSalvos(cdp, sessionId, beforeSpace.salvos)
      : await readFullState(cdp, sessionId);
    check(
      'desktop: Space hold fires single',
      !!spaceHeld &&
        spaceHeld.fireHeld === true &&
        !!afterSpace &&
        afterSpace.fireHeld === false &&
        !!beforeSpace &&
        afterSpace.salvos === beforeSpace.salvos + 1 &&
        afterSpace.shotsByType.normal === beforeSpace.shotsByType.normal + 1,
      beforeSpace && afterSpace
        ? `fireHeld=${spaceHeld?.fireHeld} salvos ${beforeSpace.salvos}->${afterSpace.salvos}`
        : 'missing',
    );

    const canvasPoint = layout ? { x: layout.viewport.w / 2, y: layout.viewport.h * 0.45 } : null;
    if (canvasPoint) {
      await prepareShot(cdp, sessionId);
      const beforeMouse = await readFullState(cdp, sessionId);
      await dispatchMouse(cdp, sessionId, 'mousePressed', canvasPoint);
      await delay(100);
      const mouseHeld = await readFullState(cdp, sessionId);
      await dispatchMouse(cdp, sessionId, 'mouseReleased', canvasPoint);
      const afterMouse = beforeMouse
        ? await waitForSalvos(cdp, sessionId, beforeMouse.salvos)
        : await readFullState(cdp, sessionId);
      check(
        'desktop: mouse hold fires single',
        !!mouseHeld &&
          mouseHeld.fireHeld === true &&
          !!afterMouse &&
          afterMouse.fireHeld === false &&
          !!beforeMouse &&
          afterMouse.salvos === beforeMouse.salvos + 1 &&
          afterMouse.shotsByType.normal === beforeMouse.shotsByType.normal + 1,
        beforeMouse && afterMouse
          ? `fireHeld=${mouseHeld?.fireHeld} salvos ${beforeMouse.salvos}->${afterMouse.salvos}`
          : 'missing',
      );
    }
    if (canvasPoint) {
      await prepareShot(cdp, sessionId);
      const beforePen = await readFullState(cdp, sessionId);
      await dispatchMouse(cdp, sessionId, 'mousePressed', canvasPoint, 'pen');
      await delay(100);
      const penHeld = await readFullState(cdp, sessionId);
      await dispatchMouse(cdp, sessionId, 'mouseReleased', canvasPoint, 'pen');
      await delay(120);
      const afterPen = await readFullState(cdp, sessionId);
      check(
        'desktop: pen pointer does not fire',
        !!beforePen &&
          !!penHeld &&
          penHeld.fireHeld === false &&
          !!afterPen &&
          afterPen.fireHeld === false &&
          afterPen.salvos === beforePen.salvos &&
          afterPen.shotsByType.normal === beforePen.shotsByType.normal,
        beforePen && afterPen
          ? `fireHeld=${penHeld?.fireHeld} salvos ${beforePen.salvos}->${afterPen.salvos}`
          : 'missing',
      );
    }
    const finalState = await readFullState(cdp, sessionId);
    check(
      'desktop: overlay remains hidden after input',
      !!finalState && finalState.touch.overlay === false,
      finalState ? String(finalState.touch.overlay) : 'missing',
    );
    return {};
  }

  return {};
}

// --- lane runner -----------------------------------------------------------

async function runLane(
  cdp: CdpClient,
  server: StaticServer,
  outDir: string,
  spec: LaneSpec,
): Promise<LaneRecord> {
  const cfg = profileConfig(spec.profile);
  const emulation: EmulationNote = { metrics: `${cfg.width}x${cfg.height}@${cfg.dpr}`, touch: cfg.touch > 0, media: false };
  const checks: CheckResult[] = [];
  const check = (name: string, ok: boolean, detail?: string): void => {
    const entry: CheckResult = { name, ok };
    if (detail !== undefined && detail !== '') entry.detail = detail;
    checks.push(entry);
  };
  const detailOrUndefined = (items: string[]): string | undefined => (items.length > 0 ? items.join(' | ') : undefined);

  let browserContextId = '';
  let targetId = '';
  let sessionId = '';
  let collector: LaneCollector | null = null;
  let serverLog: ServerRequest[] = [];
  let snapshot: DebugSnapshotLite | null = null;
  let screenshot: string | null = null;
  let finalState: { path: string; search: string; ready: string } = { path: '', search: '', ready: '' };
  let scenarioResult: ScenarioResult = {};

  try {
    const ctx = await cdp.send<{ browserContextId: string }>('Target.createBrowserContext', {
      disposeOnDetach: true,
    });
    browserContextId = ctx.browserContextId;
    const created = await cdp.send<{ targetId: string }>('Target.createTarget', {
      url: 'about:blank',
      browserContextId,
    });
    targetId = created.targetId;
    const attached = await cdp.send<{ sessionId: string }>('Target.attachToTarget', {
      targetId,
      flatten: true,
    });
    sessionId = attached.sessionId;
    collector = new LaneCollector(cdp, sessionId, server.origin);

    for (const method of ['Page.enable', 'Network.enable', 'Runtime.enable', 'Log.enable', 'Inspector.enable']) {
      await cdp.send(method, {}, sessionId);
    }
    const emu = await applyEmulation(cdp, sessionId, spec.profile);
    emulation.media = emu.media;
    if (emu.mediaError) emulation.mediaError = emu.mediaError;
    if (spec.preScript) {
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: spec.preScript }, sessionId);
    }

    serverLog = server.beginLane();
    const nav = await cdp.send<{ errorText?: string }>('Page.navigate', { url: server.origin + spec.path }, sessionId);
    if (typeof nav.errorText === 'string' && nav.errorText) {
      collector.networkErrors.push(`navigation: ${nav.errorText}`);
    }

    if (spec.kind === 'gate' || spec.kind === 'notice') {
      const deadline = Date.now() + 30000;
      let pageState: PageState | null = null;
      while (Date.now() < deadline) {
        const state = await tryEvaluate<PageState>(cdp, sessionId, PAGE_STATE_EXPR);
        if (state) {
          pageState = state;
          if (state.path === spec.expectPath && state.ready === 'complete') break;
        }
        await delay(100);
      }
      await delay(300);
      const finalPageState = (await tryEvaluate<PageState>(cdp, sessionId, PAGE_STATE_EXPR)) ?? pageState;

      if (!finalPageState) {
        check('page state readable', false, 'Runtime.evaluate returned no state');
      } else {
        finalState = {
          path: finalPageState.path,
          search: finalPageState.search,
          ready: finalPageState.ready,
        };
        check('final path is expected', finalPageState.path === spec.expectPath, `${finalPageState.path}${finalPageState.search}`);
        check('page title is Desktop Only', finalPageState.title === MOBILE_TITLE, finalPageState.title);
        check('mobile page has no scripts', finalPageState.scriptCount === 0, String(finalPageState.scriptCount));
        check('no game canvas on mobile page', !finalPageState.hasScene);
        check('no debug global on mobile page', !finalPageState.hasDebug);
        check('mobile heading present', finalPageState.h1 === 'Open GALETIDE on a computer', finalPageState.h1 ?? 'missing');

        const requests = collector.requestList(server.origin);
        const cdpGame = requests.filter((r) => isGameAsset(r.path));
        const srvGame = serverLog.filter((r) => isGameAsset(r.path));
        if (spec.kind === 'gate') {
          const initialPath = spec.path.split('?')[0] ?? spec.path;
          check(
            'initial document served 200',
            serverLog.some((r) => r.path === initialPath && r.status === 200),
            initialPath,
          );
          const bootLoaded = requests.some((r) => isBootAsset(r.path) && r.status === 200);
          check('gate boot chunk loaded 200', bootLoaded);
          check('zero game chunk requests (CDP)', cdpGame.length === 0, detailOrUndefined(cdpGame.map((r) => r.path)));
          check('zero game chunk requests (server)', srvGame.length === 0, detailOrUndefined(srvGame.map((r) => r.path)));
        } else {
          const assetRequests = requests.filter((r) => r.path.startsWith('/assets/'));
          const srvAssets = serverLog.filter((r) => r.path.startsWith('/assets/'));
          check('zero asset requests on /mobile (CDP)', assetRequests.length === 0, detailOrUndefined(assetRequests.map((r) => r.path)));
          check('zero asset requests on /mobile (server)', srvAssets.length === 0, detailOrUndefined(srvAssets.map((r) => r.path)));
        }
      }
    } else {
      const deadline = Date.now() + 30000;
      let gameState: GameState | null = null;
      let firstT: number | null = null;
      while (Date.now() < deadline) {
        const state = await tryEvaluate<GameState>(cdp, sessionId, GAME_STATE_EXPR);
        if (state) {
          gameState = state;
          if (
            state.path === spec.expectPath &&
            state.ready === 'complete' &&
            state.snapshot &&
            typeof state.snapshot.t === 'number'
          ) {
            firstT = state.snapshot.t;
            break;
          }
          if (state.path === '/mobile' && spec.expectPath !== '/mobile') break;
        }
        await delay(100);
      }
      let finalGameState = gameState;
      if (gameState?.snapshot) {
        await delay(350);
        const second = await tryEvaluate<GameState>(cdp, sessionId, GAME_STATE_EXPR);
        if (second) finalGameState = second;
      }

      if (!finalGameState) {
        check('game state readable', false, 'Runtime.evaluate returned no state');
      } else {
        finalState = { path: finalGameState.path, search: finalGameState.search, ready: finalGameState.ready };
        const snap = finalGameState.snapshot;
        snapshot = snap;
        check('final path is expected', finalGameState.path === spec.expectPath, `${finalGameState.path}${finalGameState.search}`);
        const expectedQuery = [`debug=1`, `seed=${SEED}`];
        if (spec.desktopOverride) expectedQuery.push('desktop=1');
        check(
          'query preserved',
          expectedQuery.every((part) => finalGameState.search.includes(part)),
          finalGameState.search,
        );
        const hooksOk =
          finalGameState.hooks !== null &&
          ['snapshot', 'perf', 'fx', 'fxEvent'].every((key) => finalGameState.hooks?.[key] === 'function');
        check('debug hooks present', hooksOk, JSON.stringify(finalGameState.hooks));
        check('debug snapshot exists', snap !== null);

        if (snap) {
          const expectedMode = spec.expectPath === '/run' ? 'run' : 'duel';
          check(`snapshot mode is ${expectedMode}`, snap.mode === expectedMode, String(snap.mode));
          check('snapshot seed matches', snap.seed === Number(SEED), String(snap.seed));
          check(
            'existing snapshot keys preserved',
            ['mode', 'seed', 'quality', 'device', 'phase', 't', 'sessionTime'].every((key) =>
              finalGameState.snapshotKeys.includes(key),
            ),
            finalGameState.snapshotKeys.join(','),
          );
          const t1 = firstT ?? -1;
          check('game loop advancing', typeof snap.t === 'number' && snap.t > t1, `t1=${t1} t2=${String(snap.t)}`);
          check(
            'quality snapshot present',
            !!snap.quality &&
              ['low', 'medium', 'high'].includes(String(snap.quality.tier)) &&
              typeof snap.quality.pref === 'string',
            snap.quality ? `tier=${String(snap.quality.tier)} pref=${String(snap.quality.pref)}` : 'missing',
          );
          check(
            'viewport matches emulation',
            !!snap.device &&
              snap.device.viewport.width === cfg.width &&
              snap.device.viewport.height === cfg.height &&
              snap.device.viewport.dpr === cfg.dpr,
            snap.device ? JSON.stringify(snap.device.viewport) : 'missing',
          );
          check(
            'maxTouchPoints matches profile',
            !!snap.device &&
              (cfg.touch > 0 ? snap.device.maxTouchPoints >= 1 : snap.device.maxTouchPoints === 0),
            snap.device ? String(snap.device.maxTouchPoints) : 'missing',
          );
          check(
            'screen matches emulation',
            !!snap.device && snap.device.screen.width === cfg.width && snap.device.screen.height === cfg.height,
            snap.device ? JSON.stringify(snap.device.screen) : 'missing',
          );
          check(
            'lowCores debug boolean',
            !!snap.device && typeof snap.device.lowCores === 'boolean',
            snap.device ? String(snap.device.lowCores) : 'missing',
          );
          if (cfg.touch > 0 && emulation.media) {
            check(
              'coarse pointer emulated',
              !!snap.device && snap.device.coarsePointer === true,
              snap.device ? String(snap.device.coarsePointer) : 'missing',
            );
          }
          if (spec.profile === 'desktop') {
            check(
              'coarse pointer false on desktop',
              !!snap.device && snap.device.coarsePointer === false,
              snap.device ? String(snap.device.coarsePointer) : 'missing',
            );
          }
          check(
            'gate debug fields',
            !!snap.device &&
              snap.device.gate.mobile === false &&
              snap.device.gate.desktopOverride === (spec.desktopOverride === true),
            snap.device ? JSON.stringify(snap.device.gate) : 'missing',
          );
          check(
            'bundle src points at duelMain chunk',
            !!snap.device &&
              typeof snap.device.bundle.src === 'string' &&
              /\/assets\/duelMain-[^/]+\.js$/.test(snap.device.bundle.src),
            snap.device ? String(snap.device.bundle.src) : 'missing',
          );
        }

        const requests = collector.requestList(server.origin);
        const gameJs = requests.filter((r) => isGameJs(r.path) && r.status === 200);
        const gameCss = requests.filter((r) => isGameCss(r.path) && r.status === 200);
        check('duelMain JS chunk loaded 200', gameJs.length > 0, detailOrUndefined(gameJs.map((r) => r.path)));
        check('duelMain CSS loaded 200', gameCss.length > 0, detailOrUndefined(gameCss.map((r) => r.path)));
      }
    }

    if (spec.scenario) {
      scenarioResult = await runScenario(cdp, sessionId, spec, check);
    }

    if (spec.screenshot) {
      try {
        const shot = await cdp.send<{ data?: string }>(
          'Page.captureScreenshot',
          { format: 'png', fromSurface: true, captureBeyondViewport: false },
          sessionId,
          20000,
        );
        const buf = Buffer.from(shot.data ?? '', 'base64');
        const isPng = buf.length > 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
        if (!isPng) throw new Error('screenshot was not a PNG');
        const width = buf.readUInt32BE(16);
        const height = buf.readUInt32BE(20);
        const expectedW = scenarioResult.screenshotWidth ?? cfg.width * cfg.dpr;
        const expectedH = scenarioResult.screenshotHeight ?? cfg.height * cfg.dpr;
        if (width !== expectedW || height !== expectedH) {
          throw new Error(`unexpected screenshot size ${width}x${height}, expected ${expectedW}x${expectedH}`);
        }
        const file = spec.screenshot;
        await writeFile(join(outDir, file), buf);
        screenshot = file;
        check('screenshot written', true, `${file} (${buf.length} bytes, ${width}x${height})`);
      } catch (err) {
        check('screenshot written', false, errorText(err));
      }
    }
  } catch (err) {
    check('lane completed without harness error', false, errorText(err));
  } finally {
    collector?.dispose();
    if (targetId) {
      try {
        await cdp.send('Target.closeTarget', { targetId }, undefined, 2000);
      } catch {
        // already gone
      }
    }
    if (browserContextId) {
      try {
        await cdp.send('Target.disposeBrowserContext', { browserContextId }, undefined, 2000);
      } catch {
        // already disposed
      }
    }
  }

  const requests = collector ? collector.requestList(server.origin) : [];
  const consoleErrors = collector ? [...collector.consoleErrors] : [];
  const exceptions = collector ? [...collector.exceptions] : [];
  const networkErrors = collector ? [...collector.networkErrors] : [];
  const crossOrigin = collector ? [...collector.crossOrigin] : [];
  const dialogs = collector ? [...collector.dialogs] : [];
  const crashes = collector ? [...collector.crashes] : [];

  check('no console errors', consoleErrors.length === 0, detailOrUndefined(consoleErrors));
  check('no uncaught exceptions', exceptions.length === 0, detailOrUndefined(exceptions));
  check('no failed requests', networkErrors.length === 0, detailOrUndefined(networkErrors));
  check('no cross-origin requests', crossOrigin.length === 0, detailOrUndefined(crossOrigin));
  check('no javascript dialogs', dialogs.length === 0, detailOrUndefined(dialogs));
  check('no target crashes', crashes.length === 0, detailOrUndefined(crashes));

  return {
    profile: spec.profile,
    url: spec.path,
    expectPath: spec.expectPath,
    final: finalState,
    emulation,
    checks,
    requests,
    serverRequests: serverLog.filter((r) => r.path !== '/favicon.ico'),
    consoleErrors,
    exceptions,
    networkErrors,
    crossOrigin,
    dialogs,
    crashes,
    snapshot,
    screenshot,
  };
}

// --- CLI -------------------------------------------------------------------

interface CliOptions {
  outDir: string;
  distDir: string;
  chrome: string | null;
  help: boolean;
}

class UsageError extends Error {}

function usageText(): string {
  return [
    'Usage: npm run check:smoke -- [options]',
    '',
    'Options:',
    `  --out <dir>      Evidence output directory (default: ${DEFAULT_OUT})`,
    `  --dist <dir>     Built static site to serve (default: ${DEFAULT_DIST}; run "npm run build" first)`,
    '  --chrome <path>  Chrome/Chromium binary (default: CHROME_PATH or system Chrome)',
    '  --help, -h       Show this help',
    '',
    'Lanes:',
    ...LANES.map((lane) => `  - ${lane.name}: ${lane.profile} ${lane.path} (expect ${lane.expectPath})`),
  ].join('\n');
}

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    outDir: DEFAULT_OUT,
    distDir: DEFAULT_DIST,
    chrome: null,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? '';
    if (arg === '--help' || arg === '-h') {
      options.help = true;
      continue;
    }
    if (arg === '--out' || arg === '--dist' || arg === '--chrome') {
      const value = argv[++i];
      if (!value) throw new UsageError(`${arg} needs a value`);
      if (arg === '--out') options.outDir = value;
      else if (arg === '--dist') options.distDir = value;
      else options.chrome = value;
      continue;
    }
    throw new UsageError(`unknown option: ${arg}`);
  }
  return options;
}

async function validateDist(distDir: string): Promise<void> {
  for (const file of ['index.html', 'duel.html', 'run.html', 'mobile.html', '404.html']) {
    try {
      await access(join(distDir, file));
    } catch {
      throw new Error(`missing ${join(distDir, file)} — run "npm run build" first`);
    }
  }
  let assets: string[];
  try {
    assets = await readdir(join(distDir, 'assets'));
  } catch {
    throw new Error(`missing ${join(distDir, 'assets')} — run "npm run build" first`);
  }
  if (!assets.some((name) => /^duelBoot-.*\.js$/.test(name))) {
    throw new Error(`no duelBoot-*.js in ${join(distDir, 'assets')} — run "npm run build" first`);
  }
  if (!assets.some((name) => /^duelMain-.*\.js$/.test(name))) {
    throw new Error(`no duelMain-*.js in ${join(distDir, 'assets')} — run "npm run build" first`);
  }
}

async function main(): Promise<number> {
  let options: CliOptions;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`browsersmoke: ${errorText(err)}`);
    console.error(usageText());
    return 2;
  }
  if (options.help) {
    console.log(usageText());
    return 0;
  }

  const outDir = resolve(options.outDir);
  let server: StaticServer | null = null;
  let chrome: ChromeHandle | null = null;
  let cleanupChrome: (() => Promise<void>) | null = null;
  let shuttingDown = false;
  const envInfo = (chromeProduct: string | null): Record<string, string | null> => ({
    node: process.version,
    chrome: chromeProduct,
    platform: `${process.platform}-${process.arch}`,
    headless: 'new',
    gpu: 'swiftshader',
  });
  const shutdown = async (): Promise<void> => {
    const closeChrome = chrome ? chrome.close : cleanupChrome;
    chrome = null;
    cleanupChrome = null;
    if (closeChrome) {
      try {
        await closeChrome();
      } catch (err) {
        console.error(`browsersmoke: cleanup warning: ${errorText(err)}`);
      }
    }
    if (server) {
      const activeServer = server;
      server = null;
      try {
        await activeServer.close();
      } catch (err) {
        console.error(`browsersmoke: cleanup warning: ${errorText(err)}`);
      }
    }
  };
  const onSignal = (signal: NodeJS.Signals): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    void shutdown().finally(() => process.exit(signal === 'SIGINT' ? 130 : 143));
  };
  const onCrash = (err: unknown): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.error(`browsersmoke: fatal: ${errorText(err)}`);
    void shutdown()
      .catch(() => undefined)
      .finally(() => process.exit(1));
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  process.on('uncaughtException', onCrash);
  process.on('unhandledRejection', onCrash);

  const lanes: Record<string, LaneRecord> = {};
  let passed = 0;
  let failed = 0;
  let exitCode = 0;
  try {
    await mkdir(outDir, { recursive: true });
    await rm(join(outDir, 'smoke.json'), { force: true });
    for (const spec of LANES) await rm(join(outDir, spec.screenshot), { force: true });
    const distDir = resolve(options.distDir);
    const chromePath = await findChrome(options.chrome);
    await validateDist(distDir);
    server = await startStaticServer(distDir);
    const launched = await launchChrome(chromePath, (cleanup) => {
      cleanupChrome = cleanup;
    });
    if (shuttingDown) {
      try {
        await launched.close();
      } catch {
        // cleanup already in progress
      }
      return 130;
    }
    chrome = launched;
    for (const spec of LANES) {
      if (shuttingDown) return 130;
      const lane = await runLane(launched.cdp, server, outDir, spec);
      if (shuttingDown) return 130;
      lanes[spec.name] = lane;
      for (const c of lane.checks) {
        if (c.ok) passed++;
        else failed++;
      }
    }
    if (shuttingDown) return 130;

    const totalConsole = Object.values(lanes).reduce((sum, lane) => sum + lane.consoleErrors.length, 0);
    const totalExceptions = Object.values(lanes).reduce((sum, lane) => sum + lane.exceptions.length, 0);
    const report = {
      env: envInfo(launched.version.product),
      lanes,
      summary: {
        checks: passed + failed,
        passed,
        failed,
        consoleErrors: totalConsole,
        exceptions: totalExceptions,
      },
    };
    await writeFile(join(outDir, 'smoke.json'), `${JSON.stringify(report, null, 2)}\n`);
    console.log(
      `browsersmoke: ${passed}/${passed + failed} checks passed, ${totalConsole} console errors, ${totalExceptions} exceptions`,
    );
    for (const [name, lane] of Object.entries(lanes)) {
      const bad = lane.checks.filter((c) => !c.ok);
      if (bad.length === 0) {
        console.log(`  PASS ${name}`);
        continue;
      }
      console.log(`  FAIL ${name} (${bad.length})`);
      for (const c of bad) console.log(`    - ${c.name}${c.detail ? `: ${c.detail}` : ''}`);
    }
    console.log(`browsersmoke: evidence -> ${join(outDir, 'smoke.json')}`);
    exitCode = failed > 0 || totalConsole > 0 || totalExceptions > 0 ? 1 : 0;
  } catch (err) {
    if (shuttingDown) return 130;
    const message = errorText(err);
    console.error(`browsersmoke: fatal: ${message}`);
    const totalConsole = Object.values(lanes).reduce((sum, lane) => sum + lane.consoleErrors.length, 0);
    const totalExceptions = Object.values(lanes).reduce((sum, lane) => sum + lane.exceptions.length, 0);
    const fatalReport = {
      env: envInfo(chrome ? chrome.version.product : null),
      lanes,
      summary: {
        checks: passed + failed + 1,
        passed,
        failed: failed + 1,
        consoleErrors: totalConsole,
        exceptions: totalExceptions,
      },
      error: message,
    };
    try {
      await writeFile(join(outDir, 'smoke.json'), `${JSON.stringify(fatalReport, null, 2)}\n`);
    } catch (writeErr) {
      console.error(`browsersmoke: could not write smoke.json: ${errorText(writeErr)}`);
    }
    exitCode = 1;
  } finally {
    await shutdown();
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    process.off('uncaughtException', onCrash);
    process.off('unhandledRejection', onCrash);
  }
  return exitCode;
}

void main().then((code) => {
  process.exitCode = code;
});
