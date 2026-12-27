// O4 loopback browser lane: local Worker (wrangler dev --local) + two headless Chrome clients.
// Standalone (no src/net imports): drives built /quick over CDP.
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { createServer as createNetServer } from 'node:net';

const ROOT = resolve(import.meta.dirname, '..');
const OUT_DIR = join(ROOT, 'docs/captures/online/o4/browser');
const results: { status: string; checks: { name: string; ok: boolean; detail?: string }[]; error?: string } = {
  status: 'running',
  checks: [],
};
let checks = 0;
const debugCdps: Cdp[] = [];
const browserErrors: string[] = [];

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

async function startChrome(port: number, userDir: string, width: number, height: number, mobile: boolean, extraArgs: string[] = []): Promise<{ chrome: ChildProcess; cdp: Cdp }> {
  mkdirSync(userDir, { recursive: true });
  const chrome = spawn(
    'google-chrome',
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      `--remote-debugging-port=${port}`,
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
  );
  for (let i = 0; i < 100; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (res.ok) break;
    } catch {
      // retry
    }
    await sleep(100);
  }
  const target = (await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json()) as { webSocketDebuggerUrl: string };
  const cdp = await Cdp.connect(target.webSocketDebuggerUrl);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  cdp.send('Log.enable').catch(() => {});
  cdp.onEvent((method, params) => {
    if (method === 'Runtime.exceptionThrown') {
      const d = params.exceptionDetails as { text?: string; exception?: { description?: string } } | undefined;
      browserErrors.push('exception: ' + (d?.exception?.description || d?.text || 'unknown'));
    } else if (method === 'Runtime.consoleAPICalled') {
      if (params.type === 'error') {
        const args = (params.args as { value?: unknown; description?: string }[] | undefined) || [];
        browserErrors.push('console.error: ' + args.map((a) => a.value ?? a.description ?? '').join(' '));
      }
    } else if (method === 'Log.entryAdded') {
      const e = params.entry as { level?: string; text?: string; url?: string } | undefined;
      if (e?.level === 'error' && !/favicon/i.test(e.text || '') && !/favicon/i.test(e.url || '')) {
        browserErrors.push('log: ' + (e.text || '') + ' @ ' + (e.url || ''));
      }
    }
  });
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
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

async function main(): Promise<void> {
  mkdirSync(OUT_DIR, { recursive: true });
  const tmp = mkdtempSync(join(tmpdir(), 'galetide-o4-'));
  const workerPort = await freePort();
  const staticPort = await freePort();
  const hostCdpPort = await freePort();
  const guestCdpPort = await freePort();
  const mockDownPort = await freePort();
  const downStaticPort = await freePort();
  const fallbackCdpPort = await freePort();
  const staticOrigin = `http://127.0.0.1:${staticPort}`;
  const downStaticOrigin = `http://127.0.0.1:${downStaticPort}`;
  let wrangler: ChildProcess | null = null;
  let hostChrome: ChildProcess | null = null;
  let guestChrome: ChildProcess | null = null;
  let fallbackChrome: ChildProcess | null = null;
  let server: ReturnType<typeof createServer> | null = null;
  let downServer: ReturnType<typeof createServer> | null = null;
  let mockServer: ReturnType<typeof createServer> | null = null;
  const opens: Cdp[] = [];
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
    // unavailable-lane bundle pointed at a mock relay that reports mode stop
    const outDirDown = join(tmp, 'dist-down');
    const downEnv = { ...process.env, VITE_NET_BASE: `http://127.0.0.1:${mockDownPort}` };
    await new Promise<void>((ok, fail) => {
      const p = spawn('npx', ['--no-install', 'vite', 'build', '--config', 'vite.quick.config.ts', '--outDir', outDirDown], { cwd: ROOT, env: downEnv, stdio: 'ignore' });
      p.on('exit', (code) => (code === 0 ? ok() : fail(new Error('quick down test build failed: ' + code))));
      p.on('error', fail);
    });

    // 2. Local Worker (Durable Objects via Miniflare).
    wrangler = spawn(
      'npx',
      [
        '--no-install',
        'wrangler',
        'dev',
        '--config',
        'workers/net/wrangler.toml',
        '--local',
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
    );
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

    // 3. Static servers for built quick entries + mock unavailable relay (mode stop).
    const mime: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };
    const makeStatic = (dir: string, origin: string): ReturnType<typeof createServer> =>
      createServer((req, res) => {
        try {
          const url = new URL(req.url || '/', origin);
          if (url.pathname === '/mobile') {
            res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
            res.end('<!doctype html><title>mobile fallback</title>');
            return;
          }
          const p = url.pathname === '/quick' ? 'quick.html' : url.pathname.replace(/^\/+/, '');
          const file = join(dir, p);
          if (!file.startsWith(dir) || !existsSync(file) || !statSync(file).isFile()) {
            res.writeHead(404, { 'content-type': 'text/plain' });
            res.end('not found');
            return;
          }
          res.writeHead(200, { 'content-type': mime[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
          res.end(readFileSync(file));
        } catch {
          res.writeHead(500);
          res.end();
        }
      });
    server = makeStatic(outDir, staticOrigin);
    await new Promise<void>((ok) => server!.listen(staticPort, '127.0.0.1', () => ok()));
    downServer = makeStatic(outDirDown, downStaticOrigin);
    await new Promise<void>((ok) => downServer!.listen(downStaticPort, '127.0.0.1', () => ok()));
    mockServer = createServer((req, res) => {
      const headers = { 'access-control-allow-origin': downStaticOrigin, 'cache-control': 'no-store' };
      if ((req.url || '').startsWith('/api/geo')) {
        res.writeHead(200, { ...headers, 'content-type': 'application/json' });
        res.end(JSON.stringify({ v: 1, country: 'VN', mode: 'stop' }));
        return;
      }
      res.writeHead(503, { ...headers, 'content-type': 'text/plain' });
      res.end('quick_unavailable');
    });
    await new Promise<void>((ok) => mockServer!.listen(mockDownPort, '127.0.0.1', () => ok()));

    // 4. Two isolated Chrome processes (host desktop, guest mobile).
    const host = await startChrome(hostCdpPort, join(tmp, 'chrome-host'), 1280, 720, false);
    hostChrome = host.chrome;
    const guest = await startChrome(guestCdpPort, join(tmp, 'chrome-guest'), 390, 844, true);
    guestChrome = guest.chrome;
    opens.push(host.cdp, guest.cdp);
    debugCdps.push(host.cdp, guest.cdp);
    for (const cdp of [host.cdp, guest.cdp]) {
      await cdp.send('Page.navigate', { url: `${staticOrigin}/quick?debug=1` });
    }

    // preflight both
    for (const cdp of [host.cdp, guest.cdp]) {
      await waitFor(cdp, `document.getElementById('qmPreflight') && !document.getElementById('qmPreflight').hidden`, 15000, 'preflight panel');
      await waitFor(cdp, `document.getElementById('qmRelayStatus').textContent === 'Relay ready' && !document.getElementById('qmFind').disabled`, 12000, 'relay ready');
    }
    const hostPre = await host.cdp.eval<{ title: string; summary: string; notice: string; region: string }>(`(() => ({
      title: document.getElementById('qmPreflightTitle').textContent,
      summary: document.querySelector('#qmPreflight p').textContent,
      notice: document.querySelector('#qmPreflight .qm-note').textContent,
      region: document.getElementById('qmRegionLine').textContent,
    }))()`);
    check('preflight: title copy', hostPre.title === 'BROADSIDE QUICK MATCH', hostPre.title);
    check('preflight: notice copy', hostPre.notice.includes('No accounts, chat or match history.'), hostPre.notice);
    check('preflight: region qualifier', /Your region: approx\. .* \(from your connection\)/.test(hostPre.region), hostPre.region);

    // mobile preflight geometry
    const guestGeo = await guest.cdp.eval<{ sw: number; cw: number; findH: number; findW: number }>(`(() => {
      const b = document.getElementById('qmFind').getBoundingClientRect();
      return { sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, findH: b.height, findW: b.width };
    })()`);
    check('mobile: preflight no horizontal overflow (390x844)', guestGeo.sw <= guestGeo.cw, JSON.stringify(guestGeo));
    check('mobile: primary target >= 44px', guestGeo.findH >= 44 && guestGeo.findW >= 44, JSON.stringify(guestGeo));
    for (const [vw, vh] of [[568, 320], [844, 390]] as const) {
      await guest.cdp.send('Emulation.setDeviceMetricsOverride', { width: vw, height: vh, deviceScaleFactor: 1, mobile: true });
      await sleep(250);
      const g = await guest.cdp.eval<{ sw: number; cw: number; findH: number; findW: number }>(`(() => {
        const b = document.getElementById('qmFind').getBoundingClientRect();
        return { sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, findH: b.height, findW: b.width };
      })()`);
      check(`mobile: preflight no overflow + target >= 44 (${vw}x${vh})`, g.sw <= g.cw && g.findH >= 44 && g.findW >= 44, JSON.stringify(g));
    }
    await guest.cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await sleep(250);

    // 5. Both queue. Local Miniflare reports same region -> pairing after 15 s relax poll.
    await host.cdp.eval(`document.getElementById('qmFind').click()`);
    await guest.cdp.eval(`document.getElementById('qmFind').click()`);
    await waitFor(host.cdp, `!document.getElementById('qmQueue').hidden`, 8000, 'host queued');
    await waitFor(guest.cdp, `!document.getElementById('qmQueue').hidden`, 8000, 'guest queued');
    const q0 = await host.cdp.eval<string>(`document.getElementById('qmQueueStatus').textContent`);
    check('queue: initial copy', q0 === 'Looking for a stranger in another region…', q0);
    // Wait for relax + pairing + room + countdown -> racing (hud visible, no overlays).
    const racingExpr = `(() => {
      const ids = ['qmPreflight','qmQueue','qmMatched','qmCountdown','qmResult','qmError','qmLeaveConfirm'];
      return !document.getElementById('quickHud').hidden && ids.every((id) => document.getElementById(id).hidden);
    })()`;
    await waitFor(host.cdp, racingExpr, 30000, 'host racing');
    await waitFor(guest.cdp, racingExpr, 12000, 'guest racing');
    check('flow: both clients reached racing through local Worker relay', true);

    // drive inputs a bit on both pages
    await host.cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', bubbles: true }))`);
    await guest.cdp.eval(`document.querySelector('[data-qc="thr"]').dispatchEvent(new PointerEvent('pointerdown', { pointerId: 11, bubbles: true }))`);
    await sleep(600);
    const hostInputs = await host.cdp.eval<number>(`window.__quickDebug.snapshot().net.inputs`);
    const guestInputs = await guest.cdp.eval<number>(`window.__quickDebug.snapshot().net.inputs`);
    check('input: guest sends touch input', guestInputs > 0, String(guestInputs));
    check('input: guest input accepted by host', hostInputs > 0, String(hostInputs));
    await host.cdp.eval(`window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW', bubbles: true }))`);
    await guest.cdp.eval(`window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 11, bubbles: true }))`);
    const liveHud = await host.cdp.eval<string>(`document.getElementById('qmPill').textContent`);
    check('racing: host pill Live via relay', liveHud === 'Live via relay', liveHud);

    // mobile racing geometry
    const guestRace = await guest.cdp.eval<{ sw: number; cw: number; btn: number; loopback: boolean }>(`(() => {
      const b = document.querySelector('[data-qc="fire"]').getBoundingClientRect();
      const loopback = performance.getEntriesByType('resource').every((e) => {
        try { return new URL(e.name).hostname === '127.0.0.1'; } catch { return false; }
      });
      return { sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, btn: Math.min(b.width, b.height), loopback };
    })()`);
    check('mobile: racing no overflow + touch target >= 44', guestRace.sw <= guestRace.cw && guestRace.btn >= 44, JSON.stringify(guestRace));
    check('mobile: all subresources loopback only', guestRace.loopback === true, JSON.stringify(guestRace));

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
    const leaveCopy = await guest.cdp.eval<string>(`document.getElementById('qmLeaveTitle').textContent + ' ' + document.querySelector('#qmLeaveConfirm p').textContent`);
    check('leave confirm: copy', leaveCopy.includes('LEAVE DUEL?') && leaveCopy.includes('You will concede.'), leaveCopy);
    await guest.cdp.eval(`document.getElementById('qmConcede').click()`);
    await waitFor(host.cdp, `!document.getElementById('qmResult').hidden`, 12000, 'host result');
    await waitFor(guest.cdp, `!document.getElementById('qmResult').hidden`, 12000, 'guest result');
    const hostRes = await host.cdp.eval<string>(`document.getElementById('qmResultTitle').textContent + '|' + document.getElementById('qmResultDetail').textContent`);
    const guestRes = await guest.cdp.eval<string>(`document.getElementById('qmResultTitle').textContent + '|' + document.getElementById('qmResultDetail').textContent`);
    check('result: host authoritative victory', hostRes === 'VICTORY|SURRENDER', hostRes);
    check('result: guest defeat surrender', guestRes === 'DEFEAT|SURRENDER', guestRes);
    const rv = await host.cdp.eval<string>(`document.getElementById('qmResultRival').textContent`);
    check('result: rival region label', rv.startsWith('Rival · approx. ') || rv.includes('Unknown region'), rv);
    const seedTxt = await host.cdp.eval<string>(`document.getElementById('qmResultSeed').textContent`);
    check('result: seed shown', /^Seed \d+$/.test(seedTxt), seedTxt);

    // 7. Requeue cooldown 5 s -> FIND NEW RIVAL enabled -> queue -> CANCEL -> preflight.
    const dis = await host.cdp.eval<boolean>(`document.getElementById('qmNewRival').disabled`);
    check('requeue: cooldown disables FIND NEW RIVAL', dis === true);
    await waitFor(host.cdp, `document.getElementById('qmNewRival').disabled === false`, 8000, 'requeue cooldown');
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
    await sleep(250);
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
    await sleep(300);
    const r2Geo = await guest.cdp.eval<{ sw: number; cw: number; btn: number }>(`(() => {
      const b = document.querySelector('[data-qc="fire"]').getBoundingClientRect();
      return { sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, btn: Math.min(b.width, b.height) };
    })()`);
    check('mobile: racing no overflow + touch target >= 44 (568x320)', r2Geo.sw <= r2Geo.cw && r2Geo.btn >= 44, JSON.stringify(r2Geo));
    await guest.cdp.send('Page.navigate', { url: 'about:blank' });
    await waitFor(host.cdp, `!document.getElementById('qmResult').hidden`, 15000, 'host result disconnect');
    const hostRes2 = await host.cdp.eval<string>(`document.getElementById('qmResultTitle').textContent + '|' + document.getElementById('qmResultDetail').textContent`);
    check('result: host wins when guest closes mid-race', hostRes2 === 'VICTORY|DISCONNECT', hostRes2);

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
    await sleep(1200);
    const errUi = await host.cdp.eval<{ errorShown: boolean; queueHidden: boolean; retry: string; solo: boolean }>(`(() => {
      const solo = Array.from(document.querySelectorAll('#qmError a')).find((a) => a.textContent === 'SAIL SOLO');
      const r = solo ? solo.getBoundingClientRect() : null;
      return {
        errorShown: !document.getElementById('qmError').hidden,
        queueHidden: document.getElementById('qmQueue').hidden,
        retry: document.getElementById('qmErrorRetry').textContent,
        solo: !!solo && solo.getAttribute('href') === '/duel' && !!r && r.width > 0,
      };
    })()`);
    check('unavailable: TRY AGAIN shows retry error panel + solo links', errUi.errorShown && errUi.queueHidden && errUi.retry === 'TRY AGAIN' && errUi.solo === true, JSON.stringify(errUi));

    // 10. No-WebGL2 boot fallback redirects to /mobile?reason=webgl2.
    const fb = await startChrome(fallbackCdpPort, join(tmp, 'chrome-fallback'), 1280, 720, false, ['--disable-3d-apis', '--disable-webgl', '--disable-webgl2']);
    fallbackChrome = fb.chrome;
    opens.push(fb.cdp);
    await fb.cdp.send('Page.navigate', { url: `${staticOrigin}/quick` });
    await waitFor(fb.cdp, `location.pathname === '/mobile' && location.search.includes('reason=webgl2')`, 12000, 'webgl fallback to /mobile');
    const fbUrl = await fb.cdp.eval<string>(`location.pathname + location.search`);
    check('fallback: no WebGL2 redirects to /mobile?reason=webgl2', fbUrl === '/mobile?reason=webgl2', fbUrl);

    check('console: no uncaught exceptions or console errors', browserErrors.length === 0, browserErrors.slice(0, 3).join(' | '));

    results.status = 'pass';
  } catch (err) {
    results.status = 'fail';
    results.error = err instanceof Error ? err.message : String(err);
  } finally {
    for (const c of opens) c.close();
    try {
      hostChrome?.kill('SIGKILL');
      guestChrome?.kill('SIGKILL');
      fallbackChrome?.kill('SIGKILL');
      wrangler?.kill('SIGKILL');
    } catch {
      // ignore
    }
    try {
      server?.close();
      downServer?.close();
      mockServer?.close();
    } catch {
      // ignore
    }
    await sleep(200);
    try {
      rmSync(tmp, { recursive: true, force: true });
    } catch {
      // ignore
    }
    mkdirSync(OUT_DIR, { recursive: true });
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
