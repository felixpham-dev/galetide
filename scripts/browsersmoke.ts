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

type ProfileName = 'phone' | 'desktop';
type LaneKind = 'gate' | 'game' | 'notice';

interface LaneSpec {
  name: string;
  kind: LaneKind;
  profile: ProfileName;
  path: string;
  expectPath: string;
  screenshot: string;
  desktopOverride?: boolean;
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
  if (profile === 'phone') {
    return {
      ua: PHONE_UA,
      width: 390,
      height: 844,
      dpr: 3,
      mobile: true,
      touch: 5,
      platform: 'Linux armv8l',
      orientation: { type: 'portraitPrimary', angle: 0 },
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

interface DebugSnapshotLite {
  mode: string;
  seed: number;
  t: number;
  phase: string;
  paused: boolean;
  countdown: number;
  quality?: DebugQuality;
  device?: DebugDevice;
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
    },
  };
})()`;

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
          check('snapshot mode is duel', snap.mode === 'duel', String(snap.mode));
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
              (spec.profile === 'phone' ? snap.device.maxTouchPoints >= 1 : snap.device.maxTouchPoints === 0),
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
          if (spec.profile === 'phone' && emulation.media) {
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
        const expectedW = cfg.width * cfg.dpr;
        const expectedH = cfg.height * cfg.dpr;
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
    chrome = await launchChrome(chromePath, (cleanup) => {
      cleanupChrome = cleanup;
    });
    for (const spec of LANES) {
      const lane = await runLane(chrome.cdp, server, outDir, spec);
      lanes[spec.name] = lane;
      for (const c of lane.checks) {
        if (c.ok) passed++;
        else failed++;
      }
    }

    const totalConsole = Object.values(lanes).reduce((sum, lane) => sum + lane.consoleErrors.length, 0);
    const totalExceptions = Object.values(lanes).reduce((sum, lane) => sum + lane.exceptions.length, 0);
    const report = {
      env: envInfo(chrome.version.product),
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
