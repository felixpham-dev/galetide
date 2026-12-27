// Production /quick orchestrator: browser transport + FSM + host/guest netcode + UI.
import { COUNTDOWN_TICKS, DEFAULT_CONFIG, RULESET_HASH } from './net/config.ts';
import {
  mapCloseCode,
  initialSessionState,
  reduceSession,
  toNetDebug,
  type QuickErrorCode,
  type SessionEffect,
  type SessionEvent,
  type SessionState,
  type TimerId,
} from './net/sessionFsm.ts';
import {
  parseJsonFrame,
  validateEv,
  validateLobbyServerMsg,
  validateRoomClientMsg,
  validateRoomServerMsg,
  validateSnap,
  type InMsg,
  type MatchedMsg,
  type OutcomeReason,
  type OutcomeWinner,
  type RoomRole,
} from './net/protocol.ts';
import {
  GuestSession,
  HostSession,
  makeStartMsg,
  type WireEvent,
} from './net/client.ts';
import { makePvp, type PvpFire, type PvpInput, type PvpOutcome } from './sim/pvp.ts';
import { QuickView } from './quick/view.ts';
import { LocalInput } from './quick/input.ts';
import { LobbySocket, RoomSocket, probeGeo, type GeoInfo } from './quick/transport.ts';

function byId<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`quick missing #${id}`);
  return node as T;
}

const HEALTHY_LABEL = 'Relay ready';
const UNHEALTHY_LABEL = 'Relay unavailable — try again';
const ERROR_COPY: Record<QuickErrorCode, string> = {
  version_mismatch: 'Please refresh to update Quick Match.',
  relay_unavailable: 'Quick Match is unavailable right now',
  queue_timeout: 'No stranger available right now.',
  room_timeout: "Couldn't connect to the match.",
  peer_left: 'Your opponent left.',
  peer_idle: 'Rival is idle',
  disconnected: 'Connection lost. Try again.',
  surrender: 'You conceded the duel.',
  oversize: 'Connection error. Please try again.',
  rate_limited: 'Too many attempts — wait a moment and try again.',
  token_expired: 'Your seat expired. Search again.',
  network: 'Connection lost. Try again.',
  busy: 'Quick Match is busy right now — try again shortly.',
  cooldown: 'Wait a moment before searching again.',
};

// ---------- DOM ----------
const canvas = byId<HTMLCanvasElement>('quickCanvas');
const hud = byId<HTMLElement>('quickHud');
const pill = byId<HTMLElement>('qmPill');
const timerEl = byId<HTMLElement>('qmTimer');
const leaveBtn = byId<HTMLButtonElement>('qmLeave');
const selfHull = byId<HTMLElement>('qmSelfHull');
const selfReload = byId<HTMLElement>('qmSelfReload');
const selfSpeed = byId<HTMLElement>('qmSelfSpeed');
const foeHull = byId<HTMLElement>('qmFoeHull');
const foeReload = byId<HTMLElement>('qmFoeReload');
const foeSpeed = byId<HTMLElement>('qmFoeSpeed');
const overlayLayer = byId<HTMLElement>('quickOverlayLayer');
const panels: Record<string, HTMLElement> = {
  preflight: byId('qmPreflight'),
  queue: byId('qmQueue'),
  matched: byId('qmMatched'),
  countdown: byId('qmCountdown'),
  result: byId('qmResult'),
  error: byId('qmError'),
  leave: byId('qmLeaveConfirm'),
};
const regionLine = byId<HTMLElement>('qmRegionLine');
const regionToggle = byId<HTMLButtonElement>('qmRegionToggle');
const relayStatus = byId<HTMLElement>('qmRelayStatus');
const findBtn = byId<HTMLButtonElement>('qmFind');
const queueStatus = byId<HTMLElement>('qmQueueStatus');
const queueTimer = byId<HTMLElement>('qmQueueTimer');
const ghostBtn = byId<HTMLButtonElement>('qmGhost');
const ghostNote = byId<HTMLElement>('qmGhostNote');
const cancelBtn = byId<HTMLButtonElement>('qmCancel');
const rivalLabel = byId<HTMLElement>('qmRivalLabel');
const connectStatus = byId<HTMLElement>('qmConnectStatus');
const matchedCancel = byId<HTMLButtonElement>('qmMatchedCancel');
const countdownText = byId<HTMLElement>('qmCountdownText');
const resultTitle = byId<HTMLElement>('qmResultTitle');
const resultDetail = byId<HTMLElement>('qmResultDetail');
const resultRival = byId<HTMLElement>('qmResultRival');
const resultSeed = byId<HTMLElement>('qmResultSeed');
const newRivalBtn = byId<HTMLButtonElement>('qmNewRival');
const errorTitle = byId<HTMLElement>('qmErrorTitle');
const errorText = byId<HTMLElement>('qmErrorText');
const errorRetry = byId<HTMLButtonElement>('qmErrorRetry');
const stayBtn = byId<HTMLButtonElement>('qmStay');
const concedeBtn = byId<HTMLButtonElement>('qmConcede');
const toastEl = byId<HTMLElement>('qmToast');
const srStatus = byId<HTMLElement>('qmSrStatus');
const debugEl = byId<HTMLElement>('qmDebug');
const bootError = byId<HTMLElement>('bootError');
const bootErrorText = byId<HTMLElement>('bootErrorText');

// ---------- state ----------
const params = new URLSearchParams(location.search);
const debugMode = params.get('debug') === '1';
let fsm: SessionState = initialSessionState();
let health: GeoInfo = { healthy: false, country: 'XX', mode: 'stop' };
let healthChecked = false;
let searching = false;
let regionHidden = !readShowRegionPref();
let view: QuickView | null = null;
let host: HostSession | null = null;
let guest: GuestSession | null = null;
let creds: MatchedMsg | null = null;
let seed = 0;
let ownRegion = 'XX';
let ghostOffered = false;
let leaveConfirmOpen = false;
let activePanel: string | null = null;
let announceKey = '';
let toastUntil = 0;

const lobby = new LobbySocket();
const room = new RoomSocket();
const input = new LocalInput();
input.bindButtons(document);

const runtimeTimers = new Map<TimerId, { handle: number; deadline: number }>();
let inputSeq = 0;
let fireSeq = 0;
let guestTick = 0;
let lastSnapAt = 0;
let lastTick = 0;
let lastRttMs = 0;
let pingId = 0;
let pendingPing: { id: number; at: number } | null = null;
let lastQueueMs = 0;
let dropped = 0;
let inputsSeen = 0;
let hostFinishSent = false;
let sinkDoneDispatched = false;
let viewResetDone = false;
let peerWasJoined = false;
let fxQueue: { tick: number; ev: WireEvent }[] = [];
let lastFrameMs = 0;
let outcomeT = 0;
let lastPingSentAt = 0;
let countdownAnnounced = false;

function readShowRegionPref(): boolean {
  try {
    const raw = localStorage.getItem('galetide.quick.showRegion.v1');
    return raw !== '0';
  } catch {
    return true;
  }
}

function storeShowRegionPref(on: boolean): void {
  try {
    localStorage.setItem('galetide.quick.showRegion.v1', on ? '1' : '0');
  } catch {
    // storage unavailable: keep in-memory preference
  }
}

function regionLabel(code: string | null | undefined): string {
  const c = typeof code === 'string' ? code.trim().toUpperCase() : '';
  if (!/^[A-Z]{2}$/.test(c) || c === 'XX' || c === 'T1') return 'Unknown region';
  try {
    const dn = new Intl.DisplayNames([navigator.language || 'en'], { type: 'region' });
    const name = dn.of(c);
    if (typeof name === 'string' && name.length > 0 && name !== c) return name;
  } catch {
    // fall through to raw code
  }
  return c;
}

function rivalCopy(): string {
  const peer = creds?.peerRegion ?? null;
  return 'Rival · approx. ' + regionLabel(peer);
}

function setOwnRegionUI(): void {
  if (regionHidden) {
    regionLine.textContent = 'Your region: hidden';
    regionToggle.textContent = 'SHOW MY REGION: OFF';
    regionToggle.setAttribute('aria-pressed', 'false');
  } else {
    regionLine.textContent = `Your region: approx. ${regionLabel(ownRegion)} (from your connection)`;
    regionToggle.textContent = 'SHOW MY REGION: ON';
    regionToggle.setAttribute('aria-pressed', 'true');
  }
}

function announce(text: string): void {
  if (announceKey === text) return;
  announceKey = text;
  srStatus.textContent = text;
}

function showToast(text: string, ms = 2600): void {
  toastEl.textContent = text;
  toastEl.hidden = !text;
  toastUntil = performance.now() + ms;
}

function setTimer(id: TimerId, handle: number, deadline: number): void {
  const prev = runtimeTimers.get(id);
  if (prev) clearTimeout(prev.handle);
  runtimeTimers.set(id, { handle, deadline });
}

function clearTimer(id: TimerId): void {
  const prev = runtimeTimers.get(id);
  if (prev) clearTimeout(prev.handle);
  runtimeTimers.delete(id);
}

function armRuntime(id: TimerId, delayMs: number, deadlineAt: number): void {
  const attempt = fsm.attemptId;
  const delay = Math.max(0, Math.ceil(delayMs));
  const handle = window.setTimeout(() => {
    runtimeTimers.delete(id);
    if (fsm.attemptId !== attempt) return;
    dispatch({ t: 'timerFired', id, attemptId: fsm.attemptId });
    if (fsm.phase === 'queued') {
      if (id === 'poll' || id === 'ghostOffer') renderUI();
    }
  }, delay);
  setTimer(id, handle, deadlineAt);
}

// ---------- FSM dispatch / effects ----------
function dispatch(ev: SessionEvent): void {
  const now = performance.now();
  const before = fsm.phase;
  if ((before === 'queued' || before === 'connecting') && fsm.queueStartedAt !== null && (ev.t === 'matched' || ev.t === 'cancel' || ev.t === 'leave')) {
    lastQueueMs = Math.max(0, Math.round(now - fsm.queueStartedAt));
  }
  const res = reduceSession(fsm, ev, now, DEFAULT_CONFIG);
  fsm = res.state;
  if (fsm.phase !== before) {
    if (fsm.phase === 'countdown') onCountdownEnter();
    if (fsm.phase === 'sinking') {
      sinkDoneDispatched = false;
    }
    if (fsm.phase === 'result') {
    }
    if (before === 'racing' || before === 'countdown') stopGuestInput();
  }
  applyEffects(res.effects);
  renderUI();
}

function applyEffects(effects: SessionEffect[]): void {
  const attempt = fsm.attemptId;
  for (const e of effects) {
    switch (e.t) {
      case 'connectLobby': {
        lobby.open({
          onOpen: () => {
            if (fsm.attemptId !== attempt) return;
            dispatch({ t: 'lobbyConnected', attemptId: attempt, region: ownRegion });
          },
          onMessage: (raw) => {
            if (fsm.attemptId !== attempt) return;
            handleLobbyFrame(raw, attempt);
          },
          onClose: (code, _reason, intentional) => {
            if (intentional || fsm.attemptId !== attempt) return;
            dispatch({ t: 'lobbyError', closeCode: code, attemptId: attempt });
          },
        });
        break;
      }
      case 'closeLobby': {
        lobby.send({ v: 1, t: 'bye' });
        lobby.close(1000, 'bye');
        break;
      }
      case 'sendLobby': {
        lobby.send(e.msg);
        break;
      }
      case 'roomCredentials': {
        creds = e.payload as MatchedMsg;
        dispatch({ t: 'openRoom' });
        break;
      }
      case 'connectRoom': {
        if (!creds) {
          dispatch({ t: 'roomError', code: 'relay_unavailable' });
          break;
        }
        const c = creds;
        room.open(c, {
          onOpen: () => {
            if (fsm.attemptId !== attempt) return;
            dispatch({ t: 'roomOpened' });
          },
          onMessage: (raw) => {
            if (fsm.attemptId !== attempt) return;
            handleRoomFrame(raw, attempt, c);
          },
          onClose: (code, _reason, intentional) => {
            if (intentional || fsm.attemptId !== attempt) return;
            creds = null;
            if (fsm.phase === 'roomConnecting' || fsm.phase === 'countdown' || fsm.phase === 'racing') {
              dispatch({ t: 'roomError', code: mapCloseCode(code) });
            }
          },
        });
        break;
      }
      case 'closeRoom': {
        if (room.isOpen && fsm.phase !== 'result') room.send({ v: 1, t: 'ctrl', c: 'bye' });
        room.close(1000, 'bye');
        creds = null;
        break;
      }
      case 'sendRoom': {
        if (!room.send(e.msg)) dropped++;
        if ((e.msg as { c?: string }).c === 'finish') hostFinishSent = true;
        break;
      }
      case 'armTimer': {
        armRuntime(e.id, e.delayMs, e.deadlineAt);
        break;
      }
      case 'cancelTimer': {
        clearTimer(e.id);
        break;
      }
      case 'notify': {
        onNotify(e.code);
        break;
      }
      case 'ui': {
        if (e.screen === 'ghostOffer') {
          ghostOffered = true;
          renderUI();
        }
        break;
      }
    }
  }
}

function onNotify(code: QuickErrorCode): void {
  if (code === 'peer_idle') {
    showToast(fsm.role === 'guest' ? 'Rival connection lost' : 'Rival is idle', 3200);
    announce('Rival is idle');
  } else if (code === 'cooldown') {
    showToast('Wait a moment before searching again.');
  } else if (code !== 'queue_timeout' && code !== 'peer_left') {
    showToast(ERROR_COPY[code] ?? ERROR_COPY.network);
  }
}

function onCountdownEnter(): void {
  countdownAnnounced = false;
  input.clear();
  if (!view) return;
  if (fsm.role === 'host' && host) {
    view.setLocalSlot(0);
    view.reset(seed, 0, host.state);
    viewResetDone = true;
  } else if (fsm.role === 'guest' && guest) {
    view.setLocalSlot(1);
    view.reset(seed, 1, makePvp(seed));
    viewResetDone = true;
  }
}

// ---------- transport frames ----------
function handleLobbyFrame(raw: string, attempt: number): void {
  const parsed = parseJsonFrame(raw, DEFAULT_CONFIG.maxLobbyBytes);
  if (!parsed.ok) {
    dispatch({ t: 'lobbyError', code: 'network', attemptId: attempt });
    return;
  }
  const val = validateLobbyServerMsg(parsed.value);
  if (!val.ok) {
    dispatch({ t: 'lobbyError', code: 'network', attemptId: attempt });
    return;
  }
  const msg = val.value;
  if (msg.t === 'queued') {
    if (!ownRegion || ownRegion === 'XX') ownRegion = msg.region;
    renderUI();
  } else if (msg.t === 'matched') {
    seed = (msg.seed & 0x7fffffff) || 1;
    creds = msg;
    if (view) {
      view.dispose();
      view = null;
    }
    {
      try {
        view = new QuickView(canvas, seed);
      } catch {
        bootError.hidden = false;
        bootErrorText.textContent = 'Quick Match could not start in this browser.';
        window.dispatchEvent(new CustomEvent('galetide:quick-init-error'));
        dispatch({ t: 'cancel' });
        return;
      }
    }
    host = msg.role === 'host' ? new HostSession(seed, DEFAULT_CONFIG) : null;
    guest = msg.role === 'guest' ? new GuestSession({ seed, predictSelf: true, cfg: DEFAULT_CONFIG }) : null;
    hostFinishSent = false;
    viewResetDone = false;
    peerWasJoined = false;
    fxQueue = [];
    inputSeq = 0;
    fireSeq = 0;
    guestTick = 0;
    lastTick = 0;
    lastSnapAt = 0;
    outcomeT = 0;
    dispatch({ t: 'matched', role: msg.role, matched: msg, attemptId: attempt });
    lobby.close(1000, 'matched');
  } else {
    const code: QuickErrorCode = msg.code === 'version' ? 'version_mismatch' : msg.code === 'busy' ? 'busy' : msg.code === 'rate' ? 'rate_limited' : msg.code === 'unavailable' ? 'relay_unavailable' : 'network';
    dispatch({ t: 'lobbyError', code, attemptId: attempt });
  }
}

function codeFromError(msg: string): QuickErrorCode {
  if (msg === 'version') return 'version_mismatch';
  if (msg === 'busy') return 'busy';
  if (msg === 'rate') return 'rate_limited';
  if (msg === 'unavailable') return 'relay_unavailable';
  return 'network';
}

function handleRoomFrame(raw: string, _attempt: number, c: MatchedMsg): void {
  const parsed = parseJsonFrame(raw, DEFAULT_CONFIG.maxFrameBytes);
  if (!parsed.ok) {
    dispatch({ t: 'roomError', code: 'network' });
    return;
  }
  const obj = parsed.value;
  const t = obj.t;
  const isCtrl = t === 'ctrl' && obj.c === 'stop';
  if (t === 'peer' || t === 'error' || isCtrl) {
    const srv = validateRoomServerMsg(obj);
    if (!srv.ok) {
      dispatch({ t: 'roomError', code: 'network' });
      return;
    }
    const msg = srv.value;
    if (msg.t === 'peer') {
      if (msg.joined) {
        peerWasJoined = true;
        dispatch({ t: 'peerJoined' });
      } else if (peerWasJoined) {
        onPeerLeft();
      }
    } else if (msg.t === 'error') {
      dispatch({ t: 'roomError', code: codeFromError(msg.code) });
    } else {
      dispatch({ t: 'roomError', code: 'relay_unavailable' });
    }
    return;
  }
  const peerRole: RoomRole = fsm.role === 'host' ? 'guest' : 'host';
  const val = validateRoomClientMsg(peerRole, obj, DEFAULT_CONFIG);
  if (!val.ok) {
    dispatch({ t: 'roomError', code: 'network' });
    return;
  }
  if (fsm.role === 'host') handleHostPeerFrame(val.value, c);
  else handleGuestPeerFrame(val.value, c);
}

function onPeerLeft(): void {
  creds = null;
  if (fsm.phase === 'racing') {
    if (fsm.role === 'host' && host && !host.finishSent) {
      const fin = host.forceOutcome(0, 'disconnect');
      if (fin) room.send(fin);
    }
    dispatch({ t: 'peerLeft' });
    room.close(1000, 'peer_left');
  } else {
    dispatch({ t: 'peerLeft' });
    room.close(1000, 'peer_left');
  }
}

function handleHostPeerFrame(msg: ReturnType<typeof validateRoomClientMsg> extends infer R ? R extends { ok: true; value: infer V } ? V : never : never, _c: MatchedMsg): void {
  if (!host) return;
  if (msg.t === 'in') {
    if (fsm.phase !== 'racing') return;
    if (host.acceptInput(msg, host.state.tick + 1)) {
      inputsSeen++;
      dispatch({ t: 'peerInputSeen' });
    }
    return;
  }
  if (msg.t === 'ctrl') {
    if (msg.c === 'ready') {
      if (fsm.phase === 'roomConnecting' && fsm.role === 'host') {
        dispatch({ t: 'guestReady', startMsg: makeStartMsg(seed) });
      }
    } else if (msg.c === 'surrender') {
      if ((fsm.phase === 'racing' || fsm.phase === 'sinking') && !hostFinishSent) {
        const fin = host.forceOutcome(0, 'surrender');
        if (fin) {
          room.send(fin);
          hostFinishSent = true;
          outcomeT = 0;
          dispatch({ t: 'finishReceived', winner: fin.winner, reason: fin.reason, tick: fin.tick });
          window.setTimeout(() => {
      room.close(1000, 'finish');
      creds = null;
    }, 60);
        }
      }
    } else if (msg.c === 'bye') {
      onPeerLeft();
    } else if (msg.c === 'ping') {
      room.send({ v: 1, t: 'ctrl', c: 'pong', id: msg.id, ts: msg.ts });
    }
  }
}

function handleGuestPeerFrame(msg: ReturnType<typeof validateRoomClientMsg> extends infer R ? R extends { ok: true; value: infer V } ? V : never : never, c: MatchedMsg): void {
  if (msg.t === 'snap') {
    if (!guest) return;
    const v = validateSnap(msg, DEFAULT_CONFIG);
    if (!v.ok) {
      dispatch({ t: 'roomError', code: 'network' });
      return;
    }
    const snap = v.value;
    const res = guest.onSnapshot(snap, performance.now());
    if (res.accepted) {
      lastTick = snap.tick;
      lastSnapAt = performance.now();
      if (fsm.phase === 'racing') dispatch({ t: 'snapshotReceived' });
    }
    return;
  }
  if (msg.t === 'ev') {
    if (!guest) return;
    const v = validateEv(msg, DEFAULT_CONFIG);
    if (!v.ok) return;
    const decoded = guest.onEvents(v.value, DEFAULT_CONFIG);
    for (const ev of decoded) fxQueue.push({ tick: ev.tick, ev });
    return;
  }
  if (msg.t === 'ctrl') {
    if (msg.c === 'start') {
      if (msg.seed !== ((c.seed & 0x7fffffff) || 1) || msg.rulesetHash !== RULESET_HASH || msg.tick !== 0 || msg.countdownTicks !== 90 || msg.hostSlot !== 0) {
        dispatch({ t: 'roomError', code: 'version_mismatch' });
        return;
      }
      if (fsm.phase === 'roomConnecting' && fsm.role === 'guest') {
        if (!guest) guest = new GuestSession({ seed, predictSelf: true, cfg: DEFAULT_CONFIG });
        dispatch({ t: 'startReceived' });
      }
    } else if (msg.c === 'finish') {
      onGuestFinish(msg.winner, msg.reason, msg.tick);
    } else if (msg.c === 'bye') {
      onPeerLeft();
    } else if (msg.c === 'pong') {
      if (pendingPing && pendingPing.id === msg.id) {
        const rtt = Math.max(0, Math.round(performance.now() - pendingPing.at));
        if (Number.isFinite(rtt)) lastRttMs = rtt;
        pendingPing = null;
      }
    }
  }
}

function onGuestFinish(winner: OutcomeWinner, reason: OutcomeReason, tick: number): void {
  const invalidSemantic = winner === 'draw' && (reason === 'surrender' || reason === 'disconnect' || reason === 'idle');
  if (!Number.isSafeInteger(tick) || tick < 0 || invalidSemantic || fsm.outcome !== null) return;
  if (fsm.phase === 'sinking' || fsm.phase === 'result') return;
  if (fsm.phase !== 'racing') {
    room.close(1000, 'protocol');
    creds = null;
    dispatch({ t: 'roomError', code: 'network' });
    return;
  }
  if (guest) guest.outcome = { winner, reason, tick };
  outcomeT = 0;
  room.close(1000, 'finish');
  creds = null;
  dispatch({ t: 'finishReceived', winner, reason, tick });
}

// ---------- UI ----------
function setPanel(name: string | null): void {
  if (activePanel === name) return;
  activePanel = name;
  for (const [k, el] of Object.entries(panels)) el.hidden = k !== name;
  const modal = name !== null && name !== 'countdown';
  overlayLayer.style.pointerEvents = name ? 'auto' : 'none';
  hud.inert = modal;
  canvas.inert = modal;
  if (modal) input.clear();
  if (name) {
    const el = panels[name]!;
    const panel = el.querySelector<HTMLElement>('.qm-panel');
    panel?.focus();
  }
}

function queueElapsedMs(now: number): number {
  return fsm.queueStartedAt !== null ? Math.max(0, now - fsm.queueStartedAt) : 0;
}

function fmtElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function renderUI(): void {
  setOwnRegionUI();
  const now = performance.now();
  const phase = fsm.phase;
  const showHud = phase === 'countdown' || phase === 'racing' || phase === 'sinking' || phase === 'result';
  hud.hidden = !showHud;

  if (leaveConfirmOpen) {
    setPanel('leave');
    return;
  }
  if (phase === 'idle' || phase === 'preflight') {
    if (fsm.error) {
      errorTitle.textContent = fsm.error === 'queue_timeout' ? 'NO STRANGER AVAILABLE' : fsm.error === 'version_mismatch' ? 'UPDATE REQUIRED' : 'QUICK MATCH';
      errorText.textContent = ERROR_COPY[fsm.error] ?? ERROR_COPY.relay_unavailable;
      errorRetry.textContent = fsm.error === 'queue_timeout' ? 'SEARCH AGAIN' : fsm.error === 'version_mismatch' ? 'RELOAD' : 'TRY AGAIN';
      setPanel('error');
      announce(errorText.textContent);
    } else {
      relayStatus.textContent = !healthChecked ? 'Checking relay…' : health.healthy ? HEALTHY_LABEL : UNHEALTHY_LABEL;
      findBtn.disabled = searching;
      findBtn.textContent = searching ? 'CHECKING RELAY…' : health.healthy ? 'FIND RIVAL' : 'TRY AGAIN';
      setPanel('preflight');
      announce('Broadside Quick Match preflight');
    }
    return;
  }
  if (phase === 'connecting') {
    relayStatus.textContent = 'Connecting to relay…';
    findBtn.disabled = true;
    setPanel('preflight');
    return;
  }
  if (phase === 'queued') {
    const elapsed = queueElapsedMs(now);
    const relaxed = elapsed >= DEFAULT_CONFIG.relaxAfterMs;
    queueStatus.textContent = relaxed ? 'Opening the search to all regions…' : 'Looking for a stranger in another region…';
    queueTimer.textContent = fmtElapsed(elapsed);
    const showGhost = ghostOffered || elapsed >= DEFAULT_CONFIG.ghostOfferMs;
    ghostBtn.hidden = !showGhost;
    ghostNote.hidden = !showGhost;
    setPanel('queue');
    announce(queueStatus.textContent);
    return;
  }
  if (phase === 'matched' || phase === 'roomConnecting') {
    rivalLabel.textContent = rivalCopy();
    connectStatus.textContent = phase === 'matched' ? 'Preparing the match…' : 'Opening the relay room…';
    setPanel('matched');
    announce('Matched. ' + rivalCopy());
    return;
  }
  if (phase === 'countdown') {
    const deadline = runtimeTimers.get('countdown')?.deadline;
    const left = deadline ? Math.max(0, deadline - now) : 0;
    countdownText.textContent = String(Math.max(1, Math.ceil(left / 500)));
    setPanel('countdown');
    if (!countdownAnnounced) {
      countdownAnnounced = true;
      announce('Match starting');
    }
    return;
  }
  if (phase === 'racing') {
    setPanel(null);
    pill.hidden = false;
    pill.textContent = navigator.onLine === false ? 'Offline' : 'Live via relay';
    pill.classList.toggle('qm-offline', navigator.onLine === false);
    return;
  }
  if (phase === 'sinking') {
    setPanel(null);
    return;
  }
  if (phase === 'result') {
    const out = fsm.outcome;
    if (out) {
      const simWinner = out.winner === 'draw' ? null : out.winner === 'host' ? 0 : 1;
      const localSlot = fsm.role === 'host' ? 0 : 1;
      const copy = resultCopyLocal({ winner: simWinner, reason: out.reason, tick: out.tick }, localSlot);
      resultTitle.textContent = copy.title;
      resultDetail.textContent = copy.detail;
    }
    resultRival.textContent = rivalCopy();
    resultSeed.textContent = `Seed ${seed}`;
    const cdDeadline = runtimeTimers.get('requeueCooldown')?.deadline;
    const cdLeft = cdDeadline ? Math.max(0, cdDeadline - now) : 0;
    newRivalBtn.disabled = cdLeft > 0;
    newRivalBtn.textContent = cdLeft > 0 ? `FIND NEW RIVAL (${Math.ceil(cdLeft / 1000)}s)` : 'FIND NEW RIVAL';
    setPanel('result');
    const resultKey = `${fsm.attemptId}|${resultTitle.textContent}|${resultDetail.textContent}`;
    if (announceKey !== resultKey) announce(resultTitle.textContent + ' ' + resultDetail.textContent);
    return;
  }
  setPanel(null);
}

function resultCopyLocal(outcome: PvpOutcome, localSlot: 0 | 1): { title: string; detail: string } {
  if (outcome.winner === null) {
    return {
      title: 'DRAW',
      detail: outcome.reason === 'sunk' ? 'BOTH SHIPS SUNK' : outcome.reason === 'timeout' ? 'TIME EXPIRED' : outcome.reason.toUpperCase(),
    };
  }
  const win = outcome.winner === localSlot;
  const detail = outcome.reason === 'sunk' ? (win ? 'RIVAL SHIP SUNK' : 'YOUR SHIP SANK') : outcome.reason === 'timeout' ? 'TIME EXPIRED' : outcome.reason.toUpperCase();
  return { title: win ? 'VICTORY' : 'DEFEAT', detail };
}

function updateHudDynamic(): void {
  const phase = fsm.phase;
  const now = performance.now();
  if (phase === 'countdown') {
    const deadline = runtimeTimers.get('countdown')?.deadline;
    countdownText.textContent = String(Math.max(1, Math.ceil((deadline ? deadline - now : 0) / 500)));
  }
  if ((phase === 'queued') && activePanel === 'queue') {
    const elapsed = queueElapsedMs(now);
    queueStatus.textContent = elapsed >= DEFAULT_CONFIG.relaxAfterMs ? 'Opening the search to all regions…' : 'Looking for a stranger in another region…';
    queueTimer.textContent = fmtElapsed(elapsed);
    const showGhost = ghostOffered || elapsed >= DEFAULT_CONFIG.ghostOfferMs;
    ghostBtn.hidden = !showGhost;
    ghostNote.hidden = !showGhost;
  }
  if (phase === 'result') {
    const cdDeadline = runtimeTimers.get('requeueCooldown')?.deadline;
    const cdLeft = cdDeadline ? Math.max(0, cdDeadline - now) : 0;
    newRivalBtn.disabled = cdLeft > 0;
    newRivalBtn.textContent = cdLeft > 0 ? `FIND NEW RIVAL (${Math.ceil(cdLeft / 1000)}s)` : 'FIND NEW RIVAL';
  }
  if (phase === 'preflight' && activePanel === 'preflight') {
    relayStatus.textContent = !healthChecked ? 'Checking relay…' : health.healthy ? HEALTHY_LABEL : UNHEALTHY_LABEL;
    findBtn.disabled = searching;
    findBtn.textContent = searching ? 'CHECKING RELAY…' : health.healthy ? 'FIND RIVAL' : 'TRY AGAIN';
  }
  const frame = view?.getFrame() ?? null;
  const model = view?.hud(frame) ?? null;
  if (model) {
    const timer = phase === 'countdown' ? `COUNTDOWN ${Math.max(1, Math.ceil(((runtimeTimers.get('countdown')?.deadline ?? now) - now) / 500))}` : `${(model.timeLeftMs / 1000).toFixed(1)}s`;
    timerEl.textContent = timer;
    selfHull.textContent = `HULL ${Math.max(0, Math.ceil(model.self.hull))}${model.self.dead ? ' · SUNK' : ''}`;
    selfReload.textContent = `PORT ${fmtReload(model.self.reloadPort)} · STAR ${fmtReload(model.self.reloadStar)}`;
    selfSpeed.textContent = `SPD ${model.self.speed.toFixed(1)}`;
    foeHull.textContent = `HULL ${Math.max(0, Math.ceil(model.foe.hull))}${model.foe.dead ? ' · SUNK' : ''}`;
    foeReload.textContent = `PORT ${fmtReload(model.foe.reloadPort)} · STAR ${fmtReload(model.foe.reloadStar)}`;
    foeSpeed.textContent = `SPD ${model.foe.speed.toFixed(1)}`;
  }
  if (toastUntil > 0 && now >= toastUntil) {
    toastEl.hidden = true;
    toastUntil = 0;
  }
  if (debugMode) {
    debugEl.hidden = false;
    debugEl.textContent = JSON.stringify(debugSnapshot().net);
  }
}

function fmtReload(v: number): string {
  return v <= 0 ? 'READY' : `${v.toFixed(1)}s`;
}

// ---------- actions ----------
async function startSearchFlow(): Promise<void> {
  if (searching) return;
  searching = true;
  renderUI();
  const geo = await probeGeo();
  health = geo;
  healthChecked = true;
  ownRegion = geo.country;
  searching = false;
  if (!geo.healthy) {
    if (fsm.phase === 'preflight') dispatch({ t: 'preflightFail', code: 'relay_unavailable' });
    else dispatch({ t: 'lobbyError', code: 'relay_unavailable' });
    renderUI();
    return;
  }
  if (fsm.phase === 'preflight') {
    ghostOffered = false;
    dispatch({ t: 'startSearch', healthOk: true });
  }
}

function cancelOrLeave(): void {
  if (leaveConfirmOpen) {
    leaveConfirmOpen = false;
  }
  if (fsm.phase === 'racing' || fsm.phase === 'sinking') {
    dispatch({ t: 'leave' });
  } else {
    dispatch({ t: 'cancel' });
  }
  renderUI();
}

function concedeNow(): void {
  leaveConfirmOpen = false;
  if (fsm.phase === 'racing') {
    if (fsm.role === 'guest' && room.isOpen) {
      room.send({ v: 1, t: 'ctrl', c: 'surrender' });
      dispatch({ t: 'surrender' });
      window.setTimeout(() => room.close(1000, 'surrender'), 80);
    } else if (fsm.role === 'host' && host) {
      const fin = host.forceOutcome(1, 'surrender');
      if (fin && room.isOpen) {
        room.send(fin);
        hostFinishSent = true;
      }
      dispatch({ t: 'surrender' });
      window.setTimeout(() => room.close(1000, 'surrender'), 80);
    } else {
      dispatch({ t: 'surrender' });
    }
  } else {
    dispatch({ t: 'leave' });
  }
  renderUI();
}

function onQueueGhost(): void {
  dispatch({ t: 'cancel' });
  location.href = '/duel';
}

function onErrorRetry(): void {
  if (fsm.error === 'version_mismatch') {
    location.reload();
    return;
  }
  dispatch({ t: 'preflightOk' });
  renderUI();
  void startSearchFlow();
}

let requeueBusy = false;
async function onNewRival(): Promise<void> {
  if (requeueBusy || fsm.phase !== 'result') return;
  const cdDeadline = runtimeTimers.get('requeueCooldown')?.deadline;
  if (cdDeadline !== undefined && performance.now() < cdDeadline) return;
  requeueBusy = true;
  const geo = await probeGeo();
  health = geo;
  healthChecked = true;
  ownRegion = geo.country;
  requeueBusy = false;
  if (!geo.healthy) {
    dispatch({ t: 'leave' });
    dispatch({ t: 'preflightFail', code: 'relay_unavailable' });
    renderUI();
    return;
  }
  ghostOffered = false;
  resetMatchObjects();
  dispatch({ t: 'requeue' });
  renderUI();
}

function resetMatchObjects(): void {
  host = null;
  guest = null;
  creds = null;
  hostFinishSent = false;
  fxQueue = [];
  inputSeq = 0;
  fireSeq = 0;
  guestTick = 0;
  lastTick = 0;
  lastSnapAt = 0;
  outcomeT = 0;
  viewResetDone = false;
}


function stopGuestInput(): void {
  input.clear();
}

// ---------- input wiring ----------
findBtn.addEventListener('click', () => void startSearchFlow());
regionToggle.addEventListener('click', () => {
  regionHidden = !regionHidden;
  storeShowRegionPref(!regionHidden);
  setOwnRegionUI();
});
cancelBtn.addEventListener('click', () => cancelOrLeave());
matchedCancel.addEventListener('click', () => cancelOrLeave());
ghostBtn.addEventListener('click', () => onQueueGhost());
errorRetry.addEventListener('click', () => onErrorRetry());
newRivalBtn.addEventListener('click', () => void onNewRival());
leaveBtn.addEventListener('click', () => openLeaveConfirm());
stayBtn.addEventListener('click', () => {
  leaveConfirmOpen = false;
  renderUI();
});
concedeBtn.addEventListener('click', () => concedeNow());
function openLeaveConfirm(): void {
  if (fsm.phase !== 'racing' && fsm.phase !== 'sinking') {
    cancelOrLeave();
    return;
  }
  leaveConfirmOpen = true;
  renderUI();
}

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (leaveConfirmOpen) {
      leaveConfirmOpen = false;
      renderUI();
    } else if (fsm.phase === 'racing') {
      openLeaveConfirm();
    } else if (fsm.phase === 'queued' || fsm.phase === 'roomConnecting' || fsm.phase === 'countdown' || fsm.phase === 'matched') {
      cancelOrLeave();
    }
  }
  if (e.key === 'Tab' && activePanel) {
    const el = panels[activePanel];
    if (!el) return;
    const focusables = Array.from(el.querySelectorAll<HTMLElement>('button, a[href], [tabindex="0"]')).filter((n) => !n.hasAttribute('disabled') && !n.hidden);
    if (focusables.length === 0) return;
    const first = focusables[0]!;
    const last = focusables[focusables.length - 1]!;
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }
});

window.addEventListener('pagehide', () => {
  if (fsm.phase === 'racing' || fsm.phase === 'countdown' || fsm.phase === 'sinking') {
    if (fsm.role === 'guest' && room.isOpen) room.send({ v: 1, t: 'ctrl', c: 'bye' });
    room.close(1000, 'pagehide');
  }
  lobby.close(1000, 'pagehide');
  room.close(1000, 'pagehide');
  creds = null;
  dispatch({ t: 'pagehide' });
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    input.clear();
    if (fsm.phase === 'racing') showToast('You are hidden — the match continues', 2200);
  } else {
    // Reconcile FSM deadlines after background throttling.
    for (const [id, t] of Array.from(runtimeTimers.entries())) {
      if (performance.now() >= t.deadline) {
        clearTimeout(t.handle);
        runtimeTimers.delete(id);
        dispatch({ t: 'timerFired', id, attemptId: fsm.attemptId });
      }
    }
    lastFrameMs = performance.now();
    guestAcc = 0;
    guestLastMs = performance.now();
  }
});

window.addEventListener('offline', () => {
  pill.textContent = 'Offline';
  pill.classList.add('qm-offline');
  if (fsm.phase === 'racing') {
    if (fsm.role === 'guest') room.send({ v: 1, t: 'ctrl', c: 'bye' });
    room.close(1000, 'offline');
    lobby.close(1000, 'offline');
    creds = null;
    dispatch({ t: 'socketClosed' });
  } else if (fsm.phase === 'queued' || fsm.phase === 'connecting' || fsm.phase === 'roomConnecting' || fsm.phase === 'countdown' || fsm.phase === 'matched') {
    lobby.close(1000, 'offline');
    room.close(1000, 'offline');
    creds = null;
    dispatch({ t: 'socketClosed' });
  }
});

window.addEventListener('online', () => {
  pill.classList.remove('qm-offline');
  if (fsm.phase === 'racing') pill.textContent = 'Live via relay';
  showToast('');
});

// ---------- loops ----------
function hostTick(): void {
  if (!host || fsm.role !== 'host' || host.finishSent) return;
  if (fsm.phase !== 'countdown' && fsm.phase !== 'racing') return;
  const racing = fsm.phase === 'racing' && host.state.tick >= COUNTDOWN_TICKS;
  const local: PvpInput = input.read(true);
  const out = host.step(local, racing);
  for (const ev of out.events) {
    if (!room.send(ev)) dropped++;
  }
  if (out.snap) {
    if (!room.send(out.snap)) dropped++;
  }
  if (out.simEvents.length > 0 && view) view.applyHostEvents(out.simEvents, host.state.tick);
  if (out.finish) {
    if (!room.send(out.finish)) dropped++;
    hostFinishSent = true;
    outcomeT = 0;
    dispatch({ t: 'finishReceived', winner: out.finish.winner, reason: out.finish.reason, tick: out.finish.tick });
    window.setTimeout(() => room.close(1000, 'finish'), 60);
  }
}

let lastGuestSendAt = 0;
function guestLoopTick(): void {
  if (!guest || fsm.role !== 'guest' || fsm.phase !== 'racing') return;
  guestTick++;
  const axes = input.read(false);
  const pendingFire = input.peekFire();
  const nowMs = performance.now();
  if (guestTick % 4 !== 0 && (!pendingFire || nowMs - lastGuestSendAt < 70)) return;
  lastGuestSendAt = nowMs;
  const fire: PvpFire = input.takeFire();
  inputSeq++;
  let msg: InMsg = { v: 1, t: 'in', seq: inputSeq, throttle: axes.throttle, rudder: axes.rudder };
  if (fire) {
    fireSeq++;
    msg = { ...msg, fire, fireSeq };
  }
  guest.recordInput(msg);
  if (!room.send(msg)) dropped++;
  inputsSeen++;
  if (fire) predictGuestFire(fire);
}

function predictGuestFire(fire: 'tap' | 'double'): void {
  const frame = view?.getFrame();
  if (!view || !frame) return;
  const self = frame.ships[1];
  const foe = frame.ships[0];
  if (self.dead) return;
  const fx = Math.sin(self.yaw);
  const fz = Math.cos(self.yaw);
  const dx = foe.x - self.x;
  const dz = foe.z - self.z;
  const port = fx * dz - fz * dx;
  view.predictLocalFire(1, port >= 0 ? 1 : -1, fire === 'double', self, performance.now());
}

function frame(nowMs: number): void {
  requestAnimationFrame(frame);
  let deltaMs = nowMs - lastFrameMs;
  lastFrameMs = nowMs;
  if (!Number.isFinite(deltaMs) || deltaMs < 0) deltaMs = 0;
  // presentation timer uses wall time so slow frames (software GL) still reach the result screen
  const presentDt = Math.min(0.25, deltaMs / 1000);
  if (deltaMs > 250) deltaMs = 0;
  const dtSeconds = Math.min(0.05, deltaMs / 1000);

  if (fsm.phase === 'sinking' || (fsm.phase === 'racing' && view && view.getFrame()?.outcome)) {
    outcomeT = Math.min(10, outcomeT + presentDt);
  }
  if (fsm.phase === 'sinking' && !sinkDoneDispatched) {
    const frameState = view?.getFrame();
    const settled = outcomeT >= 2.6 || (frameState?.outcome && outcomeT >= 10);
    if (settled) {
      sinkDoneDispatched = true;
      dispatch({ t: 'sinkDone' });
    }
  }

  const v = view;
  if (v) {
    try {
      if (fsm.role === 'host' && host && viewResetDone && (fsm.phase === 'countdown' || fsm.phase === 'racing' || fsm.phase === 'sinking' || fsm.phase === 'result')) {
        v.outcomeT = outcomeT;
        v.renderHost(host.state, dtSeconds);
      } else if (fsm.role === 'guest' && guest && viewResetDone && (fsm.phase === 'countdown' || fsm.phase === 'racing' || fsm.phase === 'sinking' || fsm.phase === 'result')) {
        const sample = guest.sample(nowMs, deltaMs);
        if (sample) {
          // release queued FX when the presentation tick reaches the event tick
          if (fxQueue.length > 0) {
            const due: WireEvent[] = [];
            const rest: { tick: number; ev: WireEvent }[] = [];
            for (const item of fxQueue) {
              if (item.tick <= sample.tick) due.push(item.ev);
              else rest.push(item);
            }
            fxQueue = rest;
            if (due.length > 0) v.applyWireEvents(due, sample.tick, false);
          }
          v.outcomeT = outcomeT;
          v.renderGuest(sample, dtSeconds);
        }
      }
    } catch {
      // keep rAF/FSM alive even if a renderer frame fails
    }
  }

  if (fsm.phase === 'racing' && fsm.role === 'guest' && room.isOpen) {
    const now = performance.now();
    if (!lastPingSentAt || now - lastPingSentAt > 2000) {
      lastPingSentAt = now;
      pingId++;
      pendingPing = { id: pingId, at: now };
      room.send({ v: 1, t: 'ctrl', c: 'ping', id: pingId, ts: Math.round(now) });
    }
  }

  updateHudDynamic();
}

function debugMetrics() {
  const now = performance.now();
  const tick = fsm.role === 'host' && host ? host.state.tick : lastTick;
  const snapAge = fsm.role === 'guest' && lastSnapAt > 0 && (fsm.phase === 'racing' || fsm.phase === 'sinking') ? Math.max(0, Math.round(now - lastSnapAt)) : 0;
  const queueMs = fsm.phase === 'queued' && fsm.queueStartedAt !== null ? Math.max(0, Math.round(now - fsm.queueStartedAt)) : lastQueueMs;
  const clampInt = (n: number) => (Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0);
  return {
    queueMs: clampInt(queueMs),
    rttMs: clampInt(lastRttMs),
    tick: clampInt(tick),
    snapAgeMs: clampInt(snapAge),
    inputs: clampInt(inputsSeen),
    drops: clampInt(dropped),
  };
}

function debugSnapshot(): { net: ReturnType<typeof toNetDebug>; phase: string; tick: number; rttMs: number; hardSnaps: number } {
  const net = toNetDebug(fsm, debugMetrics());
  return {
    net,
    phase: fsm.phase,
    tick: net.tick,
    rttMs: net.rttMs,
    hardSnaps: guest?.hardSnaps ?? 0,
  };
}

let hostAcc = 0;
let hostLastMs = 0;
function hostClock(): void {
  if (fsm.role !== 'host' || (fsm.phase !== 'countdown' && fsm.phase !== 'racing')) {
    hostAcc = 0;
    hostLastMs = performance.now();
    return;
  }
  const now = performance.now();
  let delta = now - hostLastMs;
  hostLastMs = now;
  if (!Number.isFinite(delta) || delta < 0) delta = 0;
  if (delta > 250) delta = 0;
  hostAcc += delta;
  let ticks = 0;
  while (hostAcc >= 1000 / 60 && ticks < 4) {
    hostTick();
    hostAcc -= 1000 / 60;
    ticks++;
  }
  if (hostAcc > 250) hostAcc = 0;
}

let guestAcc = 0;
let guestLastMs = 0;
function guestClock(): void {
  if (fsm.role !== 'guest' || fsm.phase !== 'racing') {
    guestAcc = 0;
    guestLastMs = performance.now();
    return;
  }
  const now = performance.now();
  let delta = now - guestLastMs;
  guestLastMs = now;
  if (!Number.isFinite(delta) || delta < 0) delta = 0;
  // slow frames still send one fresh input batch instead of starving the host
  if (delta > 100) delta = 100;
  guestAcc += delta;
  let ticks = 0;
  while (guestAcc >= 1000 / 60 && ticks < 4) {
    guestLoopTick();
    guestAcc -= 1000 / 60;
    ticks++;
  }
  if (guestAcc > 250) guestAcc = 0;
}

// ---------- boot ----------
async function boot(): Promise<void> {
  try {
    dispatch({ t: 'enter' });
  } catch {
    bootError.hidden = false;
    bootErrorText.textContent = 'Quick Match could not start in this browser.';
    window.dispatchEvent(new CustomEvent('galetide:quick-init-error'));
    return;
  }
  if (debugMode) {
    (window as unknown as { __quickDebug?: unknown }).__quickDebug = Object.freeze({
      snapshot: () => debugSnapshot(),
    });
  }
  health = await probeGeo();
  healthChecked = true;
  ownRegion = health.country;
  renderUI();
  window.setInterval(() => {
    if (fsm.phase === 'queued' || fsm.phase === 'result' || fsm.phase === 'preflight' || fsm.phase === 'countdown') updateHudDynamic();
  }, 200);
  lastFrameMs = performance.now();
  hostLastMs = performance.now();
  guestLastMs = performance.now();
  window.setInterval(hostClock, 25);
  window.setInterval(guestClock, 25);
  requestAnimationFrame(frame);
}

void boot();
