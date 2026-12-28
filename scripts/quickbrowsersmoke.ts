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
const results: { status: string; checks: { name: string; ok: boolean; detail?: string }[]; error?: string; children?: unknown[] } = {
  status: 'running',
  checks: [],
};
let checks = 0;
const debugCdps: Cdp[] = [];
const browserErrors: { tab: string; msg: string }[] = [];
const childExits: { name: string; code: number | null; signal: string | null }[] = [];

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

async function startChrome(label: string, userDir: string, width: number, height: number, mobile: boolean, extraArgs: string[] = []): Promise<{ chrome: ChildProcess; cdp: Cdp }> {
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
  cdp.send('Log.enable').catch(() => {});
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: "window.__cspViolations = []; window.addEventListener('securitypolicyviolation', (e) => { window.__cspViolations.push(e.effectiveDirective || e.violatedDirective || 'unknown'); });",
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
    } else if (method === 'Log.entryAdded') {
      const e = params.entry as { level?: string; text?: string; url?: string } | undefined;
      if (e?.level === 'error') {
        browserErrors.push({ tab: label, msg: 'log: ' + (e.text || '') + ' @ ' + (e.url || '') });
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
    const mime: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };
    const headersTemplate = readFileSync(join(ROOT, 'public/_headers'), 'utf8');
    const testHeaders = parseHeadersFile(buildHeadersText(headersTemplate, `http://127.0.0.1:${workerPort}`));
    const downTestHeaders = parseHeadersFile(buildHeadersText(headersTemplate, `http://127.0.0.1:${mockDownPort}`));
    const makeHandler = (dir: string, origin: string, headersMap: Map<string, Record<string, string>>) => (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse): void => {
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
        const p = url.pathname === '/quick' ? 'quick.html' : url.pathname.replace(/^\/+/, '');
        const file = join(dir, p);
        if (!file.startsWith(dir) || !existsSync(file) || !statSync(file).isFile()) {
          res.writeHead(404, { 'content-type': 'text/plain', ...ruleHeaders });
          res.end('not found');
          return;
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
    wireStatic(downServer!, makeHandler(outDirDown, downStaticOrigin, downTestHeaders));

    // Controllable mock relay: HTTP geo + minimal Node WebSocket handshake/frame relay for kill lanes.
    let mockMode = 'stop' as 'stop' | 'on';
    let killBehavior = 'drain-race' as 'stop-queue' | 'drain-queue' | 'stop-race' | 'drain-race';
    const lobbyMockWs: MockWs[] = [];
    const mockRooms: Map<string, { sockets: MockWs[]; peers: Map<MockWs, MockWs> }> = new Map();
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
            ws.sendText(JSON.stringify({ v: 1, t: 'queued', region: 'VN', relaxAfterMs: 15000, maxWaitMs: 45000 }));
            if (killBehavior === 'stop-queue' || killBehavior === 'drain-queue') {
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
                a.sendText(JSON.stringify({ v: 1, t: 'matched', roomId, role: 'host', token, relayPath: '/ws/room', peerRegion: 'US', seed: 12345, rulesetHash: 'quick-v1' }));
                b.sendText(JSON.stringify({ v: 1, t: 'matched', roomId, role: 'guest', token, relayPath: '/ws/room', peerRegion: 'VN', seed: 12345, rulesetHash: 'quick-v1' }));
              }, 600);
            }
          }
        } else if (url.pathname === '/ws/room') {
          const roomId = url.searchParams.get('room') ?? '';
          const room = mockRooms.get(roomId);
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
        const room = mockRooms.get(roomId) ?? { sockets: [] as MockWs[], peers: new Map<MockWs, MockWs>() };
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
      if ((req.url || '').startsWith('/api/geo')) {
        res.writeHead(200, { ...headers, 'content-type': 'application/json' });
        res.end(JSON.stringify({ v: 1, country: 'VN', mode: mockMode === 'on' ? 'on' : 'stop', quick: mockMode === 'on' }));
        return;
      }
      res.writeHead(503, { ...headers, 'content-type': 'text/plain' });
      res.end('quick_unavailable');
    });

    // 3b. Strict CSP header present on /quick and /quick.html with build-time Worker origins.
    const quickRes = await fetch(`${staticOrigin}/quick`);
    const cspHeader = quickRes.headers.get('content-security-policy') ?? '';
    check('csp: /quick header present + strict + worker origins', quickRes.ok && cspHeader.includes("script-src 'self'") && cspHeader.includes("style-src 'self'") && cspHeader.includes("object-src 'none'") && cspHeader.includes("frame-ancestors 'none'") && cspHeader.includes(`http://127.0.0.1:${workerPort}`) && cspHeader.includes(`ws://127.0.0.1:${workerPort}`) && !cspHeader.includes('unsafe-inline'), cspHeader);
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

    // preflight both
    for (const cdp of [host.cdp, guest.cdp]) {
      await waitFor(cdp, `document.getElementById('qmPreflight') && !document.getElementById('qmPreflight').hidden`, 15000, 'preflight panel');
      await waitFor(cdp, `document.getElementById('qmRelayStatus').textContent === 'Relay ready' && !document.getElementById('qmFind').disabled`, 12000, 'relay ready');
    }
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
    check('preflight: help & controls details present', hostPre.help.includes('Help & controls') && hostPre.help.includes('W/S or Up/Down throttle') && hostPre.help.includes('No pause online'), hostPre.help.slice(0, 120));
    check('a11y: region toggle fixed accessible name + pressed state', hostPre.toggleLabel === 'Show my region on screen / hide my region on screen' && hostPre.pressed === 'true', JSON.stringify({ label: hostPre.toggleLabel, pressed: hostPre.pressed }));
    check('a11y: preflight focuses dialog heading', hostPre.active === 'qmPreflightTitle', String(hostPre.active));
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
    await guest.cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await waitFor(guest.cdp, `window.innerWidth === 390`, 4000, 'viewport restored 390');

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
    await waitFor(host.cdp, `!document.getElementById('qmCountdown').hidden || (${racingExpr})`, 30000, 'host countdown or racing');
    const countdownInert = await host.cdp.eval<{ count: boolean; inert: boolean; canvasInert: boolean; active: string | null }>(`(() => ({
      count: !document.getElementById('qmCountdown').hidden,
      inert: document.getElementById('quickHud').inert === true,
      canvasInert: document.getElementById('quickCanvas').inert === true,
      active: document.activeElement ? document.activeElement.id : null,
    }))()`);
    if (countdownInert.count) check('a11y: countdown makes HUD/canvas inert + focuses dialog title', countdownInert.inert && countdownInert.canvasInert && countdownInert.active === 'qmCountdownTitle', JSON.stringify(countdownInert));
    await waitFor(host.cdp, racingExpr, 30000, 'host racing');
    await waitFor(guest.cdp, racingExpr, 12000, 'guest racing');
    check('flow: both clients reached racing through local Worker relay', true);

    // Racing debug: audio/quality/reduced-motion wiring visible read-only.
    const raceDebug = await host.cdp.eval<{ audio: string; quality: string | null; reducedMotion: boolean; pill: string; away: boolean; visible: boolean }>(`(() => {
      const s = window.__quickDebug.snapshot();
      return { audio: s.audio, quality: s.quality, reducedMotion: s.reducedMotion, pill: s.pill, away: s.away, visible: s.visible };
    })()`);
    check('audio: GameAudio singleton state exposed in debug', typeof raceDebug.audio === 'string' && raceDebug.audio.length > 0, JSON.stringify(raceDebug));
    check('quality: duel tier chosen from read-only solo pref', raceDebug.quality === 'high' || raceDebug.quality === 'medium' || raceDebug.quality === 'low', String(raceDebug.quality));
    check('lifecycle: racing debug shows visible + not away', raceDebug.visible === true && raceDebug.away === false, JSON.stringify(raceDebug));
    await host.cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await waitFor(host.cdp, `window.__quickDebug.snapshot().reducedMotion === true`, 4000, 'reduced motion applied');
    check('reduced-motion: media query updates QuickView comfort', true);
    await host.cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: '' }] });
    await waitFor(host.cdp, `window.__quickDebug.snapshot().reducedMotion === false`, 4000, 'reduced motion cleared');

    // a11y: Space on the focused Leave button opens the leave dialog (does not fire), Stay restores focus.
    await host.cdp.eval(`document.getElementById('qmLeave').focus()`);
    await host.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32, nativeVirtualKeyCode: 32 });
    await host.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32, nativeVirtualKeyCode: 32 });
    await waitFor(host.cdp, `!document.getElementById('qmLeaveConfirm').hidden`, 3000, 'leave confirm via Space');
    check('a11y: Space activates Leave button instead of firing', true);
    await host.cdp.eval(`document.getElementById('qmStay').click()`);
    await waitFor(host.cdp, `document.getElementById('qmLeaveConfirm').hidden && document.activeElement && document.activeElement.id === 'qmLeave'`, 3000, 'stay returns focus');
    check('a11y: Stay closes confirm and restores focus to Leave', true);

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
    const liveHud = await host.cdp.eval<string>(`document.getElementById('qmPill').textContent`);
    check('racing: host pill Live via relay', liveHud === 'Live via relay', liveHud);

    // fire via keyboard/AT click (detail 0) is queued without throwing
    const fireClicks = await guest.cdp.eval<number>(`(() => { const b = document.querySelector('[data-qc="fire"]'); b.click(); return b.getAttribute('aria-pressed') === null ? 1 : 0; })()`);
    check('input: AT click on fire control accepted', fireClicks === 1, String(fireClicks));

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
    const rv = await host.cdp.eval<string>(`document.getElementById('qmResultRival').textContent`);
    check('result: rival region label', rv.startsWith('Rival · approx. ') || rv.includes('Unknown region'), rv);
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

    // 9b. Kill-switch + lifecycle lanes against the controllable mock relay.
    mockMode = 'on';
    const navFresh = async (cdp: Cdp, label: string): Promise<void> => {
      await cdp.send('Page.navigate', { url: `${downStaticOrigin}/quick?debug=1` });
      await waitFor(cdp, `document.getElementById('qmPreflight') && !document.getElementById('qmPreflight').hidden`, 15000, label + ' preflight');
      await waitFor(cdp, `document.getElementById('qmRelayStatus').textContent === 'Relay ready' && !document.getElementById('qmFind').disabled`, 12000, label + ' relay ready');
    };
    const startPair = async (): Promise<void> => {
      lobbyMockWs.length = 0;
      mockRooms.clear();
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

    // 10. No-WebGL2 boot fallback redirects to /mobile?reason=webgl2.
    const fb = await startChrome('fallback', join(tmp, 'chrome-fallback'), 1280, 720, false, ['--disable-3d-apis', '--disable-webgl', '--disable-webgl2']);
    fallbackChrome = fb.chrome;
    opens.push(fb.cdp);
    await fb.cdp.send('Page.navigate', { url: `${staticOrigin}/quick` });
    await waitFor(fb.cdp, `location.pathname === '/mobile' && location.search.includes('reason=webgl2')`, 12000, 'webgl fallback to /mobile');
    const fbUrl = await fb.cdp.eval<string>(`location.pathname + location.search`);
    const fbRetry = await fb.cdp.eval<string>(`new URLSearchParams(location.search).get('retry') || ''`);
    check('fallback: no WebGL2 redirects to /mobile?reason=webgl2&retry=/quick', fbUrl === '/mobile?reason=webgl2&retry=%2Fquick' && fbRetry === '/quick', fbUrl);

    check('console: no uncaught exceptions or console errors', browserErrors.length === 0, browserErrors.slice(0, 3).map((e) => `${e.tab}:${e.msg}`).join(' | '));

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
