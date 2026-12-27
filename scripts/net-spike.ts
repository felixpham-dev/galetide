import { writeFileSync } from 'node:fs';

const ORIGIN = 'https://galetide.pages.dev';
const RULESET = 'o0-spike';

interface Args {
  base: string;
  duration: number;
  idle: number;
  snapHz: number;
  inputHz: number;
  probe: boolean;
  guards: boolean;
  expectMode: string;
  out: string;
}

function parseArgs(argv: string[]): Args {
  const args: Args = {
    base: process.env.GALETIDE_NET_BASE ?? '',
    duration: 70,
    idle: 60,
    snapHz: 15,
    inputHz: 15,
    probe: false,
    guards: false,
    expectMode: 'on',
    out: '',
  };
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    const val = argv[i + 1];
    if (key === '--base' && val) args.base = val;
    else if (key === '--duration' && val) args.duration = Number(val);
    else if (key === '--idle' && val) args.idle = Number(val);
    else if (key === '--snap-hz' && val) args.snapHz = Number(val);
    else if (key === '--input-hz' && val) args.inputHz = Number(val);
    else if (key === '--probe') args.probe = true;
    else if (key === '--guards') args.guards = true;
    else if (key === '--expect-mode' && val) args.expectMode = val;
    else if (key === '--out' && val) args.out = val;
    else if (key?.startsWith('--')) throw new Error(`Unknown flag: ${key}`);
  }
  args.base = args.base.replace(/\/+$/, '');
  if (!args.base) throw new Error('Missing --base or GALETIDE_NET_BASE');
  if (!(args.duration > 0) || !(args.idle >= 0) || !(args.snapHz > 0) || !(args.inputHz > 0)) {
    throw new Error('Invalid duration/idle/hz');
  }
  return args;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function wsBaseOf(base: string): string {
  return base.replace(/^http/, 'ws');
}

type Msg = Record<string, unknown>;

interface CloseInfo {
  code: number;
  reason: string;
  wasClean: boolean;
}

class WsClient {
  private readonly ws: WebSocket;
  readonly msgs: Msg[] = [];
  private waiters: { pred: (m: Msg) => boolean; resolve: (m: Msg) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }[] = [];
  closeInfo: CloseInfo | null = null;
  errorText = '';
  private readonly openPromise: Promise<void>;

  constructor(url: string, origin = ORIGIN) {
    // undici's Node WebSocket accepts WebSocketInit ({ headers }) as the second argument; DOM types don't.
    this.ws = new WebSocket(url, { headers: { Origin: origin } } as unknown as string[]);
    this.openPromise = new Promise((resolve, reject) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout>;
      const settle = (ok: boolean, error?: Error): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (ok) resolve();
        else reject(error ?? new Error('ws open failed'));
      };
      timer = setTimeout(() => settle(false, new Error('ws open timeout')), 8000);
      this.ws.addEventListener('open', () => {
        settle(true);
      });
      this.ws.addEventListener('error', (event) => {
        this.errorText = String((event as { message?: unknown }).message ?? 'ws error');
        settle(false, new Error(this.errorText));
      });
      this.ws.addEventListener('close', (event) => {
        this.closeInfo = { code: event.code, reason: event.reason, wasClean: event.wasClean };
        settle(false, new Error(`ws closed ${event.code} ${event.reason}`));
        for (const w of this.waiters.splice(0)) {
          clearTimeout(w.timer);
          w.reject(new Error(`ws closed ${event.code} ${event.reason}`));
        }
      });
      this.ws.addEventListener('message', (event) => {
        if (typeof event.data !== 'string') return;
        let parsed: unknown;
        try {
          parsed = JSON.parse(event.data);
        } catch {
          return;
        }
        if (!parsed || typeof parsed !== 'object') return;
        const msg = parsed as Msg;
        this.msgs.push(msg);
        for (let i = this.waiters.length - 1; i >= 0; i--) {
          const w = this.waiters[i]!;
          if (w.pred(msg)) {
            clearTimeout(w.timer);
            this.waiters.splice(i, 1);
            w.resolve(msg);
          }
        }
      });
    });
  }

  async open(): Promise<void> {
    await this.openPromise;
  }

  waitFor(pred: (m: Msg) => boolean, timeoutMs = 8000): Promise<Msg> {
    const existing = this.msgs.find(pred);
    if (existing) return Promise.resolve(existing);
    if (this.closeInfo) {
      return Promise.reject(new Error(`ws closed ${this.closeInfo.code} ${this.closeInfo.reason}`));
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w.timer !== timer);
        reject(new Error('waitFor timeout'));
      }, timeoutMs);
      this.waiters.push({ pred, resolve, reject, timer });
    });
  }

  send(obj: Msg): void {
    if (this.ws.readyState !== WebSocket.OPEN) throw new Error('ws not open');
    this.ws.send(JSON.stringify(obj));
  }

  sendString(text: string): void {
    if (this.ws.readyState !== WebSocket.OPEN) throw new Error('ws not open');
    this.ws.send(text);
  }

  async waitClose(timeoutMs = 3000): Promise<CloseInfo | null> {
    const deadline = Date.now() + timeoutMs;
    while (!this.closeInfo && Date.now() < deadline) await sleep(25);
    return this.closeInfo;
  }

  async close(code = 1000, reason = 'done'): Promise<void> {
    if (this.closeInfo) return;
    try {
      this.ws.close(code, reason);
    } catch {
      return;
    }
    await this.waitClose();
  }
}

function byteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

function padTo(prefix: string, suffix: string, minBytes: number): string {
  const base = byteLength(prefix + suffix);
  return prefix + 'x'.repeat(Math.max(0, minBytes - base)) + suffix;
}

interface Ticker {
  stop: () => void;
  sent: () => number;
  bytes: () => number;
  error: () => string;
}

function startTicker(hz: number, makeText: (seq: number) => string, send: (text: string) => void): Ticker {
  const period = 1000 / hz;
  let next = Date.now();
  let seq = 0;
  let totalBytes = 0;
  let stopped = false;
  let sendError = '';
  let timer: ReturnType<typeof setTimeout> | null = null;
  const loop = (): void => {
    if (stopped) return;
    const now = Date.now();
    if (now >= next) {
      const text = makeText(seq++);
      totalBytes += byteLength(text);
      try {
        send(text);
      } catch (error) {
        sendError = error instanceof Error ? error.message : String(error);
        stopped = true;
        return;
      }
      next += period;
      // After a long event-loop stall, skip missed ticks instead of bursting past the relay bucket.
      if (now - next > period) next = now + period;
    }
    timer = setTimeout(loop, Math.max(1, next - Date.now()));
  };
  loop();
  return {
    stop: () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    },
    sent: () => seq,
    bytes: () => totalBytes,
    error: () => sendError,
  };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const wsBase = wsBaseOf(args.base);
  const result: Record<string, unknown> = { ts: new Date().toISOString(), base: args.base, ruleset: RULESET };

  const geoRes = await fetch(`${args.base}/api/geo`, { headers: { Origin: ORIGIN } });
  const geoBody = (await geoRes.json()) as { v?: number; country?: string; mode?: string };
  const geo = {
    status: geoRes.status,
    cacheControl: geoRes.headers.get('cache-control'),
    acao: geoRes.headers.get('access-control-allow-origin'),
    body: geoBody,
  };
  const evilRes = await fetch(`${args.base}/api/geo`, { headers: { Origin: 'https://evil.example' } });
  const evil = { status: evilRes.status, acao: evilRes.headers.get('access-control-allow-origin') };
  result.geo = geo;
  result.geoEvilOrigin = evil;
  if (geoRes.status !== 200 || geo.cacheControl !== 'no-store' || geo.acao !== ORIGIN) {
    throw new Error(`geo check failed: ${JSON.stringify({ geo, evil })}`);
  }
  if (evil.acao !== null) {
    throw new Error(`evil origin reflected ACAO: ${String(evil.acao)}`);
  }
  if (geoBody.mode !== args.expectMode) {
    throw new Error(`unexpected mode ${String(geoBody.mode)} (expected ${args.expectMode})`);
  }

  if (args.probe) {
    const lobby = new WsClient(`${wsBase}/ws/lobby`);
    let opened = false;
    try {
      await lobby.open();
      opened = true;
    } catch {
      opened = false;
    }
    result.probe = { expectMode: args.expectMode, opened, close: lobby.closeInfo, error: lobby.errorText };
    await lobby.close();
    const out = JSON.stringify(result, null, 2);
    if (args.out) writeFileSync(args.out, out + '\n');
    console.log(out);
    if (args.expectMode !== 'on' && opened) throw new Error('WS should not open when mode != on');
    if (args.expectMode === 'on' && !opened) throw new Error('WS did not open in mode on');
    return;
  }

  // Lobby: optional idle wait proves attachment state survives a wake (not a direct hibernation billing proof).
  const lobbyA = new WsClient(`${wsBase}/ws/lobby`);
  await lobbyA.open();
  lobbyA.send({ t: 'hello', v: 1, rulesetHash: RULESET });
  await lobbyA.waitFor((m) => m.t === 'queued');
  let idleWaitMs = 0;
  let idleMsgsDuringWait = 0;
  if (args.idle > 0) {
    const started = Date.now();
    const before = lobbyA.msgs.length;
    await sleep(args.idle * 1000);
    idleWaitMs = Date.now() - started;
    idleMsgsDuringWait = lobbyA.msgs.length - before;
  }
  const lobbyB = new WsClient(`${wsBase}/ws/lobby`);
  await lobbyB.open();
  const msgsBeforeB = lobbyA.msgs.length;
  lobbyB.send({ t: 'hello', v: 1, rulesetHash: RULESET });
  const [matchedA, matchedB] = await Promise.all([
    lobbyA.waitFor((m) => m.t === 'matched', 8000),
    lobbyB.waitFor((m) => m.t === 'matched', 8000),
  ]);
  result.lobby = {
    idleRequestedSec: args.idle,
    idleWaitMs,
    idleMsgsDuringWait,
    matchedArrivedAfterSecondHello: lobbyA.msgs.slice(msgsBeforeB).some((m) => m.t === 'matched'),
    host: { role: matchedA.role, rulesetHash: matchedA.rulesetHash, peerRegion: matchedA.peerRegion },
    guest: { role: matchedB.role, rulesetHash: matchedB.rulesetHash, peerRegion: matchedB.peerRegion },
  };
  const roomId = String(matchedA.roomId ?? '');
  const tokenA = String(matchedA.token ?? '');
  const tokenB = String(matchedB.token ?? '');
  const roleA = String(matchedA.role);
  const roleB = String(matchedB.role);
  if (!roomId || !tokenA || !tokenB || roleA !== 'host' || roleB !== 'guest') {
    throw new Error('matched payload invalid');
  }
  await Promise.all([lobbyA.close(), lobbyB.close()]);

  const roomUrl = (token: string): string =>
    `${wsBase}/ws/room?room=${encodeURIComponent(roomId)}&token=${encodeURIComponent(token)}`;

  if (args.guards) {
    const h = new WsClient(roomUrl(tokenA));
    const g = new WsClient(roomUrl(tokenB));
    await Promise.all([h.open(), g.open()]);
    h.send({ t: 'ctrl', v: 1, c: 'hello' });
    g.send({ t: 'ctrl', v: 1, c: 'hello' });
    await Promise.all([
      h.waitFor((m) => m.t === 'peer' && m.joined === true, 5000),
      g.waitFor((m) => m.t === 'peer' && m.joined === true, 5000),
    ]);
    const third = new WsClient(roomUrl(tokenB));
    let thirdOpened = false;
    try {
      await third.open();
      thirdOpened = true;
    } catch {
      thirdOpened = false;
    }
    await third.close();
    g.send({ t: 'snap', v: 1 });
    const wrongDirectionClose = await g.waitClose(3000);
    h.sendString(padTo('{"t":"snap","v":1,"pad":"', '"}', 9000));
    const oversizeClose = await h.waitClose(3000);
    await h.close();
    result.guards = {
      thirdSocketOpened: thirdOpened,
      thirdSocketError: third.errorText,
      wrongDirectionClose,
      oversizeClose,
    };
    const out = JSON.stringify(result, null, 2);
    if (args.out) writeFileSync(args.out, out + '\n');
    console.log(out);
    if (thirdOpened) throw new Error('third socket should have been rejected');
    if (wrongDirectionClose?.code !== 1008) throw new Error('wrong-direction frame did not close 1008');
    if (oversizeClose?.code !== 1009) throw new Error('oversize frame did not close 1009');
    return;
  }

  const host = new WsClient(roomUrl(tokenA));
  const guest = new WsClient(roomUrl(tokenB));
  await Promise.all([host.open(), guest.open()]);
  host.send({ t: 'ctrl', v: 1, c: 'hello' });
  guest.send({ t: 'ctrl', v: 1, c: 'hello' });
  await Promise.all([
    host.waitFor((m) => m.t === 'peer' && m.joined === true, 5000),
    guest.waitFor((m) => m.t === 'peer' && m.joined === true, 5000),
  ]);

  const snapMinBytes = 600;
  const inputMinBytes = 120;
  let snapSent = 0;
  let inputSent = 0;
  let snapBytes = 0;
  let inputBytes = 0;
  const hostSend = (text: string): void => {
    host.sendString(text);
  };
  const guestSend = (text: string): void => {
    guest.sendString(text);
  };
  const snapTicker = startTicker(
    args.snapHz,
    (seq) => padTo(`{"t":"snap","v":1,"tick":${seq},"pad":"`, '"}', snapMinBytes),
    hostSend,
  );
  const inputTicker = startTicker(
    args.inputHz,
    (seq) => padTo(`{"t":"in","v":1,"seq":${seq},"throttle":0.5,"rudder":0.1,"pad":"`, '"}', inputMinBytes),
    guestSend,
  );
  const matchStart = Date.now();
  await sleep(args.duration * 1000);
  snapTicker.stop();
  inputTicker.stop();
  await sleep(700);
  const matchMs = Date.now() - matchStart;
  snapSent = snapTicker.sent();
  inputSent = inputTicker.sent();
  snapBytes = snapTicker.bytes();
  inputBytes = inputTicker.bytes();
  const snapRecv = guest.msgs.filter((m) => m.t === 'snap').length;
  const inputRecv = host.msgs.filter((m) => m.t === 'in').length;
  const hostCloseBefore = host.closeInfo;
  const guestCloseBefore = guest.closeInfo;
  await Promise.all([host.close(), guest.close()]);

  const connections = 4; // lobby A/B + room host/guest; each WS connection = 1 DO request
  const incomingAppMsgs = 2 + 2 + snapSent + inputSent; // lobby hello x2 + room ctrl hello x2 + relayed frames
  const doReqDerived = connections + Math.ceil(incomingAppMsgs / 20);
  const workerReqDerived = 1 + 4 + 1; // geo + 4 WS upgrades + evil-origin geo
  const activeSec = matchMs / 1000 + 1.5; // room active during match + fixed handshake margin
  const gbsDerived = +(activeSec * 0.125).toFixed(3);
  const gbsWithIdleDerived = +((activeSec + args.idle) * 0.125).toFixed(3);
  const relayResult: Record<string, unknown> = {
    durationSec: args.duration,
    matchMs,
    snapshotHz: args.snapHz,
    inputHz: args.inputHz,
    hostSentSnap: snapSent,
    guestRecvSnap: snapRecv,
    guestSentInput: inputSent,
    hostRecvInput: inputRecv,
    snapshotAvgBytes: snapSent ? Math.round(snapBytes / snapSent) : 0,
    inputAvgBytes: inputSent ? Math.round(inputBytes / inputSent) : 0,
    hostCloseBefore,
    guestCloseBefore,
    closeHost: host.closeInfo,
    closeGuest: guest.closeInfo,
  };
  result.relay = relayResult;
  result.derived = {
    note:
      'Derived from documented billing rules, not dashboard measurement. Assumes one 128 MB DO active for match + fixed 1.5 s handshake margin only; excludes the lobby idle wait assuming hibernation (unproven — see gbsPerMatchIfLobbyActiveDuringIdle).',
    doRequests: doReqDerived,
    workersRequests: workerReqDerived,
    incomingAppMessages: incomingAppMsgs,
    activeSec: +activeSec.toFixed(2),
    gbsPerMatch: gbsDerived,
    gbsPerMatchIfLobbyActiveDuringIdle: gbsWithIdleDerived,
    headroomMatchesPerDayByRequests: Math.floor(100000 / doReqDerived),
    headroomMatchesPerDayByDuration: Math.floor(13000 / gbsDerived),
    headroomMatchesPerDayByDurationIfLobbyNotHibernated: Math.floor(13000 / gbsWithIdleDerived),
  };

  if (idleMsgsDuringWait !== 0) {
    throw new Error(`unexpected lobby message during idle wait: ${idleMsgsDuringWait}`);
  }
  if (snapTicker.error() || inputTicker.error()) {
    throw new Error(`ticker send failed: ${snapTicker.error() || inputTicker.error()}`);
  }
  if (snapRecv < snapSent - 2 || inputRecv < inputSent - 2) {
    throw new Error(`relay loss: snap ${snapRecv}/${snapSent}, input ${inputRecv}/${inputSent}`);
  }
  if (host.errorText || guest.errorText) {
    relayResult.wsErrors = { host: host.errorText, guest: guest.errorText };
  }
  const out = JSON.stringify(result, null, 2);
  if (args.out) writeFileSync(args.out, out + '\n');
  console.log(out);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  // Force exit so an assertion failure with open test sockets cannot hang the process.
  process.exit(1);
});
