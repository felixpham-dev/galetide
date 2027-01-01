// O4 loopback browser lane: local Worker (wrangler dev --local) + two headless Chrome clients.
// Standalone (no src/net imports): drives built /quick over CDP.
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, statSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { createServer as createNetServer, type Socket } from 'node:net';
import { buildHeadersText } from './buildHeaders.ts';

const ROOT = resolve(import.meta.dirname, '..');
const OUT_DIR = join(ROOT, 'docs/captures/online/o5/browser');
const MN1_OUT_DIR = join(ROOT, 'docs/captures/menu/mn1');
const Q1_OUT_DIR = join(ROOT, 'docs/captures/online/q1');
const results: { status: string; checks: { name: string; ok: boolean; detail?: string }[]; error?: string; children?: unknown[] } = {
  status: 'running',
  checks: [],
};
let checks = 0;
const debugCdps: Cdp[] = [];
const browserErrors: { tab: string; msg: string }[] = [];
const childExits: { name: string; code: number | null; signal: string | null }[] = [];
const netResponses: { tab: string; url: string; status: number }[] = [];

function check(name: string, cond: boolean, detail?: string): void {
  checks++;
  results.checks.push({ name, ok: !!cond, ...(detail ? { detail } : {}) });
  if (!cond) throw new Error('check failed: ' + name + (detail ? ' (' + detail + ')' : ''));
}

function freePort(): Promise<number> {
  return new Promise((ok, fail) => {
    const s = createNetServer();
    s.once('error', fail);
    s.listen(0, '127.0.0.1', () => {
      const addr = s.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      s.close(() => ok(port));
    });
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function trackChild(name: string, child: ChildProcess): ChildProcess {
  child.once('exit', (code, signal) => {
    childExits.push({ name, code, signal });
  });
  return child;
}

function killChild(child: ChildProcess | null): Promise<void> {
  if (!child) return Promise.resolve();
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolveExit) => {
    const timer = setTimeout(() => resolveExit(), 1500);
    child.once('exit', () => {
      clearTimeout(timer);
      resolveExit();
    });
    try {
      child.kill('SIGKILL');
    } catch {
      clearTimeout(timer);
      resolveExit();
    }
  });
}

/** Minimal Cloudflare Pages _headers parser for the smoke static server (exact paths only). */
function parseHeadersFile(text: string): Map<string, Record<string, string>> {
  const map = new Map<string, Record<string, string>>();
  let current: Record<string, string> | null = null;
  for (const raw of text.split('\n')) {
    if (!raw.trim() || raw.trim().startsWith('#')) continue;
    if (!/^\s/.test(raw)) {
      current = {};
      map.set(raw.trim(), current);
      continue;
    }
    if (!current) continue;
    const idx = raw.indexOf(':');
    if (idx < 0) continue;
    const key = raw.slice(0, idx).trim();
    const value = raw.slice(idx + 1).trim();
    if (key && !key.startsWith('!')) current[key] = value;
  }
  return map;
}

interface MockWs {
  socket: Socket;
  sendText(text: string): void;
  sendClose(code: number, reason: string): void;
  closed: boolean;
}

class Cdp {
  private ws: WebSocket;
  private id = 0;
  private pending = new Map<number, { ok: (v: unknown) => void; fail: (e: Error) => void }>();
  private listeners: ((method: string, params: Record<string, unknown>) => void)[] = [];
  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data)) as { id?: number; method?: string; params?: Record<string, unknown>; result?: unknown; error?: { message?: string } };
      if (msg.id === undefined) {
        if (msg.method) for (const cb of this.listeners) cb(msg.method, msg.params || {});
        return;
      }
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.error) p.fail(new Error(msg.error.message || 'cdp error'));
      else p.ok(msg.result);
    };
  }
  onEvent(cb: (method: string, params: Record<string, unknown>) => void): void {
    this.listeners.push(cb);
  }
  static connect(url: string): Promise<Cdp> {
    return new Promise((ok, fail) => {
      const ws = new WebSocket(url);
      ws.onopen = () => ok(new Cdp(ws));
      ws.onerror = () => fail(new Error('cdp connect failed'));
    });
  }
  send<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const id = ++this.id;
    return new Promise((ok, fail) => {
      this.pending.set(id, { ok: (v) => ok(v as T), fail });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval<T = unknown>(expression: string): Promise<T> {
    const r = await this.send<{ result: { value?: T }; exceptionDetails?: unknown }>('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (r.exceptionDetails) throw new Error('eval threw: ' + expression.slice(0, 80));
    return r.result.value as T;
  }
  close(): void {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

async function startChrome(label: string, userDir: string, width: number, height: number, mobile: boolean, extraArgs: string[] = [], extraInit = ''): Promise<{ chrome: ChildProcess; cdp: Cdp }> {
  mkdirSync(userDir, { recursive: true });
  const portFile = join(userDir, 'DevToolsActivePort');
  try { unlinkSync(portFile); } catch { /* absent */ }
  const chrome = trackChild(
    label,
    spawn(
      'google-chrome',
      [
        '--headless=new',
        '--no-sandbox',
        '--disable-dev-shm-usage',
        '--remote-debugging-port=0',
        '--remote-debugging-address=127.0.0.1',
        `--user-data-dir=${userDir}`,
        '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
        '--disable-backgrounding-occluded-windows',
        ...extraArgs,
        'about:blank',
      ],
      { stdio: 'ignore' },
    ),
  );
  let port = 0;
  for (let i = 0; i < 150; i++) {
    try {
      const line = readFileSync(portFile, 'utf8').split('\n')[0]?.trim() ?? '';
      port = Number(line);
      if (port > 0) break;
    } catch {
      // file not written yet
    }
    await sleep(100);
  }
  if (!(port > 0)) throw new Error('chrome DevToolsActivePort missing for ' + label);
  let target: { webSocketDebuggerUrl: string } | null = null;
  for (let i = 0; i < 80; i++) {
    try {
      target = (await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json()) as { webSocketDebuggerUrl: string };
      if (target.webSocketDebuggerUrl) break;
    } catch {
      // retry
    }
    await sleep(100);
  }
  if (!target) throw new Error('chrome CDP target missing for ' + label);
  const cdp = await Cdp.connect(target.webSocketDebuggerUrl);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Network.enable').catch(() => {});
  cdp.send('Log.enable').catch(() => {});
  const baseInit = "window.__cspViolations = []; window.addEventListener('securitypolicyviolation', (e) => { window.__cspViolations.push(e.effectiveDirective || e.violatedDirective || 'unknown'); }); window.__lsSet = []; window.__lsRemove = []; window.__audioCtxCount = 0; (function(){ const AC = window.AudioContext || window.webkitAudioContext; if (AC) { const W = function(...a) { window.__audioCtxCount++; return new AC(...a); }; W.prototype = AC.prototype; try { Object.setPrototypeOf(W, AC); } catch {} window.AudioContext = W; } const s = Storage.prototype.setItem; const r = Storage.prototype.removeItem; Storage.prototype.setItem = function(k, v) { window.__lsSet.push(String(k)); return s.call(this, k, v); }; Storage.prototype.removeItem = function(k) { window.__lsRemove.push(String(k)); return r.call(this, k); }; })();";
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: extraInit ? `${baseInit};
${extraInit}` : baseInit,
  });
  cdp.onEvent((method, params) => {
    if (method === 'Runtime.exceptionThrown') {
      const d = params.exceptionDetails as { text?: string; exception?: { description?: string } } | undefined;
      browserErrors.push({ tab: label, msg: 'exception: ' + (d?.exception?.description || d?.text || 'unknown') });
    } else if (method === 'Runtime.consoleAPICalled') {
      if (params.type === 'error') {
        const args = (params.args as { value?: unknown; description?: string }[] | undefined) || [];
        browserErrors.push({ tab: label, msg: 'console.error: ' + args.map((a) => a.value ?? a.description ?? '').join(' ') });
      }
    } else if (method === 'Network.responseReceived') {
      const r = params.response as { url?: string; status?: number } | undefined;
      if (r?.url) netResponses.push({ tab: label, url: r.url, status: r.status || 0 });
    } else if (method === 'Log.entryAdded') {
      const e = params.entry as { level?: string; text?: string; url?: string } | undefined;
      if (e?.level === 'error') {
        browserErrors.push({ tab: label, msg: 'log: ' + (e.text || '') + ' @ ' + (e.url || '') });
      }
    }
  });
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
  if (mobile) await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  return { chrome, cdp };
}

async function waitFor(cdp: Cdp, expr: string, timeoutMs: number, label: string): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      if (await cdp.eval<boolean>(expr)) return;
    } catch {
      // page may still be loading
    }
    await sleep(150);
  }
  const doms: string[] = [];
  for (const c of debugCdps) {
    try {
      doms.push(await c.eval<string>(`JSON.stringify(Array.from(document.querySelectorAll('.qm-overlay')).filter((e) => !e.hidden).map((e) => e.id) ) + ' | ' + Array.from(document.querySelectorAll('.qm-status,[id$="Status"],[id$="Text"]')).map((e) => e.id + '=' + e.textContent).join('; ') + ' | boot=' + document.getElementById('bootErrorText').textContent + ' hidden=' + document.getElementById('bootError').hidden + ' | dbg=' + JSON.stringify(window.__quickDebug ? window.__quickDebug.snapshot() : null)`));
    } catch {
      doms.push('?');
    }
  }
  throw new Error('timeout waiting for ' + label + ' :: ' + doms.join(' ## '));
}

async function setViewport(cdp: Cdp, width: number, height: number, mobile: boolean, label: string): Promise<void> {
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
  await waitFor(cdp, `window.innerWidth === ${width} && window.innerHeight === ${height}`, 4000, label);
}

async function keyEvent(cdp: Cdp, type: 'keyDown' | 'keyUp', key: string, code: string, vk: number, extra: Record<string, unknown> = {}): Promise<void> {
  await cdp.send('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, ...extra });
}

async function keyTap(cdp: Cdp, key: string, code: string, vk: number, extra: Record<string, unknown> = {}): Promise<void> {
  await keyEvent(cdp, 'keyDown', key, code, vk, extra);
  await keyEvent(cdp, 'keyUp', key, code, vk, extra);
}

async function touchStart(cdp: Cdp, selectors: string[]): Promise<void> {
  const points = await cdp.eval<{ x: number; y: number; id: number }[]>(`(${JSON.stringify(selectors)}).map((sel, id) => { const r = document.querySelector(sel).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, id }; })`);
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: points.map((p) => ({ x: p.x, y: p.y, id: p.id, radiusX: 8, radiusY: 8, force: 1 })),
  });
}

async function touchEnd(cdp: Cdp): Promise<void> {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

async function capturePng(cdp: Cdp, name: string): Promise<void> {
  try {
    const shot = await cdp.send<{ data: string }>('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(MN1_OUT_DIR, name), Buffer.from(shot.data, 'base64'));
  } catch {
    // screenshots are human evidence only
  }
}

async function waitStableFraming(cdp: Cdp, prevResize: number, label: string): Promise<void> {
  await cdp.eval(`(() => { window.__framingSamples = []; if (window.__framingSampler) clearInterval(window.__framingSampler); window.__framingSampler = setInterval(() => { const f = window.__quickDebug.snapshot().framing; if (f) window.__framingSamples.push({ r: f.resizeCount, h: f.horizontalSpanFactor, v: f.verticalSpanFactor, a: f.aspect, s: f.ships.map((x) => x.visible).join(',') }); }, 80); })()`);
  await waitFor(cdp, `(() => { const s = window.__framingSamples; if (s.length < 8) return false; const last = s[s.length - 1]; if (last.r <= ${prevResize}) return false; const tail = s.slice(-3); return tail.every((x) => x.r === last.r) && Math.max(...tail.map((x) => x.h)) - Math.min(...tail.map((x) => x.h)) < 0.0008; })()`, 6000, label);
  await cdp.eval(`(() => { clearInterval(window.__framingSampler); window.__framingSampler = 0; })()`);
}

interface HudLayoutProbe {
  hidden: boolean; justify: string; vw: number; vh: number;
  topBottom: number; shipsTop: number; shipsBottom: number; shipsLeft: number; shipsRight: number; shipsCenterY: number;
  bottomTop: number; touchTop: number | null; touchH: number; hintTop: number | null; sw: number; cw: number;
}
async function hudLayoutProbe(cdp: Cdp): Promise<HudLayoutProbe> {
  return cdp.eval<HudLayoutProbe>(`(() => {
    const rect = (el) => el.getBoundingClientRect();
    const hud = document.getElementById('quickHud');
    const top = rect(document.querySelector('.qm-hud-top'));
    const ships = rect(document.querySelector('.qm-hud-ships'));
    const bottom = rect(document.querySelector('.qm-hud-bottom'));
    const touch = document.getElementById('qmTouch');
    const touchRect = touch && !touch.hidden && getComputedStyle(touch).display !== 'none' ? rect(touch) : null;
    const hint = document.getElementById('qmHint');
    const hintRect = hint && !hint.hidden && getComputedStyle(hint).display !== 'none' ? rect(hint) : null;
    return {
      hidden: hud.hidden,
      justify: getComputedStyle(hud).justifyContent,
      vw: innerWidth, vh: innerHeight,
      topBottom: top.bottom,
      shipsTop: ships.top, shipsBottom: ships.bottom, shipsLeft: ships.left, shipsRight: ships.right,
      shipsCenterY: (ships.top + ships.bottom) / 2,
      bottomTop: bottom.top,
      touchTop: touchRect ? touchRect.top : null,
      touchH: touchRect ? touchRect.height : 0,
      hintTop: hintRect ? hintRect.top : null,
      sw: document.documentElement.scrollWidth,
      cw: document.documentElement.clientWidth,
    };
  })()`);
}
function checkHudLayout(label: string, p: HudLayoutProbe, touchExpected: boolean): void {
  const upper = p.shipsCenterY < p.vh / 2 - 8;
  const gapOk = p.shipsTop >= p.topBottom - 0.5 && p.shipsTop - p.topBottom <= 16;
  const inView = p.shipsLeft >= 0 && p.shipsRight <= p.vw + 0.5 && p.shipsTop >= 0 && p.shipsBottom < p.bottomTop;
  const lowerTop = touchExpected ? p.touchTop : p.hintTop;
  const belowOk = lowerTop === null || lowerTop >= p.shipsBottom - 0.5;
  const touchOk = !touchExpected || (p.touchTop !== null && p.touchH >= 44);
  check(`Q4 HUD ${label}: ships bar top-aligned under top bar, center band free, bottom anchored, no overflow`, !p.hidden && upper && gapOk && inView && belowOk && touchOk && p.sw <= p.cw && p.justify !== 'space-between', JSON.stringify(p));
}

async function main(): Promise<void> {
  mkdirSync(OUT_DIR, { recursive: true });
  mkdirSync(MN1_OUT_DIR, { recursive: true });
  mkdirSync(Q1_OUT_DIR, { recursive: true });
  const tmp = mkdtempSync(join(tmpdir(), 'galetide-o5-'));
  const workerPort = await freePort();
  let wrangler: ChildProcess | null = null;
  let hostChrome: ChildProcess | null = null;
  let guestChrome: ChildProcess | null = null;
  let fallbackChrome: ChildProcess | null = null;
  let server: ReturnType<typeof createServer> | null = null;
  let downServer: ReturnType<typeof createServer> | null = null;
  let mockServer: ReturnType<typeof createServer> | null = null;
  const opens: Cdp[] = [];
  const staticOriginPromise = new Promise<string>((ok, fail) => {
    const srv = createServer();
    srv.once('error', fail);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      ok(`http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`);
    });
    server = srv;
  });
  const downStaticOriginPromise = new Promise<string>((ok, fail) => {
    const srv = createServer();
    srv.once('error', fail);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      ok(`http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`);
    });
    downServer = srv;
  });
  const mockDownPort = await new Promise<number>((ok, fail) => {
    const srv = createServer();
    srv.once('error', fail);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      ok(typeof addr === 'object' && addr ? addr.port : 0);
    });
    mockServer = srv;
  });
  const staticOrigin = await staticOriginPromise;
  const downStaticOrigin = await downStaticOriginPromise;
  try {
    // 1. Build a test bundle pointing at the local Worker (test-only VITE_NET_BASE).
    const outDir = join(tmp, 'dist-test');
    const buildEnv = { ...process.env, VITE_NET_BASE: `http://127.0.0.1:${workerPort}` };
    await new Promise<void>((ok, fail) => {
      const p = spawn('npx', ['--no-install', 'vite', 'build', '--config', 'vite.quick.config.ts', '--outDir', outDir], { cwd: ROOT, env: buildEnv, stdio: 'ignore' });
      p.on('exit', (code) => (code === 0 ? ok() : fail(new Error('quick test build failed: ' + code))));
      p.on('error', fail);
    });
    check('build: quick test dist emitted', existsSync(join(outDir, 'quick.html')));
    // Q3 menu stats bundle pointed at the mock Worker origin (/api/stats lanes).
    const menuTestDir = join(tmp, 'menu-test');
    {
      const menuEnv = { ...process.env, VITE_NET_BASE: `http://127.0.0.1:${mockDownPort}` };
      await new Promise<void>((ok, fail) => {
        const p = spawn('npx', ['--no-install', 'vite', 'build', '--config', 'vite.config.ts', '--outDir', menuTestDir], { cwd: ROOT, env: menuEnv, stdio: 'ignore' });
        p.on('exit', (code) => (code === 0 ? ok() : fail(new Error('menu test build failed: ' + code))));
        p.on('error', fail);
      });
      check('build: menu test dist emitted with /api/stats base', existsSync(join(menuTestDir, 'index.html')));
    }
    // unavailable-lane bundle pointed at a mock relay that reports mode stop
    const outDirDown = join(tmp, 'dist-down');
    const downEnv = { ...process.env, VITE_NET_BASE: `http://127.0.0.1:${mockDownPort}` };
    await new Promise<void>((ok, fail) => {
      const p = spawn('npx', ['--no-install', 'vite', 'build', '--config', 'vite.quick.config.ts', '--outDir', outDirDown], { cwd: ROOT, env: downEnv, stdio: 'ignore' });
      p.on('exit', (code) => (code === 0 ? ok() : fail(new Error('quick down test build failed: ' + code))));
      p.on('error', fail);
    });

    // 2. Local Worker (Durable Objects via Miniflare).
    wrangler = trackChild('wrangler', spawn(
      'npx',
      [
        '--no-install',
        'wrangler',
        'dev',
        '--config',
        'workers/net/wrangler.toml',
        '--local',
        '--persist-to',
        join(tmp, 'wrangler-state'),
        '--port',
        String(workerPort),
        '--var',
        'QUICK_MATCH_MODE:on',
        '--var',
        'TICKET_SECRET:test-secret-local',
        '--var',
        `ALLOWED_ORIGINS:${staticOrigin}`,
      ],
      { cwd: ROOT, stdio: 'ignore' },
    ));
    let workerUp = false;
    for (let i = 0; i < 150; i++) {
      try {
        const res = await fetch(`http://127.0.0.1:${workerPort}/api/geo`);
        if (res.ok) {
          const geo = (await res.json()) as { mode?: string };
          workerUp = geo.mode === 'on';
          if (workerUp) break;
        }
      } catch {
        // retry
      }
      await sleep(200);
    }
    check('worker: local wrangler dev on + /api/geo mode on', workerUp);

    // 3. Static servers for built quick entries + mock relay (unavailable lane, then kill-switch lanes).
    const mime: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.png': 'image/png' };
    const menuDistDir = join(ROOT, 'dist');
    const headersTemplate = readFileSync(join(ROOT, 'public/_headers'), 'utf8');
    const testHeaders = parseHeadersFile(buildHeadersText(headersTemplate, `http://127.0.0.1:${workerPort}`));
    const downTestHeaders = parseHeadersFile(buildHeadersText(headersTemplate, `http://127.0.0.1:${mockDownPort}`));
    const makeHandler = (dir: string, origin: string, headersMap: Map<string, Record<string, string>>, menuDir: string = menuDistDir) => (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse): void => {
      try {
        const url = new URL(req.url || '/', origin);
        if (url.pathname === '/favicon.ico') {
          res.writeHead(204, { 'cache-control': 'public, max-age=86400' });
          res.end();
          return;
        }
        if (url.pathname === '/mobile') {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
          res.end('<!doctype html><title>mobile fallback</title><a id="retry" href="#">retry</a>');
          return;
        }
        const ruleHeaders = { ...(headersMap.get('/*') ?? {}), ...(headersMap.get(url.pathname) ?? {}) };
        const p = url.pathname === '/quick' ? 'quick.html' : url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, '');
        let file = join(dir, p);
        if (!file.startsWith(dir)) {
          res.writeHead(404, { 'content-type': 'text/plain', ...ruleHeaders });
          res.end('not found');
          return;
        }
        if (!existsSync(file) || !statSync(file).isFile()) {
          const alt = join(menuDir, p);
          if (!p.includes('..') && alt.startsWith(menuDir + '/') && existsSync(alt) && statSync(alt).isFile()) file = alt;
          else {
            res.writeHead(404, { 'content-type': 'text/plain', ...ruleHeaders });
            res.end('not found');
            return;
          }
        }
        res.writeHead(200, { 'content-type': mime[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store', ...ruleHeaders });
        res.end(readFileSync(file));
      } catch {
        res.writeHead(500);
        res.end();
      }
    };
    const wireStatic = (srv: ReturnType<typeof createServer>, handler: ReturnType<typeof makeHandler>): void => {
      srv.removeAllListeners('request');
      srv.on('request', handler);
    };
    wireStatic(server!, makeHandler(outDir, staticOrigin, testHeaders));
    wireStatic(downServer!, makeHandler(outDirDown, downStaticOrigin, downTestHeaders, menuTestDir));

    // Controllable mock relay: HTTP geo + minimal Node WebSocket handshake/frame relay for kill lanes.
    let mockMode = 'stop' as 'stop' | 'on';
    let mockGeoCountry = 'VN';
    let mockStatsMode = 'ok' as 'ok' | 'error' | 'invalid' | 'timeout';
    let mockFreshLimit = false;
    let mockStatsRequests = 0;
    const defaultMockStats = { v: 1, day: '2027-01-01', dailyCap: 100, matchesToday: 37, remainingToday: 63, activePlayers: 4, waitingPlayers: 1, fastestWinMs: 14230 };
    let mockStats: { v: number; day: string; dailyCap: number; matchesToday: number; remainingToday: number; activePlayers: number; waitingPlayers: number; fastestWinMs: number | null } = { ...defaultMockStats };
    let mockPeerHost = 'US';
    let mockPeerGuest = 'VN';
    let killBehavior = 'drain-race' as 'stop-queue' | 'drain-queue' | 'stop-race' | 'drain-race' | 'daily-limit-close';
    let dropHostSnaps = false;
    let mockGuestInputLog: Record<string, unknown>[] | null = null;
    const lobbyMockWs: MockWs[] = [];
    const mockRooms: Map<string, { sockets: MockWs[]; peers: Map<MockWs, MockWs>; guest?: MockWs; host?: MockWs; lastHostSnap?: string }> = new Map();
    const wsSendFrame = (socket: Socket, opcode: number, payload: Buffer): void => {
      if (socket.destroyed) return;
      const len = payload.length;
      let header: Buffer;
      if (len < 126) {
        header = Buffer.from([0x80 | opcode, len]);
      } else if (len < 65536) {
        header = Buffer.alloc(4);
        header[0] = 0x80 | opcode;
        header[1] = 126;
        header.writeUInt16BE(len, 2);
      } else {
        header = Buffer.alloc(10);
        header[0] = 0x80 | opcode;
        header[1] = 127;
        header.writeBigUInt64BE(BigInt(len), 2);
      }
      socket.write(Buffer.concat([header, payload]));
    };
    const makeMockWs = (socket: Socket): MockWs => {
      const ws: MockWs = {
        socket,
        closed: false,
        sendText(text: string) { if (!ws.closed) wsSendFrame(socket, 0x1, Buffer.from(text, 'utf8')); },
        sendClose(code: number, reason: string) {
          if (ws.closed) return;
          ws.closed = true;
          const body = Buffer.alloc(2 + Buffer.byteLength(reason));
          body.writeUInt16BE(code, 0);
          body.write(reason, 2);
          wsSendFrame(socket, 0x8, body);
          socket.end();
        },
      };
      socket.once('close', () => { ws.closed = true; });
      return ws;
    };
    const mockUpgrade = (req: import('node:http').IncomingMessage, socket: Socket): void => {
      socket.on('error', () => { /* client aborts/reset during kill/rotate lanes */ });
      const url = new URL(req.url || '/', `http://127.0.0.1:${mockDownPort}`);
      if (mockMode !== 'on') {
        socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
        return;
      }
      const key = req.headers['sec-websocket-key'];
      if (typeof key !== 'string') {
        socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
        return;
      }
      const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
      const protocols = String(req.headers['sec-websocket-protocol'] ?? '').split(',').map((v) => v.trim());
      const pick = protocols.includes('galetide-v1') ? 'galetide-v1' : '';
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\n' +
          'Upgrade: websocket\r\n' +
          'Connection: Upgrade\r\n' +
          `Sec-WebSocket-Accept: ${accept}\r\n` +
          (pick ? `Sec-WebSocket-Protocol: ${pick}\r\n` : '') +
          '\r\n',
      );
      const ws = makeMockWs(socket);
      let buf = Buffer.alloc(0);
      const onText = (text: string): void => {
        let msg: Record<string, unknown>;
        try { msg = JSON.parse(text) as Record<string, unknown>; } catch { return; }
        if (url.pathname === '/ws/lobby') {
          if (msg.t === 'hello') {
            ws.sendText(JSON.stringify({ v: 1, t: 'queued', region: mockGeoCountry, relaxAfterMs: 15000, maxWaitMs: 45000 }));
            if (killBehavior === 'daily-limit-close') {
              setTimeout(() => ws.sendClose(1012, 'daily_limit'), 350);
            } else if (killBehavior === 'stop-queue' || killBehavior === 'drain-queue') {
              setTimeout(() => {
                if (killBehavior === 'drain-queue') ws.sendText(JSON.stringify({ v: 1, t: 'error', code: 'unavailable', msg: 'unavailable' }));
                setTimeout(() => ws.sendClose(1012, 'unavailable'), killBehavior === 'drain-queue' ? 30 : 0);
              }, 700);
            } else {
              setTimeout(() => {
                if (ws.closed || lobbyMockWs.length < 2) return;
                const [a, b] = lobbyMockWs.filter((c) => !c.closed).slice(0, 2);
                if (!a || !b) return;
                const roomId = 'ROOM' + randomBytes(10).toString('hex');
                const token = 'tok_' + randomBytes(8).toString('hex') + '.' + 's'.repeat(43);
                a.sendText(JSON.stringify({ v: 1, t: 'matched', roomId, role: 'host', token, relayPath: '/ws/room', peerRegion: mockPeerHost, seed: 12345, rulesetHash: 'quick-v1' }));
                b.sendText(JSON.stringify({ v: 1, t: 'matched', roomId, role: 'guest', token, relayPath: '/ws/room', peerRegion: mockPeerGuest, seed: 12345, rulesetHash: 'quick-v1' }));
              }, 600);
            }
          }
        } else if (url.pathname === '/ws/room') {
          const roomId = url.searchParams.get('room') ?? '';
          const room = mockRooms.get(roomId);
          if (room) {
            if (msg.t === 'in') {
              room.guest = ws;
              if (mockGuestInputLog) mockGuestInputLog.push({ seq: msg.seq, fire: msg.fire, fireSeq: msg.fireSeq });
            } else if (msg.t === 'snap') {
              room.host = ws;
              room.lastHostSnap = text;
              if (dropHostSnaps) return;
            }
          }
          const peer = room?.peers.get(ws);
          if (peer && !peer.closed) peer.sendText(text);
        }
      };
      ws.socket.on('data', (chunk: Buffer) => {
        buf = Buffer.concat([buf, chunk]);
        while (buf.length >= 2) {
          const b0 = buf[0]!;
          const b1 = buf[1]!;
          const opcode = b0 & 0x0f;
          const masked = (b1 & 0x80) !== 0;
          let len = b1 & 0x7f;
          let offset = 2;
          if (len === 126) {
            if (buf.length < 4) return;
            len = buf.readUInt16BE(2);
            offset = 4;
          } else if (len === 127) {
            if (buf.length < 10) return;
            len = Number(buf.readBigUInt64BE(2));
            offset = 10;
          }
          const maskLen = masked ? 4 : 0;
          if (buf.length < offset + maskLen + len) return;
          const mask = masked ? buf.subarray(offset, offset + 4) : null;
          const payload = Buffer.from(buf.subarray(offset + maskLen, offset + maskLen + len));
          if (mask) for (let i = 0; i < payload.length; i++) payload[i] = payload[i]! ^ mask[i % 4]!;
          buf = buf.subarray(offset + maskLen + len);
          if (opcode === 0x1) onText(payload.toString('utf8'));
          else if (opcode === 0x8) { ws.closed = true; socket.end(); return; }
          else if (opcode === 0x9) wsSendFrame(socket, 0xa, payload);
        }
      });
      if (url.pathname === '/ws/lobby') lobbyMockWs.push(ws);
      if (url.pathname === '/ws/room') {
        const roomId = url.searchParams.get('room') ?? '';
        const room = mockRooms.get(roomId) ?? { sockets: [] as MockWs[], peers: new Map<MockWs, MockWs>(), guest: undefined, host: undefined, lastHostSnap: undefined };
        mockRooms.set(roomId, room);
        if (room.sockets.length < 2) {
          room.sockets.push(ws);
          if (room.sockets.length === 2) {
            const [h, g] = room.sockets;
            room.peers.set(h, g);
            room.peers.set(g, h);
            h.sendText(JSON.stringify({ v: 1, t: 'peer', joined: true }));
            g.sendText(JSON.stringify({ v: 1, t: 'peer', joined: true }));
          }
        }
        ws.socket.on('close', () => {
          const idx = room.sockets.indexOf(ws);
          if (idx >= 0) room.sockets.splice(idx, 1);
          const peer = room.peers.get(ws);
          room.peers.delete(ws);
          if (peer && !peer.closed) peer.sendText(JSON.stringify({ v: 1, t: 'peer', joined: false }));
        });
      }
    };
    mockServer!.on('upgrade', mockUpgrade);
    mockServer!.on('request', (req, res) => {
      const headers = { 'access-control-allow-origin': downStaticOrigin, 'cache-control': 'no-store' };
      const reqUrl = req.url || '';
      if (reqUrl.startsWith('/api/stats')) {
        mockStatsRequests += 1;
        if (mockStatsMode === 'timeout') return;
        if (mockStatsMode === 'error') {
          res.writeHead(503, { ...headers, 'content-type': 'text/plain' });
          res.end('unavailable');
          return;
        }
        const body = reqUrl.includes('fresh=1') && mockFreshLimit
          ? { ...mockStats, matchesToday: 100, remainingToday: 0 }
          : mockStatsMode === 'invalid' ? { v: 2 } : mockStats;
        res.writeHead(200, { ...headers, 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
        return;
      }
      if ((req.url || '').startsWith('/api/geo')) {
        res.writeHead(200, { ...headers, 'content-type': 'application/json' });
        res.end(JSON.stringify({ v: 1, country: mockGeoCountry, mode: mockMode === 'on' ? 'on' : 'stop', quick: mockMode === 'on' }));
        return;
      }
      res.writeHead(503, { ...headers, 'content-type': 'text/plain' });
      res.end('quick_unavailable');
    });

    // 3b. Strict CSP header present on /quick and /quick.html with build-time Worker origins.
    const quickRes = await fetch(`${staticOrigin}/quick`);
    const cspHeader = quickRes.headers.get('content-security-policy') ?? '';
    check('csp: /quick header present + strict + worker origins + img-src self data', quickRes.ok && cspHeader.includes("script-src 'self'") && cspHeader.includes("style-src 'self'") && cspHeader.includes("object-src 'none'") && cspHeader.includes("frame-ancestors 'none'") && cspHeader.includes("img-src 'self' data:") && cspHeader.includes(`http://127.0.0.1:${workerPort}`) && cspHeader.includes(`ws://127.0.0.1:${workerPort}`) && !cspHeader.includes('unsafe-inline'), cspHeader);
    const quickHtmlRes = await fetch(`${staticOrigin}/quick.html`);
    check('csp: /quick.html header present', (quickHtmlRes.headers.get('content-security-policy') ?? '') === cspHeader);
    const indexCsp = (await fetch(`${staticOrigin}/duel`)).headers.get('content-security-policy');
    check('csp: no CSP response header on solo paths in smoke server', indexCsp === null || indexCsp.length === 0);

    // 4. Two isolated Chrome processes (host desktop, guest mobile).
    const host = await startChrome('host', join(tmp, 'chrome-host'), 1280, 720, false);
    hostChrome = host.chrome;
    const guest = await startChrome('guest', join(tmp, 'chrome-guest'), 390, 844, true);
    guestChrome = guest.chrome;
    opens.push(host.cdp, guest.cdp);
    debugCdps.push(host.cdp, guest.cdp);
    for (const cdp of [host.cdp, guest.cdp]) {
      await cdp.send('Page.navigate', { url: `${staticOrigin}/quick?debug=1` });
    }

    // preflight both (guest starts touch portrait -> start action gated)
    for (const cdp of [host.cdp, guest.cdp]) {
      await waitFor(cdp, `document.getElementById('qmPreflight') && !document.getElementById('qmPreflight').hidden`, 15000, 'preflight panel');
    }
    await waitFor(host.cdp, `document.getElementById('qmRelayStatus').textContent === 'Relay ready' && !document.getElementById('qmFind').disabled`, 12000, 'host relay ready');
    await waitFor(guest.cdp, `document.getElementById('qmRelayStatus').textContent === 'Relay ready'`, 12000, 'guest relay ready');
    const hostPre = await host.cdp.eval<{ title: string; summary: string; notice: string; notes: string; region: string; help: string; toggleLabel: string; pressed: string; active: string | null }>(`(() => ({
      title: document.getElementById('qmPreflightTitle').textContent,
      summary: document.querySelector('#qmPreflight p').textContent,
      notice: document.querySelector('#qmPreflight .qm-note').textContent,
      notes: Array.from(document.querySelectorAll('#qmPreflight .qm-note')).map((e) => e.textContent).join(' | '),
      region: document.getElementById('qmRegionLine').textContent,
      help: document.getElementById('qmHelp') ? document.getElementById('qmHelp').textContent : '',
      toggleLabel: document.getElementById('qmRegionToggle').getAttribute('aria-label') || '',
      pressed: document.getElementById('qmRegionToggle').getAttribute('aria-pressed') || '',
      active: document.activeElement ? document.activeElement.id : null,
    }))()`);
    check('preflight: title copy', hostPre.title === 'BROADSIDE QUICK MATCH', hostPre.title);
    check('preflight: notice copy', hostPre.notice.includes('No accounts, chat or match history.'), hostPre.notice);
    check('preflight: region qualifier', /Your region: approx\. .* \(from your connection\)/.test(hostPre.region), hostPre.region);
    check('preflight: honest rival-region privacy notice', hostPre.notes.includes('Rivals still receive your approximate region') && hostPre.notes.includes('Keep screen on — hiding or locking concedes the duel.'), hostPre.notes);
    check('preflight: help & controls details present', hostPre.help.includes('Help & controls') && hostPre.help.includes('W/S or Up/Down throttle') && hostPre.help.includes('G double shot') && !hostPre.help.includes('double-click') && hostPre.help.includes('tap DOUBLE for a double shot') && hostPre.help.includes('No pause online'), hostPre.help.slice(0, 160));
    check('a11y: region toggle fixed accessible name + pressed state', hostPre.toggleLabel === 'Show my region on screen / hide my region on screen' && hostPre.pressed === 'true', JSON.stringify({ label: hostPre.toggleLabel, pressed: hostPre.pressed }));
    check('a11y: preflight focuses dialog heading', hostPre.active === 'qmPreflightTitle', String(hostPre.active));
    const hostDesktopTouch = await host.cdp.eval<{ display: string; hidden: boolean; hit: boolean; hintShown: boolean; kbShown: boolean; touchShown: boolean }>(`(() => {
      const t = document.getElementById('qmTouch');
      const cs = getComputedStyle(t);
      const r = t.getBoundingClientRect();
      const centerHit = r.width > 0 ? document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) : null;
      const hint = document.getElementById('qmHint');
      const kb = document.querySelector('.qm-help-kb');
      const touch = document.querySelector('.qm-help-touch');
      return { display: cs.display, hidden: t.hidden, hit: !!centerHit && (centerHit === t || t.contains(centerHit)), hintShown: !!hint && !hint.hidden && getComputedStyle(hint).display !== 'none', kbShown: !!kb && getComputedStyle(kb).display !== 'none', touchShown: !!touch && getComputedStyle(touch).display !== 'none' };
    })()`);
    check('desktop: touch controls hidden/not hittable + keyboard hint/help shown', hostDesktopTouch.display === 'none' && hostDesktopTouch.hidden && !hostDesktopTouch.hit && hostDesktopTouch.hintShown && hostDesktopTouch.kbShown && !hostDesktopTouch.touchShown, JSON.stringify(hostDesktopTouch));
    await setViewport(host.cdp, 390, 844, false, 'host desktop portrait');
    const hostPortrait = await host.cdp.eval<{ touchInput: boolean; noteHidden: boolean; findDisabled: boolean; findText: string; touchHidden: boolean }>(`(() => ({
      touchInput: document.body.classList.contains('touch-input'),
      noteHidden: document.getElementById('qmRotateNote').hidden,
      findDisabled: document.getElementById('qmFind').disabled,
      findText: document.getElementById('qmFind').textContent,
      touchHidden: document.getElementById('qmTouch').hidden,
    }))()`);
    check('desktop: portrait has no touch gate (find enabled, no rotate note/touch)', !hostPortrait.touchInput && hostPortrait.noteHidden && !hostPortrait.findDisabled && hostPortrait.findText === 'FIND RIVAL' && hostPortrait.touchHidden, JSON.stringify(hostPortrait));
    await setViewport(host.cdp, 1280, 720, false, 'host desktop viewport restore');
    await host.cdp.eval(`document.getElementById('qmRegionToggle').click()`);
    const regionToggle = await host.cdp.eval<{ text: string; pressed: string; line: string; stored: string | null; label: string }>(`(() => ({
      text: document.getElementById('qmRegionToggle').textContent,
      pressed: document.getElementById('qmRegionToggle').getAttribute('aria-pressed'),
      line: document.getElementById('qmRegionLine').textContent,
      stored: localStorage.getItem('galetide.quick.showRegion.v1'),
      label: document.getElementById('qmRegionToggle').getAttribute('aria-label'),
    }))()`);
    check('region: toggle local-only label/pressed/storage', regionToggle.text === 'SHOW MY REGION ON SCREEN' && regionToggle.pressed === 'false' && regionToggle.line.includes('hidden on this screen') && regionToggle.line.includes('rival still receives') && regionToggle.stored === '0' && regionToggle.label === 'Show my region on screen / hide my region on screen', JSON.stringify(regionToggle));
    await host.cdp.eval(`document.getElementById('qmRegionToggle').click()`);
    try {
      await host.cdp.eval(`(() => { const d = document.getElementById('qmHelp'); if (d) d.open = true; })()`);
      const shot = await host.cdp.send<{ data: string }>('Page.captureScreenshot', { format: 'png' });
      writeFileSync(join(OUT_DIR, 'help-privacy-copy.png'), Buffer.from(shot.data, 'base64'));
      await host.cdp.eval(`(() => { const d = document.getElementById('qmHelp'); if (d) d.open = false; })()`);
    } catch {
      // screenshot is human evidence only
    }

    // mobile touch detection + portrait preflight gate (guest starts 390x844)
    const guestPortraitGate = await guest.cdp.eval<{ touchInput: boolean; maxTouchPoints: number; touchHidden: boolean; noteShown: boolean; findDisabled: boolean; kbDisplay: string; touchHelpDisplay: string; links: { aria: string | null; tab: string | null; prevented: boolean; enterPrevented: boolean }[]; mainMenuOk: boolean; helpOk: boolean; regionOk: boolean; framingNull: boolean }>(`(() => {
      const links = Array.from(document.querySelectorAll('#qmPreflight [data-qm-start]')).map((a) => {
        const ev = new MouseEvent('click', { bubbles: true, cancelable: true });
        a.dispatchEvent(ev);
        const kev = new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true });
        a.dispatchEvent(kev);
        return { aria: a.getAttribute('aria-disabled'), tab: a.getAttribute('tabindex'), prevented: ev.defaultPrevented, enterPrevented: kev.defaultPrevented };
      });
      const mm = Array.from(document.querySelectorAll('#qmPreflight a')).find((a) => a.textContent === 'MAIN MENU');
      const mr = mm ? mm.getBoundingClientRect() : null;
      const mel = mr ? document.elementFromPoint(mr.left + mr.width / 2, mr.top + mr.height / 2) : null;
      const note = document.getElementById('qmRotateNote');
      const details = document.getElementById('qmHelp');
      const summary = details ? details.querySelector('summary') : null;
      const sr = summary ? summary.getBoundingClientRect() : null;
      const sel = sr ? document.elementFromPoint(sr.left + sr.width / 2, sr.top + sr.height / 2) : null;
      let helpOk = false;
      if (details && summary && sr && sel && (sel === summary || summary.contains(sel))) {
        const before = details.open;
        summary.click();
        helpOk = details.open !== before && sr.width > 0 && sr.height > 0;
        summary.click();
      }
      const region = document.getElementById('qmRegionToggle');
      const rr = region ? region.getBoundingClientRect() : null;
      const rel = rr ? document.elementFromPoint(rr.left + rr.width / 2, rr.top + rr.height / 2) : null;
      let regionOk = false;
      if (region && rr && rel && (rel === region || region.contains(rel))) {
        const before = region.getAttribute('aria-pressed');
        region.click();
        regionOk = region.getAttribute('aria-pressed') !== before;
        region.click();
      }
      return {
        touchInput: document.body.classList.contains('touch-input'),
        maxTouchPoints: navigator.maxTouchPoints || 0,
        touchHidden: document.getElementById('qmTouch').hidden,
        noteShown: !note.hidden && getComputedStyle(note).display !== 'none' && note.textContent.includes('Rotate your device to landscape'),
        findDisabled: document.getElementById('qmFind').disabled,
        kbDisplay: getComputedStyle(document.querySelector('.qm-help-kb')).display,
        touchHelpDisplay: getComputedStyle(document.querySelector('.qm-help-touch')).display,
        links,
        mainMenuOk: !!mm && !!mr && mr.width >= 44 && mr.height >= 44 && !!mel && (mel === mm || mel.contains(mm)) && mm.tabIndex >= 0,
        helpOk,
        regionOk,
        framingNull: window.__quickDebug.snapshot().framing === null,
      };
    })()`);
    check('touch: emulated mobile sets body.touch-input + touch controls ready', guestPortraitGate.touchInput && guestPortraitGate.maxTouchPoints > 0 && guestPortraitGate.touchHidden === false, JSON.stringify(guestPortraitGate));
    check('touch: device-aware help (touch block shown, keyboard hidden)', guestPortraitGate.kbDisplay === 'none' && guestPortraitGate.touchHelpDisplay !== 'none', JSON.stringify(guestPortraitGate));
    check('touch portrait preflight: rotate note shown + FIND disabled + start links gated (click + Enter)', guestPortraitGate.noteShown && guestPortraitGate.findDisabled && guestPortraitGate.links.length === 2 && guestPortraitGate.links.every((l) => l.aria === 'true' && l.tab === '-1' && l.prevented && l.enterPrevented), JSON.stringify(guestPortraitGate.links));
    check('touch portrait preflight: MAIN MENU/help/region remain usable', guestPortraitGate.mainMenuOk && guestPortraitGate.helpOk && guestPortraitGate.regionOk, JSON.stringify({ mainMenuOk: guestPortraitGate.mainMenuOk, helpOk: guestPortraitGate.helpOk, regionOk: guestPortraitGate.regionOk }));
    check('debug: framing is null outside racing', guestPortraitGate.framingNull === true);
    await capturePng(guest.cdp, 'quick-preflight-portrait-390x844.png');

    // mobile preflight geometry
    const guestGeo = await guest.cdp.eval<{ sw: number; cw: number; findH: number; findW: number }>(`(() => {
      const b = document.getElementById('qmFind').getBoundingClientRect();
      return { sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, findH: b.height, findW: b.width };
    })()`);
    check('mobile: preflight no horizontal overflow (390x844)', guestGeo.sw <= guestGeo.cw, JSON.stringify(guestGeo));
    const preMenu = await guest.cdp.eval<{ sw: number; cw: number; href: string | null; text: string; rectOk: boolean; hit: boolean; focusable: boolean }>(`(() => {
      const a = Array.from(document.querySelectorAll('#qmPreflight a')).find((x) => x.textContent === 'MAIN MENU');
      const r = a ? a.getBoundingClientRect() : null;
      const el = r ? document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) : null;
      if (a instanceof HTMLElement) a.focus({ preventScroll: true });
      const focusable = !!a && a.tabIndex >= 0 && document.activeElement === a;
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      return { sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, href: a ? a.getAttribute('href') : null, text: a ? a.textContent : '', rectOk: !!r && r.width >= 44 && r.height >= 44 && r.left >= 0 && r.right <= window.innerWidth, hit: !!a && (el === a || (el ? el.contains(a) : false)), focusable };
    })()`);
    check('quick nav: preflight MAIN MENU anchor visible/target >= 44/no overflow', preMenu.href === '/' && preMenu.text === 'MAIN MENU' && preMenu.rectOk && preMenu.hit && preMenu.sw <= preMenu.cw, JSON.stringify(preMenu));
    check('quick nav: preflight MAIN MENU anchor focusable', preMenu.focusable === true, JSON.stringify(preMenu));
    check('mobile: primary target >= 44px', guestGeo.findH >= 44 && guestGeo.findW >= 44, JSON.stringify(guestGeo));
    for (const [vw, vh] of [[568, 320], [844, 390], [640, 280]] as const) {
      await guest.cdp.send('Emulation.setDeviceMetricsOverride', { width: vw, height: vh, deviceScaleFactor: 1, mobile: true });
      await waitFor(guest.cdp, `window.innerWidth === ${vw} && (() => { const b = document.getElementById('qmFind').getBoundingClientRect(); return b.width > 0 && b.height > 0 && b.left >= 0 && b.right <= window.innerWidth && b.top >= 0 && b.bottom <= window.innerHeight; })()`, 4000, `viewport ${vw}x${vh}`);
      const g = await guest.cdp.eval<{ sw: number; cw: number; findH: number; findW: number; hit: boolean; rectIn: boolean; mH: number; mW: number; mHit: boolean; mRectIn: boolean }>(`(() => {
        const b = document.getElementById('qmFind').getBoundingClientRect();
        const el = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
        const ma = Array.from(document.querySelectorAll('#qmPreflight a')).find((a) => a.textContent === 'MAIN MENU');
        const mr = ma ? ma.getBoundingClientRect() : null;
        const mel = mr ? document.elementFromPoint(mr.left + mr.width / 2, mr.top + mr.height / 2) : null;
        return {
          sw: document.documentElement.scrollWidth,
          cw: document.documentElement.clientWidth,
          findH: b.height,
          findW: b.width,
          hit: el === document.getElementById('qmFind') || (el ? el.contains(document.getElementById('qmFind')) : false),
          rectIn: b.left >= 0 && b.top >= 0 && b.right <= window.innerWidth && b.bottom <= window.innerHeight,
          mH: mr ? mr.height : 0,
          mW: mr ? mr.width : 0,
          mHit: !!ma && !!mel && (mel === ma || mel.contains(ma)),
          mRectIn: !!mr && mr.left >= 0 && mr.top >= 0 && mr.right <= window.innerWidth && mr.bottom <= window.innerHeight,
        };
      })()`);
      check(`mobile: preflight no overflow + target >= 44 + visible inside viewport (${vw}x${vh})`, g.sw <= g.cw && g.findH >= 44 && g.findW >= 44 && g.hit && g.rectIn, JSON.stringify(g));
      check(`mobile: preflight MAIN MENU target >= 44 + hit + inside viewport (${vw}x${vh})`, g.mH >= 44 && g.mW >= 44 && g.mHit && g.mRectIn, JSON.stringify(g));
    }
    await setViewport(guest.cdp, 844, 390, true, 'guest landscape unlock');
    const guestUnlocked = await guest.cdp.eval<{ noteHidden: boolean; findDisabled: boolean; links: { aria: string | null; tab: string | null }[]; focusable: boolean }>(`(() => {
      const f = document.getElementById('qmFind');
      f.focus({ preventScroll: true });
      const focusable = document.activeElement === f && f.tabIndex >= 0;
      return { noteHidden: document.getElementById('qmRotateNote').hidden, findDisabled: f.disabled, links: Array.from(document.querySelectorAll('#qmPreflight [data-qm-start]')).map((a) => ({ aria: a.getAttribute('aria-disabled'), tab: a.getAttribute('tabindex') })), focusable };
    })()`);
    check('touch landscape: rotate note hidden + FIND/start links enabled + focusable', guestUnlocked.noteHidden && !guestUnlocked.findDisabled && guestUnlocked.links.length === 2 && guestUnlocked.links.every((l) => l.aria === null && l.tab === null) && guestUnlocked.focusable, JSON.stringify(guestUnlocked));

    // Q1: pill hidden before a match; observer captures matched label + announce copy.
    const q1PrePill = await host.cdp.eval<{ hidden: boolean; debugPill: boolean }>(`(() => { const p = document.getElementById('qmRivalPill'); return { hidden: p.hidden, debugPill: window.__quickDebug.snapshot().identity.pillVisible }; })()`);
    check('Q1 pill: hidden at preflight', q1PrePill.hidden === true && q1PrePill.debugPill === false, JSON.stringify(q1PrePill));
    const relayPillPreflight = await host.cdp.eval<boolean>(`document.getElementById('qmPill').hidden === true`);
    await host.cdp.eval(`(() => {
      window.__q1Seen = { matched: [], sr: [] };
      const m = document.getElementById('qmMatched');
      const mo = new MutationObserver(() => { if (!m.hidden) window.__q1Seen.matched.push(document.getElementById('qmRivalLabel').textContent); });
      mo.observe(m, { attributes: true, attributeFilter: ['hidden'] });
      const sr = document.getElementById('qmSrStatus');
      const so = new MutationObserver(() => { if (sr.textContent) window.__q1Seen.sr.push(sr.textContent); });
      so.observe(sr, { childList: true, characterData: true, subtree: true });
    })()`);

    // 5. Both queue. Local Miniflare reports same region -> pairing after 15 s relax poll.
    await host.cdp.eval(`document.getElementById('qmFind').click()`);
    await guest.cdp.eval(`document.getElementById('qmFind').click()`);
    await waitFor(host.cdp, `!document.getElementById('qmQueue').hidden`, 8000, 'host queued');
    await waitFor(guest.cdp, `!document.getElementById('qmQueue').hidden`, 8000, 'guest queued');
    const q0 = await host.cdp.eval<string>(`document.getElementById('qmQueueStatus').textContent`);
    check('queue: initial copy', q0 === 'Looking for a stranger in another region…', q0);
    // Wait for relax + pairing + room + countdown -> racing (hud visible, no overlays).
    const racingExpr = `(() => {
      const ids = ['qmPreflight','qmQueue','qmMatched','qmCountdown','qmResult','qmError','qmRotate','qmLeaveConfirm'];
      return !document.getElementById('quickHud').hidden && ids.every((id) => document.getElementById(id).hidden);
    })()`;
    await waitFor(host.cdp, `!document.getElementById('qmCountdown').hidden || (${racingExpr})`, 30000, 'host countdown or racing');
    const countdownInert = await host.cdp.eval<{ count: boolean; inert: boolean; canvasInert: boolean; active: string | null; pillHidden: boolean; relayPillHidden: boolean }>(`(() => ({
      count: !document.getElementById('qmCountdown').hidden,
      inert: document.getElementById('quickHud').inert === true,
      canvasInert: document.getElementById('quickCanvas').inert === true,
      active: document.activeElement ? document.activeElement.id : null,
      pillHidden: document.getElementById('qmRivalPill').hidden,
      relayPillHidden: document.getElementById('qmPill').hidden,
    }))()`);
    if (countdownInert.count) check('a11y: countdown makes HUD/canvas inert + focuses dialog title', countdownInert.inert && countdownInert.canvasInert && countdownInert.active === 'qmCountdownTitle', JSON.stringify(countdownInert));
    if (countdownInert.count) check('Q1 pill: hidden during countdown', countdownInert.pillHidden === true, JSON.stringify(countdownInert));
    if (countdownInert.count) check('Q4 pill: relay status pill hidden during countdown', countdownInert.relayPillHidden === true, JSON.stringify(countdownInert));
    await waitFor(host.cdp, racingExpr, 30000, 'host racing');
    await waitFor(guest.cdp, racingExpr, 12000, 'guest racing');
    check('flow: both clients reached racing through local Worker relay', true);
    check('Q4 pill: relay status pill hidden at preflight', relayPillPreflight === true);
    const hudHost720 = await hudLayoutProbe(host.cdp);
    checkHudLayout('desktop 1280x720', hudHost720, false);
    const hudGuest390 = await hudLayoutProbe(guest.cdp);
    checkHudLayout('mobile 844x390', hudGuest390, true);

    // Racing debug: audio/quality/reduced-motion/input/framing wiring visible read-only.
    const raceDebug = await host.cdp.eval<{ audio: string; audioVolume: number; audioMuted: boolean; quality: string | null; reducedMotion: boolean; pill: string; away: boolean; visible: boolean; input: { throttle: number; rudder: number; slow: boolean }; framing: { aspect: number; fov: number; maxDuelAspect: number | null; horizontalSpanFactor: number; verticalSpanFactor: number; resizeCount: number; ships: { visible: boolean }[]; layout: { canvas: { clientWidth: number; clientHeight: number } } } | null }>(`(() => {
      const s = window.__quickDebug.snapshot();
      return { audio: s.audio, audioVolume: s.audioVolume, audioMuted: s.audioMuted, quality: s.quality, reducedMotion: s.reducedMotion, pill: s.pill, away: s.away, visible: s.visible, input: s.input, framing: s.framing };
    })()`);
    check('audio: GameAudio singleton state exposed in debug', typeof raceDebug.audio === 'string' && raceDebug.audio.length > 0, JSON.stringify(raceDebug));
    check('audio: default solo sound/mute prefs applied read-only', Math.abs(raceDebug.audioVolume - 0.55) < 1e-6 && raceDebug.audioMuted === false, JSON.stringify({ audioVolume: raceDebug.audioVolume, audioMuted: raceDebug.audioMuted }));
    check('quality: duel tier chosen from read-only solo pref', raceDebug.quality === 'high' || raceDebug.quality === 'medium' || raceDebug.quality === 'low', String(raceDebug.quality));
    check('lifecycle: racing debug shows visible + not away', raceDebug.visible === true && raceDebug.away === false, JSON.stringify(raceDebug));
    check('input: debug snapshot exposes neutral axes + slow', !!raceDebug.input && raceDebug.input.throttle === 0 && raceDebug.input.rudder === 0 && raceDebug.input.slow === false, JSON.stringify(raceDebug.input));
    check('framing: quick opt-in cap exposed with actual fov/aspect/ships', !!raceDebug.framing && raceDebug.framing.maxDuelAspect === 1.84 && Math.abs(raceDebug.framing.aspect - 1280 / 720) < 0.03 && raceDebug.framing.fov > 20 && raceDebug.framing.horizontalSpanFactor > 0 && raceDebug.framing.ships.length === 2, JSON.stringify(raceDebug.framing));
    await host.cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await waitFor(host.cdp, `window.__quickDebug.snapshot().reducedMotion === true`, 4000, 'reduced motion applied');
    check('reduced-motion: media query updates QuickView comfort', true);
    await host.cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: '' }] });
    await waitFor(host.cdp, `window.__quickDebug.snapshot().reducedMotion === false`, 4000, 'reduced motion cleared');

    // Q1: callsigns, country flags, rival pill, atlas request, reduced motion.
    interface Q1Identity { ownCallsign: string; rivalCallsign: string; ownRegion: string; rivalRegion: string; ownFlag: string | null; rivalFlag: string | null; pillVisible: boolean; pillText: string }
    interface Q1PillProbe {
      hidden: boolean; text: string; name: string; region: string; pointer: string; aria: string | null;
      inView: boolean; overlapTop: boolean; overlapShips: boolean; overlapLeave: boolean; overlapTouch: boolean; overlapHint: boolean;
      flagPainted: number; flagHidden: boolean; flagW: number; flagH: number;
      mast: { x: number; y: number; visible: boolean; infront: boolean } | null;
      cx: number; top: number; bottom: number; left: number; right: number; w: number; h: number; vw: number; vh: number;
      transform: string; opacity: string; transition: string; animation: string;
    }
    const q1Code = (r: string): string | null => (/^[A-Z]{2}$/.test(r) && r !== 'XX' && r !== 'T1' ? r : null);
    const q1WaitPill = async (cdp: Cdp, label: string): Promise<void> => {
      await waitFor(cdp, `(() => { const s = window.__quickDebug.snapshot(); const p = document.getElementById('qmRivalPill'); const f = document.getElementById('qmRivalPillFlag'); return !!s.identity && s.identity.pillVisible === true && !p.hidden && !f.hidden && s.identity.ownCallsign.length > 0 && s.identity.rivalCallsign.length > 0; })()`, 6000, label + ' Q1 pill/identity');
    };
    const q1PillProbe = async (cdp: Cdp): Promise<Q1PillProbe> => cdp.eval(`(() => {
      const p = document.getElementById('qmRivalPill'); const r = p.getBoundingClientRect();
      const f = document.getElementById('qmRivalPillFlag'); const ctx = f.getContext('2d');
      let painted = 0;
      if (ctx) { const d = ctx.getImageData(0, 0, f.width, f.height).data; for (let i = 3; i < d.length; i += 4) if (d[i] > 0) painted++; }
      const cs = getComputedStyle(p);
      const rect = (el) => el.getBoundingClientRect();
      const inter = (a, b) => !(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom);
      const top = rect(document.querySelector('.qm-hud-top'));
      const ships = rect(document.querySelector('.qm-hud-ships'));
      const leave = rect(document.getElementById('qmLeave'));
      const touch = document.getElementById('qmTouch');
      const touchRect = touch && !touch.hidden ? rect(touch) : null;
      const hint = document.getElementById('qmHint');
      const hintRect = hint && !hint.hidden ? rect(hint) : null;
      const snap = window.__quickDebug.snapshot();
      const mast = snap.framing ? snap.framing.rivalMast : null;
      return {
        hidden: p.hidden, text: p.textContent, name: document.getElementById('qmRivalPillName').textContent,
        region: document.getElementById('qmRivalPillRegion').textContent, pointer: cs.pointerEvents, aria: p.getAttribute('aria-hidden'),
        inView: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
        overlapTop: inter(r, top), overlapShips: inter(r, ships), overlapLeave: inter(r, leave),
        overlapTouch: !!touchRect && inter(r, touchRect), overlapHint: !!hintRect && inter(r, hintRect),
        flagPainted: painted, flagHidden: f.hidden, flagW: f.width, flagH: f.height,
        mast, cx: (r.left + r.right) / 2, top: r.top, bottom: r.bottom, left: r.left, right: r.right,
        w: r.width, h: r.height, vw: innerWidth, vh: innerHeight, transform: cs.transform, opacity: cs.opacity,
        transition: cs.transitionDuration, animation: cs.animationDuration,
      };
    })()`);
    const q1CheckPill = (label: string, probe: Q1PillProbe, callsign: string): void => {
      const mastOk = !!probe.mast && probe.mast.visible === true && probe.mast.infront === true;
      const near = Math.abs(probe.cx - (probe.mast ? probe.mast.x : probe.cx)) <= 200 || probe.left <= 14 || probe.right >= probe.vw - 14;
      check(`Q1 pill: ${label} visible/in-view/no-HUD-overlap/pointer-none/near-mast + flag painted + callsign`,
        probe.hidden === false && probe.text.includes(callsign) && probe.text.includes('approx.') && probe.pointer === 'none' && probe.aria === 'true' &&
        probe.inView && !probe.overlapTop && !probe.overlapShips && !probe.overlapLeave && !probe.overlapTouch && !probe.overlapHint &&
        probe.flagHidden === false && probe.flagW === 20 && probe.flagH === 15 && probe.flagPainted > 20 && mastOk && near, JSON.stringify(probe));
    };
    await q1WaitPill(host.cdp, 'host');
    await q1WaitPill(guest.cdp, 'guest');
    const idHost = await host.cdp.eval<Q1Identity>(`window.__quickDebug.snapshot().identity`);
    const idGuest = await guest.cdp.eval<Q1Identity>(`window.__quickDebug.snapshot().identity`);
    const csRe = /^[A-Z][a-z]+ [A-Z][a-z]+ \d{2}$/;
    check('Q1 callsign: two clients agree (host.rival === guest.own, guest.rival === host.own), distinct, format <=20',
      csRe.test(idHost.ownCallsign) && csRe.test(idHost.rivalCallsign) && idHost.ownCallsign.length <= 20 && idHost.rivalCallsign.length <= 20 &&
      idHost.ownCallsign === idGuest.rivalCallsign && idHost.rivalCallsign === idGuest.ownCallsign && idHost.ownCallsign !== idHost.rivalCallsign,
      JSON.stringify({ idHost, idGuest }));
    check('Q1 flags: debug ownFlag/rivalFlag match region codes (fallback null for XX/T1)',
      idHost.ownFlag === q1Code(idHost.ownRegion) && idHost.rivalFlag === q1Code(idHost.rivalRegion) &&
      idGuest.ownFlag === q1Code(idGuest.ownRegion) && idGuest.rivalFlag === q1Code(idGuest.rivalRegion),
      JSON.stringify({ idHost, idGuest }));
    check('Q1 debug identity: pillVisible/text + callsign/approx', idHost.pillVisible === true && idHost.pillText.includes(idHost.rivalCallsign) && idHost.pillText.includes('approx.') && idGuest.pillVisible === true, JSON.stringify({ h: idHost.pillText, g: idGuest.pillText }));
    const q1Seen = await host.cdp.eval<{ matched: string[]; sr: string[] }>(`window.__q1Seen`);
    check('Q1 copy: matched label includes callsign + approx region', q1Seen.matched.some((t) => t.includes(idHost.rivalCallsign) && t.includes('approx.')), JSON.stringify(q1Seen));
    const hudTitles = await host.cdp.eval<{ self: string; foe: string; foeAria: string; selfAria: string }>(`(() => ({ self: document.getElementById('qmSelfTitle').textContent, foe: document.getElementById('qmFoeTitle').textContent, foeAria: document.querySelector('.qm-ship.qm-foe').getAttribute('aria-label') || '', selfAria: document.querySelector('.qm-ship.qm-self').getAttribute('aria-label') || '' }))()`);
    check('Q1 HUD: self/rival callsign titles + rival aria-label callsign/approx region', hudTitles.self === `YOU · ${idHost.ownCallsign}` && hudTitles.foe === `RIVAL · ${idHost.rivalCallsign}` && hudTitles.foeAria.includes(idHost.rivalCallsign) && hudTitles.foeAria.includes('approx.') && hudTitles.selfAria.includes(idHost.ownCallsign), JSON.stringify(hudTitles));
    const q1FlagNet = netResponses.filter((r) => /\/flags\//.test(r.url));
    check('Q1 atlas: lazy same-origin /flags/atlas.png+json 200 on both quick clients (no blob/cross-origin)', ['/flags/atlas.png', '/flags/atlas.json'].every((path) => ['host', 'guest'].every((tab) => q1FlagNet.some((r) => r.tab === tab && r.url === `${staticOrigin}${path}` && r.status === 200))) && q1FlagNet.every((r) => r.url.startsWith(staticOrigin) && r.status === 200 && !r.url.startsWith('blob:')), JSON.stringify(q1FlagNet));
    const pillHost = await q1PillProbe(host.cdp);
    q1CheckPill('desktop 1280x720', pillHost, idHost.rivalCallsign);
    const pillGuest = await q1PillProbe(guest.cdp);
    q1CheckPill('mobile 844x390', pillGuest, idGuest.rivalCallsign);
    try {
      const shot = await host.cdp.send<{ data: string }>('Page.captureScreenshot', { format: 'png' });
      writeFileSync(join(Q1_OUT_DIR, 'quick-flags-pill-desktop-1280x720.png'), Buffer.from(shot.data, 'base64'));
      const gshot = await guest.cdp.send<{ data: string }>('Page.captureScreenshot', { format: 'png' });
      writeFileSync(join(Q1_OUT_DIR, 'quick-flags-pill-mobile-844x390.png'), Buffer.from(gshot.data, 'base64'));
    } catch {
      // screenshots are human evidence only
    }
    await host.cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await waitFor(host.cdp, `window.__quickDebug.snapshot().reducedMotion === true`, 4000, 'Q1 reduced motion on');
    const rmPill = await q1PillProbe(host.cdp);
    check('Q1 pill reduced-motion: no transform/animation/transition', rmPill.transform === 'none' && rmPill.opacity === '1' && rmPill.transition.split(',')[0] === '0s' && rmPill.animation.split(',')[0] === '0s' && rmPill.hidden === false, JSON.stringify({ transform: rmPill.transform, opacity: rmPill.opacity, transition: rmPill.transition, animation: rmPill.animation }));
    await host.cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: '' }] });
    await waitFor(host.cdp, `window.__quickDebug.snapshot().reducedMotion === false`, 4000, 'Q1 reduced motion off');

    // a11y: Space on the focused Leave button opens the leave dialog (does not fire), Stay restores focus.
    const fireBeforeLeave = await host.cdp.eval<number>(`window.__quickDebug.snapshot().input.fireEdges`);
    await host.cdp.eval(`document.getElementById('qmLeave').focus()`);
    await host.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32, nativeVirtualKeyCode: 32 });
    await host.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32, nativeVirtualKeyCode: 32 });
    await waitFor(host.cdp, `!document.getElementById('qmLeaveConfirm').hidden`, 3000, 'leave confirm via Space');
    const afterSpaceLeave = await host.cdp.eval<number>(`window.__quickDebug.snapshot().input.fireEdges`);
    check('a11y: Space activates Leave button instead of firing', afterSpaceLeave === fireBeforeLeave, String(afterSpaceLeave - fireBeforeLeave));
    await host.cdp.eval(`document.getElementById('qmStay').click()`);
    await waitFor(host.cdp, `document.getElementById('qmLeaveConfirm').hidden && document.activeElement && document.activeElement.id === 'qmLeave'`, 3000, 'stay returns focus');
    check('a11y: Stay closes confirm and restores focus to Leave', true);

    // MN1 AC1: real keyboard events while Leave/control is focused still drive the ship (guard only yields Space/Enter).
    const leaveFocused = await host.cdp.eval<boolean>(`document.getElementById('qmLeave').focus(); document.activeElement && document.activeElement.id === 'qmLeave'`);
    check('keyboard guard: precondition Leave focused', leaveFocused === true);
    await keyEvent(host.cdp, 'keyDown', 'w', 'KeyW', 87);
    await waitFor(host.cdp, `window.__quickDebug.snapshot().input.throttle === 1`, 2000, 'W while Leave focused');
    await keyEvent(host.cdp, 'keyDown', 'a', 'KeyA', 65);
    await waitFor(host.cdp, `window.__quickDebug.snapshot().input.rudder === 1`, 2000, 'A while Leave focused');
    await keyEvent(host.cdp, 'keyUp', 'w', 'KeyW', 87);
    await keyEvent(host.cdp, 'keyUp', 'a', 'KeyA', 65);
    await waitFor(host.cdp, `window.__quickDebug.snapshot().input.throttle === 0 && window.__quickDebug.snapshot().input.rudder === 0`, 2000, 'keyboard release 1');
    check('keyboard guard: W/A drive while Leave focused', true);
    await keyEvent(host.cdp, 'keyDown', 'w', 'KeyW', 87);
    await waitFor(host.cdp, `window.__quickDebug.snapshot().input.throttle === 1`, 2000, 'W down');
    await keyEvent(host.cdp, 'keyDown', 's', 'KeyS', 83);
    await waitFor(host.cdp, `window.__quickDebug.snapshot().input.throttle === 0`, 2000, 'S cuts W');
    await keyEvent(host.cdp, 'keyUp', 's', 'KeyS', 83);
    await waitFor(host.cdp, `window.__quickDebug.snapshot().input.throttle === 1`, 2000, 'releasing S restores W');
    await keyEvent(host.cdp, 'keyUp', 'w', 'KeyW', 87);
    await keyEvent(host.cdp, 'keyDown', 'ArrowUp', 'ArrowUp', 38);
    await waitFor(host.cdp, `window.__quickDebug.snapshot().input.throttle === 1`, 2000, 'ArrowUp');
    await keyEvent(host.cdp, 'keyDown', 'ArrowDown', 'ArrowDown', 40);
    await waitFor(host.cdp, `window.__quickDebug.snapshot().input.throttle === 0`, 2000, 'ArrowDown cuts ArrowUp');
    await keyEvent(host.cdp, 'keyUp', 'ArrowUp', 'ArrowUp', 38);
    await keyEvent(host.cdp, 'keyUp', 'ArrowDown', 'ArrowDown', 40);
    await keyEvent(host.cdp, 'keyDown', 'ArrowLeft', 'ArrowLeft', 37);
    await waitFor(host.cdp, `window.__quickDebug.snapshot().input.rudder === 1`, 2000, 'ArrowLeft');
    await keyEvent(host.cdp, 'keyUp', 'ArrowLeft', 'ArrowLeft', 37);
    await keyEvent(host.cdp, 'keyDown', 'ArrowRight', 'ArrowRight', 39);
    await waitFor(host.cdp, `window.__quickDebug.snapshot().input.rudder === -1`, 2000, 'ArrowRight');
    await keyEvent(host.cdp, 'keyUp', 'ArrowRight', 'ArrowRight', 39);
    await keyEvent(host.cdp, 'keyDown', 'd', 'KeyD', 68);
    await waitFor(host.cdp, `window.__quickDebug.snapshot().input.rudder === -1`, 2000, 'KeyD');
    await keyEvent(host.cdp, 'keyUp', 'd', 'KeyD', 68);
    await waitFor(host.cdp, `window.__quickDebug.snapshot().input.throttle === 0 && window.__quickDebug.snapshot().input.rudder === 0`, 2000, 'keyboard release 2');
    check('keyboard guard: W/S/Arrows/D cut+steer while Leave focused', true);
    const fireBefore = await host.cdp.eval<number>(`window.__quickDebug.snapshot().input.fireEdges`);
    await keyTap(host.cdp, 'f', 'KeyF', 70);
    await waitFor(host.cdp, `window.__quickDebug.snapshot().input.lastFire === 'tap' && window.__quickDebug.snapshot().input.fireEdges === ${fireBefore + 1}`, 2000, 'F tap while Leave focused');
    await keyTap(host.cdp, 'g', 'KeyG', 71);
    await waitFor(host.cdp, `window.__quickDebug.snapshot().input.lastFire === 'double' && window.__quickDebug.snapshot().input.fireEdges === ${fireBefore + 2}`, 2000, 'G double while Leave focused');
    const leaveStillHidden = await host.cdp.eval<boolean>(`document.getElementById('qmLeaveConfirm').hidden && document.activeElement && document.activeElement.id === 'qmLeave'`);
    check('keyboard guard: F tap + G double queue while Leave focused without activating Leave', leaveStillHidden === true, String(leaveStillHidden));
    // Enter on Leave activates the button (native) without firing.
    const fireBeforeEnter = await host.cdp.eval<number>(`window.__quickDebug.snapshot().input.fireEdges`);
    await keyTap(host.cdp, 'Enter', 'Enter', 13, { text: '\r', unmodifiedText: '\r' });
    await waitFor(host.cdp, `!document.getElementById('qmLeaveConfirm').hidden`, 3000, 'leave confirm via Enter');
    const afterEnterLeave = await host.cdp.eval<number>(`window.__quickDebug.snapshot().input.fireEdges`);
    await host.cdp.eval(`document.getElementById('qmStay').click()`);
    await waitFor(host.cdp, `document.getElementById('qmLeaveConfirm').hidden && document.activeElement && document.activeElement.id === 'qmLeave'`, 3000, 'stay after Enter');
    check('keyboard guard: Enter activates Leave instead of firing; Stay restores focus', afterEnterLeave === fireBeforeEnter, String(afterEnterLeave - fireBeforeEnter));
    await keyTap(host.cdp, 'Escape', 'Escape', 27);
    await waitFor(host.cdp, `!document.getElementById('qmLeaveConfirm').hidden`, 3000, 'leave confirm via Escape');
    await host.cdp.eval(`document.getElementById('qmStay').click()`);
    await waitFor(host.cdp, `document.getElementById('qmLeaveConfirm').hidden && document.activeElement && document.activeElement.id === 'qmLeave'`, 3000, 'stay after Escape');
    check('keyboard: Escape opens leave confirm; Stay restores focus', true);
    // Space on body/canvas fires (no control target).
    const fireBeforeSpace = await host.cdp.eval<number>(`window.__quickDebug.snapshot().input.fireEdges`);
    await host.cdp.eval(`document.activeElement && document.activeElement.blur()`);
    await keyTap(host.cdp, ' ', 'Space', 32);
    await waitFor(host.cdp, `window.__quickDebug.snapshot().input.fireEdges === ${fireBeforeSpace + 1} && window.__quickDebug.snapshot().input.lastFire === 'tap'`, 2000, 'Space on body fires');
    check('keyboard guard: Space on body fires (no Leave confirm)', (await host.cdp.eval<boolean>(`document.getElementById('qmLeaveConfirm').hidden`)) === true);
    // Q4: F/G auto-repeat ignored (one edge per key press).
    const rep = await host.cdp.eval<{ before: number; after: number }>(`(() => {
      const before = window.__quickDebug.snapshot().input.fireEdges;
      const kd = (code, key, repeat) => window.dispatchEvent(new KeyboardEvent('keydown', { code, key, repeat, bubbles: true, cancelable: true }));
      const ku = (code, key) => window.dispatchEvent(new KeyboardEvent('keyup', { code, key, bubbles: true }));
      kd('KeyF', 'f', false); kd('KeyF', 'f', true); ku('KeyF', 'f');
      kd('KeyG', 'g', false); kd('KeyG', 'g', true); ku('KeyG', 'g');
      return { before, after: window.__quickDebug.snapshot().input.fireEdges };
    })()`);
    check('Q4 input: F/G auto-repeat ignored (one edge each)', rep.after === rep.before + 2, JSON.stringify(rep));
    // Text entry guard: typing W/Space/F/G in an input must not drive/fire.
    const textGuard = await host.cdp.eval<{ fireEdges: number; ok: boolean; detail: string }>(`(() => {
      const inp = document.createElement('input');
      inp.type = 'text'; inp.id = 'qmTestTextInput';
      document.body.appendChild(inp);
      inp.focus();
      return { fireEdges: window.__quickDebug.snapshot().input.fireEdges, ok: document.activeElement === inp, detail: document.activeElement ? document.activeElement.tagName : 'none' };
    })()`);
    check('keyboard guard: text-entry fixture focused', textGuard.ok, textGuard.detail);
    await keyTap(host.cdp, 'w', 'KeyW', 87);
    await keyTap(host.cdp, ' ', 'Space', 32);
    await keyTap(host.cdp, 'f', 'KeyF', 70);
    await keyTap(host.cdp, 'g', 'KeyG', 71);
    await host.cdp.eval(`document.getElementById('qmTestTextInput').remove(); document.activeElement && document.activeElement.blur();`);
    const textAfter = await host.cdp.eval<{ throttle: number; fireEdges: number; leaveHidden: boolean }>(`(() => ({ throttle: window.__quickDebug.snapshot().input.throttle, fireEdges: window.__quickDebug.snapshot().input.fireEdges, leaveHidden: document.getElementById('qmLeaveConfirm').hidden }))()`);
    check('keyboard guard: typing in text entry does not throttle/fire', textAfter.throttle === 0 && textAfter.fireEdges === textGuard.fireEdges && textAfter.leaveHidden, JSON.stringify(textAfter));
    // Textarea + contenteditable guards, and non-text form controls own Space/arrows without firing/steering.
    const extraGuards = await host.cdp.eval<{ edges: number; check: string }>(`(() => {
      const ta = document.createElement('textarea'); ta.id = 'qmTestTa'; document.body.appendChild(ta);
      const ce = document.createElement('div'); ce.id = 'qmTestCe'; ce.contentEditable = 'true'; document.body.appendChild(ce);
      const cb = document.createElement('input'); cb.type = 'checkbox'; cb.id = 'qmTestCb'; document.body.appendChild(cb);
      const rg = document.createElement('input'); rg.type = 'range'; rg.id = 'qmTestRg'; document.body.appendChild(rg);
      ta.focus();
      return { edges: window.__quickDebug.snapshot().input.fireEdges, check: document.activeElement && document.activeElement.id };
    })()`);
    await keyTap(host.cdp, 'w', 'KeyW', 87);
    await keyTap(host.cdp, 'f', 'KeyF', 70);
    await keyTap(host.cdp, ' ', 'Space', 32);
    await host.cdp.eval(`document.getElementById('qmTestCe').focus()`);
    await keyTap(host.cdp, 'g', 'KeyG', 71);
    await keyTap(host.cdp, ' ', 'Space', 32);
    await keyTap(host.cdp, 's', 'KeyS', 83);
    const taAfter = await host.cdp.eval<{ throttle: number; edges: number }>(`(() => ({ throttle: window.__quickDebug.snapshot().input.throttle, edges: window.__quickDebug.snapshot().input.fireEdges }))()`);
    check('keyboard guard: textarea + contenteditable do not throttle/fire', taAfter.throttle === 0 && taAfter.edges === extraGuards.edges && extraGuards.check === 'qmTestTa', JSON.stringify({ extraGuards, taAfter }));
    await host.cdp.eval(`document.getElementById('qmTestCb').focus()`);
    await keyTap(host.cdp, ' ', 'Space', 32);
    const cbAfter = await host.cdp.eval<{ edges: number; checked: boolean }>(`(() => ({ edges: window.__quickDebug.snapshot().input.fireEdges, checked: document.getElementById('qmTestCb').checked }))()`);
    check('keyboard guard: checkbox Space toggles natively without firing', cbAfter.edges === extraGuards.edges && cbAfter.checked === true, JSON.stringify(cbAfter));
    await host.cdp.eval(`document.getElementById('qmTestRg').focus()`);
    await keyEvent(host.cdp, 'keyDown', 'ArrowRight', 'ArrowRight', 39);
    await keyEvent(host.cdp, 'keyUp', 'ArrowRight', 'ArrowRight', 39);
    const rgAfter = await host.cdp.eval<number>(`window.__quickDebug.snapshot().input.rudder`);
    check('keyboard guard: range ArrowRight does not steer', rgAfter === 0, String(rgAfter));
    await keyEvent(host.cdp, 'keyDown', 'w', 'KeyW', 87);
    await waitFor(host.cdp, `window.__quickDebug.snapshot().input.throttle === 1`, 2000, 'W while range focused');
    await keyEvent(host.cdp, 'keyUp', 'w', 'KeyW', 87);
    await waitFor(host.cdp, `window.__quickDebug.snapshot().input.throttle === 0`, 2000, 'W release on range');
    check('keyboard guard: W still throttles while range input focused', true);
    await host.cdp.eval(`for (const id of ['qmTestTa','qmTestCe','qmTestCb','qmTestRg']) { const el = document.getElementById(id); if (el) el.remove(); } document.activeElement && document.activeElement.blur();`);

    // drive inputs a bit on both pages
    await host.cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', bubbles: true }))`);
    await guest.cdp.eval(`document.querySelector('[data-qc="thr"]').dispatchEvent(new PointerEvent('pointerdown', { pointerId: 11, pointerType: 'touch', isPrimary: true, buttons: 1, bubbles: true }))`);
    await waitFor(guest.cdp, `window.__quickDebug.snapshot().net.inputs > 0`, 3000, 'guest input sent');
    await waitFor(host.cdp, `window.__quickDebug.snapshot().net.inputs > 0`, 3000, 'host accepted guest input');
    const hostInputs = await host.cdp.eval<number>(`window.__quickDebug.snapshot().net.inputs`);
    const guestInputs = await guest.cdp.eval<number>(`window.__quickDebug.snapshot().net.inputs`);
    check('input: guest sends touch input', guestInputs > 0, String(guestInputs));
    check('input: guest input accepted by host', hostInputs > 0, String(hostInputs));
    await host.cdp.eval(`window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW', bubbles: true }))`);
    await guest.cdp.eval(`window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 11, pointerType: 'touch', isPrimary: true, buttons: 0, bubbles: true }))`);
    const liveHud = await host.cdp.eval<{ text: string; hidden: boolean }>(`(() => { const p = document.getElementById('qmPill'); return { text: p.textContent, hidden: p.hidden }; })()`);
    check('racing: host pill Live via relay', liveHud.text === 'Live via relay' && liveHud.hidden === false, JSON.stringify(liveHud));

    // fire via keyboard/AT click (detail 0) is queued without throwing
    const fireClicks = await guest.cdp.eval<number>(`(() => { const b = document.querySelector('[data-qc="fire"]'); b.click(); return b.getAttribute('aria-pressed') === null ? 1 : 0; })()`);
    check('input: AT click on fire control accepted', fireClicks === 1, String(fireClicks));
    // Q4 input dedupe: pointerdown + detail-0 click on the same button = 1 edge; programmatic click on another button = 1.
    const fireDedupe = await guest.cdp.eval<{ before: number; afterPointerClick: number; afterAtDbl: number }>(`(() => {
      const fire = document.querySelector('[data-qc="fire"]');
      const dbl = document.querySelector('[data-qc="dbl"]');
      const before = window.__quickDebug.snapshot().input.fireEdges;
      fire.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 301, pointerType: 'touch', isPrimary: true, buttons: 1, bubbles: true, cancelable: true }));
      window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 301, pointerType: 'touch', bubbles: true }));
      fire.dispatchEvent(new MouseEvent('click', { detail: 0, bubbles: true, cancelable: true }));
      const afterPointerClick = window.__quickDebug.snapshot().input.fireEdges;
      dbl.click();
      return { before, afterPointerClick, afterAtDbl: window.__quickDebug.snapshot().input.fireEdges };
    })()`);
    check('Q4 input: pointerdown + click(detail 0) queues one edge; AT click on fresh button queues one', fireDedupe.afterPointerClick === fireDedupe.before + 1 && fireDedupe.afterAtDbl === fireDedupe.before + 2, JSON.stringify(fireDedupe));
    // Held Enter / Space on focused FIRE queues exactly one edge (key repeat + native click suppressed).
    const keyFireBefore = fireDedupe.afterAtDbl;
    await guest.cdp.eval(`document.querySelector('[data-qc="fire"]').focus()`);
    await keyEvent(guest.cdp, 'keyDown', 'Enter', 'Enter', 13, { text: '\r', unmodifiedText: '\r' });
    await guest.cdp.eval(`document.querySelector('[data-qc="fire"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', repeat: true, bubbles: true, cancelable: true }))`);
    await keyEvent(guest.cdp, 'keyUp', 'Enter', 'Enter', 13, { text: '\r', unmodifiedText: '\r' });
    await sleep(80);
    const keyFireAfterEnter = await guest.cdp.eval<number>(`window.__quickDebug.snapshot().input.fireEdges`);
    await keyEvent(guest.cdp, 'keyDown', ' ', 'Space', 32);
    await guest.cdp.eval(`document.querySelector('[data-qc="fire"]').dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', repeat: true, bubbles: true, cancelable: true }))`);
    await keyEvent(guest.cdp, 'keyUp', ' ', 'Space', 32);
    await sleep(80);
    const keyFireAfterSpace = await guest.cdp.eval<number>(`window.__quickDebug.snapshot().input.fireEdges`);
    await guest.cdp.eval(`document.activeElement && document.activeElement.blur()`);
    check('Q4 input: held Enter/Space on focused FIRE queue once each (repeat/native click suppressed)', keyFireAfterEnter === keyFireBefore + 1 && keyFireAfterSpace === keyFireBefore + 2, JSON.stringify({ keyFireBefore, keyFireAfterEnter, keyFireAfterSpace }));
    const modFire = await guest.cdp.eval<{ before: number; after: number }>(`(() => {
      const b = document.querySelector('[data-qc="fire"]');
      const before = window.__quickDebug.snapshot().input.fireEdges;
      b.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }));
      b.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', metaKey: true, bubbles: true, cancelable: true }));
      b.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', altKey: true, bubbles: true, cancelable: true }));
      document.querySelector('[data-qc="dbl"]').dispatchEvent(new MouseEvent('click', { detail: 0, ctrlKey: true, bubbles: true, cancelable: true }));
      return { before, after: window.__quickDebug.snapshot().input.fireEdges };
    })()`);
    check('Q4 input: Ctrl/Meta/Alt + Enter/Space on focused FIRE do not queue fire', modFire.after === modFire.before, JSON.stringify(modFire));

    // mobile racing geometry (settled by waitFor on resize + elementFromPoint hit test)
    await waitFor(guest.cdp, `(() => { const b = document.querySelector('[data-qc="fire"]').getBoundingClientRect(); const el = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return b.width >= 44 && el === document.querySelector('[data-qc="fire"]'); })()`, 4000, 'guest touch target visible');
    const guestRace = await guest.cdp.eval<{ sw: number; cw: number; btn: number; loopback: boolean; hit: boolean }>(`(() => {
      const b = document.querySelector('[data-qc="fire"]').getBoundingClientRect();
      const el = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
      const loopback = performance.getEntriesByType('resource').every((e) => {
        try { return new URL(e.name).hostname === '127.0.0.1'; } catch { return false; }
      });
      return { sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, btn: Math.min(b.width, b.height), loopback, hit: el === document.querySelector('[data-qc="fire"]') };
    })()`);
    check('mobile: racing no overflow + touch target >= 44 + hit-testable', guestRace.sw <= guestRace.cw && guestRace.btn >= 44 && guestRace.hit === true, JSON.stringify(guestRace));
    check('mobile: all subresources loopback only', guestRace.loopback === true, JSON.stringify(guestRace));
    const cspViolations = await host.cdp.eval<string[]>(`window.__cspViolations || []`);
    const guestCspViolations = await guest.cdp.eval<string[]>(`window.__cspViolations || []`);
    check('csp: zero securitypolicyviolation on /quick pages', cspViolations.length === 0 && guestCspViolations.length === 0, JSON.stringify({ host: cspViolations, guest: guestCspViolations }));

    // MN1 AC2/AC3: touch two-cluster controls, labels, targets, hit-test, multi-touch + SLOW semantics.
    const guestTouchUi = await guest.cdp.eval<{
      bodyTouch: boolean; touchHidden: boolean; touchDisplay: string; hintDisplay: string; kbDisplay: string; touchHelpDisplay: string;
      clusters: { left: string[]; right: string[] };
      buttons: { qc: string; text: string; label: string; w: number; h: number; inView: boolean; hit: boolean; overlapLeave: boolean; overlapTop: boolean; overlapShips: boolean }[];
      pairOverlap: boolean; gapsOk: boolean; sw: number; cw: number; touchInView: boolean;
    }>(`(() => {
      const rect = (el) => el.getBoundingClientRect();
      const inter = (a, b) => !(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom);
      const leave = rect(document.getElementById('qmLeave'));
      const top = rect(document.querySelector('.qm-hud-top'));
      const ships = rect(document.querySelector('.qm-hud-ships'));
      const buttons = Array.from(document.querySelectorAll('#qmTouch [data-qc]'));
      const rects = buttons.map((b) => rect(b));
      const pairOverlap = rects.some((r, i) => rects.some((q, j) => j > i && inter(r, q)));
      const gapsOk = ['qmTouchLeft', 'qmTouchRight'].every((id) => {
        const bs = Array.from(document.querySelectorAll('#' + id + ' [data-qc]')).map((b) => rect(b));
        return bs.every((r, i) => bs.every((q, j) => {
          if (j <= i) return true;
          const dx = Math.max(q.left - r.right, r.left - q.right);
          const dy = Math.max(q.top - r.bottom, r.top - q.bottom);
          return Math.max(dx, dy) >= 7.5;
        }));
      });
      const t = rect(document.getElementById('qmTouch'));
      const hint = document.getElementById('qmHint');
      const kb = document.querySelector('.qm-help-kb');
      const touchHelp = document.querySelector('.qm-help-touch');
      return {
        bodyTouch: document.body.classList.contains('touch-input'),
        touchHidden: document.getElementById('qmTouch').hidden,
        touchDisplay: getComputedStyle(document.getElementById('qmTouch')).display,
        hintDisplay: getComputedStyle(hint).display,
        kbDisplay: getComputedStyle(kb).display,
        touchHelpDisplay: getComputedStyle(touchHelp).display,
        clusters: {
          left: Array.from(document.querySelectorAll('#qmTouchLeft [data-qc]')).map((b) => b.dataset.qc),
          right: Array.from(document.querySelectorAll('#qmTouchRight [data-qc]')).map((b) => b.dataset.qc),
        },
        buttons: buttons.map((b) => {
          const r = rect(b);
          const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
          const hitEl = document.elementFromPoint(cx, cy);
          return {
            qc: b.dataset.qc, text: b.textContent || '', label: b.getAttribute('aria-label') || '',
            w: r.width, h: r.height,
            inView: r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth && r.bottom <= window.innerHeight,
            hit: !!hitEl && (hitEl === b || b.contains(hitEl)),
            overlapLeave: inter(r, leave), overlapTop: inter(r, top), overlapShips: inter(r, ships),
          };
        }),
        pairOverlap,
        gapsOk,
        sw: document.documentElement.scrollWidth,
        cw: document.documentElement.clientWidth,
        touchInView: t.left >= 0 && t.right <= window.innerWidth && t.top >= 0 && t.bottom <= window.innerHeight,
      };
    })()`);
    const expectedTouch: Record<string, { word: string; label: string }> = {
      left: { word: 'LEFT', label: 'Steer left' },
      right: { word: 'RIGHT', label: 'Steer right' },
      thr: { word: 'THROTTLE', label: 'Throttle forward' },
      slow: { word: 'SLOW', label: 'Slow or cut throttle' },
      fire: { word: 'FIRE', label: 'Fire broadside' },
      dbl: { word: 'DOUBLE', label: 'Double shot' },
    };
    check('touch racing: body.touch-input + controls visible + hint/keyboard help hidden', guestTouchUi.bodyTouch && guestTouchUi.touchHidden === false && guestTouchUi.touchDisplay !== 'none' && guestTouchUi.hintDisplay === 'none' && guestTouchUi.kbDisplay === 'none' && guestTouchUi.touchHelpDisplay !== 'none', JSON.stringify({ bodyTouch: guestTouchUi.bodyTouch, touchHidden: guestTouchUi.touchHidden, touchDisplay: guestTouchUi.touchDisplay, hintDisplay: guestTouchUi.hintDisplay, kbDisplay: guestTouchUi.kbDisplay, touchHelpDisplay: guestTouchUi.touchHelpDisplay }));
    check('touch racing: two clusters (steer left / throttle+slow+guns right)', JSON.stringify(guestTouchUi.clusters.left) === JSON.stringify(['left', 'right']) && JSON.stringify(guestTouchUi.clusters.right) === JSON.stringify(['thr', 'slow', 'fire', 'dbl']), JSON.stringify(guestTouchUi.clusters));
    check('touch racing: six labelled controls >=56px (844x390), in view, hit-testable, gap>=8, no overlap', guestTouchUi.buttons.length === 6 && guestTouchUi.buttons.every((b) => { const e = expectedTouch[b.qc]; return !!e && b.text.toUpperCase().includes(e.word) && b.label === e.label && Math.min(b.w, b.h) >= 56 && b.inView && b.hit && !b.overlapLeave && !b.overlapTop && !b.overlapShips; }) && !guestTouchUi.pairOverlap && guestTouchUi.gapsOk && guestTouchUi.sw <= guestTouchUi.cw && guestTouchUi.touchInView, JSON.stringify({ buttons: guestTouchUi.buttons, gapsOk: guestTouchUi.gapsOk }));
    await capturePng(guest.cdp, 'quick-mobile-landscape-844x390.png');

    // Real CDP multi-touch: throttle + steer + fire at once, then SLOW vs throttle, then double.
    const pressedState = async (): Promise<Record<string, string | null>> => guest.cdp.eval<Record<string, string | null>>(`(() => { const out = {}; for (const b of document.querySelectorAll('#qmTouch [data-qc]')) out[b.dataset.qc] = b.getAttribute('aria-pressed'); return out; })()`);
    await touchStart(guest.cdp, ['[data-qc="thr"]', '[data-qc="left"]', '[data-qc="fire"]']);
    await waitFor(guest.cdp, `(() => { const s = window.__quickDebug.snapshot(); return s.input.throttle === 1 && s.input.rudder === 1 && s.input.lastFire === 'tap'; })()`, 2500, 'multi-touch thr+left+fire');
    const mtPressed = await pressedState();
    check('touch multi-touch: hold THROTTLE + LEFT + tap FIRE (aria-pressed)', mtPressed.thr === 'true' && mtPressed.left === 'true' && mtPressed.fire === 'true', JSON.stringify(mtPressed));
    await touchEnd(guest.cdp);
    await waitFor(guest.cdp, `(() => { const s = window.__quickDebug.snapshot(); return s.input.throttle === 0 && s.input.rudder === 0; })()`, 2500, 'multi-touch release');
    const mtReleased = await pressedState();
    check('touch release: touchEnd clears axes + aria-pressed', Object.values(mtReleased).every((v) => v === null), JSON.stringify(mtReleased));

    await touchStart(guest.cdp, ['[data-qc="thr"]', '[data-qc="slow"]']);
    await waitFor(guest.cdp, `(() => { const s = window.__quickDebug.snapshot(); return s.input.throttle === 0 && s.input.slow === true; })()`, 2500, 'touch THROTTLE+SLOW');
    const slowPressed = await pressedState();
    check('touch SLOW: THROTTLE+SLOW cuts throttle to 0 (aria-pressed both)', slowPressed.thr === 'true' && slowPressed.slow === 'true', JSON.stringify(slowPressed));
    await touchEnd(guest.cdp);
    await waitFor(guest.cdp, `window.__quickDebug.snapshot().input.throttle === 0 && window.__quickDebug.snapshot().input.slow === false`, 2500, 'touch SLOW release');
    await touchStart(guest.cdp, ['[data-qc="slow"]']);
    await waitFor(guest.cdp, `(() => { const s = window.__quickDebug.snapshot(); return s.input.throttle === 0 && s.input.slow === true && s.input.rudder === 0; })()`, 2500, 'touch SLOW alone');
    const slowAlone = await guest.cdp.eval<{ throttle: number; slow: boolean; rudder: number }>(`(() => { const s = window.__quickDebug.snapshot().input; return { throttle: s.throttle, slow: s.slow, rudder: s.rudder }; })()`);
    await touchEnd(guest.cdp);
    await waitFor(guest.cdp, `window.__quickDebug.snapshot().input.slow === false`, 2500, 'touch SLOW-alone release');
    check('touch SLOW alone: throttle 0, no reverse/steer (same forward-cut semantics as S/Down)', slowAlone.throttle === 0 && slowAlone.slow === true && slowAlone.rudder === 0, JSON.stringify(slowAlone));
    // Partial release: lift SLOW while THROTTLE stays down -> throttle returns to 1; release one of two pointers on one control keeps hold.
    const partial = await guest.cdp.eval<{ slowLift: number; twiceHold: number; afterTwice: number; pressedAfterTwice: string | null }>(`(async () => {
      const thr = document.querySelector('[data-qc="thr"]');
      const slow = document.querySelector('[data-qc="slow"]');
      const down = (el, id) => el.dispatchEvent(new PointerEvent('pointerdown', { pointerId: id, pointerType: 'touch', isPrimary: id === 81, buttons: 1, bubbles: true }));
      const up = (id) => window.dispatchEvent(new PointerEvent('pointerup', { pointerId: id, pointerType: 'touch', bubbles: true }));
      const tick = () => new Promise((r) => setTimeout(r, 60));
      down(thr, 81); down(slow, 82); await tick();
      up(82); await tick();
      const slowLift = window.__quickDebug.snapshot().input.throttle;
      up(81); await tick();
      down(thr, 83); down(thr, 84); await tick();
      up(83); await tick();
      const twiceHold = window.__quickDebug.snapshot().input.throttle;
      const pressedAfterTwice = thr.getAttribute('aria-pressed');
      up(84); await tick();
      const afterTwice = window.__quickDebug.snapshot().input.throttle;
      return { slowLift, twiceHold, afterTwice, pressedAfterTwice };
    })()`);
    check('touch partial release: lifting SLOW restores THROTTLE=1; lifting one of two pointers keeps hold', partial.slowLift === 1 && partial.twiceHold === 1 && partial.pressedAfterTwice === 'true' && partial.afterTwice === 0, JSON.stringify(partial));
    // Keyboard hold + pointer on the same control: releasing pointer must not clear the keyboard hold; moving focus before keyup must still clear.
    const mixedHold = await guest.cdp.eval<{ heldAfterPointer: number; afterFocusMove: number; pressedAfter: string | null }>(`(async () => {
      const slow = document.querySelector('[data-qc="slow"]');
      slow.focus();
      slow.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true }));
      slow.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 85, pointerType: 'touch', buttons: 1, bubbles: true }));
      await new Promise((r) => setTimeout(r, 50));
      window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 85, pointerType: 'touch', bubbles: true }));
      await new Promise((r) => setTimeout(r, 50));
      const heldAfterPointer = window.__quickDebug.snapshot().input.slow ? 1 : 0;
      document.activeElement && document.activeElement.blur();
      window.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', code: 'Space', bubbles: true }));
      await new Promise((r) => setTimeout(r, 50));
      return { heldAfterPointer, afterFocusMove: window.__quickDebug.snapshot().input.slow ? 1 : 0, pressedAfter: slow.getAttribute('aria-pressed') };
    })()`);
    check('keyboard + touch hold: pointer release keeps keyboard hold; focus move + keyup clears it', mixedHold.heldAfterPointer === 1 && mixedHold.afterFocusMove === 0 && mixedHold.pressedAfter === null, JSON.stringify(mixedHold));

    await touchStart(guest.cdp, ['[data-qc="thr"]', '[data-qc="right"]', '[data-qc="dbl"]']);
    await waitFor(guest.cdp, `(() => { const s = window.__quickDebug.snapshot(); return s.input.throttle === 1 && s.input.rudder === -1 && s.input.lastFire === 'double'; })()`, 2500, 'multi-touch thr+right+dbl');
    const dblPressed = await pressedState();
    check('touch multi-touch: hold THROTTLE + RIGHT + tap DOUBLE', dblPressed.thr === 'true' && dblPressed.right === 'true' && dblPressed.dbl === 'true', JSON.stringify(dblPressed));
    await touchEnd(guest.cdp);
    await waitFor(guest.cdp, `window.__quickDebug.snapshot().input.throttle === 0 && window.__quickDebug.snapshot().input.rudder === 0`, 2500, 'double touch release');

    // Pointercancel / lostpointercapture / blur cleanup using synthetic pointer events.
    await guest.cdp.eval(`(() => {
      const thr = document.querySelector('[data-qc="thr"]');
      const left = document.querySelector('[data-qc="left"]');
      thr.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 71, pointerType: 'touch', isPrimary: true, buttons: 1, bubbles: true }));
      left.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 72, pointerType: 'touch', isPrimary: false, buttons: 1, bubbles: true }));
    })()`);
    await waitFor(guest.cdp, `(() => { const s = window.__quickDebug.snapshot(); return s.input.throttle === 1 && s.input.rudder === 1; })()`, 2000, 'pointerdown hold');
    await guest.cdp.eval(`window.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 71, pointerType: 'touch' })); document.querySelector('[data-qc="left"]').dispatchEvent(new PointerEvent('lostpointercapture', { pointerId: 72, pointerType: 'touch' }));`);
    await waitFor(guest.cdp, `(() => { const s = window.__quickDebug.snapshot(); return s.input.throttle === 0 && s.input.rudder === 0; })()`, 2000, 'pointercancel/lostcapture clear');
    const cancelPressed = await pressedState();
    check('touch cleanup: pointercancel + lostpointercapture clear held + aria-pressed', Object.values(cancelPressed).every((v) => v === null), JSON.stringify(cancelPressed));
    const ctxPrevented = await guest.cdp.eval<boolean>(`(() => { const els = [document.querySelector('[data-qc="fire"]'), document.getElementById('qmTouch'), document.getElementById('qmTouchLeft'), document.getElementById('qmTouchRight')]; return els.every((b) => { const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true }); b.dispatchEvent(ev); return ev.defaultPrevented; }); })()`);
    check('touch controls: contextmenu prevented on button + clusters/gaps', ctxPrevented === true);
    // Window blur clears held touch state + aria-pressed; focus restores tracking without conceding.
    await guest.cdp.eval(`document.querySelector('[data-qc="thr"]').dispatchEvent(new PointerEvent('pointerdown', { pointerId: 73, pointerType: 'touch', isPrimary: true, buttons: 1, bubbles: true }))`);
    await waitFor(guest.cdp, `window.__quickDebug.snapshot().input.throttle === 1`, 2000, 'blur fixture hold');
    await guest.cdp.eval(`window.dispatchEvent(new Event('blur'))`);
    await waitFor(guest.cdp, `window.__quickDebug.snapshot().input.throttle === 0`, 2000, 'blur clears touch hold');
    const blurPressed = await pressedState();
    await guest.cdp.eval(`window.dispatchEvent(new Event('focus'))`);
    check('touch cleanup: window blur clears held + aria-pressed', blurPressed.thr === null && Object.values(blurPressed).every((v) => v === null), JSON.stringify(blurPressed));
    // Keyboard Space hold on a touch hold button still works (regression: global Space must not steal it).
    await guest.cdp.eval(`document.querySelector('[data-qc="thr"]').focus()`);
    await keyEvent(guest.cdp, 'keyDown', ' ', 'Space', 32);
    await waitFor(guest.cdp, `window.__quickDebug.snapshot().input.throttle === 1`, 2000, 'touch button Space hold');
    const kbHeld = await pressedState();
    check('touch controls: Space hold on THROTTLE sets active state', kbHeld.thr === 'true', JSON.stringify(kbHeld));
    await keyEvent(guest.cdp, 'keyUp', ' ', 'Space', 32);
    await waitFor(guest.cdp, `window.__quickDebug.snapshot().input.throttle === 0`, 2000, 'touch button Space release');
    const kbHeldReleased = await pressedState();
    check('touch controls: Space release clears THROTTLE active state', kbHeldReleased.thr === null, JSON.stringify(kbHeldReleased));
    await guest.cdp.eval(`document.activeElement && document.activeElement.blur()`);

    // Compact landscape geometry: 568x320 and 640x280, targets >=44, no overlaps/overflow, hit-testable.
    for (const [vw, vh] of [[568, 320], [640, 280]] as const) {
      await setViewport(guest.cdp, vw, vh, true, `touch geometry ${vw}x${vh}`);
      await guest.cdp.eval(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`);
      await waitFor(guest.cdp, `(() => { const p = document.getElementById('qmRivalPill'); if (p.hidden) return false; const r = p.getBoundingClientRect(); const s = document.querySelector('.qm-hud-ships').getBoundingClientRect(); const t = document.getElementById('qmTouch').getBoundingClientRect(); return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && (r.right <= s.left || r.left >= s.right || r.bottom <= s.top || r.top >= s.bottom) && (r.right <= t.left || r.left >= t.right || r.bottom <= t.top || r.top >= t.bottom); })()`, 2500, `Q1 pill layout ${vw}x${vh}`);
      const compact = await guest.cdp.eval<{ sw: number; cw: number; btns: { qc: string; minDim: number; inView: boolean; hit: boolean; overlapLeave: boolean; overlapTop: boolean; overlapShips: boolean }[]; pairOverlap: boolean; gapsOk: boolean; touchInView: boolean; pill: { hidden: boolean; inView: boolean; overlapLeave: boolean; overlapTop: boolean; overlapShips: boolean; overlapTouch: boolean; overlapHint: boolean; pointer: string; text: string; flagPainted: number; flagHidden: boolean; touchVisible: boolean; pillRect: { left: number; top: number; right: number; bottom: number }; touchRect: { left: number; top: number; right: number; bottom: number } } }>(`(() => {
        const rect = (el) => el.getBoundingClientRect();
        const inter = (a, b) => !(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom);
        const leave = rect(document.getElementById('qmLeave'));
        const top = rect(document.querySelector('.qm-hud-top'));
        const ships = rect(document.querySelector('.qm-hud-ships'));
        const buttons = Array.from(document.querySelectorAll('#qmTouch [data-qc]'));
        const rects = buttons.map((b) => rect(b));
        const pairOverlap = rects.some((r, i) => rects.some((q, j) => j > i && inter(r, q)));
        const gapsOk = ['qmTouchLeft', 'qmTouchRight'].every((id) => {
          const bs = Array.from(document.querySelectorAll('#' + id + ' [data-qc]')).map((b) => rect(b));
          return bs.every((r, i) => bs.every((q, j) => {
            if (j <= i) return true;
            const dx = Math.max(q.left - r.right, r.left - q.right);
            const dy = Math.max(q.top - r.bottom, r.top - q.bottom);
            return Math.max(dx, dy) >= 7.5;
          }));
        });
        const t = rect(document.getElementById('qmTouch'));
        const pillEl = document.getElementById('qmRivalPill');
        const pr = rect(pillEl);
        const pf = document.getElementById('qmRivalPillFlag');
        const pctx = pf.getContext('2d');
        let pillPainted = 0;
        if (pctx) { const d = pctx.getImageData(0, 0, pf.width, pf.height).data; for (let i = 3; i < d.length; i += 4) if (d[i] > 0) pillPainted++; }
        const hint = document.getElementById('qmHint');
        const hintRect = hint && !hint.hidden ? rect(hint) : null;
        return {
          sw: document.documentElement.scrollWidth,
          cw: document.documentElement.clientWidth,
          btns: buttons.map((b) => {
            const r = rect(b);
            const hitEl = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            return { qc: b.dataset.qc, minDim: Math.min(r.width, r.height), inView: r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth && r.bottom <= window.innerHeight, hit: !!hitEl && (hitEl === b || b.contains(hitEl)), overlapLeave: inter(r, leave), overlapTop: inter(r, top), overlapShips: inter(r, ships) };
          }),
          pairOverlap,
          gapsOk,
          touchInView: t.left >= 0 && t.right <= window.innerWidth && t.top >= 0 && t.bottom <= window.innerHeight,
          pill: {
            hidden: pillEl.hidden,
            inView: pr.left >= 0 && pr.top >= 0 && pr.right <= window.innerWidth && pr.bottom <= window.innerHeight,
            overlapLeave: inter(pr, leave), overlapTop: inter(pr, top), overlapShips: inter(pr, ships),
            overlapTouch: inter(pr, t), overlapHint: !!hintRect && inter(pr, hintRect),
            pointer: getComputedStyle(pillEl).pointerEvents, text: pillEl.textContent,
            flagPainted: pillPainted, flagHidden: pf.hidden,
            touchVisible: getComputedStyle(document.getElementById('qmTouch')).display !== 'none' && t.width > 0 && t.height > 0,
            pillRect: { left: pr.left, top: pr.top, right: pr.right, bottom: pr.bottom },
            touchRect: { left: t.left, top: t.top, right: t.right, bottom: t.bottom },
          },
        };
      })()`);
      const q1CompactIdentity = await guest.cdp.eval<{ rivalCallsign: string }>(`window.__quickDebug.snapshot().identity`);
      check(`touch layout ${vw}x${vh}: six targets >=44, gap>=8, in view, hit-testable, no HUD overlap/overflow`, compact.btns.length === 6 && compact.btns.every((b) => b.minDim >= 44 && b.inView && b.hit && !b.overlapLeave && !b.overlapTop && !b.overlapShips) && !compact.pairOverlap && compact.gapsOk && compact.sw <= compact.cw && compact.touchInView, JSON.stringify(compact));
      check(`Q1 pill ${vw}x${vh}: visible/in-view/no HUD/touch overlap/pointer-none + flag + callsign + touch visible`, !compact.pill.hidden && compact.pill.inView && !compact.pill.overlapLeave && !compact.pill.overlapTop && !compact.pill.overlapShips && !compact.pill.overlapTouch && !compact.pill.overlapHint && compact.pill.touchVisible && compact.pill.pointer === 'none' && !compact.pill.flagHidden && compact.pill.flagPainted > 20 && compact.pill.text.includes(q1CompactIdentity.rivalCallsign) && compact.pill.text.includes('approx.'), JSON.stringify(compact.pill));
      const hudCompact = await hudLayoutProbe(guest.cdp);
      checkHudLayout(`mobile ${vw}x${vh}`, hudCompact, true);
      const pillStable = await guest.cdp.eval<{ hidden: boolean; inView: boolean; overlap: boolean; flagW: number; h: number }[]>(`new Promise((resolve) => {
        const out = [];
        const rect = (el) => el.getBoundingClientRect();
        const inter = (a, b) => !(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom);
        const tick = () => {
          const p = document.getElementById('qmRivalPill');
          const r = rect(p);
          const s = rect(document.querySelector('.qm-hud-ships'));
          const t = rect(document.getElementById('qmTouch'));
          const top = rect(document.querySelector('.qm-hud-top'));
          const flag = document.getElementById('qmRivalPillFlag');
          out.push({
            hidden: p.hidden,
            inView: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
            overlap: inter(r, s) || inter(r, t) || inter(r, top),
            flagW: flag.offsetWidth,
            h: Math.round(r.height),
          });
          if (out.length >= 20) resolve(out);
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      })`);
      check(`Q4 rival pill ${vw}x${vh}: visible/stable across 20 frames (no hide/show flicker, no overlap, size cache refreshed)`, pillStable.length === 20 && pillStable.every((x) => !x.hidden && x.inView && !x.overlap && x.flagW === 13 && x.h > 0), JSON.stringify(pillStable.slice(0, 3)));
      if (vw === 640 && vh === 280) {
        await guest.cdp.eval(`(() => { const sheet = Array.from(document.styleSheets).find((s) => { try { return Array.from(s.cssRules).some((r) => r.selectorText === '#quickHud'); } catch { return false; } }); if (!sheet) return false; const idx = sheet.cssRules.length; sheet.insertRule('#quickHud{padding-bottom:21px !important}', idx); window.__q1SafeRule = { sheet, idx }; window.dispatchEvent(new Event('resize')); return true; })()`);
        await waitFor(guest.cdp, `(() => { const p = document.getElementById('qmRivalPill'); if (p.hidden) return false; const r = p.getBoundingClientRect(); const s = document.querySelector('.qm-hud-ships').getBoundingClientRect(); const t = document.getElementById('qmTouch').getBoundingClientRect(); const top = document.querySelector('.qm-hud-top').getBoundingClientRect(); const leave = document.getElementById('qmLeave').getBoundingClientRect(); const inter = (a, b) => !(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom); return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && !inter(r, s) && !inter(r, t) && !inter(r, top) && !inter(r, leave); })()`, 2500, 'Q1 pill safe-area 21px layout 640x280');
        const safePill = await guest.cdp.eval<{ hidden: boolean; inView: boolean; overlapTouch: boolean; overlapShips: boolean; overlapTop: boolean; touchVisible: boolean; text: string }>(`(() => {
          const p = document.getElementById('qmRivalPill'); const r = p.getBoundingClientRect();
          const t = document.getElementById('qmTouch'); const tr = t.getBoundingClientRect();
          const s = document.querySelector('.qm-hud-ships').getBoundingClientRect();
          const top = document.querySelector('.qm-hud-top').getBoundingClientRect();
          const inter = (a, b) => !(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom);
          return { hidden: p.hidden, inView: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, overlapTouch: inter(r, tr), overlapShips: inter(r, s), overlapTop: inter(r, top), touchVisible: getComputedStyle(t).display !== 'none' && tr.width > 0 && tr.height > 0, text: p.textContent };
        })()`);
        check('Q1 pill 640x280 safe-area 21px: visible/in-view/no HUD/touch overlap + touch visible', safePill.hidden === false && safePill.inView && !safePill.overlapTouch && !safePill.overlapShips && !safePill.overlapTop && safePill.touchVisible && safePill.text.includes(q1CompactIdentity.rivalCallsign) && safePill.text.includes('approx.'), JSON.stringify(safePill));
        await guest.cdp.eval(`(() => { const r = window.__q1SafeRule; if (r) { try { r.sheet.deleteRule(r.idx); } catch {} window.__q1SafeRule = null; } window.dispatchEvent(new Event('resize')); })()`);
      }
      try {
        const shot = await guest.cdp.send<{ data: string }>('Page.captureScreenshot', { format: 'png' });
        writeFileSync(join(MN1_OUT_DIR, `quick-mobile-${vw}x${vh}.png`), Buffer.from(shot.data, 'base64'));
        writeFileSync(join(Q1_OUT_DIR, `quick-flags-pill-${vw}x${vh}.png`), Buffer.from(shot.data, 'base64'));
      } catch {
        // screenshots are human evidence only
      }
    }
    await setViewport(guest.cdp, 844, 390, true, 'guest touch viewport restore');

    // screenshots
    try {
      const shot = await host.cdp.send<{ data: string }>('Page.captureScreenshot', { format: 'png' });
      writeFileSync(join(OUT_DIR, 'loopback-host-racing.png'), Buffer.from(shot.data, 'base64'));
    } catch {
      // screenshots are human evidence only
    }

    // 6. Guest opens leave confirm and concedes -> both reach result.
    await guest.cdp.eval(`document.getElementById('qmLeave').click()`);
    await waitFor(guest.cdp, `!document.getElementById('qmLeaveConfirm').hidden`, 3000, 'leave confirm');
    await waitFor(guest.cdp, `document.getElementById('qmRivalPill').hidden === true`, 2000, 'Q1 pill hidden on leave confirm');
    const leaveCopy = await guest.cdp.eval<{ text: string; pillHidden: boolean }>(`(() => ({ text: document.getElementById('qmLeaveTitle').textContent + ' ' + document.querySelector('#qmLeaveConfirm p').textContent, pillHidden: document.getElementById('qmRivalPill').hidden }))()`);
    check('leave confirm: copy', leaveCopy.text.includes('LEAVE DUEL?') && leaveCopy.text.includes('You will concede.'), leaveCopy.text);
    check('Q1 pill: hidden on leave confirm', leaveCopy.pillHidden === true, JSON.stringify(leaveCopy));
    await host.cdp.eval(`(() => {
      window.__cdStart = 0; window.__cdEnd = 0;
      const res = document.getElementById('qmResult');
      const obs = new MutationObserver(() => { if (!res.hidden && !window.__cdStart) window.__cdStart = performance.now(); });
      obs.observe(res, { attributes: true, attributeFilter: ['hidden'] });
      const tick = () => {
        const b = document.getElementById('qmNewRival');
        if (!b.disabled && window.__cdStart && !window.__cdEnd) { window.__cdEnd = performance.now(); obs.disconnect(); return; }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    })()`);
    await guest.cdp.eval(`document.getElementById('qmConcede').click()`);
    await waitFor(host.cdp, `!document.getElementById('qmResult').hidden`, 12000, 'host result');
    await waitFor(guest.cdp, `!document.getElementById('qmResult').hidden`, 12000, 'guest result');
    const hostRes = await host.cdp.eval<string>(`document.getElementById('qmResultTitle').textContent + '|' + document.getElementById('qmResultDetail').textContent`);
    const guestRes = await guest.cdp.eval<string>(`document.getElementById('qmResultTitle').textContent + '|' + document.getElementById('qmResultDetail').textContent`);
    check('result: host authoritative victory', hostRes === 'VICTORY|SURRENDER', hostRes);
    check('result: guest defeat surrender', guestRes === 'DEFEAT|SURRENDER', guestRes);
    const rv = await host.cdp.eval<{ text: string; pillHidden: boolean; guestPillHidden: boolean }>(`(() => ({ text: document.getElementById('qmResultRival').textContent, pillHidden: document.getElementById('qmRivalPill').hidden, guestPillHidden: true }))()`);
    check('result: rival callsign + approx region label (stored before creds clear)', rv.text.includes(idHost.rivalCallsign) && /^Rival · [A-Z][a-z]+ [A-Z][a-z]+ \d{2} · approx\. /.test(rv.text), rv.text);
    const guestPillHidden = await guest.cdp.eval<boolean>(`document.getElementById('qmRivalPill').hidden`);
    check('Q1 pill: hidden on result both clients', rv.pillHidden === true && guestPillHidden === true, JSON.stringify({ h: rv.pillHidden, g: guestPillHidden }));
    const resultHud = await guest.cdp.eval<{ hudHidden: boolean; touchW: number; touchH: number; relayPillHidden: boolean }>(`(() => { const hud = document.getElementById('quickHud'); const tr = document.getElementById('qmTouch').getBoundingClientRect(); return { hudHidden: hud.hidden, touchW: tr.width, touchH: tr.height, relayPillHidden: document.getElementById('qmPill').hidden }; })()`);
    check('Q4 result: HUD hidden, touch cluster not rendered under result overlay, relay pill hidden', resultHud.hudHidden === true && resultHud.touchW === 0 && resultHud.touchH === 0 && resultHud.relayPillHidden === true, JSON.stringify(resultHud));
    const seedTxt = await host.cdp.eval<string>(`document.getElementById('qmResultSeed').textContent`);
    const resultMenu = await host.cdp.eval<{ href: string | null; text: string; visible: boolean; hit: boolean; inView: boolean; sw: number; cw: number; focusable: boolean }>(`(() => {
      const a = Array.from(document.querySelectorAll('#qmResult a')).find((x) => x.textContent === 'MAIN MENU');
      const r = a ? a.getBoundingClientRect() : null;
      const el = r ? document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) : null;
      if (a instanceof HTMLElement) a.focus({ preventScroll: true });
      const focusable = !!a && a.tabIndex >= 0 && document.activeElement === a;
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      return {
        href: a ? a.getAttribute('href') : null,
        text: a ? a.textContent : '',
        visible: !!r && r.width >= 44 && r.height >= 44,
        hit: !!a && !!el && (el === a || el.contains(a)),
        inView: !!r && r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth && r.bottom <= window.innerHeight,
        sw: document.documentElement.scrollWidth,
        cw: document.documentElement.clientWidth,
        focusable,
      };
    })()`);
    check('quick nav: result MAIN MENU anchor visible/target >= 44 + hit + in viewport', resultMenu.href === '/' && resultMenu.text === 'MAIN MENU' && resultMenu.visible && resultMenu.hit && resultMenu.inView && resultMenu.sw <= resultMenu.cw, JSON.stringify(resultMenu));
    check('quick nav: result MAIN MENU anchor focusable', resultMenu.focusable === true, JSON.stringify(resultMenu));
    check('result: seed shown', /^Seed \d+$/.test(seedTxt), seedTxt);

    // 7. Requeue cooldown 5 s -> FIND NEW RIVAL enabled -> queue -> CANCEL -> preflight.
    const dis = await host.cdp.eval<boolean>(`document.getElementById('qmNewRival').disabled`);
    check('requeue: cooldown disables FIND NEW RIVAL', dis === true);
    await waitFor(host.cdp, `document.getElementById('qmNewRival').disabled === false && window.__cdEnd > 0`, 8000, 'requeue cooldown');
    const cdElapsed = await host.cdp.eval<number>(`Math.round(window.__cdEnd - window.__cdStart)`);
    check('requeue: cooldown lower bound >= 4900ms', cdElapsed >= 4900, String(cdElapsed));
    await host.cdp.eval(`document.getElementById('qmNewRival').click()`);
    await waitFor(host.cdp, `!document.getElementById('qmQueue').hidden`, 8000, 'host requeued');
    check('requeue: second queue entered', true);
    await host.cdp.eval(`document.getElementById('qmCancel').click()`);
    await waitFor(host.cdp, `!document.getElementById('qmPreflight').hidden`, 5000, 'host preflight after cancel');
    check('cancel: returns to preflight', true);

    // 8. Second match: requeue both, guest closes mid-race -> host wins by disconnect.
    await host.cdp.eval(`document.getElementById('qmFind').click()`);
    await waitFor(host.cdp, `!document.getElementById('qmQueue').hidden`, 8000, 'host queued again');
    await guest.cdp.send('Emulation.setDeviceMetricsOverride', { width: 844, height: 390, deviceScaleFactor: 1, mobile: true });
    await waitFor(guest.cdp, `window.innerWidth === 844`, 4000, 'guest viewport 844x390');
    await waitFor(guest.cdp, `document.getElementById('qmNewRival').disabled === false`, 12000, 'guest cooldown');
    await guest.cdp.eval(`document.getElementById('qmNewRival').click()`);
    await waitFor(guest.cdp, `!document.getElementById('qmQueue').hidden`, 8000, 'guest queued again');
    const qGeo = await guest.cdp.eval<{ sw: number; cw: number; cancelH: number }>(`(() => {
      const b = document.getElementById('qmCancel').getBoundingClientRect();
      return { sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, cancelH: b.height };
    })()`);
    check('mobile: queue no overflow + target >= 44 (844x390)', qGeo.sw <= qGeo.cw && qGeo.cancelH >= 44, JSON.stringify(qGeo));
    await waitFor(host.cdp, racingExpr, 30000, 'host racing match 2');
    await waitFor(guest.cdp, racingExpr, 12000, 'guest racing match 2');
    await guest.cdp.send('Emulation.setDeviceMetricsOverride', { width: 568, height: 320, deviceScaleFactor: 1, mobile: true });
    await waitFor(guest.cdp, `window.innerWidth === 568 && (() => { const b = document.querySelector('[data-qc="fire"]').getBoundingClientRect(); return b.width > 0 && b.height >= 44 && b.bottom <= window.innerHeight && b.right <= window.innerWidth; })()`, 4000, 'guest viewport 568x320');
    const r2Geo = await guest.cdp.eval<{ sw: number; cw: number; btn: number; hit: boolean; rectIn: boolean }>(`(() => {
      const b = document.querySelector('[data-qc="fire"]').getBoundingClientRect();
      const el = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
      return { sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, btn: Math.min(b.width, b.height), hit: el === document.querySelector('[data-qc="fire"]'), rectIn: b.left >= 0 && b.top >= 0 && b.right <= window.innerWidth && b.bottom <= window.innerHeight };
    })()`);
    check('mobile: racing no overflow + touch target >= 44 + hit-testable (568x320)', r2Geo.sw <= r2Geo.cw && r2Geo.btn >= 44 && r2Geo.hit && r2Geo.rectIn, JSON.stringify(r2Geo));
    await guest.cdp.send('Page.navigate', { url: 'about:blank' });
    await waitFor(host.cdp, `!document.getElementById('qmResult').hidden`, 15000, 'host result disconnect');
    const hostRes2 = await host.cdp.eval<string>(`document.getElementById('qmResultTitle').textContent + '|' + document.getElementById('qmResultDetail').textContent`);
    // O5: pagehide sends a best-effort bye/surrender before closing, so the host resolves cleanly once.
    check('result: host wins when guest leaves mid-race (pagehide best-effort surrender)', hostRes2 === 'VICTORY|SURRENDER', hostRes2);

    // 9. Backend unavailable lane (mock relay mode stop): unavailable copy, TRY AGAIN, solo link, no stuck overlay.
    await host.cdp.send('Page.navigate', { url: `${downStaticOrigin}/quick` });
    await waitFor(host.cdp, `document.getElementById('qmPreflight') && !document.getElementById('qmPreflight').hidden`, 15000, 'down preflight');
    await waitFor(host.cdp, `document.getElementById('qmRelayStatus').textContent === 'Relay unavailable — try again'`, 12000, 'down relay unavailable');
    const downUi = await host.cdp.eval<{ findText: string; findDisabled: boolean; solo: boolean; noDebug: boolean }>(`(() => {
      const f = document.getElementById('qmFind');
      const solo = Array.from(document.querySelectorAll('#qmPreflight a')).find((a) => a.textContent === 'SAIL SOLO');
      const r = solo ? solo.getBoundingClientRect() : null;
      return { findText: f.textContent, findDisabled: f.disabled, solo: !!solo && solo.getAttribute('href') === '/duel' && !!r && r.width > 0 && r.height > 0, noDebug: typeof window.__quickDebug === 'undefined' };
    })()`);
    check('unavailable: copy + TRY AGAIN enabled + SAIL SOLO link', downUi.findText === 'TRY AGAIN' && downUi.findDisabled === false && downUi.solo === true, JSON.stringify(downUi));
    check('security: debug hook absent without ?debug=1', downUi.noDebug === true, JSON.stringify(downUi));
    await host.cdp.eval(`document.getElementById('qmFind').click()`);
    await waitFor(host.cdp, `!document.getElementById('qmError').hidden && document.getElementById('qmQueue').hidden`, 8000, 'retry error panel');
    const errUi = await host.cdp.eval<{ errorShown: boolean; queueHidden: boolean; retry: string; solo: boolean; pillHidden: boolean }>(`(() => {
      const solo = Array.from(document.querySelectorAll('#qmError a')).find((a) => a.textContent === 'SAIL SOLO');
      const r = solo ? solo.getBoundingClientRect() : null;
      return {
        errorShown: !document.getElementById('qmError').hidden,
        queueHidden: document.getElementById('qmQueue').hidden,
        retry: document.getElementById('qmErrorRetry').textContent,
        solo: !!solo && solo.getAttribute('href') === '/duel' && !!r && r.width > 0,
        pillHidden: document.getElementById('qmRivalPill').hidden,
      };
    })()`);
    check('unavailable: TRY AGAIN shows retry error panel + solo links', errUi.errorShown && errUi.queueHidden && errUi.retry === 'TRY AGAIN' && errUi.solo === true, JSON.stringify(errUi));
    check('Q1 pill: hidden on error panel', errUi.pillHidden === true, JSON.stringify(errUi));
    const errMenu = await host.cdp.eval<{ href: string | null; text: string; leaveClear: boolean; visible: boolean; hit: boolean; inView: boolean; sw: number; cw: number; focusable: boolean }>(`(() => {
      const a = Array.from(document.querySelectorAll('#qmError a')).find((x) => x.textContent === 'MAIN MENU');
      const r = a ? a.getBoundingClientRect() : null;
      const el = r ? document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) : null;
      if (a instanceof HTMLElement) a.focus({ preventScroll: true });
      const focusable = !!a && a.tabIndex >= 0 && document.activeElement === a;
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      return {
        href: a ? a.getAttribute('href') : null,
        text: a ? a.textContent : '',
        leaveClear: !document.getElementById('qmLeaveConfirm').textContent.includes('MAIN MENU'),
        visible: !!r && r.width >= 44 && r.height >= 44,
        hit: !!a && !!el && (el === a || el.contains(a)),
        inView: !!r && r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth && r.bottom <= window.innerHeight,
        sw: document.documentElement.scrollWidth,
        cw: document.documentElement.clientWidth,
        focusable,
      };
    })()`);
    check('quick nav: error MAIN MENU anchor visible/target >= 44 + hit + in viewport + no link in leave confirm', errMenu.href === '/' && errMenu.text === 'MAIN MENU' && errMenu.leaveClear && errMenu.visible && errMenu.hit && errMenu.inView && errMenu.sw <= errMenu.cw, JSON.stringify(errMenu));
    check('quick nav: error MAIN MENU anchor focusable', errMenu.focusable === true, JSON.stringify(errMenu));

    // 9a2 (Q3): daily limit copy from /api/stats remainingToday=0 before opening the lobby.
    mockMode = 'on';
    mockStats = { ...defaultMockStats, matchesToday: 100, remainingToday: 0 };
    await host.cdp.send('Page.navigate', { url: `${downStaticOrigin}/quick?debug=1` });
    await waitFor(host.cdp, `document.getElementById('qmPreflight') && !document.getElementById('qmPreflight').hidden`, 15000, 'daily limit preflight');
    await waitFor(host.cdp, `document.getElementById('qmRelayStatus').textContent === 'Relay ready' && !document.getElementById('qmFind').disabled`, 12000, 'daily limit relay ready');
    await host.cdp.eval(`document.getElementById('qmFind').click()`);
    await waitFor(host.cdp, `!document.getElementById('qmError').hidden && document.getElementById('qmErrorTitle').textContent === 'DAILY 1V1 LIMIT REACHED'`, 8000, 'daily limit error panel');
    await waitFor(host.cdp, `document.getElementById('qmSrStatus').textContent === 'Free daily 1v1 plays are used up. Resets 00:00 UTC.'`, 2000, 'daily limit announce');
    const dailyUi = await host.cdp.eval<{ title: string; text: string; retry: string; queueHidden: boolean; main: boolean; solo: boolean; phase: string; sr: string; toastHidden: boolean }>(`(() => {
      const e = document.getElementById('qmError');
      const link = (label) => Array.from(e.querySelectorAll('a')).some((a) => a.textContent === label && a.getAttribute('href') === '/');
      const solo = Array.from(e.querySelectorAll('a')).some((a) => a.textContent === 'SAIL SOLO' && a.getAttribute('href') === '/duel');
      return {
        title: document.getElementById('qmErrorTitle').textContent,
        text: document.getElementById('qmErrorText').textContent,
        retry: document.getElementById('qmErrorRetry').textContent,
        queueHidden: document.getElementById('qmQueue').hidden,
        main: link('MAIN MENU'),
        solo,
        phase: window.__quickDebug ? window.__quickDebug.snapshot().phase : '',
        sr: document.getElementById('qmSrStatus').textContent,
        toastHidden: document.getElementById('qmToast').hidden,
      };
    })()`);
    check('daily_limit: clear title/copy + TRY AGAIN + MAIN MENU/SAIL SOLO, no queue, no duplicate toast', dailyUi.title === 'DAILY 1V1 LIMIT REACHED' && dailyUi.text === 'Free daily 1v1 plays are used up. Resets 00:00 UTC.' && dailyUi.retry === 'TRY AGAIN' && dailyUi.queueHidden === true && dailyUi.main && dailyUi.solo && dailyUi.phase === 'preflight' && dailyUi.sr === dailyUi.text && dailyUi.toastHidden === true, JSON.stringify(dailyUi));
    mockStats = { ...defaultMockStats };

    // 9a3 (Q3): queued race refine — preflight sees a slot left, lobby fails, fresh stats shows cap.
    killBehavior = 'drain-queue';
    mockFreshLimit = true;
    mockStats = { ...defaultMockStats };
    await host.cdp.send('Page.navigate', { url: `${downStaticOrigin}/quick?debug=1` });
    await waitFor(host.cdp, `document.getElementById('qmPreflight') && !document.getElementById('qmPreflight').hidden`, 15000, 'refine preflight');
    await waitFor(host.cdp, `document.getElementById('qmRelayStatus').textContent === 'Relay ready' && !document.getElementById('qmFind').disabled`, 12000, 'refine relay ready');
    const freshResponsesBefore = netResponses.filter((r) => r.tab === 'host' && r.url.includes('/api/stats?fresh=1')).length;
    await host.cdp.eval(`document.getElementById('qmFind').click()`);
    await waitFor(host.cdp, `!document.getElementById('qmQueue').hidden`, 8000, 'refine queued');
    await waitFor(host.cdp, `!document.getElementById('qmError').hidden && document.getElementById('qmErrorTitle').textContent === 'DAILY 1V1 LIMIT REACHED'`, 8000, 'refine daily limit');
    const refineUi = await host.cdp.eval<{ title: string; text: string; retry: string; phase: string }>(`(() => ({ title: document.getElementById('qmErrorTitle').textContent, text: document.getElementById('qmErrorText').textContent, retry: document.getElementById('qmErrorRetry').textContent, phase: window.__quickDebug ? window.__quickDebug.snapshot().phase : '' }))()`);
    const freshResponsesAfter = netResponses.filter((r) => r.tab === 'host' && r.url.includes('/api/stats?fresh=1') && r.status === 200).length;
    check('daily_limit refine: lobby failure + fresh /api/stats -> DAILY 1V1 LIMIT REACHED', refineUi.title === 'DAILY 1V1 LIMIT REACHED' && refineUi.text === 'Free daily 1v1 plays are used up. Resets 00:00 UTC.' && refineUi.retry === 'TRY AGAIN' && refineUi.phase === 'preflight' && freshResponsesAfter > freshResponsesBefore, JSON.stringify({ refineUi, freshResponsesBefore, freshResponsesAfter }));
    killBehavior = 'drain-race';
    mockFreshLimit = false;
    mockStats = { ...defaultMockStats };

    // 9a4 (Q3): pair-time rejection close reason daily_limit maps directly without a stats probe.
    killBehavior = 'daily-limit-close';
    await host.cdp.send('Page.navigate', { url: `${downStaticOrigin}/quick?debug=1` });
    await waitFor(host.cdp, `document.getElementById('qmPreflight') && !document.getElementById('qmPreflight').hidden`, 15000, 'close-limit preflight');
    await waitFor(host.cdp, `document.getElementById('qmRelayStatus').textContent === 'Relay ready' && !document.getElementById('qmFind').disabled`, 12000, 'close-limit relay ready');
    await host.cdp.eval(`document.getElementById('qmFind').click()`);
    await waitFor(host.cdp, `!document.getElementById('qmError').hidden && document.getElementById('qmErrorTitle').textContent === 'DAILY 1V1 LIMIT REACHED'`, 8000, 'close-limit error panel');
    const closeLimitUi = await host.cdp.eval<{ title: string; text: string; retry: string; phase: string; queueHidden: boolean }>(`(() => ({ title: document.getElementById('qmErrorTitle').textContent, text: document.getElementById('qmErrorText').textContent, retry: document.getElementById('qmErrorRetry').textContent, phase: window.__quickDebug ? window.__quickDebug.snapshot().phase : '', queueHidden: document.getElementById('qmQueue').hidden }))()`);
    check('daily_limit close reason: pair-time 1012 daily_limit -> clear panel', closeLimitUi.title === 'DAILY 1V1 LIMIT REACHED' && closeLimitUi.text === 'Free daily 1v1 plays are used up. Resets 00:00 UTC.' && closeLimitUi.retry === 'TRY AGAIN' && closeLimitUi.phase === 'preflight' && closeLimitUi.queueHidden === true, JSON.stringify(closeLimitUi));
    killBehavior = 'drain-race';

    // 9b. Kill-switch + lifecycle lanes against the controllable mock relay.
    const navFresh = async (cdp: Cdp, label: string): Promise<void> => {
      await cdp.send('Page.navigate', { url: `${downStaticOrigin}/quick?debug=1` });
      await waitFor(cdp, `document.getElementById('qmPreflight') && !document.getElementById('qmPreflight').hidden`, 15000, label + ' preflight');
      await waitFor(cdp, `document.getElementById('qmRelayStatus').textContent === 'Relay ready' && !document.getElementById('qmFind').disabled`, 12000, label + ' relay ready');
    };
    const startPair = async (): Promise<void> => {
      lobbyMockWs.length = 0;
      mockRooms.clear();
      dropHostSnaps = false;
      mockGuestInputLog = null;
      await host.cdp.eval(`document.getElementById('qmFind').click()`);
      await guest.cdp.eval(`document.getElementById('qmFind').click()`);
      await waitFor(host.cdp, `!document.getElementById('qmQueue').hidden`, 8000, 'mock host queued');
      await waitFor(guest.cdp, `!document.getElementById('qmQueue').hidden`, 8000, 'mock guest queued');
    };
    const waitRacing = async (label: string): Promise<void> => {
      await waitFor(host.cdp, `(${racingExpr}) && window.__quickDebug.snapshot().phase === 'racing'`, 15000, label + ' host racing');
      await waitFor(guest.cdp, `(${racingExpr}) && window.__quickDebug.snapshot().phase === 'racing'`, 15000, label + ' guest racing');
    };
    const errPanelExpr = `(() => {
      const e = document.getElementById('qmError');
      const solo = Array.from(e.querySelectorAll('a')).find((a) => a.textContent === 'SAIL SOLO');
      const retry = document.getElementById('qmErrorRetry');
      return !e.hidden && document.getElementById('qmQueue').hidden && document.getElementById('qmGhost').hidden &&
        document.getElementById('qmGhostNote').hidden && document.getElementById('qmLeaveConfirm').hidden &&
        document.getElementById('qmResult').hidden && document.getElementById('qmErrorTitle').textContent === 'QUICK MATCH' &&
        document.getElementById('qmErrorText').textContent === 'Quick Match is unavailable right now' &&
        retry.textContent === 'TRY AGAIN' && !!solo && solo.getAttribute('href') === '/duel' &&
        (window.__quickDebug ? window.__quickDebug.snapshot().phase : '') === 'preflight';
    })()`;

    // Lane 1: stop while queued -> terminal error panel with retry + solo, no stuck overlay.
    killBehavior = 'stop-queue';
    await navFresh(host.cdp, 'kill stop-queue');
    await host.cdp.eval(`document.getElementById('qmFind').click()`);
    await waitFor(host.cdp, `!document.getElementById('qmQueue').hidden`, 8000, 'stop-queue queued');
    await waitFor(host.cdp, errPanelExpr, 8000, 'stop-queue error panel');
    await waitFor(host.cdp, `document.getElementById('qmSrStatus').textContent === 'Quick Match is unavailable right now'`, 3000, 'stop-queue announce');
    check('kill: stop while queued -> clear error panel + retry + solo, announce once', true);

    // Lane 2: drain while queued (mock error unavailable + close 1012) -> same clear error panel.
    killBehavior = 'drain-queue';
    await navFresh(host.cdp, 'kill drain-queue');
    await host.cdp.eval(`document.getElementById('qmFind').click()`);
    await waitFor(host.cdp, `!document.getElementById('qmQueue').hidden`, 8000, 'drain-queue queued');
    await waitFor(host.cdp, errPanelExpr, 8000, 'drain-queue error panel');
    check('kill: drain while queued -> clear error panel + retry + solo', true);

    // Lane 3: stop mid-race (ctrl stop + 1012) -> terminal error panel on both, no result/leave overlay.
    killBehavior = 'stop-race';
    await navFresh(host.cdp, 'kill stop-race host');
    await navFresh(guest.cdp, 'kill stop-race guest');
    await startPair();
    await waitRacing('stop-race');
    for (const room of mockRooms.values()) {
      for (const ws of room.sockets) {
        ws.sendText(JSON.stringify({ v: 1, t: 'ctrl', c: 'stop' }));
        ws.sendClose(1012, 'unavailable');
      }
    }
    await waitFor(host.cdp, errPanelExpr, 8000, 'stop-race host error panel');
    await waitFor(guest.cdp, errPanelExpr, 8000, 'stop-race guest error panel');
    await waitFor(host.cdp, `document.getElementById('qmSrStatus').textContent === 'Quick Match is unavailable right now'`, 3000, 'stop-race host announce');
    await waitFor(guest.cdp, `document.getElementById('qmSrStatus').textContent === 'Quick Match is unavailable right now'`, 3000, 'stop-race guest announce');
    const stopRaceUi = await host.cdp.eval<{ hudHidden: boolean; sr: string; csp: string[] }>(`(() => ({ hudHidden: document.getElementById('quickHud').hidden, sr: document.getElementById('qmSrStatus').textContent, csp: window.__cspViolations || [] }))()`);
    check('kill: stop mid-race -> terminal error panel, HUD/leave not stuck, 1 announce', stopRaceUi.hudHidden === true && stopRaceUi.sr === 'Quick Match is unavailable right now' && stopRaceUi.csp.length === 0, JSON.stringify(stopRaceUi));

    // Lane 4: drain mid-race -> match continues to normal result.
    killBehavior = 'drain-race';
    await navFresh(host.cdp, 'drain-race host');
    await navFresh(guest.cdp, 'drain-race guest');
    await startPair();
    await waitRacing('drain-race');
    await guest.cdp.eval(`document.getElementById('qmLeave').click()`);
    await waitFor(guest.cdp, `!document.getElementById('qmLeaveConfirm').hidden`, 3000, 'drain-race leave confirm');
    await guest.cdp.eval(`document.getElementById('qmConcede').click()`);
    await waitFor(host.cdp, `!document.getElementById('qmResult').hidden`, 8000, 'drain-race host result');
    await waitFor(guest.cdp, `!document.getElementById('qmResult').hidden`, 8000, 'drain-race guest result');
    const drainRes = await host.cdp.eval<{ h: string; err: boolean }>(`(() => ({ h: document.getElementById('qmResultTitle').textContent + '|' + document.getElementById('qmResultDetail').textContent, err: !document.getElementById('qmError').hidden }))()`);
    const drainResG = await guest.cdp.eval<string>(`document.getElementById('qmResultTitle').textContent + '|' + document.getElementById('qmResultDetail').textContent`);
    check('kill: drain mid-race continues to normal result (no error overlay)', drainRes.h === 'VICTORY|SURRENDER' && drainRes.err === false && drainResG === 'DEFEAT|SURRENDER', JSON.stringify({ host: drainRes, guest: drainResG }));

    // Lane 5: blur warning + grace cancel + sustained blur concedes after ~3s (once).
    await navFresh(host.cdp, 'blur host');
    await navFresh(guest.cdp, 'blur guest');
    await startPair();
    await waitRacing('blur');
    await guest.cdp.eval(`window.dispatchEvent(new Event('blur'))`);
    const warnT0 = Date.now();
    await waitFor(guest.cdp, `!document.getElementById('qmToast').hidden && document.getElementById('qmToast').textContent.includes('Focus lost')`, 2500, 'blur warning toast');
    const toastProbe = async (): Promise<{ role: string | null; live: string | null; ariaHidden: string | null; z: number; overlapTouch: boolean; inView: boolean; visible: boolean; text: string; sr: string }> => guest.cdp.eval(`(() => {
      const t = document.getElementById('qmToast');
      const r = t.getBoundingClientRect();
      const touch = document.getElementById('qmTouch');
      const tr = touch && !touch.hidden ? touch.getBoundingClientRect() : null;
      const inter = (a, b) => !(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom);
      const cs = getComputedStyle(t);
      return {
        role: t.getAttribute('role'), live: t.getAttribute('aria-live'), ariaHidden: t.getAttribute('aria-hidden'),
        z: Number(cs.zIndex), overlapTouch: !!tr && inter(r, tr), inView: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
        visible: !t.hidden && r.width > 0 && r.height > 0, text: t.textContent, sr: document.getElementById('qmSrStatus').textContent,
      };
    })()`);
    const toast844 = await toastProbe();
    check('Q4 toast 844x390: role=status aria-live=polite, z-index 26 above overlay, above touch cluster, not double announced', toast844.role === 'status' && toast844.live === 'polite' && toast844.ariaHidden === null && toast844.z === 26 && toast844.visible && toast844.inView && !toast844.overlapTouch && toast844.sr !== toast844.text, JSON.stringify(toast844));
    for (const [tvw, tvh] of [[568, 320], [640, 280]] as const) {
      await setViewport(guest.cdp, tvw, tvh, true, `q4 toast ${tvw}x${tvh}`);
      await guest.cdp.eval(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`);
      const tp = await toastProbe();
      check(`Q4 toast ${tvw}x${tvh}: visible/in-view/no touch overlap above controls`, tp.visible && tp.inView && !tp.overlapTouch && tp.z === 26, JSON.stringify(tp));
    }
    await setViewport(guest.cdp, 844, 390, true, 'q4 toast restore 844x390');
    await sleep(600);
    const stillRacing = await guest.cdp.eval<boolean>(`window.__quickDebug.snapshot().phase === 'racing'`);
    check('lifecycle: blur warns without auto-pause and waits for grace', stillRacing === true);
    await guest.cdp.eval(`window.dispatchEvent(new Event('focus'))`);
    await sleep(400);
    check('lifecycle: focus within grace cancels concede', (await guest.cdp.eval<string>(`window.__quickDebug.snapshot().phase`)) === 'racing');
    await waitFor(guest.cdp, `document.getElementById('qmToast').hidden`, 4500, 'racing toast expiry');
    const toastMs = Date.now() - warnT0;
    const toastPhase = await guest.cdp.eval<string>(`window.__quickDebug.snapshot().phase`);
    check('lifecycle: racing warning toast expires without auto-pause', toastMs >= 2500 && toastMs <= 4600 && toastPhase === 'racing', JSON.stringify({ toastMs, toastPhase }));
    const blurT0 = Date.now();
    await guest.cdp.eval(`window.dispatchEvent(new Event('blur'))`);
    await waitFor(guest.cdp, `window.__quickDebug.snapshot().phase !== 'racing'`, 5000, 'blur grace concede phase');
    const blurElapsed = Date.now() - blurT0;
    await waitFor(guest.cdp, `!document.getElementById('qmResult').hidden`, 6500, 'blur grace concede guest');
    await waitFor(host.cdp, `!document.getElementById('qmResult').hidden`, 6000, 'blur concede host result');
    const blurResG = await guest.cdp.eval<string>(`document.getElementById('qmResultTitle').textContent + '|' + document.getElementById('qmResultDetail').textContent`);
    const blurResH = await host.cdp.eval<string>(`document.getElementById('qmResultTitle').textContent + '|' + document.getElementById('qmResultDetail').textContent`);
    check('lifecycle: sustained blur concedes after grace 3s once', blurElapsed >= 2900 && blurElapsed <= 4300 && blurResG === 'DEFEAT|SURRENDER' && blurResH === 'VICTORY|SURRENDER', JSON.stringify({ blurElapsed, guest: blurResG, host: blurResH }));

    // Lane 6: hidden/lock concedes immediately (no 3s wait).
    await navFresh(host.cdp, 'hidden host');
    await navFresh(guest.cdp, 'hidden guest');
    await startPair();
    await waitRacing('hidden');
    const hidT0 = Date.now();
    await guest.cdp.eval(`Object.defineProperty(document, 'hidden', { value: true, configurable: true }); document.dispatchEvent(new Event('visibilitychange'));`);
    await waitFor(guest.cdp, `window.__quickDebug.snapshot().phase !== 'racing'`, 1500, 'hidden concede phase');
    const hidElapsed = Date.now() - hidT0;
    await waitFor(guest.cdp, `!document.getElementById('qmResult').hidden`, 6500, 'hidden concede guest');
    await waitFor(host.cdp, `!document.getElementById('qmResult').hidden`, 6000, 'hidden concede host result');
    const hidResG = await guest.cdp.eval<string>(`document.getElementById('qmResultTitle').textContent + '|' + document.getElementById('qmResultDetail').textContent`);
    const hidResH = await host.cdp.eval<string>(`document.getElementById('qmResultTitle').textContent + '|' + document.getElementById('qmResultDetail').textContent`);
    check('lifecycle: document.hidden concedes immediately (no pause)', hidElapsed < 1500 && hidResG === 'DEFEAT|SURRENDER' && hidResH === 'VICTORY|SURRENDER', JSON.stringify({ hidElapsed, guest: hidResG, host: hidResH }));

    // Lane 7: offline both roles best-effort bye -> result; pageshow recovery keeps panel clean.
    await navFresh(host.cdp, 'offline host');
    await navFresh(guest.cdp, 'offline guest');
    await startPair();
    await waitRacing('offline');
    await host.cdp.eval(`window.dispatchEvent(new Event('offline'))`);
    await waitFor(host.cdp, `!document.getElementById('qmResult').hidden`, 6000, 'offline host result');
    await waitFor(guest.cdp, `!document.getElementById('qmResult').hidden`, 6000, 'offline guest result');
    const offH = await host.cdp.eval<string>(`document.getElementById('qmResultTitle').textContent + '|' + document.getElementById('qmResultDetail').textContent`);
    const offG = await guest.cdp.eval<string>(`document.getElementById('qmResultTitle').textContent + '|' + document.getElementById('qmResultDetail').textContent`);
    await host.cdp.eval(`window.dispatchEvent(new Event('pageshow'))`);
    await waitFor(host.cdp, `!document.getElementById('qmResult').hidden && document.getElementById('qmResultTitle').textContent.length > 0`, 3000, 'pageshow keeps result panel');
    check('lifecycle: offline host + guest reach clear result once; pageshow keeps panel', offH === 'DEFEAT|YOU DISCONNECTED' && offG === 'VICTORY|RIVAL DISCONNECTED', JSON.stringify({ host: offH, guest: offG }));

    // Lane 7b (Q4): pre-fire countdown guard, guest fire spam no phantom FX, authoritative fired + shell, fxQueue wall-clock expiry.
    killBehavior = 'drain-race';
    await setViewport(host.cdp, 1280, 720, false, 'q4 fire host desktop');
    await setViewport(guest.cdp, 844, 390, true, 'q4 fire guest landscape');
    await navFresh(host.cdp, 'q4 fire host');
    await navFresh(guest.cdp, 'q4 fire guest');
    await startPair();
    mockGuestInputLog = [];
    await waitFor(guest.cdp, `!document.getElementById('qmCountdown').hidden && window.__quickDebug.snapshot().phase === 'countdown'`, 8000, 'q4 countdown');
    const preFireClick = await guest.cdp.eval<number>(`(() => { const b = document.querySelector('[data-qc="fire"]'); const before = window.__quickDebug.snapshot().input.fireEdges; b.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 401, pointerType: 'touch', isPrimary: true, buttons: 1, bubbles: true, cancelable: true })); window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 401, pointerType: 'touch', bubbles: true })); return window.__quickDebug.snapshot().input.fireEdges - before; })()`);
    await waitRacing('q4 fire');
    await sleep(350);
    const preFireInputs = (mockGuestInputLog || []).filter((m) => m.fire !== undefined).length;
    check('Q4 countdown pre-fire: queued tap during countdown is cleared and never sent as a racing shot', preFireClick === 1 && preFireInputs === 0, JSON.stringify({ preFireClick, preFireInputs, log: (mockGuestInputLog || []).slice(0, 4) }));

    const spamBase = await guest.cdp.eval<{ edges: number; fx: { firedApplied: number; muzzleCues: number; shells: number; queuedFx: number } }>(`(() => { const s = window.__quickDebug.snapshot(); return { edges: s.input.fireEdges, fx: s.fx }; })()`);
    const spam = await guest.cdp.eval<{ edges: number; fx: { firedApplied: number; muzzleCues: number; shells: number; queuedFx: number } }>(`(async () => {
      const b = document.querySelector('[data-qc="fire"]');
      for (let i = 0; i < 10; i++) {
        b.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 410 + i, pointerType: 'touch', isPrimary: true, buttons: 1, bubbles: true, cancelable: true }));
        window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 410 + i, pointerType: 'touch', bubbles: true }));
      }
      await new Promise((r) => setTimeout(r, 400));
      const s = window.__quickDebug.snapshot();
      return { edges: s.input.fireEdges, fx: s.fx };
    })()`);
    const spamLogFires = (mockGuestInputLog || []).filter((m) => m.fire !== undefined).length;
    check('Q4 guest spam (no bearing): 10 FIRE taps recorded/sent, zero firedApplied/muzzleCues phantom FX',
      spam.edges === spamBase.edges + 10 && spamLogFires > 0 && !!spamBase.fx && !!spam.fx && spam.fx.firedApplied === spamBase.fx.firedApplied && spam.fx.muzzleCues === spamBase.fx.muzzleCues,
      JSON.stringify({ spamBase, spam, spamLogFires }));

    const q4Room = Array.from(mockRooms.values()).find((r) => !!r.guest && !!r.lastHostSnap);
    if (!q4Room || !q4Room.guest || !q4Room.lastHostSnap) throw new Error('q4 mock room/guest/snap missing');
    dropHostSnaps = true;
    const authBase = await guest.cdp.eval<{ firedApplied: number; muzzleCues: number; shells: number; queuedFx: number }>(`window.__quickDebug.snapshot().fx`);
    const gTick0 = await guest.cdp.eval<number>(`window.__quickDebug.snapshot().tick`);
    const baseSnap = JSON.parse(q4Room.lastHostSnap) as { tick: number; ackIn: number };
    const authTick = Math.max(baseSnap.tick, gTick0) + 20;
    const craftedSnap = { ...baseSnap, tick: authTick, shells: [{ x: 10, y: 30, z: 15, vx: 0, vy: 0, vz: 0, owner: 1, damage: 6, age: 0 }] };
    q4Room.guest.sendText(JSON.stringify(craftedSnap));
    await waitFor(guest.cdp, `window.__quickDebug.snapshot().tick === ${authTick}`, 3000, 'q4 crafted snapshot accepted');
    q4Room.guest.sendText(JSON.stringify({ v: 1, t: 'ev', evSeq: 9001, tick: authTick, events: [{ k: 'fired', tick: authTick, slot: 1, side: 1, x: 0, y: 30, z: 15, double: false }] }));
    await waitFor(guest.cdp, `(() => { const f = window.__quickDebug.snapshot().fx; return !!f && f.firedApplied === ${authBase.firedApplied + 1} && f.muzzleCues === ${authBase.muzzleCues + 1} && f.shells >= 1 && f.queuedFx === 0; })()`, 3000, 'q4 authoritative fired applied');
    const authFx = await guest.cdp.eval<{ firedApplied: number; muzzleCues: number; shells: number; queuedFx: number; frozen: boolean }>(`(() => { const f = window.__quickDebug.snapshot().fx; return { ...f, frozen: Object.isFrozen(f) }; })()`);
    check('Q4 guest authoritative fired: +1 firedApplied/muzzleCues, shell visible, queue clear, frozen debug', authFx.firedApplied === authBase.firedApplied + 1 && authFx.muzzleCues === authBase.muzzleCues + 1 && authFx.shells >= 1 && authFx.queuedFx === 0 && authFx.frozen === true, JSON.stringify({ authBase, authFx }));

    const aheadTick = authTick + 5000;
    q4Room.guest.sendText(JSON.stringify({ v: 1, t: 'ev', evSeq: 9002, tick: aheadTick, events: [{ k: 'fired', tick: aheadTick, slot: 1, side: 1, x: 0, y: 30, z: 15, double: false }] }));
    await waitFor(guest.cdp, `window.__quickDebug.snapshot().fx.queuedFx === 1`, 2000, 'q4 fx queued ahead');
    const expiryT0 = Date.now();
    await waitFor(guest.cdp, `(() => { const f = window.__quickDebug.snapshot().fx; return f.queuedFx === 0 && f.firedApplied === ${authFx.firedApplied + 1} && f.muzzleCues === ${authFx.muzzleCues + 1}; })()`, 2000, 'q4 fx wall-clock expiry');
    const expiryMs = Date.now() - expiryT0;
    check('Q4 fxQueue: stalled future-tick event flushes via wall-clock <=750ms (+debug queuedFx 0, counters +1)', expiryMs >= 350 && expiryMs <= 1300, String(expiryMs));
    dropHostSnaps = false;
    mockGuestInputLog = null;

    // Lane 8 (MN1): portrait while queued cancels to gated preflight; portrait error panel stays readable/navigable.
    killBehavior = 'drain-race';
    await setViewport(guest.cdp, 844, 390, true, 'lane8 guest landscape');
    await navFresh(host.cdp, 'portrait queue host');
    await navFresh(guest.cdp, 'portrait queue guest');
    await startPair();
    await setViewport(guest.cdp, 390, 844, true, 'lane8 guest portrait queued');
    await waitFor(guest.cdp, `!document.getElementById('qmPreflight').hidden && document.getElementById('qmQueue').hidden && !document.getElementById('qmRotateNote').hidden && window.__quickDebug.snapshot().phase === 'preflight'`, 6000, 'portrait queue cancels to preflight gate');
    const queuePortrait = await guest.cdp.eval<{ phase: string; queueHidden: boolean; findDisabled: boolean; noteShown: boolean; linksBlocked: boolean }>(`(() => ({
      phase: window.__quickDebug.snapshot().phase,
      queueHidden: document.getElementById('qmQueue').hidden,
      findDisabled: document.getElementById('qmFind').disabled,
      noteShown: !document.getElementById('qmRotateNote').hidden,
      linksBlocked: Array.from(document.querySelectorAll('#qmPreflight [data-qm-start]')).every((a) => a.getAttribute('aria-disabled') === 'true' && a.getAttribute('tabindex') === '-1'),
    }))()`);
    check('touch portrait queue: cancels to preflight gate without keeping queue', queuePortrait.phase === 'preflight' && queuePortrait.queueHidden && queuePortrait.findDisabled && queuePortrait.noteShown && queuePortrait.linksBlocked, JSON.stringify(queuePortrait));
    await host.cdp.eval(`document.getElementById('qmCancel').click()`);
    await waitFor(host.cdp, `!document.getElementById('qmPreflight').hidden`, 5000, 'lane8 host cancel to preflight');

    killBehavior = 'stop-queue';
    await setViewport(guest.cdp, 844, 390, true, 'lane8 guest landscape error');
    await waitFor(guest.cdp, `!document.getElementById('qmFind').disabled && document.getElementById('qmRotateNote').hidden && !document.getElementById('qmPreflight').hidden`, 3000, 'lane8 error lane find enabled');
    await guest.cdp.eval(`document.getElementById('qmFind').click()`);
    await waitFor(guest.cdp, `!document.getElementById('qmQueue').hidden`, 8000, 'lane8 error lane queued');
    await waitFor(guest.cdp, `!document.getElementById('qmError').hidden && document.getElementById('qmQueue').hidden && (window.__quickDebug ? window.__quickDebug.snapshot().phase : '') === 'preflight'`, 8000, 'lane8 error panel');
    await setViewport(guest.cdp, 390, 844, true, 'lane8 guest portrait error');
    const errPortrait = await guest.cdp.eval<{ errorShown: boolean; rotateHidden: boolean; menuOk: boolean; soloOk: boolean }>(`(() => {
      const e = document.getElementById('qmError');
      const rect = (el) => el.getBoundingClientRect();
      const main = Array.from(e.querySelectorAll('a')).find((a) => a.textContent === 'MAIN MENU');
      const solo = Array.from(e.querySelectorAll('a')).find((a) => a.textContent === 'SAIL SOLO');
      const hitOk = (a) => { if (!a) return false; const r = rect(a); const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); a.focus({ preventScroll: true }); const ok = document.activeElement === a && r.width >= 44 && r.height >= 44 && r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth && r.bottom <= window.innerHeight && !!el && (el === a || el.contains(a) || a.contains(el)); a.blur(); return ok; };
      return { errorShown: !e.hidden, rotateHidden: document.getElementById('qmRotate').hidden, menuOk: hitOk(main), soloOk: hitOk(solo) };
    })()`);
    check('touch portrait error: readable + MAIN MENU/SAIL SOLO hit/focusable, no blocking rotate overlay', errPortrait.errorShown && errPortrait.rotateHidden && errPortrait.menuOk && errPortrait.soloOk, JSON.stringify(errPortrait));
    await capturePng(guest.cdp, 'quick-error-portrait-390x844.png');
    await guest.cdp.eval(`document.getElementById('qmErrorRetry').click()`);
    await waitFor(guest.cdp, `document.getElementById('qmError').hidden && !document.getElementById('qmPreflight').hidden && !document.getElementById('qmRotateNote').hidden && document.getElementById('qmQueue').hidden && window.__quickDebug.snapshot().phase === 'preflight'`, 5000, 'portrait retry back to preflight gate');
    const retryPortrait = await guest.cdp.eval<{ findDisabled: boolean; queueHidden: boolean; phase: string }>(`(() => ({ findDisabled: document.getElementById('qmFind').disabled, queueHidden: document.getElementById('qmQueue').hidden, phase: window.__quickDebug.snapshot().phase }))()`);
    check('touch portrait error TRY AGAIN: does not queue, returns to gated preflight', retryPortrait.findDisabled && retryPortrait.queueHidden && retryPortrait.phase === 'preflight', JSON.stringify(retryPortrait));

    // Lane 9 (MN1): framing matrix on one desktop racing client, then touch portrait overlay resume/concede + result portrait.
    killBehavior = 'drain-race';
    await setViewport(guest.cdp, 844, 390, true, 'lane9 guest landscape');
    await setViewport(host.cdp, 1280, 720, false, 'lane9 host desktop');
    await navFresh(host.cdp, 'orient host');
    await navFresh(guest.cdp, 'orient guest');
    await startPair();
    await waitFor(guest.cdp, `!document.getElementById('qmCountdown').hidden || window.__quickDebug.snapshot().phase === 'racing'`, 8000, 'orient countdown');
    const countdownWasVisible = await guest.cdp.eval<boolean>(`!document.getElementById('qmCountdown').hidden && window.__quickDebug.snapshot().phase === 'countdown'`);
    if (countdownWasVisible) {
      await setViewport(guest.cdp, 390, 844, true, 'guest portrait countdown');
      await waitFor(guest.cdp, `!document.getElementById('qmRotate').hidden && document.getElementById('qmRotateTitle').textContent === 'ROTATE TO LANDSCAPE' && (window.__quickDebug.snapshot().phase === 'countdown' || window.__quickDebug.snapshot().phase === 'racing')`, 2500, 'portrait countdown overlay');
      await waitFor(guest.cdp, `document.getElementById('qmRivalPill').hidden === true`, 1500, 'Q1 pill hidden on rotate overlay');
      const cdPortrait = await guest.cdp.eval<{ phase: string; away: boolean; input: { throttle: number; rudder: number }; text: string; hudInert: boolean; pillHidden: boolean }>(`(() => { const f = window.__quickDebug.snapshot(); return { phase: f.phase, away: f.away, input: f.input, text: document.getElementById('qmRotateText').textContent, hudInert: document.getElementById('quickHud').inert === true, pillHidden: document.getElementById('qmRivalPill').hidden }; })()`);
      check('Q1 pill: hidden on rotate overlay (390x844 portrait)', cdPortrait.pillHidden === true, JSON.stringify(cdPortrait));
      check('touch portrait countdown: rotate overlay + input cleared + no pause (phase countdown/racing, not away)', (cdPortrait.phase === 'countdown' || cdPortrait.phase === 'racing') && cdPortrait.away === false && cdPortrait.input.throttle === 0 && cdPortrait.input.rudder === 0 && cdPortrait.hudInert && cdPortrait.text.includes('3 seconds'), JSON.stringify(cdPortrait));
      await setViewport(guest.cdp, 844, 390, true, 'guest landscape countdown resume');
      await waitFor(guest.cdp, `document.getElementById('qmRotate').hidden && window.__quickDebug.snapshot().phase === 'racing' && document.getElementById('qmResult').hidden`, 5000, 'portrait countdown resume to racing');
      check('touch portrait countdown: landscape within grace continues to racing', true);
    }
    await waitRacing('orient');
    let prevResize = await host.cdp.eval<number>(`window.__quickDebug.snapshot().framing.resizeCount`);
    const framingViewports: [number, number, string][] = [[1280, 800, 'quick-desktop-1280x800.png'], [844, 390, 'quick-desktop-844x390.png'], [568, 320, 'quick-desktop-568x320.png'], [640, 280, 'quick-desktop-640x280.png']];
    let baseFraming: { h: number; v: number } | null = null;
    const framingRows: { w: number; h: number; aspect: number; fov: number; hf: number; vf: number; ships: boolean; ratioH: number; ratioV: number }[] = [];
    for (const [vw, vh, file] of framingViewports) {
      await setViewport(host.cdp, vw, vh, false, `framing ${vw}x${vh}`);
      await waitStableFraming(host.cdp, prevResize, `framing stable ${vw}x${vh}`);
      const f = await host.cdp.eval<{ aspect: number; fov: number; maxDuelAspect: number | null; horizontalSpanFactor: number; verticalSpanFactor: number; resizeCount: number; ships: { visible: boolean; infront: boolean }[]; layout: { canvas: { width: number; height: number; clientWidth: number; clientHeight: number }; renderer: { width: number; height: number; pixelRatio: number } } }>(`window.__quickDebug.snapshot().framing`);
      if (!f || f.maxDuelAspect !== 1.84 || f.ships.length !== 2 || !f.ships.every((s) => s.visible && s.infront) || f.layout.canvas.clientWidth !== vw || f.layout.canvas.clientHeight !== vh || f.layout.renderer.width !== f.layout.canvas.width || f.layout.renderer.height !== f.layout.canvas.height || Math.abs(f.layout.canvas.width - vw * f.layout.renderer.pixelRatio) > 2 || Math.abs(f.layout.canvas.height - vh * f.layout.renderer.pixelRatio) > 2 || Math.abs(f.aspect - vw / vh) > 0.03) {
        throw new Error('framing viewport check failed ' + JSON.stringify({ vw, vh, f }));
      }
      if (!baseFraming) baseFraming = { h: f.horizontalSpanFactor, v: f.verticalSpanFactor };
      const ratioH = f.horizontalSpanFactor / baseFraming.h;
      const ratioV = f.verticalSpanFactor / baseFraming.v;
      framingRows.push({ w: vw, h: vh, aspect: f.aspect, fov: f.fov, hf: f.horizontalSpanFactor, vf: f.verticalSpanFactor, ships: true, ratioH, ratioV });
      prevResize = f.resizeCount;
      try {
        const shot = await host.cdp.send<{ data: string }>('Page.captureScreenshot', { format: 'png' });
        writeFileSync(join(MN1_OUT_DIR, file), Buffer.from(shot.data, 'base64'));
      } catch {
        // screenshots are human evidence only
      }
    }
    writeFileSync(join(MN1_OUT_DIR, 'framing-matrix.txt'), framingRows.map((r) => `${r.w}x${r.h} aspect=${r.aspect.toFixed(4)} fov=${r.fov.toFixed(2)} h=${r.hf.toFixed(4)} v=${r.vf.toFixed(4)} ratioH=${r.ratioH.toFixed(3)} ratioV=${r.ratioV.toFixed(3)}`).join('\n') + '\n');
    check('framing: horizontal span <=1.15x baseline +0.02 and vertical >=0.78x across viewports', framingRows.length === 4 && framingRows.slice(1).every((r) => r.ratioH <= 1.15 + 0.02 && r.ratioV >= 0.78 - 0.005), JSON.stringify(framingRows));
    check('framing: ships visible and layout follows resize at each viewport', framingRows.every((r) => r.ships), JSON.stringify(framingRows));
    await setViewport(host.cdp, 1280, 720, false, 'lane9 host restore');
    await waitFor(host.cdp, `window.__quickDebug.snapshot().phase === 'racing' && document.getElementById('qmResult').hidden`, 3000, 'host racing after framing resize');

    await waitFor(guest.cdp, `window.__quickDebug.snapshot().phase === 'racing'`, 3000, 'guest racing before orientation');
    const guestTickBefore = await guest.cdp.eval<number>(`window.__quickDebug.snapshot().tick`);
    await setViewport(guest.cdp, 390, 844, true, 'orient guest portrait racing');
    await waitFor(guest.cdp, `!document.getElementById('qmRotate').hidden && document.getElementById('qmRotateTitle').textContent === 'ROTATE TO LANDSCAPE' && window.__quickDebug.snapshot().phase === 'racing'`, 3000, 'portrait rotate overlay');
    const orientUi = await guest.cdp.eval<{ throttle: number; rudder: number; slow: boolean; away: boolean; hudInert: boolean; canvasInert: boolean; active: string | null; rotateText: string }>(`(() => {
      const s = window.__quickDebug.snapshot();
      return { throttle: s.input.throttle, rudder: s.input.rudder, slow: s.input.slow, away: s.away, hudInert: document.getElementById('quickHud').inert === true, canvasInert: document.getElementById('quickCanvas').inert === true, active: document.activeElement ? document.activeElement.id : null, rotateText: document.getElementById('qmRotateText').textContent };
    })()`);
    check('touch portrait racing: rotate overlay + input cleared + no pause (not away, phase racing, HUD inert)', orientUi.throttle === 0 && orientUi.rudder === 0 && orientUi.away === false && orientUi.hudInert && orientUi.canvasInert && orientUi.active === 'qmRotateTitle' && orientUi.rotateText.includes('3 seconds'), JSON.stringify(orientUi));
    await capturePng(guest.cdp, 'quick-rotate-racing-portrait-390x844.png');
    await waitFor(guest.cdp, `window.__quickDebug.snapshot().tick > ${guestTickBefore}`, 2500, 'guest match clock continues in portrait');
    check('touch portrait racing: clock/snap continues (no pause)', true);
    await setViewport(guest.cdp, 844, 390, true, 'orient guest landscape resume');
    await waitFor(guest.cdp, `document.getElementById('qmRotate').hidden && window.__quickDebug.snapshot().phase === 'racing' && document.getElementById('qmResult').hidden`, 3000, 'portrait grace resume in landscape');
    check('touch portrait racing: landscape within 3s resumes without concede', (await host.cdp.eval<boolean>(`window.__quickDebug.snapshot().phase === 'racing'`)) === true);
    await setViewport(guest.cdp, 390, 844, true, 'orient guest portrait concede');
    await waitFor(guest.cdp, `!document.getElementById('qmRotate').hidden && window.__quickDebug.snapshot().phase === 'racing'`, 3000, 'portrait overlay before concede');
    const concedeT0 = Date.now();
    await waitFor(guest.cdp, `window.__quickDebug.snapshot().phase !== 'racing'`, 5500, 'portrait grace expiry');
    const concedeElapsed = Date.now() - concedeT0;
    const toastPortrait = await guest.cdp.eval<string>(`document.getElementById('qmToast').textContent`);
    await waitFor(guest.cdp, `!document.getElementById('qmResult').hidden`, 7000, 'portrait result guest');
    await waitFor(host.cdp, `!document.getElementById('qmResult').hidden`, 7000, 'portrait result host');
    const portResG = await guest.cdp.eval<string>(`document.getElementById('qmResultTitle').textContent + '|' + document.getElementById('qmResultDetail').textContent`);
    const portResH = await host.cdp.eval<string>(`document.getElementById('qmResultTitle').textContent + '|' + document.getElementById('qmResultDetail').textContent`);
    const srPort = await guest.cdp.eval<string>(`document.getElementById('qmSrStatus').textContent`);
    check('touch portrait racing: expired grace concedes once (~3s) with portrait toast', concedeElapsed >= 2300 && concedeElapsed <= 5200 && toastPortrait.includes('Rotated upright') && portResG === 'DEFEAT|SURRENDER' && portResH === 'VICTORY|SURRENDER' && !srPort.includes('Match resumed'), JSON.stringify({ concedeElapsed, toastPortrait, portResG, portResH, srPort }));
    const resultPortrait = await guest.cdp.eval<{ rotateHidden: boolean; menuOk: boolean; soloOk: boolean; title: string }>(`(() => {
      const panel = document.getElementById('qmResult');
      const rect = (el) => el.getBoundingClientRect();
      const checkLink = (text) => { const a = Array.from(panel.querySelectorAll('a')).find((x) => x.textContent === text); if (!a) return false; const r = rect(a); const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); a.focus({ preventScroll: true }); const ok = document.activeElement === a && r.width >= 44 && r.height >= 44 && r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth && r.bottom <= window.innerHeight && !!el && (el === a || el.contains(a) || a.contains(el)); a.blur(); return ok; };
      return { rotateHidden: document.getElementById('qmRotate').hidden, menuOk: checkLink('MAIN MENU'), soloOk: checkLink('SAIL SOLO'), title: document.getElementById('qmResultTitle').textContent };
    })()`);
    check('touch portrait result: readable + MAIN MENU/SAIL SOLO hit/focusable, no rotate overlay', resultPortrait.rotateHidden && resultPortrait.menuOk && resultPortrait.soloOk && resultPortrait.title.length > 0, JSON.stringify(resultPortrait));
    await capturePng(guest.cdp, 'quick-result-portrait-390x844.png');
    await waitFor(guest.cdp, `document.getElementById('qmNewRival').disabled === false`, 8000, 'portrait requeue cooldown');
    await guest.cdp.eval(`document.getElementById('qmNewRival').click()`);
    await waitFor(guest.cdp, `!document.getElementById('qmPreflight').hidden && !document.getElementById('qmRotateNote').hidden && document.getElementById('qmQueue').hidden && window.__quickDebug.snapshot().phase === 'preflight'`, 5000, 'portrait new rival gated');
    const newRivalPortrait = await guest.cdp.eval<{ findDisabled: boolean; queueHidden: boolean; phase: string }>(`(() => ({ findDisabled: document.getElementById('qmFind').disabled, queueHidden: document.getElementById('qmQueue').hidden, phase: window.__quickDebug.snapshot().phase }))()`);
    check('touch portrait result FIND NEW RIVAL: does not queue, returns to gated preflight', newRivalPortrait.findDisabled && newRivalPortrait.queueHidden && newRivalPortrait.phase === 'preflight', JSON.stringify(newRivalPortrait));

    // Lane 9b (MN1 + MN2): real menu UI writes prefs -> /quick reads read-only; gesture re-reads; no duel storage writes.
    await setViewport(guest.cdp, 844, 390, true, 'audio guest landscape');
    await guest.cdp.eval(`localStorage.setItem('galetide.duel.sound.v1', '40'); localStorage.setItem('galetide.duel.mute.v1', '1'); localStorage.removeItem('galetide.duel.quality.v1'); localStorage.removeItem('galetide.duel.motion.v1');`);

    // MN2 quick menu roundtrip: drive the real menu Settings UI on the same origin as /quick.
    const q1MenuFlagsBefore = netResponses.filter((r) => /\/flags\//.test(r.url)).length;
    await host.cdp.send('Page.navigate', { url: `${downStaticOrigin}/` });
    await waitFor(host.cdp, `document.readyState === 'complete' && !!document.getElementById('menu-settings-btn')`, 15000, 'mn2 menu ready');
    const q1MenuFlags = netResponses.filter((r) => /\/flags\//.test(r.url)).slice(q1MenuFlagsBefore);
    check('Q1 menu: no /flags/ atlas requests on menu', q1MenuFlags.length === 0, JSON.stringify(q1MenuFlags));
    await host.cdp.eval(`document.getElementById('menu-settings-btn').click()`);
    await waitFor(host.cdp, `document.getElementById('menu-settings').open === true`, 4000, 'mn2 menu settings open');
    await host.cdp.eval(`(() => { const r = document.getElementById('menu-sound-range'); r.value = '70'; r.dispatchEvent(new Event('input', { bubbles: true })); document.getElementById('menu-motion-reduce').click(); document.getElementById('menu-quality-low').click(); document.getElementById('menu-shake-low').click(); document.getElementById('menu-sound-mute').click(); })()`);
    await waitFor(host.cdp, `document.getElementById('menu-sound-mute').getAttribute('aria-pressed') === 'true' && document.getElementById('menu-motion-reduce').getAttribute('aria-pressed') === 'true' && document.getElementById('menu-quality-low').getAttribute('aria-pressed') === 'true' && document.getElementById('menu-shake-low').getAttribute('aria-pressed') === 'true'`, 4000, 'mn2 menu settings changed');
    const menuPrefs = await host.cdp.eval<{ sound: string | null; mute: string | null; motion: string | null; quality: string | null; shake: string | null; writes: string[]; label: string; valuetext: string }>(`(() => {
      const r = document.getElementById('menu-sound-range');
      return {
        sound: localStorage.getItem('galetide.duel.sound.v1'), mute: localStorage.getItem('galetide.duel.mute.v1'),
        motion: localStorage.getItem('galetide.duel.motion.v1'), quality: localStorage.getItem('galetide.duel.quality.v1'),
        shake: localStorage.getItem('galetide.duel.shake.v1'),
        writes: window.__lsSet || [],
        label: document.getElementById('menu-sound-mute').getAttribute('aria-label') || '',
        valuetext: r ? r.getAttribute('aria-valuetext') || '' : '',
      };
    })()`);
    const expectedMenuKeys = ['galetide.duel.motion.v1', 'galetide.duel.mute.v1', 'galetide.duel.quality.v1', 'galetide.duel.shake.v1', 'galetide.duel.sound.v1'];
    check('MN2 menu UI: writes exact 5 keys (quality=low/motion=1/shake=50/sound=70/mute=1) + dynamic aria', menuPrefs.sound === '70' && menuPrefs.mute === '1' && menuPrefs.motion === '1' && menuPrefs.quality === 'low' && menuPrefs.shake === '50' && menuPrefs.writes.length === 5 && [...menuPrefs.writes].sort().join(',') === expectedMenuKeys.join(',') && menuPrefs.label === 'Unmute sound' && menuPrefs.valuetext === 'Muted, volume 70', JSON.stringify(menuPrefs));
    await host.cdp.eval(`document.getElementById('menu-settings-done').click()`);

    await navFresh(host.cdp, 'audio host');
    // Q1: guest is in US while host is VN (mock /api/geo returns VN; override guest geo to match peerRegion US/VN consistency).
    await guest.cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `(() => { const orig = window.fetch.bind(window); window.fetch = (input, init) => { const url = typeof input === 'string' ? input : (input && input.url) || ''; if (url.includes('/api/geo')) return Promise.resolve(new Response(JSON.stringify({ v: 1, country: 'US', mode: 'on', quick: true }), { status: 200, headers: { 'content-type': 'application/json' } })); return orig(input, init); }; })()`,
    });
    await navFresh(guest.cdp, 'audio guest');
    const preAudio = await host.cdp.eval<{ volume: number; muted: boolean; audio: string; audioCtxCount: number; set: string[]; rem: string[]; sound: string | null; mute: string | null; motion: string | null; quality: string | null; shake: string | null; reducedMotion: boolean; tier: string | null }>(`(() => { const s = window.__quickDebug.snapshot(); return { volume: s.audioVolume, muted: s.audioMuted, audio: s.audio, audioCtxCount: window.__audioCtxCount, set: window.__lsSet || [], rem: window.__lsRemove || [], sound: localStorage.getItem('galetide.duel.sound.v1'), mute: localStorage.getItem('galetide.duel.mute.v1'), motion: localStorage.getItem('galetide.duel.motion.v1'), quality: localStorage.getItem('galetide.duel.quality.v1'), shake: localStorage.getItem('galetide.duel.shake.v1'), reducedMotion: s.reducedMotion, tier: s.quality }; })()`);
    check('audio prefs: menu sound=70/mute=1 + motion/quality/shake present read read-only before gesture (no AudioContext/no duel writes)', Math.abs(preAudio.volume - 0.7) < 1e-3 && preAudio.muted === true && preAudio.audio === 'idle' && preAudio.audioCtxCount === 0 && preAudio.sound === '70' && preAudio.mute === '1' && preAudio.motion === '1' && preAudio.quality === 'low' && preAudio.shake === '50' && preAudio.set.length === 0 && preAudio.rem.length === 0, JSON.stringify(preAudio));
    // Change solo sound/mute in the same document (no storage event) before the gesture: startAudio must re-read them; quality/motion stay from menu.
    await host.cdp.eval(`localStorage.setItem('galetide.duel.sound.v1', '0'); localStorage.setItem('galetide.duel.mute.v1', '0'); window.__lsSet.length = 0;`);
    await startPair();
    await waitRacing('audio');
    // Q1 real-region lane (mock geo VN, matched peer US/VN): own/rival flags + toggle hides own flag only.
    await q1WaitPill(host.cdp, 'audio host');
    await q1WaitPill(guest.cdp, 'audio guest');
    const q1RealHost = await host.cdp.eval<Q1Identity>(`window.__quickDebug.snapshot().identity`);
    const q1RealGuest = await guest.cdp.eval<Q1Identity>(`window.__quickDebug.snapshot().identity`);
    check('Q1 flags VN/US: own/peer codes consistent across clients (host VN sees US; guest US sees VN), callsigns agree',
      q1RealHost.ownRegion === 'VN' && q1RealHost.rivalRegion === 'US' && q1RealHost.ownFlag === 'VN' && q1RealHost.rivalFlag === 'US' &&
      q1RealGuest.ownRegion === 'US' && q1RealGuest.rivalRegion === 'VN' && q1RealGuest.ownFlag === 'US' && q1RealGuest.rivalFlag === 'VN' &&
      q1RealHost.ownCallsign === q1RealGuest.rivalCallsign && q1RealHost.rivalCallsign === q1RealGuest.ownCallsign && q1RealHost.ownCallsign !== q1RealHost.rivalCallsign,
      JSON.stringify({ q1RealHost, q1RealGuest }));
    const q1RealPill = await q1PillProbe(host.cdp);
    q1CheckPill('VN/US desktop 1280x720', q1RealPill, q1RealHost.rivalCallsign);
    try {
      const shot = await host.cdp.send<{ data: string }>('Page.captureScreenshot', { format: 'png' });
      writeFileSync(join(Q1_OUT_DIR, 'quick-flags-pill-vn-desktop-1280x720.png'), Buffer.from(shot.data, 'base64'));
    } catch {
      // screenshots are human evidence only
    }
    await host.cdp.eval(`document.getElementById('qmRegionToggle').click()`);
    await waitFor(host.cdp, `window.__quickDebug.snapshot().identity.ownFlag === null`, 2500, 'Q1 region toggle hides own ship flag');
    const q1Toggle = await host.cdp.eval<{ identity: Q1Identity; pressed: string | null }>(`(() => { const s = window.__quickDebug.snapshot(); return { identity: s.identity, pressed: document.getElementById('qmRegionToggle').getAttribute('aria-pressed') }; })()`);
    check('Q1 region toggle: hides own flag only; rival flag stays; aria-pressed false', q1Toggle.identity.ownFlag === null && q1Toggle.identity.rivalFlag === 'US' && q1Toggle.pressed === 'false' && q1Toggle.identity.pillVisible === true, JSON.stringify(q1Toggle));
    await host.cdp.eval(`document.getElementById('qmRegionToggle').click()`);
    await waitFor(host.cdp, `window.__quickDebug.snapshot().identity.ownFlag === 'VN'`, 2500, 'Q1 region toggle restores own ship flag');
    const q1Untoggle = await host.cdp.eval<{ ownFlag: string | null; rivalFlag: string | null; pressed: string | null }>(`(() => { const s = window.__quickDebug.snapshot(); return { ownFlag: s.identity.ownFlag, rivalFlag: s.identity.rivalFlag, pressed: document.getElementById('qmRegionToggle').getAttribute('aria-pressed') }; })()`);
    check('Q1 region toggle: show restores own flag + aria-pressed true', q1Untoggle.ownFlag === 'VN' && q1Untoggle.rivalFlag === 'US' && q1Untoggle.pressed === 'true', JSON.stringify(q1Untoggle));
    const raceAudio = await host.cdp.eval<{ phase: string; volume: number; muted: boolean; audio: string; audioCtxCount: number; set: string[]; rem: string[]; sound: string | null; mute: string | null; motion: string | null; quality: string | null; shake: string | null; tier: string | null; reducedMotion: boolean; hasShakeField: boolean; duelKeys: string[] }>(`(() => {
      const s = window.__quickDebug.snapshot();
      return { phase: s.phase, volume: s.audioVolume, muted: s.audioMuted, audio: s.audio, audioCtxCount: window.__audioCtxCount, set: window.__lsSet || [], rem: window.__lsRemove || [], sound: localStorage.getItem('galetide.duel.sound.v1'), mute: localStorage.getItem('galetide.duel.mute.v1'), motion: localStorage.getItem('galetide.duel.motion.v1'), quality: localStorage.getItem('galetide.duel.quality.v1'), shake: localStorage.getItem('galetide.duel.shake.v1'), tier: s.quality, reducedMotion: s.reducedMotion, hasShakeField: Object.keys(s).some((k) => /shake/i.test(k)), duelKeys: Object.keys(localStorage).filter((k) => k.startsWith('galetide.duel.')) };
    })()`);
    check('audio prefs: startAudio re-reads preset (sound=0/mute=0) + creates one context on gesture, no galetide.duel writes', raceAudio.phase === 'racing' && raceAudio.volume === 0 && raceAudio.muted === false && raceAudio.audio !== 'idle' && raceAudio.audioCtxCount === 1 && raceAudio.sound === '0' && raceAudio.mute === '0' && Array.isArray(raceAudio.set) && raceAudio.set.every((k) => k === 'galetide.quick.showRegion.v1') && raceAudio.rem.length === 0 && raceAudio.duelKeys.every((k) => k === 'galetide.duel.sound.v1' || k === 'galetide.duel.mute.v1' || k === 'galetide.duel.quality.v1' || k === 'galetide.duel.motion.v1' || k === 'galetide.duel.shake.v1'), JSON.stringify(raceAudio));
    check('MN2 quick roundtrip: menu quality=low/reduced-motion=true read by racing view; seeded shake=50 untouched/not exposed', raceAudio.tier === 'low' && raceAudio.reducedMotion === true && raceAudio.quality === 'low' && raceAudio.motion === '1' && raceAudio.shake === '50' && raceAudio.hasShakeField === false && raceAudio.rem.length === 0 && raceAudio.set.every((k) => k === 'galetide.quick.showRegion.v1'), JSON.stringify({ tier: raceAudio.tier, reduced: raceAudio.reducedMotion, quality: raceAudio.quality, motion: raceAudio.motion, shake: raceAudio.shake, hasShakeField: raceAudio.hasShakeField, keys: raceAudio.duelKeys, set: raceAudio.set, rem: raceAudio.rem }));
    await host.cdp.eval(`localStorage.setItem('galetide.duel.sound.v1', '70'); localStorage.setItem('galetide.duel.mute.v1', '0'); window.__lsSet.length = 0; window.dispatchEvent(new StorageEvent('storage', { key: 'galetide.duel.sound.v1' })); window.dispatchEvent(new StorageEvent('storage', { key: 'galetide.duel.mute.v1' }));`);
    await waitFor(host.cdp, `(() => { const s = window.__quickDebug.snapshot(); return Math.abs(s.audioVolume - 0.7) < 1e-6 && s.audioMuted === false; })()`, 2000, 'storage sound/mute update applied live');
    const liveAudio = await host.cdp.eval<{ volume: number; muted: boolean; set: string[]; rem: string[] }>(`(() => { const s = window.__quickDebug.snapshot(); return { volume: s.audioVolume, muted: s.audioMuted, set: window.__lsSet || [], rem: window.__lsRemove || [] }; })()`);
    check('audio prefs: storage event applies solo sound/mute change live without app writes', Math.abs(liveAudio.volume - 0.7) < 1e-6 && liveAudio.muted === false && liveAudio.set.length === 0 && liveAudio.rem.length === 0, JSON.stringify(liveAudio));

    // MN2 quick storage-fail: Storage getItem/setItem/removeItem throw; preflight/gesture still work in memory.
    const storageFailInit = `(() => {
      window.__storageWriteAttempts = [];
      const fail = () => { throw new Error('storage blocked'); };
      try {
        Storage.prototype.getItem = fail;
        Storage.prototype.removeItem = fail;
        Storage.prototype.setItem = function(k) { window.__storageWriteAttempts.push(String(k)); throw new Error('storage blocked'); };
      } catch {}
    })()`;
    const sf = await startChrome('quick-storage-fail', join(tmp, 'chrome-storage-fail'), 1280, 720, false, [], storageFailInit);
    const storageFailChrome = sf.chrome;
    opens.push(sf.cdp);
    try {
      await sf.cdp.send('Page.navigate', { url: `${downStaticOrigin}/quick?debug=1` });
      await waitFor(sf.cdp, `document.getElementById('qmPreflight') && !document.getElementById('qmPreflight').hidden`, 15000, 'mn2 storage-fail preflight');
      await waitFor(sf.cdp, `document.getElementById('qmRelayStatus').textContent === 'Relay ready' && !document.getElementById('qmFind').disabled`, 12000, 'mn2 storage-fail relay ready');
      const sfPre = await sf.cdp.eval<{ volume: number; muted: boolean; audio: string; audioCtxCount: number; phase: string; bootHidden: boolean; set: string[]; rem: string[]; attempts: string[] }>(`(() => { const s = window.__quickDebug.snapshot(); return { volume: s.audioVolume, muted: s.audioMuted, audio: s.audio, audioCtxCount: window.__audioCtxCount, phase: s.phase, bootHidden: document.getElementById('bootError').hidden, set: window.__lsSet || [], rem: window.__lsRemove || [], attempts: window.__storageWriteAttempts || [] }; })()`);
      check('MN2 quick storage-fail: preflight renders defaults, no boot error, no writes', sfPre.phase === 'preflight' && sfPre.bootHidden === true && Math.abs(sfPre.volume - 0.55) < 1e-6 && sfPre.muted === false && sfPre.audio === 'idle' && sfPre.audioCtxCount === 0 && sfPre.set.length === 0 && sfPre.rem.length === 0 && sfPre.attempts.length === 0, JSON.stringify(sfPre));
      await sf.cdp.eval(`document.getElementById('qmRegionToggle').click()`);
      await waitFor(sf.cdp, `document.getElementById('qmRegionToggle').textContent === 'SHOW MY REGION ON SCREEN' && document.getElementById('qmRegionToggle').getAttribute('aria-pressed') === 'false'`, 3000, 'mn2 storage-fail region toggle');
      const sfToggle = await sf.cdp.eval<{ text: string; pressed: string; attempts: string[]; preflightHidden: boolean }>(`(() => ({ text: document.getElementById('qmRegionToggle').textContent, pressed: document.getElementById('qmRegionToggle').getAttribute('aria-pressed'), attempts: window.__storageWriteAttempts || [], preflightHidden: document.getElementById('qmPreflight').hidden }))()`);
      check('MN2 quick storage-fail: region toggle updates in memory despite failed write', sfToggle.text === 'SHOW MY REGION ON SCREEN' && sfToggle.pressed === 'false' && !sfToggle.preflightHidden && sfToggle.attempts.length === 1 && sfToggle.attempts[0] === 'galetide.quick.showRegion.v1', JSON.stringify(sfToggle));
      await sf.cdp.eval(`document.getElementById('qmFind').click()`);
      await waitFor(sf.cdp, `window.__audioCtxCount >= 1 && !document.getElementById('qmQueue').hidden`, 8000, 'mn2 storage-fail find gesture');
      const sfGesture = await sf.cdp.eval<{ audio: string; audioCtxCount: number; queueHidden: boolean; set: string[]; rem: string[]; attempts: string[] }>(`(() => { const s = window.__quickDebug.snapshot(); return { audio: s.audio, audioCtxCount: window.__audioCtxCount, queueHidden: document.getElementById('qmQueue').hidden, set: window.__lsSet || [], rem: window.__lsRemove || [], attempts: window.__storageWriteAttempts || [] }; })()`);
      check('MN2 quick storage-fail: FIND gesture starts one AudioContext, queues, no duel writes/removes', sfGesture.audio !== 'idle' && sfGesture.audioCtxCount === 1 && sfGesture.queueHidden === false && sfGesture.rem.length === 0 && sfGesture.set.length === 0 && sfGesture.attempts.length === 1 && sfGesture.attempts[0] === 'galetide.quick.showRegion.v1', JSON.stringify(sfGesture));
    } finally {
      await killChild(storageFailChrome);
    }

    // Free the long-running audio match browsers before Q1 fallback lanes.
    await host.cdp.send('Page.navigate', { url: 'about:blank' });
    await guest.cdp.send('Page.navigate', { url: 'about:blank' });

    // Q1 fallback lanes: invalid region codes (XX/T1) + atlas load failure, no crash/console error.
    mockMode = 'on';
    mockGeoCountry = 'XX';
    mockPeerHost = 'XX';
    mockPeerGuest = 'XX';
    {
      const f1 = await startChrome('q1-fallback-host', join(tmp, 'chrome-q1-fallback-host'), 1280, 720, false);
      const f2 = await startChrome('q1-fallback-guest', join(tmp, 'chrome-q1-fallback-guest'), 1280, 720, false);
      const f1Chrome = f1.chrome;
      const f2Chrome = f2.chrome;
      opens.push(f1.cdp, f2.cdp);
      try {
        await f1.cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
        await f2.cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
        await f1.cdp.send('Page.navigate', { url: `${downStaticOrigin}/quick?debug=1` });
        await f2.cdp.send('Page.navigate', { url: `${downStaticOrigin}/quick?debug=1` });
        for (const cdp of [f1.cdp, f2.cdp]) {
          await waitFor(cdp, `document.getElementById('qmPreflight') && !document.getElementById('qmPreflight').hidden`, 15000, 'Q1 fallback preflight');
          await waitFor(cdp, `document.getElementById('qmRelayStatus').textContent === 'Relay ready' && !document.getElementById('qmFind').disabled`, 12000, 'Q1 fallback relay ready');
        }
        lobbyMockWs.length = 0;
        await f1.cdp.eval(`document.getElementById('qmFind').click()`);
        await f2.cdp.eval(`document.getElementById('qmFind').click()`);
        for (const cdp of [f1.cdp, f2.cdp]) {
          await waitFor(cdp, `(${racingExpr}) && window.__quickDebug.snapshot().phase === 'racing'`, 15000, 'Q1 fallback racing');
          await waitFor(cdp, `(() => { const s = window.__quickDebug.snapshot(); const p = document.getElementById('qmRivalPill'); const f = document.getElementById('qmRivalPillFlag'); return !!s.identity && s.identity.pillVisible === true && !p.hidden && !f.hidden && s.identity.ownCallsign.length > 0; })()`, 6000, 'Q1 fallback pill');
        }
        const fbHost = await f1.cdp.eval<Q1Identity>(`window.__quickDebug.snapshot().identity`);
        const fbGuest = await f2.cdp.eval<Q1Identity>(`window.__quickDebug.snapshot().identity`);
        check('Q1 fallback XX: invalid regions → null flags, Unknown region copy, neutral pill flag, callsigns agree',
          fbHost.ownRegion === 'XX' && fbHost.rivalRegion === 'XX' && fbHost.ownFlag === null && fbHost.rivalFlag === null &&
          fbGuest.ownRegion === 'XX' && fbGuest.rivalRegion === 'XX' && fbGuest.ownFlag === null && fbGuest.rivalFlag === null &&
          fbHost.pillVisible === true && fbHost.pillText.includes(fbHost.rivalCallsign) && fbHost.pillText.includes('Unknown region') &&
          fbHost.ownCallsign === fbGuest.rivalCallsign && fbHost.rivalCallsign === fbGuest.ownCallsign && fbHost.ownCallsign !== fbHost.rivalCallsign,
          JSON.stringify({ fbHost, fbGuest }));
        const fbPill = await f1.cdp.eval<{ hidden: boolean; flagHidden: boolean; painted: number; text: string }>(`(() => {
          const p = document.getElementById('qmRivalPill'); const f = document.getElementById('qmRivalPillFlag'); const ctx = f.getContext('2d');
          let painted = 0; if (ctx) { const d = ctx.getImageData(0, 0, f.width, f.height).data; for (let i = 3; i < d.length; i += 4) if (d[i] > 0) painted++; }
          return { hidden: p.hidden, flagHidden: f.hidden, painted, text: p.textContent };
        })()`);
        check('Q1 fallback XX: pill visible with neutral fallback cell painted', fbPill.hidden === false && fbPill.flagHidden === false && fbPill.painted > 20 && fbPill.text.includes(fbHost.rivalCallsign), JSON.stringify(fbPill));
      } finally {
        await killChild(f1Chrome);
        await killChild(f2Chrome);
      }
    }
    mockGeoCountry = 'VN';
    mockPeerHost = 'US';
    mockPeerGuest = 'VN';
    const atlasFailInit = `(() => { const orig = window.fetch.bind(window); window.fetch = (input, init) => { const url = typeof input === 'string' ? input : (input && input.url) || ''; if (url.includes('/flags/atlas.json')) return Promise.resolve(new Response('not found', { status: 404, headers: { 'content-type': 'text/plain' } })); return orig(input, init); }; })()`;
    {
      const a1 = await startChrome('q1-atlasfail-host', join(tmp, 'chrome-q1-atlasfail-host'), 1280, 720, false, [], atlasFailInit);
      const a2 = await startChrome('q1-atlasfail-guest', join(tmp, 'chrome-q1-atlasfail-guest'), 1280, 720, false, [], atlasFailInit);
      const a1Chrome = a1.chrome;
      const a2Chrome = a2.chrome;
      opens.push(a1.cdp, a2.cdp);
      try {
        await a1.cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
        await a2.cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
        await a1.cdp.send('Page.navigate', { url: `${downStaticOrigin}/quick?debug=1` });
        await a2.cdp.send('Page.navigate', { url: `${downStaticOrigin}/quick?debug=1` });
        for (const cdp of [a1.cdp, a2.cdp]) {
          await waitFor(cdp, `document.getElementById('qmPreflight') && !document.getElementById('qmPreflight').hidden`, 15000, 'Q1 atlas-fail preflight');
          await waitFor(cdp, `document.getElementById('qmRelayStatus').textContent === 'Relay ready' && !document.getElementById('qmFind').disabled`, 12000, 'Q1 atlas-fail relay ready');
        }
        lobbyMockWs.length = 0;
        await a1.cdp.eval(`document.getElementById('qmFind').click()`);
        await a2.cdp.eval(`document.getElementById('qmFind').click()`);
        for (const cdp of [a1.cdp, a2.cdp]) {
          await waitFor(cdp, `(${racingExpr}) && window.__quickDebug.snapshot().phase === 'racing'`, 15000, 'Q1 atlas-fail racing');
          await waitFor(cdp, `(() => { const s = window.__quickDebug.snapshot(); const p = document.getElementById('qmRivalPill'); return !!s.identity && s.identity.pillVisible === true && !p.hidden && s.identity.ownCallsign.length > 0 && document.getElementById('qmRivalPillFlag').hidden === true; })()`, 6000, 'Q1 atlas-fail pill');
        }
        const afId = await a1.cdp.eval<Q1Identity>(`window.__quickDebug.snapshot().identity`);
        const afUi = await a1.cdp.eval<{ pillHidden: boolean; flagHidden: boolean; bootHidden: boolean; phase: string }>(`(() => ({ pillHidden: document.getElementById('qmRivalPill').hidden, flagHidden: document.getElementById('qmRivalPillFlag').hidden, bootHidden: document.getElementById('bootError').hidden, phase: window.__quickDebug.snapshot().phase }))()`);
        check('Q1 atlas failure: pill still shows callsign/region, flag hidden, no boot error/crash', afUi.phase === 'racing' && afUi.pillHidden === false && afUi.flagHidden === true && afUi.bootHidden === true && afId.pillVisible === true && afId.pillText.includes(afId.rivalCallsign) && afId.pillText.includes('approx.') && afId.ownCallsign !== afId.rivalCallsign, JSON.stringify({ afId, afUi }));
      } finally {
        await killChild(a1Chrome);
        await killChild(a2Chrome);
      }
    }

    // 10. No-WebGL2 boot fallback redirects to /mobile?reason=webgl2.
    const fb = await startChrome('fallback', join(tmp, 'chrome-fallback'), 1280, 720, false, ['--disable-3d-apis', '--disable-webgl', '--disable-webgl2']);
    fallbackChrome = fb.chrome;
    opens.push(fb.cdp);
    await fb.cdp.send('Page.navigate', { url: `${staticOrigin}/quick` });
    await waitFor(fb.cdp, `location.pathname === '/mobile' && location.search.includes('reason=webgl2')`, 12000, 'webgl fallback to /mobile');
    const fbUrl = await fb.cdp.eval<string>(`location.pathname + location.search`);
    const fbRetry = await fb.cdp.eval<string>(`new URLSearchParams(location.search).get('retry') || ''`);
    check('fallback: no WebGL2 redirects to /mobile?reason=webgl2&retry=/quick', fbUrl === '/mobile?reason=webgl2&retry=%2Fquick' && fbRetry === '/quick', fbUrl);

    // 11 (Q3): Main Menu live stats panel — render, refresh, hidden-tab stop, request whitelist, limit, fallback.
    mockStatsMode = 'ok';
    mockStats = { ...defaultMockStats };
    await setViewport(host.cdp, 1280, 720, false, 'menu stats viewport');
    await host.cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: "window.__menuIntervals = []; (function(){ const si = window.setInterval.bind(window); window.setInterval = (fn, ms, ...a) => { if (ms === 30000) window.__menuIntervals.push(fn); return si(fn, ms, ...a); }; })();",
    });
    const menuStatsReqBefore = mockStatsRequests;
    const menuNetBefore = netResponses.length;
    await host.cdp.send('Page.navigate', { url: `${downStaticOrigin}/` });
    await waitFor(host.cdp, `document.readyState === 'complete' && document.getElementById('menu-stats') && !document.getElementById('menu-stats').hidden && document.getElementById('menu-stats-remaining').textContent === '63 / 100 1v1 plays left today'`, 15000, 'menu stats render');
    const menuStatsUi = await host.cdp.eval<{ remaining: string; matches: string; active: string; waiting: string; fastest: string; fastestHidden: boolean; footnote: string; title: string; sw: number; cw: number }>(`(() => {
      const q = (id) => document.getElementById(id);
      return {
        remaining: q('menu-stats-remaining').textContent,
        matches: q('menu-stats-matches').textContent,
        active: q('menu-stats-active').textContent,
        waiting: q('menu-stats-waiting').textContent,
        fastest: q('menu-stats-fastest').textContent,
        fastestHidden: q('menu-stats-fastest').hidden,
        footnote: q('menu-stats').querySelector('.menu-stats-note').textContent,
        title: q('menu-stats-title').textContent,
        sw: document.documentElement.scrollWidth,
        cw: document.documentElement.clientWidth,
      };
    })()`);
    check('menu stats: Today on the water renders all anonymous fields + footnote', menuStatsUi.title === 'Today on the water' && menuStatsUi.remaining === '63 / 100 1v1 plays left today' && menuStatsUi.matches === '37 duels today' && menuStatsUi.active === '4 sailing now' && menuStatsUi.waiting === '1 waiting to match' && menuStatsUi.fastest === 'Fastest 1v1 win today: 14.23s' && menuStatsUi.fastestHidden === false && menuStatsUi.footnote === 'Resets 00:00 UTC · anonymous totals' && menuStatsUi.sw <= menuStatsUi.cw + 1, JSON.stringify(menuStatsUi));
    const menuNet = netResponses.slice(menuNetBefore);
    check('menu stats: exactly one GET /api/stats to Worker on load', mockStatsRequests - menuStatsReqBefore === 1 && menuNet.filter((r) => r.url === `http://127.0.0.1:${mockDownPort}/api/stats` && r.status === 200).length === 1, JSON.stringify({ reqs: mockStatsRequests - menuStatsReqBefore, menuNet }));
    mockStats = { ...defaultMockStats, matchesToday: 38, remainingToday: 62 };
    const refreshReqBefore = mockStatsRequests;
    await host.cdp.eval(`(() => { const f = (window.__menuIntervals || [])[window.__menuIntervals.length - 1]; if (f) f(); })()`);
    await waitFor(host.cdp, `document.getElementById('menu-stats-remaining').textContent === '62 / 100 1v1 plays left today' && document.getElementById('menu-stats-matches').textContent === '38 duels today'`, 8000, 'menu stats refresh');
    check('menu stats: 30s refresh callback refreshes visible panel', mockStatsRequests - refreshReqBefore === 1, JSON.stringify({ reqs: mockStatsRequests - refreshReqBefore }));
    await host.cdp.eval(`(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); const f = (window.__menuIntervals || [])[window.__menuIntervals.length - 1]; if (f) f(); })()`);
    await sleep(500);
    const hiddenReqs = mockStatsRequests - refreshReqBefore;
    await host.cdp.eval(`delete document.visibilityState`);
    check('menu stats: refresh skips while tab hidden', hiddenReqs === 1, JSON.stringify({ hiddenReqs }));
    mockStats = { ...defaultMockStats };
    check('menu stats: no quick/duel/three/flag assets requested by menu', menuNet.every((r) => r.url.startsWith(downStaticOrigin) || r.url === `http://127.0.0.1:${mockDownPort}/api/stats`) && menuNet.every((r) => !/quickMain|duelMain|\/quick\b|\/flags\//.test(r.url)), JSON.stringify(menuNet.map((r) => r.url)));
    for (const [vw, vh] of [[1280, 720], [844, 390], [568, 320], [390, 844]] as const) {
      await setViewport(host.cdp, vw, vh, false, `menu stats layout ${vw}x${vh}`);
      const lay = await host.cdp.eval<{ sw: number; cw: number; vw: number; vh: number; left: number; right: number; bottom: number; moreTop: number; footerTop: number; items: number }>(`(() => {
        const s = document.getElementById('menu-stats').getBoundingClientRect();
        const more = document.getElementById('menu-more').getBoundingClientRect();
        const footer = document.querySelector('.menu-footer').getBoundingClientRect();
        const items = ['menu-stats-remaining','menu-stats-matches','menu-stats-active','menu-stats-waiting','menu-stats-fastest'].filter((id) => { const r = document.getElementById(id).getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.right <= window.innerWidth + 1; }).length;
        return { sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, vw: window.innerWidth, vh: window.innerHeight, left: s.left, right: s.right, bottom: s.bottom, moreTop: more.top, footerTop: footer.top, items };
      })()`);
      check(`menu stats layout ${vw}x${vh}: no horizontal overflow, card/footer not overlapped, all lines visible`, lay.sw <= lay.cw + 1 && lay.vw === vw && lay.vh === vh && lay.left >= -1 && lay.right <= vw + 1 && lay.moreTop >= lay.bottom - 1 && lay.footerTop >= lay.moreTop && lay.items === 5, JSON.stringify(lay));
    }
    await setViewport(host.cdp, 1280, 720, false, 'menu stats restore');
    mockStats = { ...defaultMockStats, matchesToday: 100, remainingToday: 0, fastestWinMs: null };
    const limitReqBefore = mockStatsRequests;
    await host.cdp.send('Page.navigate', { url: `${downStaticOrigin}/` });
    await waitFor(host.cdp, `document.readyState === 'complete' && document.getElementById('menu-stats') && !document.getElementById('menu-stats').hidden && document.getElementById('menu-stats-remaining').textContent === 'Daily 1v1 limit reached · resets 00:00 UTC'`, 15000, 'menu stats limit');
    const menuLimit = await host.cdp.eval<{ remaining: string; fastestHidden: boolean; limitClass: boolean }>(`(() => ({ remaining: document.getElementById('menu-stats-remaining').textContent, fastestHidden: document.getElementById('menu-stats-fastest').hidden, limitClass: document.getElementById('menu-stats-remaining').classList.contains('menu-stats-limit') }))()`);
    check('menu stats: limit reached copy + hides fastest when null', menuLimit.remaining === 'Daily 1v1 limit reached · resets 00:00 UTC' && menuLimit.fastestHidden === true && menuLimit.limitClass === true && mockStatsRequests - limitReqBefore === 1, JSON.stringify(menuLimit));
    const errorLaneStart = browserErrors.length;
    mockStatsMode = 'error';
    const errorReqBefore = mockStatsRequests;
    await host.cdp.send('Page.navigate', { url: `${downStaticOrigin}/` });
    for (let i = 0; i < 60 && mockStatsRequests === errorReqBefore; i++) await sleep(100);
    await waitFor(host.cdp, `document.readyState === 'complete' && !!document.getElementById('menu-settings-btn')`, 10000, 'menu error ready');
    await sleep(500);
    const errorState = await host.cdp.eval<{ hidden: boolean; slotHidden: boolean; slotH: number }>(`(() => { const s = document.getElementById('menu-stats-slot'); const r = s.getBoundingClientRect(); return { hidden: document.getElementById('menu-stats').hidden === true, slotHidden: s.hidden, slotH: r.height }; })()`);
    check('menu stats: HTTP 503 hides panel, reserves slot height, no crash', errorState.hidden === true && errorState.slotHidden === false && errorState.slotH >= 150 && mockStatsRequests - errorReqBefore === 1, JSON.stringify({ errorState, reqs: mockStatsRequests - errorReqBefore }));
    mockStatsMode = 'invalid';
    const invalidReqBefore = mockStatsRequests;
    await host.cdp.send('Page.navigate', { url: `${downStaticOrigin}/` });
    for (let i = 0; i < 60 && mockStatsRequests === invalidReqBefore; i++) await sleep(100);
    await waitFor(host.cdp, `document.readyState === 'complete' && !!document.getElementById('menu-settings-btn')`, 10000, 'menu invalid ready');
    await sleep(500);
    const invalidHidden = await host.cdp.eval<boolean>(`document.getElementById('menu-stats').hidden === true`);
    check('menu stats: invalid JSON shape hides panel, no crash', invalidHidden === true && mockStatsRequests - invalidReqBefore === 1, JSON.stringify({ hidden: invalidHidden, reqs: mockStatsRequests - invalidReqBefore }));
    mockStatsMode = 'timeout';
    const timeoutReqBefore = mockStatsRequests;
    await host.cdp.send('Page.navigate', { url: `${downStaticOrigin}/` });
    for (let i = 0; i < 60 && mockStatsRequests === timeoutReqBefore; i++) await sleep(100);
    await waitFor(host.cdp, `document.readyState === 'complete' && !!document.getElementById('menu-settings-btn')`, 10000, 'menu timeout ready');
    await sleep(5500);
    const timeoutHidden = await host.cdp.eval<boolean>(`document.getElementById('menu-stats').hidden === true`);
    check('menu stats: 5s timeout hides panel, no crash', timeoutHidden === true && mockStatsRequests - timeoutReqBefore === 1, JSON.stringify({ hidden: timeoutHidden, reqs: mockStatsRequests - timeoutReqBefore }));
    mockStatsMode = 'ok';
    mockStats = { ...defaultMockStats };

    await sleep(200);
    const preLaneErrors = browserErrors.slice(0, errorLaneStart);
    const laneErrors = browserErrors.slice(errorLaneStart);
    const nonStatsLaneErrors = laneErrors.filter((e) => !(e.msg.startsWith('log:') && e.msg.includes('/api/stats')));
    check('console: no uncaught exceptions or console errors outside expected stats fallback log', preLaneErrors.length === 0 && nonStatsLaneErrors.length === 0, [...preLaneErrors, ...nonStatsLaneErrors].slice(0, 3).map((e) => `${e.tab}:${e.msg}`).join(' | '));

    results.status = 'pass';
  } catch (err) {
    results.status = 'fail';
    results.error = err instanceof Error ? err.message : String(err);
  } finally {
    for (const c of opens) c.close();
    await Promise.all([
      killChild(hostChrome),
      killChild(guestChrome),
      killChild(fallbackChrome),
      killChild(wrangler),
    ]);
    try {
      for (const srv of [server, downServer, mockServer] as ({ closeAllConnections?: () => void; close: () => void } | null)[]) {
        srv?.closeAllConnections?.();
        srv?.close();
      }
    } catch {
      // ignore
    }
    await sleep(100);
    try {
      rmSync(tmp, { recursive: true, force: true });
    } catch {
      // ignore
    }
    mkdirSync(OUT_DIR, { recursive: true });
    results.children = childExits;
    writeFileSync(join(OUT_DIR, 'quick-smoke.json'), JSON.stringify({ ...results, checks_run: checks, date: new Date().toISOString() }, null, 2) + '\n');
  }
  if (results.status === 'pass') {
    console.log(`quickbrowsersmoke: ${checks} checks passed`);
  } else {
    console.error(`quickbrowsersmoke: FAILED (${checks} checks) — ${results.error}`);
    process.exitCode = 1;
  }
}

void main();
