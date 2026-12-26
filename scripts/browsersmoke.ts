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

type ProfileName =
  | 'phone'
  | 'phone-landscape'
  | 'phone-small'
  | 'phone-430'
  | 'phone-568'
  | 'phone-932'
  | 'tablet'
  | 'tablet-landscape'
  | 'desktop';
type LaneKind = 'gate' | 'game' | 'notice';
type M1Scenario =
  | 'layout'
  | 'duel-touch'
  | 'standard-reset'
  | 'run-touch'
  | 'rotation'
  | 'desktop-input'
  | 'rotate-portrait'
  | 'rotate-duel'
  | 'rotate-run'
  | 'lifecycle'
  | 'resize'
  | 'matrix-small'
  | 'matrix-portrait'
  | 'matrix-large'
  | 'a11y'
  | 'desktop-a11y'
  | 'result-a11y'
  | 'refit-a11y';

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
    profile: 'phone-landscape',
    path: `/duel?debug=1&desktop=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm1-duel-standard-844x390.png',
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
    screenshot: 'm1-duel-rotate-320x568.png',
    desktopOverride: true,
    scenario: 'rotate-portrait',
    preScript: "try { localStorage.setItem('galetide.duel.casual.v1', '0'); } catch {}",
  },
  {
    name: 'm1-tablet-touch',
    kind: 'game',
    profile: 'tablet',
    path: `/duel?debug=1&desktop=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm1-duel-rotate-768x1024.png',
    desktopOverride: true,
    scenario: 'rotate-portrait',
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
  {
    name: 'm2-rotate-duel',
    kind: 'game',
    profile: 'phone',
    path: `/duel?debug=1&desktop=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm2-duel-rotate-390x844.png',
    desktopOverride: true,
    scenario: 'rotate-duel',
  },
  {
    name: 'm2-rotate-run',
    kind: 'game',
    profile: 'phone-landscape',
    path: `/run?debug=1&desktop=1&seed=${SEED}`,
    expectPath: '/run',
    screenshot: 'm2-run-resume-844x390.png',
    desktopOverride: true,
    scenario: 'rotate-run',
  },
  {
    name: 'm2-lifecycle',
    kind: 'game',
    profile: 'phone-landscape',
    path: `/duel?debug=1&desktop=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm2-lifecycle-844x390.png',
    desktopOverride: true,
    scenario: 'lifecycle',
  },
  {
    name: 'm2-resize',
    kind: 'game',
    profile: 'phone-landscape',
    path: `/duel?debug=1&desktop=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm2-resize-1024x768.png',
    desktopOverride: true,
    scenario: 'resize',
    preScript: "try { localStorage.setItem('galetide.duel.casual.v1', '0'); } catch {}",
  },
  {
    name: 'm2-matrix-568',
    kind: 'game',
    profile: 'phone-568',
    path: `/duel?debug=1&desktop=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm2-matrix-568x320.png',
    desktopOverride: true,
    scenario: 'matrix-small',
    preScript: "try { localStorage.setItem('galetide.duel.casual.v1', '0'); } catch {}",
  },
  {
    name: 'm2-matrix-430',
    kind: 'game',
    profile: 'phone-430',
    path: `/duel?debug=1&desktop=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm2-matrix-430x932.png',
    desktopOverride: true,
    scenario: 'matrix-portrait',
    preScript: "try { localStorage.setItem('galetide.duel.casual.v1', '0'); } catch {}",
  },
  {
    name: 'm2-matrix-932',
    kind: 'game',
    profile: 'phone-932',
    path: `/duel?debug=1&desktop=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm2-matrix-932x430.png',
    desktopOverride: true,
    scenario: 'matrix-large',
    preScript: "try { localStorage.setItem('galetide.duel.casual.v1', '0'); } catch {}",
  },
  {
    name: 'm2-a11y',
    kind: 'game',
    profile: 'phone-landscape',
    path: `/duel?debug=1&desktop=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm2-a11y-844x390.png',
    desktopOverride: true,
    scenario: 'a11y',
    preScript: "try { localStorage.setItem('galetide.duel.casual.v1', '0'); } catch {}",
  },
  {
    name: 'm2-desktop-a11y',
    kind: 'game',
    profile: 'desktop',
    path: `/duel?debug=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm2-desktop-a11y-1280x720.png',
    scenario: 'desktop-a11y',
  },
  {
    name: 'm2-result-a11y',
    kind: 'game',
    profile: 'phone-landscape',
    path: `/duel?debug=1&desktop=1&seed=${SEED}`,
    expectPath: '/duel',
    screenshot: 'm2-result-a11y-844x390.png',
    desktopOverride: true,
    scenario: 'result-a11y',
    preScript: "try { localStorage.setItem('galetide.duel.casual.v1', '0'); } catch {}",
  },
  {
    name: 'm2-refit-a11y',
    kind: 'game',
    profile: 'phone-landscape',
    path: `/run?debug=1&desktop=1&seed=${SEED}`,
    expectPath: '/run',
    screenshot: 'm2-refit-a11y-844x390.png',
    desktopOverride: true,
    scenario: 'refit-a11y',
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
      'phone-430': { width: 430, height: 932, dpr: 3, landscape: false },
      'phone-568': { width: 568, height: 320, dpr: 2, landscape: true },
      'phone-932': { width: 932, height: 430, dpr: 3, landscape: true },
      tablet: { width: 768, height: 1024, dpr: 2, landscape: false },
      'tablet-landscape': { width: 1024, height: 768, dpr: 2, landscape: true },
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
  layout?: LayoutState;
  lifecycle?: LifecycleState;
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
      layout: s.layout,
      lifecycle: s.lifecycle,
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

interface LayoutState {
  orientation: string;
  portrait: boolean;
  width: number;
  height: number;
  source: string;
  visualViewport: { width: number; height: number; scale: number } | null;
  canvas: { width: number; height: number; clientWidth: number; clientHeight: number };
  renderer: { width: number; height: number; pixelRatio: number };
  cameraAspect: number;
  resizeCount: number;
}

interface LifecycleState {
  autoPaused: boolean;
  pauseReason: string | null;
  lastAutoPauseReason: string | null;
  rotateOverlay: boolean;
  resumePrompt: boolean;
  modal: string | null;
  inertCount: number;
  activeElement: string | null;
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
  layout: LayoutState;
  lifecycle: LifecycleState;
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
    layout: s.layout,
    lifecycle: s.lifecycle,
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

// SwiftShader frames can delay two real CDP taps past the 1500ms confirm window;
// the first tap still uses real touch, the confirm tap uses the same DOM event path in-page.
async function tapRestartConfirm(cdp: CdpClient, sessionId: string): Promise<void> {
  await evaluate(
    cdp,
    sessionId,
    `(() => {
      const btn = document.getElementById('touch-restart');
      if (!btn) return;
      const init = { pointerId: 77, pointerType: 'touch', button: 0, buttons: 1, bubbles: true, cancelable: true };
      btn.dispatchEvent(new PointerEvent('pointerdown', init));
      btn.dispatchEvent(new PointerEvent('pointerup', { ...init, buttons: 0 }));
    })()`,
  );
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

async function dispatchMouseMove(
  cdp: CdpClient,
  sessionId: string,
  at: { x: number; y: number },
): Promise<void> {
  await cdp.send(
    'Input.dispatchMouseEvent',
    {
      type: 'mouseMoved',
      x: Math.round(at.x),
      y: Math.round(at.y),
      button: 'none',
      buttons: 0,
      pointerType: 'mouse',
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

function checkTouchHudClear(
  check: (name: string, ok: boolean, detail?: string) => void,
  prefix: string,
  ui: UiMetrics,
): void {
  const top = unionRect([
    ui.rects.topPause,
    ui.rects.topCam,
    ui.rects.topReset,
    ui.rects.topRestart,
  ]);
  check(
    `${prefix}: touch top clear of hull HUD`,
    !rectsOverlap(top, ui.rects.hulls),
    `top=${JSON.stringify(top)} hulls=${JSON.stringify(ui.rects.hulls)}`,
  );
  check(
    `${prefix}: touch top clear of run bar`,
    !rectsOverlap(top, ui.rects.runHud),
    `top=${JSON.stringify(top)} runHud=${JSON.stringify(ui.rects.runHud)}`,
  );
  check(
    `${prefix}: bottom touch clear of bottom HUD`,
    !rectsOverlap(ui.rects.left, ui.rects.bottom) && !rectsOverlap(ui.rects.fire, ui.rects.bottom),
    `left=${JSON.stringify(ui.rects.left)} fire=${JSON.stringify(ui.rects.fire)} bottom=${JSON.stringify(ui.rects.bottom)}`,
  );
  check(
    `${prefix}: bottom touch clear of fire charge`,
    !rectsOverlap(ui.rects.left, ui.rects.fireCharge) &&
      !rectsOverlap(ui.rects.fire, ui.rects.fireCharge),
    `left=${JSON.stringify(ui.rects.left)} fire=${JSON.stringify(ui.rects.fire)} charge=${JSON.stringify(ui.rects.fireCharge)}`,
  );
}

function checkFontsMin(
  check: (name: string, ok: boolean, detail?: string) => void,
  prefix: string,
  ui: UiMetrics,
  keys: string[],
  min = 12,
): void {
  const entries: Record<string, number | null> = {};
  let ok = true;
  for (const key of keys) {
    const value = ui.fonts[key] ?? null;
    entries[key] = value;
    if (typeof value !== 'number' || value < min) ok = false;
  }
  check(`${prefix}: text >= ${min}px`, ok, JSON.stringify(entries));
}

function checkPauseOverlay(
  check: (name: string, ok: boolean, detail?: string) => void,
  prefix: string,
  ui: UiMetrics,
  expectTouch: boolean,
  includeCasual = true,
): void {
  const vp = ui.viewport;
  const panel = ui.rects.pausePanel;
  check(
    `${prefix}: pause panel within viewport`,
    !!panel &&
      panel.visible &&
      panel.x >= -0.5 &&
      panel.y >= -0.5 &&
      panel.x + panel.w <= vp.w + 0.5 &&
      panel.y + panel.h <= vp.h + 0.5,
    panel ? JSON.stringify(panel) : 'missing',
  );
  check(
    `${prefix}: pause panel scrollable`,
    !!panel && (panel.overflowY === 'auto' || panel.overflowY === 'scroll'),
    panel ? `overflowY=${panel.overflowY} scroll=${panel.scrollHeight}/${panel.clientHeight}` : 'missing',
  );
  const keys = includeCasual ? ['resume', 'settingCasual', 'qualityAuto'] : ['resume', 'qualityAuto'];
  const targets: Array<[string, number, number, boolean]> = [];
  for (const key of keys) {
    const r = ui.rects[key];
    targets.push([key, r?.w ?? 0, r?.h ?? 0, r?.visible === true]);
  }
  const sound = ui.rects.soundRange;
  targets.push(['soundRange', sound?.w ?? 0, sound?.h ?? 0, sound?.visible === true]);
  if (expectTouch) {
    check(
      `${prefix}: pause targets >=44px`,
      targets.every(([, w, h, visible]) => visible && w >= 44 && h >= 44),
      JSON.stringify(targets),
    );
  } else {
    check(
      `${prefix}: pause targets visible`,
      targets.every(([, w, h, visible]) => visible && w > 0 && h > 0),
      JSON.stringify(targets),
    );
  }
  if (expectTouch) {
    check(
      `${prefix}: pause help shows touch copy`,
      ui.styles.helpTouchHidden === false && ui.styles.helpKeyboardHidden === true,
      JSON.stringify({ touchHidden: ui.styles.helpTouchHidden, keyboardHidden: ui.styles.helpKeyboardHidden }),
    );
  } else {
    check(
      `${prefix}: pause help shows keyboard copy`,
      ui.styles.helpTouchHidden === true && ui.styles.helpKeyboardHidden === false,
      JSON.stringify({ touchHidden: ui.styles.helpTouchHidden, keyboardHidden: ui.styles.helpKeyboardHidden }),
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

const UI_METRICS_EXPR = `(() => {
  const rect = (sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const b = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return {
      x: b.left,
      y: b.top,
      w: b.width,
      h: b.height,
      visible: cs.display !== 'none' && cs.visibility !== 'hidden' && b.width > 0 && b.height > 0,
      overflowY: cs.overflowY,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
    };
  };
  const font = (sel) => {
    const el = document.querySelector(sel);
    return el ? parseFloat(getComputedStyle(el).fontSize) : null;
  };
  const helpTouch = document.querySelector('.help-touch');
  const helpKeyboard = document.querySelector('.help-keyboard');
  const controls = document.querySelector('.duel-controls');
  return {
    viewport: { w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio },
    rects: {
      hulls: rect('.duel-hulls'),
      runHud: rect('#run-hud'),
      bottom: rect('.duel-bottom'),
      fireCharge: rect('#fire-charge'),
      toast: rect('#duel-toast'),
      topPause: rect('#touch-pause'),
      topCam: rect('#touch-camera'),
      topReset: rect('#touch-camera-reset'),
      topRestart: rect('#touch-restart'),
      left: rect('.touch-left'),
      throttle: rect('#touch-throttle'),
      casual: rect('#touch-casual-controls'),
      fire: rect('#touch-fire'),
      pausePanel: rect('#duel-pause .panel'),
      resume: rect('#resume-btn'),
      skipPractice: rect('#skip-practice-btn'),
      settingCasual: rect('#setting-casual'),
      qualityAuto: rect('#quality-auto'),
      soundRange: rect('#sound-range'),
      rotatePanel: rect('#rotate-overlay .panel'),
      rotateBtn: rect('#rotate-pause-btn'),
      rotateTitle: rect('#rotate-title'),
      resultPanel: rect('#duel-result .panel'),
      duelAgain: rect('#duel-again'),
      shareBtn: rect('#share-btn'),
      postcardBtn: rect('#postcard-btn'),
      runLink: rect('#duel-run-link'),
      refitPanel: rect('#run-refit .panel'),
      refitRepair: rect('#refit-repair'),
      refitQuick: rect('#refit-quick'),
      refitPlated: rect('#refit-plated'),
      refitHelm: rect('#refit-helm'),
    },
    fonts: {
      touchBtn: font('#touch-fire'),
      topBtn: font('#touch-pause'),
      hullLabel: font('.duel-hulls .label'),
      hullValue: font('.duel-hulls .value'),
      broadsideLabel: font('.broadside .label'),
      sideState: font('.side-state'),
      runHud: font('#run-hud'),
      pauseControlsTouch: font('#pause-controls .help-touch p'),
      pauseControlsKeyboard: font('#pause-controls .help-keyboard p'),
      pauseLabel: font('.pause-label'),
      segBtn: font('.seg-btn'),
      rotateDesc: font('#rotate-desc'),
      rotateTitle: font('#rotate-title'),
      rotateBtn: font('#rotate-pause-btn'),
      resultTitle: font('#duel-result-title'),
      resultStatus: font('#duel-result .status.help-touch'),
      resultRunOffer: font('#duel-result .run-offer'),
      resultRunLink: font('#duel-result .run-offer a'),
      resultResCaptain: font('#duel-result .res-captain'),
      resultResDaily: font('#duel-result .res-daily'),
      resultResChallenge: font('#duel-result .res-challenge'),
      refitSpan: font('.refit-btn span'),
      refitStrong: font('.refit-btn strong'),
      fireChargeLabel: font('.fire-charge-label'),
      fuseWarning: font('.fuse-warning'),
      markerDist: font('#enemy-marker .marker-dist'),
    },
    styles: {
      controlsDisplay: controls ? getComputedStyle(controls).display : null,
      helpTouchHidden: helpTouch ? helpTouch.hidden || getComputedStyle(helpTouch).display === 'none' : null,
      helpKeyboardHidden: helpKeyboard ? helpKeyboard.hidden || getComputedStyle(helpKeyboard).display === 'none' : null,
      srStatus: document.getElementById('sr-status')?.textContent ?? '',
      srStatusInert: !!document.getElementById('sr-status')?.closest('[inert]'),
      resultHelpTouch: (() => {
        const el = document.querySelector('#duel-result .status.help-touch');
        if (!el) return null;
        const cs = getComputedStyle(el);
        return {
          display: cs.display,
          hidden: el.hidden,
          text: (el.textContent ?? '').trim(),
        };
      })(),
      resultHelpKeyboard: (() => {
        const el = document.querySelector('#duel-result .status.help-keyboard');
        if (!el) return null;
        const cs = getComputedStyle(el);
        return { display: cs.display, hidden: el.hidden };
      })(),
    },
  };
})()`;

interface UiRect extends TouchRect {
  overflowY?: string;
  scrollHeight?: number;
  clientHeight?: number;
}

interface UiMetrics {
  viewport: { w: number; h: number; dpr: number };
  rects: Record<string, UiRect | null>;
  fonts: Record<string, number | null>;
  styles: Record<string, unknown>;
}

async function readUi(cdp: CdpClient, sessionId: string): Promise<UiMetrics | null> {
  return (await tryEvaluate<UiMetrics>(cdp, sessionId, UI_METRICS_EXPR)) ?? null;
}

function rectsOverlap(a: TouchRect | null | undefined, b: TouchRect | null | undefined): boolean {
  if (!a || !b || !a.visible || !b.visible) return false;
  return a.x < b.x + b.w - 1 && a.x + a.w > b.x + 1 && a.y < b.y + b.h - 1 && a.y + a.h > b.y + 1;
}

function unionRect(rects: Array<TouchRect | null | undefined>): TouchRect | null {
  const visible = rects.filter((r): r is TouchRect => !!r && r.visible);
  if (visible.length === 0) return null;
  const x = Math.min(...visible.map((r) => r.x));
  const y = Math.min(...visible.map((r) => r.y));
  const right = Math.max(...visible.map((r) => r.x + r.w));
  const bottom = Math.max(...visible.map((r) => r.y + r.h));
  return { x, y, w: right - x, h: bottom - y, visible: true };
}

function rectInsideViewport(r: TouchRect | null | undefined, viewport: { w: number; h: number }): boolean {
  if (!r || !r.visible) return false;
  return r.x >= -0.5 && r.y >= -0.5 && r.x + r.w <= viewport.w + 0.5 && r.y + r.h <= viewport.h + 0.5;
}

async function waitForState(
  cdp: CdpClient,
  sessionId: string,
  predicate: (s: FullGameState) => boolean,
  timeoutMs = 4000,
): Promise<FullGameState | null> {
  const deadline = Date.now() + timeoutMs;
  let state: FullGameState | null = null;
  while (Date.now() < deadline) {
    state = await readFullState(cdp, sessionId);
    if (state && predicate(state)) return state;
    await delay(60);
  }
  return state;
}

async function setViewport(
  cdp: CdpClient,
  sessionId: string,
  width: number,
  height: number,
  dpr: number,
  dispatchOrientation = true,
): Promise<void> {
  const landscape = width >= height;
  await cdp.send(
    'Emulation.setDeviceMetricsOverride',
    {
      width,
      height,
      deviceScaleFactor: dpr,
      mobile: true,
      screenWidth: width,
      screenHeight: height,
      screenOrientation: { type: landscape ? 'landscapePrimary' : 'portraitPrimary', angle: landscape ? 90 : 0 },
    },
    sessionId,
    5000,
  );
  if (dispatchOrientation) {
    await evaluate(cdp, sessionId, "window.dispatchEvent(new Event('orientationchange'))");
  }
}

async function pressTab(cdp: CdpClient, sessionId: string, shift = false): Promise<void> {
  const modifiers = shift ? 8 : 0;
  await cdp.send(
    'Input.dispatchKeyEvent',
    { type: 'keyDown', code: 'Tab', key: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9, modifiers },
    sessionId,
    5000,
  );
  await cdp.send(
    'Input.dispatchKeyEvent',
    { type: 'keyUp', code: 'Tab', key: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9, modifiers },
    sessionId,
    5000,
  );
}

async function dispatchBlur(cdp: CdpClient, sessionId: string): Promise<void> {
  await evaluate(cdp, sessionId, "window.dispatchEvent(new Event('blur'))");
}

async function setSyntheticHidden(cdp: CdpClient, sessionId: string, hidden: boolean): Promise<void> {
  await evaluate(
    cdp,
    sessionId,
    `(() => {
      if (${hidden}) Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      else delete document.hidden;
      document.dispatchEvent(new Event('visibilitychange'));
    })()`,
  );
}

async function probeSafeArea(
  cdp: CdpClient,
  sessionId: string,
): Promise<{ supported: boolean; env?: { top: number; right: number; bottom: number; left: number }; error?: string }> {
  try {
    await cdp.send(
      'Emulation.setSafeAreaInsetsOverride',
      { insets: { top: 30, left: 44, bottom: 20, right: 44 } },
      sessionId,
      1500,
    );
    const env = await evaluate<{ top: number; right: number; bottom: number; left: number }>(
      cdp,
      sessionId,
      `(() => {
        const d = document.createElement('div');
        d.style.cssText = 'position:fixed;inset:0;pointer-events:none;visibility:hidden;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);';
        document.body.appendChild(d);
        const cs = getComputedStyle(d);
        const out = {
          top: parseFloat(cs.paddingTop),
          right: parseFloat(cs.paddingRight),
          bottom: parseFloat(cs.paddingBottom),
          left: parseFloat(cs.paddingLeft),
        };
        d.remove();
        return out;
      })()`,
    );
    return { supported: !!env, env: env ?? undefined };
  } catch (err) {
    return { supported: false, error: errorText(err) };
  }
}

async function clearSafeArea(cdp: CdpClient, sessionId: string): Promise<void> {
  try {
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: {} }, sessionId, 1500);
  } catch {
    // older Chrome without safe-area override
  }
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
    // Back-to-back touch events keep the tap under the 450ms double threshold on SwiftShader.
    await touchTap(cdp, sessionId, fire, 0);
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
      await dispatchBlur(cdp, sessionId);
      const afterBlur = await waitForState(
        cdp,
        sessionId,
        (s) => s.paused && s.lifecycle.pauseReason === 'blur',
      );
      await sendTouch(cdp, sessionId, 'touchEnd', []);
      await delay(60);
      const afterBlurCleanup = await readFullState(cdp, sessionId);
      check(
        'standard: window blur auto-pauses and clears held steer',
        !!beforeBlur &&
          beforeBlur.touch.steer === 1 &&
          !!afterBlur &&
          !!afterBlurCleanup &&
          afterBlurCleanup.paused === true &&
          afterBlurCleanup.lifecycle.pauseReason === 'blur' &&
          afterBlurCleanup.lifecycle.autoPaused === true &&
          afterBlurCleanup.lifecycle.modal === 'duel-pause' &&
          afterBlurCleanup.touch.overlay === false &&
          afterBlurCleanup.touch.steer === 0 &&
          afterBlurCleanup.touch.controls.length === 0 &&
          afterBlurCleanup.touch.pointers === 0,
        afterBlurCleanup
          ? JSON.stringify({
              paused: afterBlurCleanup.paused,
              lifecycle: afterBlurCleanup.lifecycle,
              touch: afterBlurCleanup.touch,
            })
          : 'missing',
      );
      await evaluate(cdp, sessionId, "document.getElementById('resume-btn')?.click()");
      await waitForState(cdp, sessionId, (s) => !s.paused);
      await delay(80);
      const resumedBlurState = await readFullState(cdp, sessionId);
      check(
        'standard: resume after blur restores touch overlay',
        !!resumedBlurState &&
          resumedBlurState.paused === false &&
          resumedBlurState.touch.overlay === true &&
          resumedBlurState.lifecycle.modal === null,
        resumedBlurState
          ? JSON.stringify({ paused: resumedBlurState.paused, overlay: resumedBlurState.touch.overlay, lifecycle: resumedBlurState.lifecycle })
          : 'missing',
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
      await delay(60);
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
      await tapRestartConfirm(cdp, sessionId);
      await delay(80);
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
    await delay(60);
    const armed = await readFullState(cdp, sessionId);
    await tapRestartConfirm(cdp, sessionId);
    await delay(80);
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
    const initial = await waitForState(
      cdp,
      sessionId,
      (s) => s.paused && s.lifecycle.rotateOverlay && s.layout.portrait,
    );
    const layoutPortrait = await readLayout(cdp, sessionId);
    const uiPortrait = await readUi(cdp, sessionId);
    check(
      'rotation: portrait auto-pauses with rotate overlay',
      !!initial &&
        initial.paused === true &&
        initial.lifecycle.pauseReason === 'rotate' &&
        initial.lifecycle.rotateOverlay === true &&
        initial.lifecycle.modal === 'rotate-overlay',
      initial ? JSON.stringify({ paused: initial.paused, lifecycle: initial.lifecycle }) : 'missing',
    );
    check(
      'rotation: portrait overlay hides touch controls',
      !!layoutPortrait &&
        layoutPortrait.scrollWidth <= layoutPortrait.viewport.w &&
        (layoutPortrait.root?.hidden === true || layoutPortrait.root?.display === 'none') &&
        !!uiPortrait &&
        rectInsideViewport(uiPortrait.rects.rotateBtn, uiPortrait.viewport) &&
        (uiPortrait.rects.rotateBtn?.h ?? 0) >= 44,
      uiPortrait ? JSON.stringify(uiPortrait.rects.rotateBtn) : 'missing',
    );

    await setViewport(cdp, sessionId, 844, 390, 3, true);
    const rotated = await waitForState(
      cdp,
      sessionId,
      (s) =>
        s.layout.width === 844 &&
        s.layout.height === 390 &&
        s.lifecycle.rotateOverlay === false &&
        s.lifecycle.modal === 'duel-pause',
    );
    check(
      'rotation: landscape keeps paused with resume prompt',
      !!rotated &&
        rotated.paused === true &&
        rotated.lifecycle.pauseReason === 'rotate' &&
        rotated.lifecycle.resumePrompt === true &&
        rotated.lifecycle.modal === 'duel-pause' &&
        rotated.lifecycle.activeElement === 'resume-btn',
      rotated ? JSON.stringify({ paused: rotated.paused, lifecycle: rotated.lifecycle }) : 'missing',
    );
    await evaluate(cdp, sessionId, "document.getElementById('resume-btn')?.click()");
    const resumed = await waitForState(cdp, sessionId, (s) => !s.paused && s.touch.overlay);
    await delay(200);
    const layout = await readLayout(cdp, sessionId);
    check(
      'rotation: resume after landscape resumes game',
      !!resumed && resumed.paused === false && resumed.lifecycle.modal === null,
      resumed ? JSON.stringify({ paused: resumed.paused, lifecycle: resumed.lifecycle }) : 'missing',
    );
    check(
      'rotation: viewport rotated to 844x390',
      !!layout && layout.viewport.w === 844 && layout.viewport.h === 390,
      layout ? JSON.stringify(layout.viewport) : 'missing',
    );
    checkLayout(check, 'rotation-landscape', layout, 'standard');
    return { screenshotWidth: 844 * 3, screenshotHeight: 390 * 3 };
  }

  if (scenario === 'rotate-portrait') {
    const state = await waitForState(
      cdp,
      sessionId,
      (s) => s.paused && s.lifecycle.rotateOverlay && s.lifecycle.modal === 'rotate-overlay',
    );
    const ui = await readUi(cdp, sessionId);
    const layout = await readLayout(cdp, sessionId);
    check(
      'rotate-portrait: auto-paused in portrait',
      !!state &&
        state.paused === true &&
        state.lifecycle.pauseReason === 'rotate' &&
        state.lifecycle.autoPaused === true,
      state ? JSON.stringify(state.lifecycle) : 'missing',
    );
    check(
      'rotate-portrait: rotate dialog active with inert backdrop',
      !!state &&
        state.lifecycle.rotateOverlay === true &&
        state.lifecycle.modal === 'rotate-overlay' &&
        state.lifecycle.inertCount > 0 &&
        state.lifecycle.activeElement === 'rotate-pause-btn',
      state ? JSON.stringify(state.lifecycle) : 'missing',
    );
    check(
      'rotate-portrait: touch controls hidden and no overflow',
      !!state &&
        state.touch.overlay === false &&
        !!layout &&
        layout.scrollWidth <= layout.viewport.w &&
        (layout.root?.hidden === true || layout.root?.display === 'none'),
      layout ? JSON.stringify({ scrollWidth: layout.scrollWidth, root: layout.root }) : 'missing',
    );
    const panel = ui?.rects.rotatePanel;
    const btn = ui?.rects.rotateBtn;
    check(
      'rotate-portrait: rotate panel and button fit viewport',
      !!ui &&
        rectInsideViewport(panel, ui.viewport) &&
        rectInsideViewport(btn, ui.viewport) &&
        (btn?.w ?? 0) >= 44 &&
        (btn?.h ?? 0) >= 44,
      ui ? JSON.stringify({ panel, btn }) : 'missing',
    );
    if (ui) {
      checkFontsMin(check, 'rotate-portrait', ui, ['rotateTitle', 'rotateDesc', 'rotateBtn']);
      check(
        'rotate-portrait: live status announces rotation pause outside inert',
        typeof ui.styles.srStatus === 'string' &&
          ui.styles.srStatus.includes('Rotate device') &&
          ui.styles.srStatusInert === false,
        JSON.stringify({ sr: ui.styles.srStatus, inert: ui.styles.srStatusInert }),
      );
    }
    return {};
  }

  if (scenario === 'rotate-duel') {
    const pausedPortrait = await waitForState(
      cdp,
      sessionId,
      (s) => s.paused && s.lifecycle.rotateOverlay && s.lifecycle.modal === 'rotate-overlay',
    );
    check(
      'rotate-duel: portrait auto-pauses with rotate overlay',
      !!pausedPortrait &&
        pausedPortrait.lifecycle.pauseReason === 'rotate' &&
        pausedPortrait.lifecycle.autoPaused === true &&
        pausedPortrait.lifecycle.inertCount > 0 &&
        pausedPortrait.lifecycle.activeElement === 'rotate-pause-btn',
      pausedPortrait ? JSON.stringify(pausedPortrait.lifecycle) : 'missing',
    );
    check(
      'rotate-duel: touch overlay hidden under rotate overlay',
      !!pausedPortrait && pausedPortrait.touch.overlay === false,
      pausedPortrait ? String(pausedPortrait.touch.overlay) : 'missing',
    );

    await evaluate(cdp, sessionId, "document.getElementById('rotate-pause-btn')?.click()");
    const menu = await waitForState(
      cdp,
      sessionId,
      (s) => s.paused && s.lifecycle.pauseReason === 'user' && s.lifecycle.modal === 'duel-pause',
    );
    const uiMenu = await readUi(cdp, sessionId);
    check(
      'rotate-duel: portrait pause menu opens from rotate overlay',
      !!menu &&
        menu.lifecycle.rotateOverlay === false &&
        menu.lifecycle.resumePrompt === false &&
        menu.lifecycle.activeElement === 'resume-btn',
      menu ? JSON.stringify(menu.lifecycle) : 'missing',
    );
    if (uiMenu) {
      checkPauseOverlay(check, 'rotate-duel', uiMenu, true);
      checkFontsMin(check, 'rotate-duel', uiMenu, ['pauseControlsTouch', 'pauseLabel', 'segBtn'], 12);
    }

    await evaluate(cdp, sessionId, "document.getElementById('resume-btn')?.click()");
    const backToRotate = await waitForState(
      cdp,
      sessionId,
      (s) => s.paused && s.lifecycle.rotateOverlay && s.lifecycle.modal === 'rotate-overlay',
    );
    check(
      'rotate-duel: resume in portrait returns to rotate overlay',
      !!backToRotate &&
        backToRotate.paused === true &&
        backToRotate.lifecycle.pauseReason === 'rotate',
      backToRotate ? JSON.stringify(backToRotate.lifecycle) : 'missing',
    );

    await setViewport(cdp, sessionId, 844, 390, 3, true);
    const landscapePrompt = await waitForState(
      cdp,
      sessionId,
      (s) =>
        s.layout.width === 844 &&
        s.layout.height === 390 &&
        s.lifecycle.rotateOverlay === false &&
        s.lifecycle.modal === 'duel-pause',
    );
    check(
      'rotate-duel: landscape shows deliberate resume prompt',
      !!landscapePrompt &&
        landscapePrompt.paused === true &&
        landscapePrompt.lifecycle.resumePrompt === true &&
        landscapePrompt.lifecycle.pauseReason === 'rotate' &&
        landscapePrompt.lifecycle.activeElement === 'resume-btn',
      landscapePrompt ? JSON.stringify(landscapePrompt.lifecycle) : 'missing',
    );
    const uiPrompt = await readUi(cdp, sessionId);
    if (uiPrompt) {
      checkPauseOverlay(check, 'rotate-duel-prompt', uiPrompt, true);
      const resume = uiPrompt.rects.resume;
      check(
        'rotate-duel: landscape resume button in viewport',
        rectInsideViewport(resume, uiPrompt.viewport),
        resume ? JSON.stringify(resume) : 'missing',
      );
      checkTouchHudClear(check, 'rotate-duel', uiPrompt);
      checkFontsMin(check, 'rotate-duel', uiPrompt, [
        'touchBtn',
        'topBtn',
        'hullLabel',
        'broadsideLabel',
        'sideState',
      ]);
      check(
        'rotate-duel: live status announces landscape pause prompt',
        typeof uiPrompt.styles.srStatus === 'string' && uiPrompt.styles.srStatus.includes('Resume'),
        String(uiPrompt.styles.srStatus),
      );
    }

    await evaluate(cdp, sessionId, "document.getElementById('resume-btn')?.click()");
    const resumed = await waitForState(cdp, sessionId, (s) => !s.paused && s.touch.overlay);
    check(
      'rotate-duel: tap resume resumes landscape game',
      !!resumed && resumed.lifecycle.modal === null && resumed.lifecycle.inertCount === 0,
      resumed ? JSON.stringify(resumed.lifecycle) : 'missing',
    );
    const layoutAfterResume = await readLayout(cdp, sessionId);
    const uiAfterResume = await readUi(cdp, sessionId);
    checkLayout(check, 'rotate-resume', layoutAfterResume, 'casual');
    if (uiAfterResume) {
      checkTouchHudClear(check, 'rotate-resume', uiAfterResume);
      checkFontsMin(check, 'rotate-resume', uiAfterResume, [
        'touchBtn',
        'hullLabel',
        'hullValue',
        'broadsideLabel',
        'sideState',
      ]);
    }

    await setViewport(cdp, sessionId, 390, 844, 3, true);
    const repaused = await waitForState(
      cdp,
      sessionId,
      (s) =>
        s.layout.width === 390 &&
        s.layout.height === 844 &&
        s.paused &&
        s.lifecycle.rotateOverlay &&
        s.lifecycle.modal === 'rotate-overlay',
    );
    check(
      'rotate-duel: rotating back to portrait re-pauses',
      !!repaused &&
        repaused.lifecycle.pauseReason === 'rotate' &&
        repaused.touch.overlay === false &&
        repaused.lifecycle.activeElement === 'rotate-pause-btn',
      repaused ? JSON.stringify(repaused.lifecycle) : 'missing',
    );
    return {};
  }

  if (scenario === 'rotate-run') {
    const racing = await waitForPhase(cdp, sessionId, 'racing');
    check('rotate-run: reached racing phase', !!racing);
    if (!racing) return {};
    check('rotate-run: mode is run', racing.mode === 'run', racing.mode);
    checkLayout(check, 'rotate-run', await readLayout(cdp, sessionId), 'standard');

    const steerRight = await elementPoint(cdp, sessionId, '#touch-steer-right');
    check('rotate-run: steer control point resolved', !!steerRight);
    if (steerRight) {
      await sendTouch(cdp, sessionId, 'touchStart', [touchPoint(0, steerRight)]);
      await delay(100);
    }
    const held = await readFullState(cdp, sessionId);
    await setViewport(cdp, sessionId, 390, 844, 3, true);
    const portrait = await waitForState(
      cdp,
      sessionId,
      (s) => s.layout.portrait && s.paused && s.lifecycle.rotateOverlay && s.lifecycle.modal === 'rotate-overlay',
    );
    await sendTouch(cdp, sessionId, 'touchEnd', []);
    await delay(80);
    const portraitClean = await readFullState(cdp, sessionId);
    check(
      'rotate-run: rotate to portrait auto-pauses and clears input',
      !!held &&
        held.touch.steer === -1 &&
        !!portrait &&
        !!portraitClean &&
        portraitClean.paused === true &&
        portraitClean.lifecycle.pauseReason === 'rotate' &&
        portraitClean.touch.steer === 0 &&
        portraitClean.touch.pointers === 0 &&
        portraitClean.touch.overlay === false,
      portraitClean
        ? JSON.stringify({ paused: portraitClean.paused, lifecycle: portraitClean.lifecycle, touch: portraitClean.touch })
        : 'missing',
    );
    const uiPortrait = await readUi(cdp, sessionId);
    check(
      'rotate-run: portrait rotate overlay fits viewport',
      !!uiPortrait &&
        rectInsideViewport(uiPortrait.rects.rotatePanel, uiPortrait.viewport) &&
        rectInsideViewport(uiPortrait.rects.rotateBtn, uiPortrait.viewport) &&
        (uiPortrait.rects.rotateBtn?.h ?? 0) >= 44,
      uiPortrait ? JSON.stringify(uiPortrait.rects.rotateBtn) : 'missing',
    );

    await setViewport(cdp, sessionId, 844, 390, 3, true);
    const prompt = await waitForState(
      cdp,
      sessionId,
      (s) =>
        s.layout.width === 844 &&
        s.layout.height === 390 &&
        s.lifecycle.rotateOverlay === false &&
        s.lifecycle.modal === 'duel-pause',
    );
    check(
      'rotate-run: landscape shows resume prompt without auto-resume',
      !!prompt &&
        prompt.paused === true &&
        prompt.lifecycle.resumePrompt === true &&
        prompt.lifecycle.pauseReason === 'rotate' &&
        prompt.runStage === racing.runStage &&
        prompt.lifecycle.activeElement === 'resume-btn',
      prompt ? JSON.stringify({ paused: prompt.paused, lifecycle: prompt.lifecycle, runStage: prompt.runStage }) : 'missing',
    );
    const uiPrompt = await readUi(cdp, sessionId);
    if (uiPrompt) {
      checkPauseOverlay(check, 'rotate-run-prompt', uiPrompt, true, false);
      checkTouchHudClear(check, 'rotate-run', uiPrompt);
    }
    await evaluate(cdp, sessionId, "document.getElementById('resume-btn')?.click()");
    const resumed = await waitForState(cdp, sessionId, (s) => !s.paused && s.touch.overlay);
    const beforeAdvance = await readFullState(cdp, sessionId);
    const advanced = beforeAdvance
      ? await waitForTAdvance(cdp, sessionId, beforeAdvance.t, 0.05)
      : null;
    check(
      'rotate-run: resume continues run from same stage',
      !!resumed &&
        !!advanced &&
        advanced.stageStarts === racing.stageStarts &&
        advanced.runStage === racing.runStage &&
        advanced.t > (beforeAdvance?.t ?? 0),
      advanced
        ? JSON.stringify({ stageStarts: advanced.stageStarts, runStage: advanced.runStage, t: advanced.t })
        : 'missing',
    );

    const probe = await probeSafeArea(cdp, sessionId);
    const env = probe.env;
    const probeApplied =
      probe.supported &&
      !!env &&
      Math.abs(env.top - 30) <= 1 &&
      Math.abs(env.left - 44) <= 1 &&
      Math.abs(env.right - 44) <= 1 &&
      Math.abs(env.bottom - 20) <= 1;
    if (probeApplied && env) {
      await delay(80);
      const uiSafe = await readUi(cdp, sessionId);
      if (uiSafe) {
        const top = unionRect([
          uiSafe.rects.topPause,
          uiSafe.rects.topCam,
          uiSafe.rects.topReset,
          uiSafe.rects.topRestart,
        ]);
        const hulls = uiSafe.rects.hulls;
        const runHud = uiSafe.rects.runHud;
        const left = uiSafe.rects.left;
        const fire = uiSafe.rects.fire;
        check('rotate-run: safe-area insets emulate via CDP', true, JSON.stringify(env));
        check(
          'rotate-run: run HUD, hulls and controls respect emulated safe-area insets',
          !!top &&
            !!hulls &&
            !!runHud &&
            !!left &&
            !!fire &&
            top.y >= 30 + 24 - 1 &&
            runHud.y >= 30 + 8 - 1 &&
            runHud.x >= 44 + 8 &&
            runHud.x + runHud.w <= uiSafe.viewport.w - 44 - 176 + 1 &&
            hulls.y >= 30 + 44 - 1 &&
            hulls.x >= 44 + 12 - 1 &&
            hulls.x + hulls.w <= uiSafe.viewport.w - 44 - 176 + 1 &&
            left.x >= 44 + 24 - 1 &&
            left.y + left.h <= uiSafe.viewport.h - 20 - 24 + 1 &&
            fire.x + fire.w <= uiSafe.viewport.w - 44 - 24 + 1 &&
            fire.y + fire.h <= uiSafe.viewport.h - 20 - 24 + 1,
          JSON.stringify({ env, top, hulls, runHud, left, fire, vp: uiSafe.viewport }),
        );
        checkTouchHudClear(check, 'rotate-run-safe', uiSafe);
      }
      await clearSafeArea(cdp, sessionId);
      await delay(120);
    } else {
      const cssEnv = await tryEvaluate<Record<string, boolean>>(
        cdp,
        sessionId,
        `(() => {
          const text = [...document.styleSheets].flatMap((sheet) => {
            try { return [...sheet.cssRules].map((rule) => rule.cssText); } catch { return []; }
          }).join('\n');
          return {
            top: text.includes('env(safe-area-inset-top)'),
            right: text.includes('env(safe-area-inset-right)'),
            bottom: text.includes('env(safe-area-inset-bottom)'),
            left: text.includes('env(safe-area-inset-left)'),
          };
        })()`,
      );
      check(
        'rotate-run: safe-area env() CSS fallback present',
        !!cssEnv && cssEnv.top && cssEnv.right && cssEnv.bottom && cssEnv.left,
        JSON.stringify({ probe, cssEnv }),
      );
    }
    return {};
  }

  if (scenario === 'lifecycle') {
    const racing = await waitForPhase(cdp, sessionId, 'racing');
    check('lifecycle: reached racing phase', !!racing);
    if (!racing) return {};
    checkLayout(check, 'lifecycle', await readLayout(cdp, sessionId), 'casual');
    const steerLeft = await elementPoint(cdp, sessionId, '#touch-steer-left');
    const fire = await elementPoint(cdp, sessionId, '#touch-fire');
    check('lifecycle: touch points resolved', !!steerLeft && !!fire);
    if (steerLeft && fire) {
      await sendTouch(cdp, sessionId, 'touchStart', [touchPoint(0, steerLeft), touchPoint(1, fire)]);
      await delay(120);
    }
    const held = await readFullState(cdp, sessionId);
    await dispatchBlur(cdp, sessionId);
    const blurred = await waitForState(
      cdp,
      sessionId,
      (s) => s.paused && s.lifecycle.pauseReason === 'blur',
    );
    await sendTouch(cdp, sessionId, 'touchEnd', []);
    await delay(120);
    const afterBlur = await readFullState(cdp, sessionId);
    check(
      'lifecycle: blur auto-pauses and clears touch input without shot',
      !!held &&
        held.touch.steer === 1 &&
        held.touch.fireHeld === true &&
        !!blurred &&
        !!afterBlur &&
        afterBlur.paused === true &&
        afterBlur.lifecycle.pauseReason === 'blur' &&
        afterBlur.lifecycle.autoPaused === true &&
        afterBlur.lifecycle.modal === 'duel-pause' &&
        afterBlur.lifecycle.inertCount > 0 &&
        afterBlur.lifecycle.activeElement === 'resume-btn' &&
        afterBlur.touch.overlay === false &&
        afterBlur.touch.steer === 0 &&
        afterBlur.touch.fireHeld === false &&
        afterBlur.fireHeld === false &&
        afterBlur.touch.pointers === 0 &&
        afterBlur.salvos === held.salvos,
      afterBlur
        ? JSON.stringify({
            paused: afterBlur.paused,
            lifecycle: afterBlur.lifecycle,
            tool: { steer: afterBlur.touch.steer, fireHeld: afterBlur.fireHeld, salvos: [held?.salvos, afterBlur.salvos] },
          })
        : 'missing',
    );

    const uiBlur = await readUi(cdp, sessionId);
    check(
      'lifecycle: blur auto-pause announces via live status',
      !!uiBlur &&
        typeof uiBlur.styles.srStatus === 'string' &&
        uiBlur.styles.srStatus.includes('Game paused') &&
        uiBlur.styles.srStatusInert === false,
      uiBlur ? JSON.stringify({ sr: uiBlur.styles.srStatus, inert: uiBlur.styles.srStatusInert }) : 'missing',
    );
    await evaluate(cdp, sessionId, "window.dispatchEvent(new Event('focus'))");
    await delay(120);
    const afterFocus = await readFullState(cdp, sessionId);
    check(
      'lifecycle: focus does not auto-resume',
      !!afterFocus && afterFocus.paused === true && afterFocus.lifecycle.pauseReason === 'blur',
      afterFocus ? JSON.stringify(afterFocus.lifecycle) : 'missing',
    );
    await evaluate(cdp, sessionId, "document.getElementById('resume-btn')?.click()");
    const resumedAfterBlur = await waitForState(cdp, sessionId, (s) => !s.paused && s.touch.overlay);
    check(
      'lifecycle: deliberate resume after blur restores controls',
      !!resumedAfterBlur && resumedAfterBlur.lifecycle.modal === null && resumedAfterBlur.touch.overlay === true,
      resumedAfterBlur ? JSON.stringify(resumedAfterBlur.lifecycle) : 'missing',
    );

    const pausePoint = await elementPoint(cdp, sessionId, '#touch-pause');
    if (pausePoint) {
      await touchTap(cdp, sessionId, pausePoint);
      const userPaused = await waitForState(
        cdp,
        sessionId,
        (s) => s.paused && s.lifecycle.pauseReason === 'user' && s.lifecycle.modal === 'duel-pause',
      );
      await dispatchBlur(cdp, sessionId);
      await delay(120);
      const stillUser = await readFullState(cdp, sessionId);
      check(
        'lifecycle: blur while user-paused keeps state',
        !!userPaused &&
          !!stillUser &&
          stillUser.paused === true &&
          stillUser.lifecycle.pauseReason === 'user' &&
          stillUser.lifecycle.resumePrompt === false &&
          stillUser.lifecycle.modal === 'duel-pause',
        stillUser ? JSON.stringify(stillUser.lifecycle) : 'missing',
      );
      await evaluate(cdp, sessionId, "document.getElementById('resume-btn')?.click()");
      const resumedUser = await waitForState(cdp, sessionId, (s) => !s.paused && s.touch.overlay);
      check('lifecycle: user pause resumes normally', !!resumedUser && resumedUser.lifecycle.modal === null);
    }

    await setSyntheticHidden(cdp, sessionId, true);
    const hiddenState = await waitForState(
      cdp,
      sessionId,
      (s) => s.paused && s.lifecycle.pauseReason === 'hidden',
    );
    check(
      'lifecycle: visibility hidden auto-pauses',
      !!hiddenState &&
        hiddenState.paused === true &&
        hiddenState.lifecycle.autoPaused === true &&
        hiddenState.lifecycle.modal === 'duel-pause' &&
        hiddenState.touch.overlay === false &&
        hiddenState.touch.pointers === 0,
      hiddenState ? JSON.stringify(hiddenState.lifecycle) : 'missing',
    );
    const uiHidden = await readUi(cdp, sessionId);
    check(
      'lifecycle: visibility hidden auto-pause announces via live status',
      !!uiHidden &&
        typeof uiHidden.styles.srStatus === 'string' &&
        uiHidden.styles.srStatus.includes('Game paused') &&
        uiHidden.styles.srStatusInert === false,
      uiHidden ? JSON.stringify({ sr: uiHidden.styles.srStatus, inert: uiHidden.styles.srStatusInert }) : 'missing',
    );
    await setSyntheticHidden(cdp, sessionId, false);
    await delay(150);
    const visibleState = await readFullState(cdp, sessionId);
    check(
      'lifecycle: returning visible does not auto-resume',
      !!visibleState &&
        visibleState.paused === true &&
        visibleState.lifecycle.pauseReason === 'hidden' &&
        visibleState.lifecycle.modal === 'duel-pause',
      visibleState ? JSON.stringify(visibleState.lifecycle) : 'missing',
    );
    await evaluate(cdp, sessionId, "document.getElementById('resume-btn')?.click()");
    const resumedHidden = await waitForState(cdp, sessionId, (s) => !s.paused && s.touch.overlay);
    check(
      'lifecycle: deliberate resume after hidden resumes game',
      !!resumedHidden && resumedHidden.lifecycle.modal === null && resumedHidden.lifecycle.inertCount === 0,
      resumedHidden ? JSON.stringify(resumedHidden.lifecycle) : 'missing',
    );

    await dispatchBlur(cdp, sessionId);
    const blurAgain = await waitForState(
      cdp,
      sessionId,
      (s) => s.paused && s.lifecycle.pauseReason === 'blur',
    );
    await setSyntheticHidden(cdp, sessionId, true);
    const upgraded = await waitForState(
      cdp,
      sessionId,
      (s) => s.paused && s.lifecycle.pauseReason === 'hidden',
    );
    await setSyntheticHidden(cdp, sessionId, false);
    await delay(120);
    const upgradedVisible = await readFullState(cdp, sessionId);
    check(
      'lifecycle: hidden upgrades blur auto-pause reason',
      !!blurAgain &&
        !!upgraded &&
        !!upgradedVisible &&
        upgradedVisible.paused === true &&
        upgradedVisible.lifecycle.pauseReason === 'hidden' &&
        upgradedVisible.lifecycle.lastAutoPauseReason === 'hidden' &&
        upgradedVisible.lifecycle.modal === 'duel-pause',
      upgradedVisible ? JSON.stringify(upgradedVisible.lifecycle) : 'missing',
    );
    await evaluate(cdp, sessionId, "document.getElementById('resume-btn')?.click()");
    const resumedUpgraded = await waitForState(cdp, sessionId, (s) => !s.paused && s.touch.overlay);
    check(
      'lifecycle: resume after hidden-upgraded pause restores controls',
      !!resumedUpgraded && resumedUpgraded.lifecycle.modal === null && resumedUpgraded.lifecycle.inertCount === 0,
      resumedUpgraded ? JSON.stringify(resumedUpgraded.lifecycle) : 'missing',
    );
    return {};
  }

  if (scenario === 'resize') {
    const racing = await waitForPhase(cdp, sessionId, 'racing');
    check('resize: reached racing phase', !!racing);
    if (!racing) return {};
    const initial = await readFullState(cdp, sessionId);
    const initialResizeCount = initial?.layout.resizeCount ?? -1;
    const rendererMatches = (state: FullGameState | null, w: number, h: number): boolean =>
      !!state &&
      Math.abs(state.layout.width - w) <= 1 &&
      Math.abs(state.layout.height - h) <= 1 &&
      Math.abs(state.layout.canvas.clientWidth - w) <= 1 &&
      Math.abs(state.layout.canvas.clientHeight - h) <= 1 &&
      Math.abs(state.layout.renderer.width - Math.round(w * state.layout.renderer.pixelRatio)) <= 1 &&
      Math.abs(state.layout.renderer.height - Math.round(h * state.layout.renderer.pixelRatio)) <= 1 &&
      Math.abs(state.layout.cameraAspect - w / h) < 0.02;
    check(
      'resize: initial renderer matches viewport',
      rendererMatches(initial, 844, 390),
      initial ? JSON.stringify(initial.layout) : 'missing',
    );
    check(
      'resize: layout reads visualViewport dimensions',
      !!initial &&
        initial.layout.source === 'visualViewport' &&
        !!initial.layout.visualViewport &&
        Math.abs(initial.layout.visualViewport.width - initial.layout.width) <= 1 &&
        Math.abs(initial.layout.visualViewport.height - initial.layout.height) <= 1,
      initial ? JSON.stringify({ source: initial.layout.source, vv: initial.layout.visualViewport }) : 'missing',
    );
    await setViewport(cdp, sessionId, 932, 430, 3, true);
    const duringDebounce = await readFullState(cdp, sessionId);
    check(
      'resize: debounce defers renderer update',
      !!duringDebounce &&
        duringDebounce.layout.resizeCount === initialResizeCount &&
        !rendererMatches(duringDebounce, 932, 430),
      duringDebounce ? JSON.stringify(duringDebounce.layout) : 'missing',
    );
    const resized1 = await waitForState(
      cdp,
      sessionId,
      (s) => rendererMatches(s, 932, 430),
      2500,
    );
    check(
      'resize: 932x430 debounced renderer update',
      rendererMatches(resized1, 932, 430),
      resized1 ? JSON.stringify(resized1.layout) : 'missing',
    );
    check(
      'resize: debounced update runs once',
      !!resized1 && resized1.layout.resizeCount === initialResizeCount + 1,
      resized1 ? `resizeCount=${resized1.layout.resizeCount} initial=${initialResizeCount}` : 'missing',
    );
    check(
      'resize: game state preserved across resize',
      !!initial &&
        !!resized1 &&
        resized1.phase === initial.phase &&
        resized1.stageStarts === initial.stageStarts &&
        resized1.runStage === initial.runStage &&
        resized1.sessionTime >= initial.sessionTime,
      resized1
        ? JSON.stringify({
            phase: [initial?.phase, resized1.phase],
            stageStarts: [initial?.stageStarts, resized1.stageStarts],
            sessionTime: [initial?.sessionTime, resized1.sessionTime],
          })
        : 'missing',
    );
    const beforeAdvance = resized1;
    const advanced = beforeAdvance
      ? await waitForTAdvance(cdp, sessionId, beforeAdvance.t, 0.05)
      : null;
    check(
      'resize: loop continues after debounce',
      !!advanced && advanced.t > (beforeAdvance?.t ?? 0),
      advanced ? `t=${advanced.t}` : 'missing',
    );
    await evaluate(
      cdp,
      sessionId,
      "window.dispatchEvent(new Event('resize')); window.visualViewport?.dispatchEvent(new Event('resize'));",
    );
    await delay(220);
    const sameSize = await readFullState(cdp, sessionId);
    check(
      'resize: same-size resize ignored',
      !!sameSize && !!resized1 && sameSize.layout.resizeCount === resized1.layout.resizeCount,
      sameSize && resized1
        ? `resizeCount=${sameSize.layout.resizeCount} before=${resized1.layout.resizeCount}`
        : 'missing',
    );

    await setViewport(cdp, sessionId, 1024, 768, 2, true);
    const resized2 = await waitForState(
      cdp,
      sessionId,
      (s) => rendererMatches(s, 1024, 768),
      2500,
    );
    check(
      'resize: 1024x768 tablet landscape renderer update',
      rendererMatches(resized2, 1024, 768),
      resized2 ? JSON.stringify(resized2.layout) : 'missing',
    );
    check(
      'resize: second debounced update runs once',
      !!resized2 && !!resized1 && resized2.layout.resizeCount === resized1.layout.resizeCount + 1,
      resized2 && resized1
        ? `resizeCount=${resized2.layout.resizeCount} before=${resized1.layout.resizeCount}`
        : 'missing',
    );
    await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2 }, sessionId, 5000);
    await delay(120);
    const zoomInfo = await tryEvaluate<{ scale: number; innerW: number; innerH: number }>(
      cdp,
      sessionId,
      `({
        scale: window.visualViewport?.scale ?? 1,
        innerW: window.innerWidth,
        innerH: window.innerHeight,
      })`,
    );
    const zoomed = await readFullState(cdp, sessionId);
    if (zoomInfo && zoomInfo.scale > 1.05) {
      check(
        'resize: pinch zoom keeps layout viewport size',
        !!zoomed &&
          zoomed.layout.source === 'window' &&
          Math.abs(zoomed.layout.width - zoomInfo.innerW) <= 1 &&
          Math.abs(zoomed.layout.height - zoomInfo.innerH) <= 1 &&
          Math.abs(zoomed.layout.cameraAspect - zoomInfo.innerW / zoomInfo.innerH) < 0.02,
        zoomed ? JSON.stringify({ zoomInfo, layout: zoomed.layout }) : 'missing',
      );
    }
    await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 }, sessionId, 5000);
    await delay(160);
    check(
      'resize: state preserved through second resize',
      !!resized2 &&
        !!initial &&
        resized2.phase === initial.phase &&
        resized2.stageStarts === initial.stageStarts &&
        resized2.touch.overlay === true,
      resized2 ? JSON.stringify({ phase: resized2.phase, stageStarts: resized2.stageStarts, overlay: resized2.touch.overlay }) : 'missing',
    );
    await setViewport(cdp, sessionId, 844, 390, 3, true);
    await evaluate(cdp, sessionId, "window.__galetideDebug?.setQuality?.('medium')");
    const qualityCommit = await readFullState(cdp, sessionId);
    check(
      'resize: quality commit during pending resize updates camera aspect',
      !!qualityCommit &&
        Math.abs(qualityCommit.layout.cameraAspect - 844 / 390) < 0.02 &&
        Math.abs(qualityCommit.layout.renderer.width - Math.round(844 * qualityCommit.layout.renderer.pixelRatio)) <= 1 &&
        Math.abs(qualityCommit.layout.renderer.height - Math.round(390 * qualityCommit.layout.renderer.pixelRatio)) <= 1,
      qualityCommit ? JSON.stringify(qualityCommit.layout) : 'missing',
    );
    await evaluate(cdp, sessionId, "window.__galetideDebug?.setQuality?.('high')");
    await setViewport(cdp, sessionId, 1024, 768, 2, true);
    const restored = await waitForState(cdp, sessionId, (s) => rendererMatches(s, 1024, 768), 2500);
    check(
      'resize: viewport restored after quality commit check',
      rendererMatches(restored, 1024, 768),
      restored ? JSON.stringify(restored.layout) : 'missing',
    );
    const layout = await readLayout(cdp, sessionId);
    const ui = await readUi(cdp, sessionId);
    checkLayout(check, 'resize-1024', layout, 'standard');
    if (ui) {
      checkTouchHudClear(check, 'resize-1024', ui);
      checkFontsMin(check, 'resize-1024', ui, ['touchBtn', 'topBtn', 'hullLabel', 'broadsideLabel', 'sideState']);
    }
    return { screenshotWidth: 1024 * 2, screenshotHeight: 768 * 2 };
  }

  if (scenario === 'matrix-small') {
    const racing = await waitForPhase(cdp, sessionId, 'racing');
    check('matrix-568: reached racing phase', !!racing);
    if (!racing) return {};
    const layout = await readLayout(cdp, sessionId);
    const ui = await readUi(cdp, sessionId);
    checkLayout(check, 'matrix-568', layout, 'standard');
    if (ui) {
      checkTouchHudClear(check, 'matrix-568', ui);
      checkFontsMin(check, 'matrix-568', ui, [
        'touchBtn',
        'topBtn',
        'hullLabel',
        'hullValue',
        'broadsideLabel',
        'sideState',
        'resultStatus',
        'resultRunOffer',
        'resultRunLink',
        'resultResCaptain',
        'resultResDaily',
        'resultResChallenge',
        'refitSpan',
        'refitStrong',
        'fireChargeLabel',
        'fuseWarning',
        'markerDist',
      ]);
      check(
        'matrix-568: desktop control hint hidden on touch',
        ui.styles.controlsDisplay === 'none',
        String(ui.styles.controlsDisplay),
      );
    }
    const pausePoint = await elementPoint(cdp, sessionId, '#touch-pause');
    if (pausePoint) {
      await touchTap(cdp, sessionId, pausePoint);
      const paused = await waitForState(cdp, sessionId, (s) => s.paused && s.lifecycle.modal === 'duel-pause');
      const uiPause = await readUi(cdp, sessionId);
      check(
        'matrix-568: pause opens',
        !!paused && paused.paused === true && paused.touch.overlay === false && paused.lifecycle.modal === 'duel-pause',
        paused ? JSON.stringify(paused.lifecycle) : 'missing',
      );
      if (uiPause) {
        checkPauseOverlay(check, 'matrix-568-pause', uiPause, true);
        checkFontsMin(check, 'matrix-568-pause', uiPause, [
          'pauseControlsTouch',
          'pauseLabel',
          'segBtn',
          'rotateDesc',
          'rotateBtn',
        ]);
      }
      await evaluate(cdp, sessionId, "document.getElementById('resume-btn')?.click()");
      const resumed = await waitForState(cdp, sessionId, (s) => !s.paused && s.touch.overlay);
      check('matrix-568: pause closes on resume', !!resumed && resumed.lifecycle.modal === null);
    }
    return {};
  }

  if (scenario === 'matrix-portrait') {
    const state = await waitForState(
      cdp,
      sessionId,
      (s) => s.paused && s.lifecycle.rotateOverlay && s.lifecycle.modal === 'rotate-overlay',
    );
    const layout = await readLayout(cdp, sessionId);
    const ui = await readUi(cdp, sessionId);
    check(
      'matrix-430: portrait auto-pauses with rotate overlay',
      !!state &&
        state.lifecycle.pauseReason === 'rotate' &&
        state.lifecycle.rotateOverlay === true &&
        state.touch.overlay === false,
      state ? JSON.stringify(state.lifecycle) : 'missing',
    );
    check(
      'matrix-430: no overflow in portrait',
      !!layout && layout.scrollWidth <= layout.viewport.w,
      layout ? `${layout.scrollWidth}/${layout.viewport.w}` : 'missing',
    );
    if (ui) {
      check(
        'matrix-430: rotate panel fits viewport',
        rectInsideViewport(ui.rects.rotatePanel, ui.viewport) &&
          rectInsideViewport(ui.rects.rotateBtn, ui.viewport) &&
          (ui.rects.rotateBtn?.h ?? 0) >= 44,
        JSON.stringify(ui.rects.rotateBtn),
      );
      checkFontsMin(check, 'matrix-430', ui, ['rotateTitle', 'rotateDesc', 'rotateBtn']);
    }
    await evaluate(cdp, sessionId, "document.getElementById('rotate-pause-btn')?.click()");
    const menu = await waitForState(
      cdp,
      sessionId,
      (s) => s.paused && s.lifecycle.pauseReason === 'user' && s.lifecycle.modal === 'duel-pause',
    );
    const uiMenu = await readUi(cdp, sessionId);
    check('matrix-430: pause menu reachable in portrait', !!menu && menu.lifecycle.rotateOverlay === false);
    if (uiMenu) {
      checkPauseOverlay(check, 'matrix-430-pause', uiMenu, true);
      checkFontsMin(check, 'matrix-430-pause', uiMenu, ['pauseControlsTouch', 'pauseLabel', 'segBtn']);
    }
    await evaluate(cdp, sessionId, "document.getElementById('resume-btn')?.click()");
    const blocked = await waitForState(
      cdp,
      sessionId,
      (s) => s.paused && s.lifecycle.rotateOverlay && s.lifecycle.modal === 'rotate-overlay',
    );
    check(
      'matrix-430: resume blocked in portrait returns to rotate prompt',
      !!blocked && blocked.lifecycle.pauseReason === 'rotate',
      blocked ? JSON.stringify(blocked.lifecycle) : 'missing',
    );
    return {};
  }

  if (scenario === 'matrix-large') {
    const racing = await waitForPhase(cdp, sessionId, 'racing');
    check('matrix-932: reached racing phase', !!racing);
    if (!racing) return {};
    const layout = await readLayout(cdp, sessionId);
    const ui = await readUi(cdp, sessionId);
    checkLayout(check, 'matrix-932', layout, 'standard');
    if (ui) {
      checkTouchHudClear(check, 'matrix-932', ui);
      checkFontsMin(check, 'matrix-932', ui, [
        'touchBtn',
        'topBtn',
        'hullLabel',
        'hullValue',
        'broadsideLabel',
        'sideState',
        'resultStatus',
        'resultRunOffer',
        'resultRunLink',
        'resultResCaptain',
        'resultResDaily',
        'resultResChallenge',
        'refitSpan',
        'refitStrong',
        'fireChargeLabel',
        'fuseWarning',
        'markerDist',
      ]);
      check(
        'matrix-932: desktop control hint hidden on touch',
        ui.styles.controlsDisplay === 'none',
        String(ui.styles.controlsDisplay),
      );
    }

    const probe = await probeSafeArea(cdp, sessionId);
    const env = probe.env;
    const probeApplied =
      probe.supported &&
      !!env &&
      Math.abs(env.top - 30) <= 1 &&
      Math.abs(env.left - 44) <= 1 &&
      Math.abs(env.right - 44) <= 1 &&
      Math.abs(env.bottom - 20) <= 1;
    if (probeApplied && env) {
      await delay(80);
      const uiSafe = await readUi(cdp, sessionId);
      if (uiSafe) {
        const top = unionRect([
          uiSafe.rects.topPause,
          uiSafe.rects.topCam,
          uiSafe.rects.topReset,
          uiSafe.rects.topRestart,
        ]);
        const left = uiSafe.rects.left;
        const fire = uiSafe.rects.fire;
        const hulls = uiSafe.rects.hulls;
        check(
          'matrix-932: safe-area insets emulate via CDP',
          true,
          JSON.stringify(env),
        );
        const bottom = uiSafe.rects.bottom;
        const fireCharge = uiSafe.rects.fireCharge;
        const toast = uiSafe.rects.toast;
        const bottomOk =
          !bottom ||
          !bottom.visible ||
          (bottom.x >= 44 + 8 &&
            bottom.x + bottom.w <= uiSafe.viewport.w - (24 + 44 + 88 + 20) + 1 &&
            bottom.y + bottom.h <= uiSafe.viewport.h - 20 - 16 + 1);
        const fireChargeOk =
          !fireCharge ||
          !fireCharge.visible ||
          (fireCharge.x >= 44 + 8 &&
            fireCharge.x + fireCharge.w <= uiSafe.viewport.w - 44 - 8 + 1 &&
            fireCharge.y + fireCharge.h <= uiSafe.viewport.h - 20 - 122 + 1);
        const toastOk =
          !toast ||
          !toast.visible ||
          (toast.x >= 44 + 8 &&
            toast.x + toast.w <= uiSafe.viewport.w - 44 - 8 + 1 &&
            toast.y >= 30 + 8 - 1);
        check(
          'matrix-932: touch controls respect emulated safe-area insets',
          !!top &&
            !!left &&
            !!fire &&
            !!hulls &&
            top.y >= 30 + 24 - 1 &&
            left.x >= 44 + 24 - 1 &&
            left.y + left.h <= uiSafe.viewport.h - 20 - 24 + 1 &&
            fire.x + fire.w <= uiSafe.viewport.w - 44 - 24 + 1 &&
            fire.y + fire.h <= uiSafe.viewport.h - 20 - 24 + 1 &&
            hulls.y >= 30 + 8 - 1 &&
            hulls.x >= 44 + 12 - 1 &&
            hulls.x + hulls.w <= uiSafe.viewport.w - 44 - 176 + 1 &&
            bottomOk &&
            fireChargeOk &&
            toastOk,
          JSON.stringify({ env, top, left, fire, hulls, bottom, fireCharge, toast, vp: uiSafe.viewport }),
        );
        checkTouchHudClear(check, 'matrix-932-safe', uiSafe);
      }
      const pauseSafePoint = await elementPoint(cdp, sessionId, '#touch-pause');
      if (pauseSafePoint) {
        await touchTap(cdp, sessionId, pauseSafePoint);
        const safePaused = await waitForState(
          cdp,
          sessionId,
          (s) => s.paused && s.lifecycle.modal === 'duel-pause',
        );
        const uiSafePause = await readUi(cdp, sessionId);
        const safePanel = uiSafePause?.rects.pausePanel ?? null;
        check(
          'matrix-932: pause overlay respects emulated safe-area padding',
          !!safePaused &&
            !!safePanel &&
            safePanel.x >= 44 + 11 &&
            safePanel.y >= 30 + 11 &&
            safePanel.x + safePanel.w <= 932 - 44 - 11 &&
            safePanel.y + safePanel.h <= 430 - 20 - 11,
          JSON.stringify({ paused: safePaused?.paused, panel: safePanel }),
        );
        if (uiSafePause) checkPauseOverlay(check, 'matrix-932-safe-pause', uiSafePause, true);
        await evaluate(cdp, sessionId, "document.getElementById('resume-btn')?.click()");
        await waitForState(cdp, sessionId, (s) => !s.paused && s.touch.overlay);
      }
    } else {
      const cssEnv = await tryEvaluate<Record<string, boolean>>(
        cdp,
        sessionId,
        `(() => {
          const text = [...document.styleSheets].flatMap((sheet) => {
            try { return [...sheet.cssRules].map((rule) => rule.cssText); } catch { return []; }
          }).join('\n');
          return {
            top: text.includes('env(safe-area-inset-top)'),
            right: text.includes('env(safe-area-inset-right)'),
            bottom: text.includes('env(safe-area-inset-bottom)'),
            left: text.includes('env(safe-area-inset-left)'),
          };
        })()`,
      );
      check(
        'matrix-932: safe-area env() CSS fallback present',
        !!cssEnv && cssEnv.top && cssEnv.right && cssEnv.bottom && cssEnv.left,
        JSON.stringify({ probe, cssEnv }),
      );
    }
    await clearSafeArea(cdp, sessionId);
    return {};
  }

  if (scenario === 'a11y') {
    const racing = await waitForPhase(cdp, sessionId, 'racing');
    check('a11y: reached racing phase', !!racing);
    if (!racing) return {};
    const uiInitial = await readUi(cdp, sessionId);
    const ariaTouch = await tryEvaluate<{ hidden: string | null; sliderRole: string | null; sliderTab: string | null }>(
      cdp,
      sessionId,
      `(() => {
        const root = document.getElementById('touch-controls');
        const slider = document.getElementById('touch-throttle');
        return {
          hidden: root ? root.getAttribute('aria-hidden') : null,
          sliderRole: slider ? slider.getAttribute('role') : null,
          sliderTab: slider ? slider.getAttribute('tabindex') : null,
        };
      })()`,
    );
    check(
      'a11y: touch help toggled for touchCapable',
      !!uiInitial &&
        uiInitial.styles.controlsDisplay === 'none' &&
        uiInitial.styles.helpTouchHidden === false &&
        uiInitial.styles.helpKeyboardHidden === true,
      uiInitial ? JSON.stringify(uiInitial.styles) : 'missing',
    );
    check(
      'a11y: pointer-only touch controls stay aria-hidden without fake slider role',
      !!ariaTouch &&
        ariaTouch.hidden === 'true' &&
        ariaTouch.sliderRole === null &&
        ariaTouch.sliderTab === '-1',
      JSON.stringify(ariaTouch),
    );
    checkLayout(check, 'a11y', await readLayout(cdp, sessionId), 'standard');
    const pausePoint = await elementPoint(cdp, sessionId, '#touch-pause');
    check('a11y: touch pause point resolved', !!pausePoint);
    if (!pausePoint) return {};
    await touchTap(cdp, sessionId, pausePoint);
    const paused = await waitForState(cdp, sessionId, (s) => s.paused && s.lifecycle.modal === 'duel-pause');
    const focusInfo = await tryEvaluate<{
      ids: string[];
      active: string | null;
      canvasInert: boolean;
      pauseContainsActive: boolean;
      pageInert: string[];
    }>(
      cdp,
      sessionId,
      `(() => {
        const modal = document.getElementById('duel-pause');
        const sel = 'button:not([disabled]):not([hidden]), a[href], input:not([disabled]):not([hidden]), select:not([disabled]):not([hidden]), textarea:not([disabled]):not([hidden]), [tabindex]:not([tabindex="-1"])';
        return {
          ids: modal ? [...modal.querySelectorAll(sel)].filter((n) => !n.closest('[hidden]') && n.getClientRects().length > 0).map((n) => n.id || n.tagName) : [],
          active: document.activeElement instanceof HTMLElement ? (document.activeElement.id || document.activeElement.tagName) : null,
          canvasInert: document.getElementById('scene')?.inert === true,
          pauseContainsActive: modal ? modal.contains(document.activeElement) : false,
          pageInert: [...document.body.children].filter((c) => c instanceof HTMLElement && c.inert).map((c) => c.id || c.tagName),
        };
      })()`,
    );
    check(
      'a11y: pause dialog sets inert backdrop and focus',
      !!paused &&
        !!focusInfo &&
        focusInfo.canvasInert === true &&
        focusInfo.pageInert.includes('scene') &&
        focusInfo.pageInert.includes('duel-hud') &&
        focusInfo.pageInert.includes('touch-controls') &&
        focusInfo.active === 'resume-btn' &&
        focusInfo.pauseContainsActive === true &&
        focusInfo.pageInert.length > 5,
      focusInfo ? JSON.stringify(focusInfo) : 'missing',
    );
    await pressTab(cdp, sessionId, true);
    const afterShiftTab = await tryEvaluate<string | null>(
      cdp,
      sessionId,
      "document.activeElement instanceof HTMLElement ? (document.activeElement.id || document.activeElement.tagName) : null",
    );
    const lastId = focusInfo?.ids[focusInfo.ids.length - 1] ?? null;
    check(
      'a11y: Shift+Tab wraps to last modal focusable',
      !!focusInfo &&
        focusInfo.ids.length > 1 &&
        afterShiftTab === lastId &&
        afterShiftTab !== 'resume-btn',
      `active=${String(afterShiftTab)} last=${String(lastId)} ids=${JSON.stringify(focusInfo?.ids)}`,
    );
    await pressTab(cdp, sessionId, false);
    const afterWrapTab = await tryEvaluate<string | null>(
      cdp,
      sessionId,
      "document.activeElement instanceof HTMLElement ? (document.activeElement.id || document.activeElement.tagName) : null",
    );
    check(
      'a11y: Tab wraps from last back to first focusable',
      afterWrapTab === 'resume-btn',
      `active=${String(afterWrapTab)}`,
    );
    await pressTab(cdp, sessionId, false);
    const afterNextTab = await tryEvaluate<string | null>(
      cdp,
      sessionId,
      "document.activeElement instanceof HTMLElement ? (document.activeElement.id || document.activeElement.tagName) : null",
    );
    check(
      'a11y: Tab moves inside pause dialog',
      !!focusInfo &&
        focusInfo.ids.length > 1 &&
        afterNextTab === focusInfo.ids[1] &&
        afterNextTab !== 'resume-btn',
      `active=${String(afterNextTab)} second=${String(focusInfo?.ids[1])}`,
    );
    await pressTab(cdp, sessionId, true);
    const afterBackTab = await tryEvaluate<string | null>(
      cdp,
      sessionId,
      "document.activeElement instanceof HTMLElement ? (document.activeElement.id || document.activeElement.tagName) : null",
    );
    check('a11y: Shift+Tab moves back to resume', afterBackTab === 'resume-btn', String(afterBackTab));

    const uiPause = await readUi(cdp, sessionId);
    if (uiPause) {
      checkPauseOverlay(check, 'a11y-pause', uiPause, true);
      checkFontsMin(check, 'a11y-pause', uiPause, ['pauseControlsTouch', 'pauseLabel', 'segBtn']);
    }

    await evaluate(cdp, sessionId, "document.getElementById('resume-btn')?.click()");
    const resumed = await waitForState(cdp, sessionId, (s) => !s.paused && s.lifecycle.modal === null);
    const afterClose = await tryEvaluate<{
      canvasInert: boolean;
      inertCount: number;
      activeInPause: boolean;
    }>(
      cdp,
      sessionId,
      `({
        canvasInert: document.getElementById('scene')?.inert === true,
        inertCount: document.querySelectorAll('[inert]').length,
        activeInPause: !!document.getElementById('duel-pause')?.contains(document.activeElement),
      })`,
    );
    check(
      'a11y: closing modal removes inert and restores focus outside dialog',
      !!resumed &&
        resumed.lifecycle.inertCount === 0 &&
        !!afterClose &&
        afterClose.canvasInert === false &&
        afterClose.inertCount === 0 &&
        afterClose.activeInPause === false,
      afterClose ? JSON.stringify(afterClose) : 'missing',
    );

    await cdp.send(
      'Emulation.setEmulatedMedia',
      {
        media: 'screen',
        features: [
          { name: 'pointer', value: 'coarse' },
          { name: 'hover', value: 'none' },
          { name: 'prefers-reduced-motion', value: 'reduce' },
        ],
      },
      sessionId,
      5000,
    );
    const reduced = await tryEvaluate<{
      matches: boolean;
      animation: string;
      rotateAnimation: string;
      rotateTransition: string;
      panelTransition: string;
    }>(
      cdp,
      sessionId,
      `(() => {
        const rotate = getComputedStyle(document.getElementById('rotate-overlay'));
        const panel = getComputedStyle(document.querySelector('#rotate-overlay .panel'));
        return {
          matches: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
          animation: getComputedStyle(document.getElementById('fuse-warning')).animationName,
          rotateAnimation: rotate.animationName,
          rotateTransition: rotate.transitionDuration,
          panelTransition: panel.transitionDuration,
        };
      })()`,
    );
    check(
      'a11y: reduced-motion disables fuse animation',
      !!reduced && reduced.matches === true && reduced.animation === 'none',
      JSON.stringify(reduced),
    );
    check(
      'a11y: reduced-motion disables rotate overlay animation/transition',
      !!reduced &&
        reduced.rotateAnimation === 'none' &&
        reduced.rotateTransition === '0s' &&
        reduced.panelTransition === '0s',
      JSON.stringify(reduced),
    );
    const motionAttr = await tryEvaluate<{ animation: string; transition: string }>(
      cdp,
      sessionId,
      `(() => {
        document.documentElement.dataset.motion = 'reduce';
        const cs = getComputedStyle(document.querySelector('#rotate-overlay .panel'));
        const out = { animation: cs.animationName, transition: cs.transitionDuration };
        delete document.documentElement.dataset.motion;
        return out;
      })()`,
    );
    check(
      'a11y: data-motion reduce disables rotate overlay animation/transition',
      !!motionAttr && motionAttr.animation === 'none' && motionAttr.transition === '0s',
      JSON.stringify(motionAttr),
    );

    await touchTap(cdp, sessionId, pausePoint);
    const pausedHover = await waitForState(cdp, sessionId, (s) => s.paused && s.lifecycle.modal === 'duel-pause');
    const resumePoint = await elementPoint(cdp, sessionId, '#resume-btn');
    const HOVER_STYLE_EXPR = `(() => {
      const cs = getComputedStyle(document.getElementById('resume-btn'));
      return {
        hoverMedia: window.matchMedia('(hover: hover)').matches,
        bg: cs.backgroundColor,
        bgImage: cs.backgroundImage,
        border: cs.borderColor,
        shadow: cs.boxShadow,
        color: cs.color,
      };
    })()`;
    const hoverBefore = await tryEvaluate<{
      hoverMedia: boolean;
      bg: string;
      bgImage: string;
      border: string;
      shadow: string;
      color: string;
    }>(cdp, sessionId, HOVER_STYLE_EXPR);
    let hoverAfter: typeof hoverBefore = null;
    if (resumePoint) {
      await dispatchMouseMove(cdp, sessionId, resumePoint);
      await delay(120);
      hoverAfter = await tryEvaluate<typeof hoverBefore>(cdp, sessionId, HOVER_STYLE_EXPR);
    }
    check(
      'a11y: hover styles guarded under hover:none',
      !!pausedHover &&
        !!resumePoint &&
        !!hoverBefore &&
        !!hoverAfter &&
        hoverBefore.hoverMedia === false &&
        hoverAfter.hoverMedia === false &&
        hoverBefore.bg === hoverAfter.bg &&
        hoverBefore.bgImage === hoverAfter.bgImage &&
        hoverBefore.border === hoverAfter.border &&
        hoverBefore.shadow === hoverAfter.shadow &&
        hoverBefore.color === hoverAfter.color,
      JSON.stringify({ before: hoverBefore, after: hoverAfter }),
    );
    await cdp.send(
      'Emulation.setEmulatedMedia',
      { media: 'screen', features: [{ name: 'pointer', value: 'coarse' }, { name: 'hover', value: 'none' }] },
      sessionId,
      5000,
    );
    return {};
  }

  if (scenario === 'desktop-a11y') {
    const racing = await waitForPhase(cdp, sessionId, 'racing');
    check('desktop-a11y: reached racing phase', !!racing);
    if (!racing) return {};
    const uiInitial = await readUi(cdp, sessionId);
    check(
      'desktop-a11y: desktop help copy and control hint visible',
      !!uiInitial &&
        uiInitial.styles.controlsDisplay !== 'none' &&
        uiInitial.styles.helpTouchHidden === true &&
        uiInitial.styles.helpKeyboardHidden === false,
      uiInitial ? JSON.stringify(uiInitial.styles) : 'missing',
    );
    check('desktop-a11y: touch overlay hidden', racing.touch.overlay === false);

    await dispatchBlur(cdp, sessionId);
    const blurred = await waitForState(
      cdp,
      sessionId,
      (s) => s.paused && s.lifecycle.pauseReason === 'blur' && s.lifecycle.modal === 'duel-pause',
    );
    check(
      'desktop-a11y: blur auto-pauses desktop',
      !!blurred &&
        blurred.lifecycle.autoPaused === true &&
        blurred.lifecycle.inertCount > 0 &&
        blurred.lifecycle.activeElement === 'resume-btn',
      blurred ? JSON.stringify(blurred.lifecycle) : 'missing',
    );
    const uiBlur = await readUi(cdp, sessionId);
    check(
      'desktop-a11y: blur auto-pause announces via live status',
      !!uiBlur &&
        typeof uiBlur.styles.srStatus === 'string' &&
        uiBlur.styles.srStatus.includes('Game paused') &&
        uiBlur.styles.srStatusInert === false,
      uiBlur ? JSON.stringify({ sr: uiBlur.styles.srStatus, inert: uiBlur.styles.srStatusInert }) : 'missing',
    );
    const focusBefore = await tryEvaluate<string | null>(
      cdp,
      sessionId,
      "document.activeElement instanceof HTMLElement ? (document.activeElement.id || document.activeElement.tagName) : null",
    );
    await pressTab(cdp, sessionId, false);
    const focusAfterTab = await tryEvaluate<{
      active: string | null;
      inside: boolean;
      canvasInert: boolean;
    }>(
      cdp,
      sessionId,
      `({
        active: document.activeElement instanceof HTMLElement ? (document.activeElement.id || document.activeElement.tagName) : null,
        inside: !!document.getElementById('duel-pause')?.contains(document.activeElement),
        canvasInert: document.getElementById('scene')?.inert === true,
      })`,
    );
    check(
      'desktop-a11y: Tab stays inside pause dialog',
      focusBefore === 'resume-btn' &&
        !!focusAfterTab &&
        focusAfterTab.inside === true &&
        focusAfterTab.canvasInert === true &&
        focusAfterTab.active !== null,
      JSON.stringify({ focusBefore, focusAfterTab }),
    );
    const uiPrompt = await readUi(cdp, sessionId);
    if (uiPrompt) checkPauseOverlay(check, 'desktop-a11y-pause', uiPrompt, false);
    await keyboardDownUp(cdp, sessionId, 'Escape', 'Escape', 27);
    const resumed = await waitForState(cdp, sessionId, (s) => !s.paused && s.lifecycle.modal === null);
    const afterClose = await tryEvaluate<{ canvasInert: boolean; inertCount: number }>(
      cdp,
      sessionId,
      `({
        canvasInert: document.getElementById('scene')?.inert === true,
        inertCount: document.querySelectorAll('[inert]').length,
      })`,
    );
    check(
      'desktop-a11y: Escape resumes and clears inert',
      !!resumed &&
        !!afterClose &&
        afterClose.canvasInert === false &&
        afterClose.inertCount === 0,
      afterClose ? JSON.stringify(afterClose) : 'missing',
    );
    await keyboardDownUp(cdp, sessionId, 'Escape', 'Escape', 27);
    const pausedAgain = await waitForState(
      cdp,
      sessionId,
      (s) => s.paused && s.lifecycle.pauseReason === 'user' && s.lifecycle.modal === 'duel-pause',
    );
    check('desktop-a11y: Escape opens user pause', !!pausedAgain);
    await keyboardDownUp(cdp, sessionId, 'Escape', 'Escape', 27);
    const resumedAgain = await waitForState(cdp, sessionId, (s) => !s.paused && s.lifecycle.modal === null);
    check('desktop-a11y: Escape closes user pause', !!resumedAgain);
    return {};
  }

  if (scenario === 'result-a11y') {
    const racing = await waitForPhase(cdp, sessionId, 'racing');
    check('result-a11y: reached racing phase', !!racing);
    if (!racing) return {};
    const opened = await evaluate<boolean>(
      cdp,
      sessionId,
      "window.__galetideDebug?.openResult?.('win') === true",
    );
    check('result-a11y: debug seam opens result', opened === true, String(opened));
    const resultState = await waitForState(
      cdp,
      sessionId,
      (s) => s.phase === 'over' && s.lifecycle.modal === 'duel-result' && s.lifecycle.activeElement === 'duel-again',
    );
    check(
      'result-a11y: result dialog opens with inert backdrop and focus',
      !!resultState &&
        resultState.paused === false &&
        resultState.lifecycle.inertCount > 0 &&
        resultState.lifecycle.activeElement === 'duel-again',
      resultState ? JSON.stringify(resultState.lifecycle) : 'missing',
    );
    const focusInfo = await tryEvaluate<{
      ids: string[];
      active: string | null;
      canvasInert: boolean;
      resultContainsActive: boolean;
      pageInert: string[];
      srInert: boolean;
    }>(
      cdp,
      sessionId,
      `(() => {
        const modal = document.getElementById('duel-result');
        const sel = 'button:not([disabled]):not([hidden]), a[href], input:not([disabled]):not([hidden]), select:not([disabled]):not([hidden]), textarea:not([disabled]):not([hidden]), [tabindex]:not([tabindex="-1"])';
        return {
          ids: modal ? [...modal.querySelectorAll(sel)].filter((n) => !n.closest('[hidden]') && n.getClientRects().length > 0).map((n) => n.id || n.tagName) : [],
          active: document.activeElement instanceof HTMLElement ? (document.activeElement.id || document.activeElement.tagName) : null,
          canvasInert: document.getElementById('scene')?.inert === true,
          resultContainsActive: modal ? modal.contains(document.activeElement) : false,
          pageInert: [...document.body.children].filter((c) => c instanceof HTMLElement && c.inert).map((c) => c.id || c.tagName),
          srInert: !!document.getElementById('sr-status')?.closest('[inert]'),
        };
      })()`,
    );
    check(
      'result-a11y: result modal inert and focus containment',
      !!focusInfo &&
        focusInfo.canvasInert === true &&
        focusInfo.resultContainsActive === true &&
        focusInfo.active === 'duel-again' &&
        focusInfo.pageInert.includes('scene') &&
        focusInfo.pageInert.includes('touch-controls') &&
        focusInfo.srInert === false &&
        focusInfo.ids.length > 1,
      focusInfo ? JSON.stringify(focusInfo) : 'missing',
    );
    await pressTab(cdp, sessionId, true);
    const afterShiftTab = await tryEvaluate<string | null>(
      cdp,
      sessionId,
      "document.activeElement instanceof HTMLElement ? (document.activeElement.id || document.activeElement.tagName) : null",
    );
    const lastId = focusInfo?.ids[focusInfo.ids.length - 1] ?? null;
    check(
      'result-a11y: Shift+Tab wraps to last result focusable',
      !!focusInfo &&
        focusInfo.ids.length > 1 &&
        afterShiftTab === lastId &&
        afterShiftTab !== 'duel-again',
      `active=${String(afterShiftTab)} last=${String(lastId)} ids=${JSON.stringify(focusInfo?.ids)}`,
    );
    await pressTab(cdp, sessionId, false);
    const afterWrap = await tryEvaluate<string | null>(
      cdp,
      sessionId,
      "document.activeElement instanceof HTMLElement ? (document.activeElement.id || document.activeElement.tagName) : null",
    );
    check('result-a11y: Tab wraps back to first result focusable', afterWrap === 'duel-again', String(afterWrap));
    const uiResult = await readUi(cdp, sessionId);
    if (uiResult) {
      const panel = uiResult.rects.resultPanel;
      const again = uiResult.rects.duelAgain;
      const share = uiResult.rects.shareBtn;
      const postcard = uiResult.rects.postcardBtn;
      const runLink = uiResult.rects.runLink;
      check(
        'result-a11y: result panel and buttons fit touch targets',
        !!panel &&
          rectInsideViewport(panel, uiResult.viewport) &&
          !!again &&
          again.visible &&
          again.w >= 44 &&
          again.h >= 44 &&
          !!share &&
          share.visible &&
          share.w >= 44 &&
          share.h >= 44 &&
          !!postcard &&
          postcard.visible &&
          postcard.w >= 44 &&
          postcard.h >= 44 &&
          !!runLink &&
          runLink.visible &&
          runLink.h >= 44,
        JSON.stringify({ panel, again, share, postcard, runLink, vp: uiResult.viewport }),
      );
      checkFontsMin(check, 'result-a11y', uiResult, [
        'resultTitle',
        'resultStatus',
        'resultRunOffer',
        'resultRunLink',
        'resultResCaptain',
        'resultResDaily',
        'resultResChallenge',
      ]);
      const resultStyles = uiResult.styles as {
        resultHelpTouch?: { display: string; hidden: boolean; text: string } | null;
        resultHelpKeyboard?: { display: string; hidden: boolean } | null;
      };
      check(
        'result-a11y: result touch hint replaces keyboard hint',
        !!resultStyles.resultHelpTouch &&
          resultStyles.resultHelpTouch.display !== 'none' &&
          resultStyles.resultHelpTouch.hidden === false &&
          resultStyles.resultHelpTouch.text.includes('Tap the button above') &&
          !!resultStyles.resultHelpKeyboard &&
          (resultStyles.resultHelpKeyboard.display === 'none' ||
            resultStyles.resultHelpKeyboard.hidden === true),
        JSON.stringify({
          touch: resultStyles.resultHelpTouch,
          keyboard: resultStyles.resultHelpKeyboard,
        }),
      );
    }
    await evaluate(cdp, sessionId, "document.getElementById('duel-again')?.click()");
    const restarted = await waitForState(
      cdp,
      sessionId,
      (s) =>
        s.lifecycle.modal === null &&
        s.lifecycle.inertCount === 0 &&
        s.touch.overlay &&
        s.stageStarts > racing.stageStarts,
    );
    const afterClose = await tryEvaluate<{ canvasInert: boolean; activeInResult: boolean }>(
      cdp,
      sessionId,
      `({
        canvasInert: document.getElementById('scene')?.inert === true,
        activeInResult: !!document.getElementById('duel-result')?.contains(document.activeElement),
      })`,
    );
    check(
      'result-a11y: closing result restarts and clears inert',
      !!restarted &&
        restarted.paused === false &&
        restarted.phase !== 'over' &&
        !!afterClose &&
        afterClose.canvasInert === false &&
        afterClose.activeInResult === false,
      JSON.stringify({ restarted: restarted?.lifecycle, afterClose }),
    );
    return {};
  }

  if (scenario === 'refit-a11y') {
    const racing = await waitForPhase(cdp, sessionId, 'racing');
    check('refit-a11y: reached racing phase', !!racing);
    if (!racing) return {};
    const opened = await evaluate<boolean>(
      cdp,
      sessionId,
      'window.__galetideDebug?.openRefit?.(70) === true',
    );
    check('refit-a11y: debug seam opens refit', opened === true, String(opened));
    const refitState = await waitForState(
      cdp,
      sessionId,
      (s) => s.phase === 'refit' && s.lifecycle.modal === 'run-refit' && s.lifecycle.activeElement === 'refit-repair',
    );
    check(
      'refit-a11y: refit dialog opens with inert backdrop and first focusable',
      !!refitState &&
        refitState.paused === false &&
        refitState.lifecycle.inertCount > 0 &&
        refitState.lifecycle.activeElement === 'refit-repair',
      refitState ? JSON.stringify(refitState.lifecycle) : 'missing',
    );
    const focusInfo = await tryEvaluate<{
      ids: string[];
      active: string | null;
      canvasInert: boolean;
      refitContainsActive: boolean;
      pageInert: string[];
      srInert: boolean;
    }>(
      cdp,
      sessionId,
      `(() => {
        const modal = document.getElementById('run-refit');
        const sel = 'button:not([disabled]):not([hidden]), a[href], input:not([disabled]):not([hidden]), select:not([disabled]):not([hidden]), textarea:not([disabled]):not([hidden]), [tabindex]:not([tabindex="-1"])';
        return {
          ids: modal ? [...modal.querySelectorAll(sel)].filter((n) => !n.closest('[hidden]') && n.getClientRects().length > 0).map((n) => n.id || n.tagName) : [],
          active: document.activeElement instanceof HTMLElement ? (document.activeElement.id || document.activeElement.tagName) : null,
          canvasInert: document.getElementById('scene')?.inert === true,
          refitContainsActive: modal ? modal.contains(document.activeElement) : false,
          pageInert: [...document.body.children].filter((c) => c instanceof HTMLElement && c.inert).map((c) => c.id || c.tagName),
          srInert: !!document.getElementById('sr-status')?.closest('[inert]'),
        };
      })()`,
    );
    check(
      'refit-a11y: refit modal inert and focus containment',
      !!focusInfo &&
        focusInfo.canvasInert === true &&
        focusInfo.refitContainsActive === true &&
        focusInfo.active === 'refit-repair' &&
        focusInfo.pageInert.includes('scene') &&
        focusInfo.pageInert.includes('touch-controls') &&
        focusInfo.srInert === false &&
        focusInfo.ids.length > 1,
      focusInfo ? JSON.stringify(focusInfo) : 'missing',
    );
    await pressTab(cdp, sessionId, true);
    const afterShiftTab = await tryEvaluate<string | null>(
      cdp,
      sessionId,
      "document.activeElement instanceof HTMLElement ? (document.activeElement.id || document.activeElement.tagName) : null",
    );
    const lastId = focusInfo?.ids[focusInfo.ids.length - 1] ?? null;
    check(
      'refit-a11y: Shift+Tab wraps to last refit focusable',
      !!focusInfo &&
        focusInfo.ids.length > 1 &&
        afterShiftTab === lastId &&
        afterShiftTab !== 'refit-repair',
      `active=${String(afterShiftTab)} last=${String(lastId)} ids=${JSON.stringify(focusInfo?.ids)}`,
    );
    await pressTab(cdp, sessionId, false);
    const afterWrap = await tryEvaluate<string | null>(
      cdp,
      sessionId,
      "document.activeElement instanceof HTMLElement ? (document.activeElement.id || document.activeElement.tagName) : null",
    );
    check('refit-a11y: Tab wraps back to first refit focusable', afterWrap === 'refit-repair', String(afterWrap));
    const uiRefit = await readUi(cdp, sessionId);
    if (uiRefit) {
      const panel = uiRefit.rects.refitPanel;
      const buttons = [
        uiRefit.rects.refitRepair,
        uiRefit.rects.refitQuick,
        uiRefit.rects.refitPlated,
        uiRefit.rects.refitHelm,
      ];
      check(
        'refit-a11y: refit panel and buttons fit touch targets',
        !!panel &&
          rectInsideViewport(panel, uiRefit.viewport) &&
          buttons.every((b) => !!b && b.visible && b.w >= 44 && b.h >= 44),
        JSON.stringify({ panel, buttons, vp: uiRefit.viewport }),
      );
      checkFontsMin(check, 'refit-a11y', uiRefit, ['refitSpan', 'refitStrong']);
    }
    await evaluate(cdp, sessionId, "document.getElementById('refit-quick')?.click()");
    const advanced = await waitForState(
      cdp,
      sessionId,
      (s) =>
        s.lifecycle.modal === null &&
        s.lifecycle.inertCount === 0 &&
        s.touch.overlay &&
        s.runStage === racing.runStage + 1 &&
        s.stageStarts > racing.stageStarts,
    );
    const afterClose = await tryEvaluate<{ canvasInert: boolean; activeInRefit: boolean }>(
      cdp,
      sessionId,
      `({
        canvasInert: document.getElementById('scene')?.inert === true,
        activeInRefit: !!document.getElementById('run-refit')?.contains(document.activeElement),
      })`,
    );
    check(
      'refit-a11y: choosing refit advances stage and clears inert',
      !!advanced &&
        advanced.phase !== 'refit' &&
        !!afterClose &&
        afterClose.canvasInert === false &&
        afterClose.activeInRefit === false,
      JSON.stringify({ advanced: advanced?.lifecycle, runStage: advanced?.runStage, afterClose }),
    );
    return {};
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
          const pausedAtBoot =
            spec.scenario === 'rotate-portrait' ||
            spec.scenario === 'matrix-portrait' ||
            spec.scenario === 'rotate-duel' ||
            spec.scenario === 'rotation' ||
            spec.name === 'phone-desktop-override';
          if (pausedAtBoot) {
            check(
              'portrait game starts paused',
              snap.paused === true && typeof snap.t === 'number' && snap.t === t1,
              `paused=${String(snap.paused)} t1=${t1} t2=${String(snap.t)}`,
            );
          } else {
            check('game loop advancing', typeof snap.t === 'number' && snap.t > t1, `t1=${t1} t2=${String(snap.t)}`);
          }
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
