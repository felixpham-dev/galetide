// Production /quick orchestrator: browser transport + FSM + host/guest netcode + UI.
import { COUNTDOWN_TICKS, DEFAULT_CONFIG, RULESET_HASH } from './net/config.ts';
import {
  guestCountdownMsForRtt,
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
} from './net/client.ts';
import { makePvp, type PvpFire, type PvpInput } from './sim/pvp.ts';
import { QuickView, readQuickAudioPrefs } from './quick/view.ts';
import { matchCallsigns } from './quick/callsign.ts';
import { drawFlagIcon, flagCode, loadFlagAtlas, type FlagAtlas } from './quick/flags.ts';
import { LocalInput } from './quick/input.ts';
import { quickBroadsideHud, quickChargeHud } from './quick/hud.ts';
import { enqueueFx, takeDueFx, type QueuedFx } from './quick/fxQueue.ts';
import { LobbySocket, RoomSocket, probeGeo, probeStats, type GeoInfo } from './quick/transport.ts';
import { GameAudio } from './audio.ts';
import { DUEL_MUTE_KEY, DUEL_SOUND_KEY } from './sim/duelSettings.ts';
import { ERROR_COPY, PEER_IDLE_TEXT, errorPanelTitle, errorRetryLabel, resultCopyLocal } from './quick/copy.ts';

function byId<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`quick missing #${id}`);
  return node as T;
}

const HEALTHY_LABEL = 'Relay ready';
const UNHEALTHY_LABEL = 'Relay unavailable — try again';
const BLUR_AWAY_GRACE_MS = 3000;

// ---------- DOM ----------
const canvas = byId<HTMLCanvasElement>('quickCanvas');
const hud = byId<HTMLElement>('quickHud');
const onlineTop = byId<HTMLElement>('qmOnlineTop');
const touchEl = byId<HTMLElement>('touch-controls');
const hintEl = byId<HTMLElement>('qmHint');
const helpKb = document.querySelector<HTMLElement>('.qm-help-kb');
const helpTouch = document.querySelector<HTMLElement>('.qm-help-touch');
const rotateNote = byId<HTMLElement>('qmRotateNote');
const preflightTitle = byId<HTMLElement>('qmPreflightTitle');
const rotateText = byId<HTMLElement>('qmRotateText');
const startLinks = Array.from(document.querySelectorAll<HTMLElement>('[data-qm-start]'));
const pill = byId<HTMLElement>('qmPill');
const timerEl = byId<HTMLElement>('qmTimer');
const leaveBtn = byId<HTMLButtonElement>('qmLeave');
const camBtn = byId<HTMLButtonElement>('qmCam');
const camResetBtn = byId<HTMLButtonElement>('qmCamReset');
const selfHullFill = byId<HTMLElement>('hull-player');
const selfHullNum = byId<HTMLElement>('hull-player-num');
const selfBlock = byId<HTMLElement>('qmSelfBlock');
const foeHullFill = byId<HTMLElement>('hull-enemy');
const foeHullNum = byId<HTMLElement>('hull-enemy-num');
const foeBlock = byId<HTMLElement>('qmFoeBlock');
const portBox = byId<HTMLElement>('port-box');
const starBox = byId<HTMLElement>('star-box');
const portPips = byId<HTMLElement>('port-pips');
const starPips = byId<HTMLElement>('star-pips');
const portState = byId<HTMLElement>('port-state');
const starState = byId<HTMLElement>('star-state');
const throttleFill = byId<HTMLElement>('throttle-fill');
const throttleVal = byId<HTMLElement>('throttle-val');
const speedEl = byId<HTMLElement>('duel-speed');
const hdgEl = byId<HTMLElement>('duel-hdg');
const vaneEl = byId<HTMLElement>('sea-vane');
const fireCharge = byId<HTMLElement>('fire-charge');
const fireChargeFill = byId<HTMLElement>('fire-charge-fill');
const fireChargeLabel = byId<HTMLElement>('fire-charge-label');
const enemyMarker = byId<HTMLElement>('enemy-marker');
const enemyMarkerDist = byId<HTMLElement>('enemy-marker-dist');
const enemyArrow = byId<HTMLElement>('enemy-arrow');
const duelHulls = document.querySelector<HTMLElement>('.duel-hulls');
const duelBottom = document.querySelector<HTMLElement>('.duel-bottom');
const overlayLayer = byId<HTMLElement>('quickOverlayLayer');
const panels: Record<string, HTMLElement> = {
  preflight: byId('qmPreflight'),
  queue: byId('qmQueue'),
  matched: byId('qmMatched'),
  countdown: byId('qmCountdown'),
  result: byId('qmResult'),
  error: byId('qmError'),
  rotate: byId('qmRotate'),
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
const selfTitle = byId<HTMLElement>('qmSelfTitle');
const foeTitle = byId<HTMLElement>('qmFoeTitle');
const rivalPill = byId<HTMLElement>('qmRivalPill');
const rivalPillFlag = byId<HTMLCanvasElement>('qmRivalPillFlag');
const rivalPillName = byId<HTMLElement>('qmRivalPillName');
const rivalPillRegion = byId<HTMLElement>('qmRivalPillRegion');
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
let ownCallsign = '';
let rivalCallsign = '';
let rivalRegion = 'XX';
let flagAtlas: FlagAtlas | null = null;
let pillNameCache = '';
let pillRegionCache = '';
let pillFlagKey = '';
let pillSizeW = 0;
let pillSizeH = 0;
let pillLayoutKey = '';
let pillPadL = 8;
let pillPadR = 8;
let pillPadB = 8;
let pillTopBarBottom = 0;
let pillShipsBottom = 0;
let pillBottomTop = 0;
let pillTouchTop = 0;
let pillHintTop = 0;
let pillLastLeft = NaN;
let pillLastTop = NaN;
let pillLastDistance = NaN;
let pillLastReduced = false;
let ghostOffered = false;
let leaveConfirmOpen = false;
let activePanel: string | null = null;
let announceKey = '';
let toastUntil = 0;
let lastFocusOutside: HTMLElement | null = null;
let away = false;
let awayConceded = false;
let windowFocused = true;
let blurTimer: number | null = null;
let awayReason: 'blur' | 'portrait' | null = null;
let touchCapable = false;
let rotateActive = false;
let pillText = '';
let cooldownReadyAnnounced = false;
let relaxAnnounced = false;
let ghostAnnounced = false;
let camMode: 'chase' | 'wide' | 'tactical' = 'chase';
let camLook = 0;
let camZoom = 1;
let chargeReadySent = false;

const coarseQuery = window.matchMedia('(pointer: coarse)');
const fineQuery = window.matchMedia('(any-pointer: fine)');
const portraitQuery = window.matchMedia('(orientation: portrait)');
const lobby = new LobbySocket();
const room = new RoomSocket();
const input = new LocalInput({
  isRacing: () => fsm.phase === 'racing' && !away && !document.hidden,
  onCameraCycle: () => cycleCamera(),
  onCameraReset: () => resetCameraChase(),
});
input.bindButtons(document);
const audio = new GameAudio();

function applyQuickAudioPrefs(): void {
  try {
    const prefs = readQuickAudioPrefs();
    audio.setVolume(prefs.volume / 100);
    audio.setMuted(prefs.muted);
  } catch {
    // audio prefs are best-effort and must never block boot
  }
}
applyQuickAudioPrefs();

function computeTouchCapable(): boolean {
  const coarse = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  const fine = typeof window.matchMedia === 'function' && window.matchMedia('(any-pointer: fine)').matches;
  // QSB-17: a touchscreen laptop has fine pointer + maxTouchPoints > 0; keep desktop UI there.
  return coarse || (!fine && (navigator.maxTouchPoints ?? 0) > 0);
}

function isTouchPortrait(): boolean {
  return touchCapable && (portraitQuery.matches || window.innerHeight > window.innerWidth);
}

function syncDeviceUi(): void {
  const next = computeTouchCapable();
  if (next !== touchCapable) {
    touchCapable = next;
    input.clear();
  }
  document.body.classList.toggle('touch-input', touchCapable);
  touchEl.hidden = !touchCapable;
  hintEl.hidden = touchCapable;
  if (helpKb) helpKb.hidden = touchCapable;
  if (helpTouch) helpTouch.hidden = !touchCapable;
  input.refreshUi();
}

function setStartLinksBlocked(blocked: boolean): void {
  for (const a of startLinks) {
    if (blocked) {
      a.setAttribute('aria-disabled', 'true');
      a.setAttribute('tabindex', '-1');
    } else {
      a.removeAttribute('aria-disabled');
      a.removeAttribute('tabindex');
    }
  }
}

function applyPreflightGate(blocked: boolean): void {
  rotateNote.hidden = !blocked;
  setStartLinksBlocked(blocked);
  if (blocked) {
    const ae = document.activeElement as HTMLElement | null;
    const inPreflight = ae !== null && panels.preflight.contains(ae);
    if (!inPreflight || ae === findBtn || startLinks.includes(ae)) {
      preflightTitle.tabIndex = -1;
      preflightTitle.focus();
    }
  }
}

for (const a of startLinks) {
  a.addEventListener('click', (e) => {
    if (isTouchPortrait()) e.preventDefault();
  }, { capture: true });
  a.addEventListener('keydown', (e) => {
    if (isTouchPortrait() && (e.key === 'Enter' || e.code === 'Enter')) e.preventDefault();
  }, { capture: true });
}

interface WakeLockLike {
  released?: boolean;
  release?: () => Promise<void>;
  addEventListener?: (type: string, listener: () => void) => void;
}

let wakeLock: WakeLockLike | null = null;
let wakeLockPending = false;
let wakeLockEpoch = 0;

function startAudio(): void {
  try {
    applyQuickAudioPrefs();
    audio.start();
    audio.sync();
  } catch {
    // audio is best-effort and must never block matchmaking
  }
}

async function acquireWakeLock(): Promise<void> {
  if (wakeLock || wakeLockPending || document.hidden) return;
  if (fsm.phase !== 'countdown' && fsm.phase !== 'racing') return;
  wakeLockPending = true;
  const epoch = wakeLockEpoch;
  let retry = false;
  try {
    const nav = navigator as Navigator & { wakeLock?: { request: (t: string) => Promise<WakeLockLike> } };
    const wl = await nav.wakeLock?.request('screen');
    if (!wl || wl.released === true) return;
    if (epoch !== wakeLockEpoch || document.hidden || (fsm.phase !== 'countdown' && fsm.phase !== 'racing')) {
      try { await wl.release?.(); } catch { /* ignore */ }
      if (epoch !== wakeLockEpoch && !document.hidden && (fsm.phase === 'countdown' || fsm.phase === 'racing')) retry = true;
      return;
    }
    wakeLock = wl;
    try {
      wl.addEventListener?.('release', () => {
        if (wakeLock === wl) wakeLock = null;
      });
    } catch {
      // ignore
    }
  } catch {
    // unsupported/denied: copy still warns the player to keep the screen on.
    // A rejected in-flight request after a release/epoch change still retries if the session is active.
    if (epoch !== wakeLockEpoch && !document.hidden && (fsm.phase === 'countdown' || fsm.phase === 'racing')) retry = true;
  } finally {
    wakeLockPending = false;
    if (retry) void acquireWakeLock();
  }
}

function releaseWakeLock(): void {
  wakeLockEpoch++;
  const wl = wakeLock;
  wakeLock = null;
  if (!wl) return;
  try {
    const pending = wl.release?.();
    if (pending && typeof pending.catch === 'function') pending.catch(() => {});
  } catch {
    // ignore
  }
}

const runtimeTimers = new Map<TimerId, { handle: number; deadline: number; gen?: number }>();
let inputSeq = 0;
let fireSeq = 0;
let guestTick = 0;
let lastSnapAt = 0;
let lastTick = 0;
let lastRttMs = 0;
let roomGen = 0;
let pingId = 0;
let pendingPing: { id: number; at: number } | null = null;
let lastQueueMs = 0;
let dropped = 0;
let inputsSeen = 0;
let hostFinishSent = false;
let sinkDoneDispatched = false;
let viewResetDone = false;
let peerWasJoined = false;
let fxQueue: QueuedFx[] = [];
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
  const name = rivalCallsign ? `Rival · ${rivalCallsign}` : 'Rival';
  return `${name} · approx. ${regionLabel(rivalRegion)}`;
}

function validRegionCode(raw: string): string | null {
  const c = raw.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(c) && c !== 'XX' && c !== 'T1' ? c : null;
}

function ownFlagCode(): string | null {
  return regionHidden ? null : flagCode(ownRegion);
}

function rivalFlagCode(): string | null {
  return flagCode(rivalRegion);
}

function syncIdentityText(): void {
  selfTitle.textContent = ownCallsign ? `YOU · ${ownCallsign}` : 'YOU';
  foeTitle.textContent = rivalCallsign ? `RIVAL · ${rivalCallsign}` : 'RIVAL';
  selfBlock.setAttribute('aria-label', ownCallsign ? `Your ship: ${ownCallsign}` : 'Your ship');
  foeBlock.setAttribute(
    'aria-label',
    rivalCallsign ? `Rival ship: ${rivalCallsign}, approx. ${regionLabel(rivalRegion)}` : 'Rival ship',
  );
}

function applyIdentityToView(): void {
  view?.setIdentity(ownCallsign, rivalCallsign, ownFlagCode(), rivalFlagCode());
}

function syncPillFlag(): void {
  if (!flagAtlas) {
    if (!rivalPillFlag.hidden) rivalPillFlag.hidden = true;
    pillFlagKey = '';
    return;
  }
  const code = rivalFlagCode();
  const key = `${code ?? 'XX'}:${rivalCallsign}`;
  if (pillFlagKey !== key) {
    const drawn = drawFlagIcon(rivalPillFlag, flagAtlas, code);
    pillFlagKey = drawn ? key : 'fail';
    if (!drawn) {
      if (!rivalPillFlag.hidden) rivalPillFlag.hidden = true;
      return;
    }
  }
  if (pillFlagKey === 'fail') return;
  if (rivalPillFlag.hidden) rivalPillFlag.hidden = false;
}

function hideRivalPill(): void {
  if (!rivalPill.hidden) rivalPill.hidden = true;
}

let pillGeometryWatched = false;
function invalidatePillGeometry(): void {
  pillLayoutKey = '';
}

function observePillGeometry(): void {
  if (pillGeometryWatched) return;
  pillGeometryWatched = true;
  if (typeof ResizeObserver === 'function') {
    const ro = new ResizeObserver(invalidatePillGeometry);
    for (const el of [onlineTop, duelHulls, duelBottom, touchEl, hintEl]) {
      if (el) ro.observe(el);
    }
  }
  window.addEventListener('resize', invalidatePillGeometry);
  window.addEventListener('orientationchange', invalidatePillGeometry);
  window.visualViewport?.addEventListener('resize', invalidatePillGeometry);
}

function updateRivalPill(): void {
  const allowed =
    (fsm.phase === 'racing' || fsm.phase === 'sinking') &&
    activePanel === null &&
    !leaveConfirmOpen &&
    !rotateActive &&
    !away &&
    !document.hidden &&
    view !== null &&
    rivalCallsign.length > 0;
  const m = allowed && view ? view.projectRivalMast() : null;
  if (!allowed || !m || !m.visible || !m.infront || m.dead || m.sinkT > 0.4) {
    hideRivalPill();
    return;
  }
  const code = validRegionCode(rivalRegion);
  const shortRegion = window.innerWidth < 640 && code ? code : regionLabel(rivalRegion);
  const regionText = `approx. ${shortRegion}`;
  if (pillNameCache !== rivalCallsign) {
    rivalPillName.textContent = rivalCallsign;
    pillNameCache = rivalCallsign;
  }
  if (pillRegionCache !== regionText) {
    rivalPillRegion.textContent = regionText;
    pillRegionCache = regionText;
  }
  syncPillFlag();
  if (rivalPill.hidden) rivalPill.hidden = false;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const tight = vh <= 380;
  const edge = tight ? 1 : 4;
  const gapV = tight ? 1 : 4;
  const layoutKey = `${vw}x${vh}|${touchCapable ? 1 : 0}|${touchEl.hidden ? 0 : 1}|${hintEl.hidden ? 0 : 1}|${rivalCallsign}|${regionText}|${flagAtlas ? 1 : 0}`;
  if (pillLayoutKey !== layoutKey) {
    pillLayoutKey = layoutKey;
    pillSizeW = rivalPill.offsetWidth;
    pillSizeH = rivalPill.offsetHeight;
    const topStyle = getComputedStyle(onlineTop);
    pillPadL = parseFloat(topStyle.left) || 8;
    pillPadR = parseFloat(topStyle.right) || 8;
    pillPadB = 8;
    const topStrip = onlineTop.getBoundingClientRect();
    const hullsBar = duelHulls?.getBoundingClientRect();
    const bottomBar = duelBottom?.getBoundingClientRect();
    const leaveRect = leaveBtn.getBoundingClientRect();
    let touchTop = 0;
    if (touchCapable && !touchEl.hidden) {
      let minTop = Infinity;
      for (const node of touchEl.querySelectorAll<HTMLElement>('.touch-btn, .touch-throttle-slider')) {
        const r = node.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) minTop = Math.min(minTop, r.top);
      }
      if (Number.isFinite(minTop)) touchTop = minTop;
    }
    const hintRect = !hintEl.hidden ? hintEl.getBoundingClientRect() : null;
    pillTopBarBottom = Math.max(topStrip ? topStrip.bottom : 0, leaveRect.bottom);
    pillShipsBottom = hullsBar ? hullsBar.bottom : pillTopBarBottom;
    pillBottomTop = bottomBar && bottomBar.height > 0 ? bottomBar.top : 0;
    pillTouchTop = touchTop;
    pillHintTop = hintRect && hintRect.height > 0 ? hintRect.top : 0;
  }
  const w = pillSizeW;
  const h = pillSizeH;
  if (w <= 0 || h <= 0) {
    hideRivalPill();
    return;
  }
  const minLeft = pillPadL + edge;
  const maxLeft = vw - pillPadR - edge - w;
  const minTop = Math.max(pillTopBarBottom, pillShipsBottom) + (tight ? 1 : 6);
  let bottomLimit = vh - pillPadB - edge;
  if (pillBottomTop > 0) bottomLimit = Math.min(bottomLimit, pillBottomTop - gapV);
  if (pillTouchTop > 0) bottomLimit = Math.min(bottomLimit, pillTouchTop - gapV);
  if (pillHintTop > 0) bottomLimit = Math.min(bottomLimit, pillHintTop - gapV);
  const maxTop = bottomLimit - h;
  if (maxLeft < minLeft || maxTop < minTop) {
    hideRivalPill();
    return;
  }
  let left = Math.max(minLeft, Math.min(maxLeft, m.x - w / 2));
  let top = Math.max(minTop, Math.min(maxTop, m.y - h - (tight ? 1 : 8)));
  const leftPx = Math.round(left);
  const topPx = Math.round(top);
  if (leftPx !== pillLastLeft) {
    rivalPill.style.left = `${leftPx}px`;
    pillLastLeft = leftPx;
  }
  if (topPx !== pillLastTop) {
    rivalPill.style.top = `${topPx}px`;
    pillLastTop = topPx;
  }
  const reduced = view?.reducedMotion ?? false;
  if (reduced) {
    if (!pillLastReduced) {
      rivalPill.style.transform = '';
      rivalPill.style.opacity = '';
      pillLastReduced = true;
      pillLastDistance = NaN;
    }
  } else if (pillLastReduced || !Number.isFinite(pillLastDistance) || Math.abs(m.distance - pillLastDistance) >= 0.5) {
    const t = Math.max(0, Math.min(1, (m.distance - 70) / 260));
    rivalPill.style.transform = `scale(${(1 - 0.12 * t).toFixed(3)})`;
    rivalPill.style.opacity = (1 - 0.15 * t).toFixed(3);
    pillLastReduced = false;
    pillLastDistance = m.distance;
  }
}

function setOwnRegionUI(): void {
  if (regionHidden) {
    regionLine.textContent = 'Your region text and ship flag: hidden on this screen (your rival still receives the approximate region)';
    regionToggle.textContent = 'SHOW MY REGION ON SCREEN';
    regionToggle.setAttribute('aria-pressed', 'false');
  } else {
    regionLine.textContent = `Your region: approx. ${regionLabel(ownRegion)} (from your connection)`;
    regionToggle.textContent = 'HIDE MY REGION ON SCREEN';
    regionToggle.setAttribute('aria-pressed', 'true');
  }
  regionToggle.setAttribute('aria-label', 'Show my region on screen / hide my region on screen');
}

function resetAnnounce(): void {
  announceKey = '';
  srStatus.textContent = '';
}

function announceOnce(key: string, text: string): void {
  if (!text || announceKey === key) return;
  announceKey = key;
  srStatus.textContent = '';
  window.setTimeout(() => {
    if (announceKey === key) srStatus.textContent = text;
  }, 30);
}

function syncPill(): void {
  const offline = navigator.onLine === false;
  const live = !offline && room.isOpen;
  const text = offline ? 'Offline' : live ? 'Live via relay' : 'Not connected';
  pill.classList.toggle('qm-offline', !live);
  if (pillText !== text) {
    pillText = text;
    pill.textContent = text;
    if (fsm.phase === 'racing') {
      announceOnce('pill|' + text, text === 'Live via relay' ? 'Connected via relay' : text === 'Offline' ? 'Connection offline' : 'Relay connection closed');
    }
  }
}

function showToast(text: string, ms = 2600): void {
  if (!text) {
    toastEl.hidden = true;
    toastEl.textContent = '';
    toastUntil = 0;
    return;
  }
  // Expose the live region before mutating its text so screen readers announce it reliably.
  toastEl.hidden = false;
  toastEl.textContent = text;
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

function armRuntime(id: TimerId, delayMs: number, deadlineAt: number, gen?: number): void {
  const attempt = fsm.attemptId;
  const delay = Math.max(0, Math.ceil(delayMs));
  const handle = window.setTimeout(() => {
    if (runtimeTimers.get(id)?.handle !== handle) return;
    runtimeTimers.delete(id);
    if (fsm.attemptId !== attempt) return;
    dispatch({ t: 'timerFired', id, attemptId: fsm.attemptId, gen });
    if (fsm.phase === 'queued') {
      if (id === 'poll' || id === 'ghostOffer') renderUI();
    }
  }, delay);
  setTimer(id, handle, deadlineAt);
  const stored = runtimeTimers.get(id);
  if (stored) stored.gen = gen;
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
    leaveConfirmOpen = false;
    resetAnnounce();
    if (fsm.phase !== 'countdown' && fsm.phase !== 'racing') {
      rotateActive = false;
      if (awayReason === 'portrait') clearBlurTimer();
    }
    if (fsm.phase === 'countdown') onCountdownEnter();
    if (fsm.phase === 'countdown' || fsm.phase === 'racing') void acquireWakeLock();
    if (fsm.phase === 'racing') {
      awayConceded = false;
      away = false;
      input.clearFire();
      chargeReadySent = false;
      if (isTouchPortrait()) {
        if (awayReason !== 'portrait') clearBlurTimer();
        rotateActive = true;
        input.clear();
        armAwayGrace('portrait');
      } else if (awayReason === 'portrait' || windowFocused) {
        clearBlurTimer();
      }
    }
    if (fsm.phase === 'sinking') {
      sinkDoneDispatched = false;
      input.clear();
      try { audio.sinking(2.2); } catch { /* ignore */ }
    }
    if (before === 'racing' && fsm.phase !== 'racing') {
      input.clear();
      chargeReadySent = false;
      fireCharge.hidden = true;
      fireCharge.classList.remove('ready');
      enemyMarker.hidden = true;
      enemyArrow.hidden = true;
    }
    if (fsm.phase === 'result') {
      cooldownReadyAnnounced = false;
      fxQueue = [];
      releaseWakeLock();
      try { audio.stinger(fsm.outcome?.result === 'victory'); } catch { /* ignore */ }
    }
    if (fsm.phase === 'preflight' || fsm.phase === 'idle') releaseWakeLock();
    if (before === 'racing' || before === 'countdown') stopGuestInput();
  }
  applyEffects(res.effects);
  syncPill();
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
          onClose: (code, reason, intentional) => {
            if (intentional || fsm.attemptId !== attempt) return;
            const phase = fsm.phase;
            if (reason === 'daily_limit') {
              dispatch({ t: 'lobbyError', code: 'daily_limit', attemptId: attempt });
              return;
            }
            dispatch({ t: 'lobbyError', closeCode: code, attemptId: attempt });
            if (phase === 'connecting' || phase === 'queued') maybeDailyLimit(fsm.attemptId);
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
        dispatch({ t: 'openRoom', attemptId: attempt });
        break;
      }
      case 'connectRoom': {
        if (!creds) {
          dispatch({ t: 'roomError', code: 'relay_unavailable' });
          break;
        }
        const c = creds;
        roomGen++;
        room.open(c, {
          onOpen: () => {
            if (fsm.attemptId !== attempt) return;
            dispatch({ t: 'roomOpened', attemptId: attempt });
            syncPill();
          },
          onMessage: (raw) => {
            if (fsm.attemptId !== attempt) return;
            handleRoomFrame(raw, attempt, c);
          },
          onClose: (code, _reason, intentional) => {
            pendingPing = null;
            syncPill();
            if (intentional || fsm.attemptId !== attempt) return;
            creds = null;
            if (fsm.phase === 'roomConnecting' || fsm.phase === 'countdown' || fsm.phase === 'racing') {
              dispatch({ t: 'roomError', closeCode: code, attemptId: attempt });
            }
          },
        });
        break;
      }
      case 'closeRoom': {
        if (room.isOpen && (e.bye === true || fsm.phase !== 'result')) room.send({ v: 1, t: 'ctrl', c: 'bye' });
        room.close(1000, 'bye');
        roomGen++;
        creds = null;
        pendingPing = null;
        syncPill();
        break;
      }
      case 'sendRoom': {
        if (!room.send(e.msg)) dropped++;
        if ((e.msg as { c?: string }).c === 'finish') hostFinishSent = true;
        break;
      }
      case 'armTimer': {
        armRuntime(e.id, e.delayMs, e.deadlineAt, e.gen);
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
          if (!ghostAnnounced) {
            ghostAnnounced = true;
            announceOnce('ghost-offer', 'Storm ghost available');
          }
          renderUI();
        }
        break;
      }
    }
  }
}

function onNotify(code: QuickErrorCode): void {
  if (code === 'peer_idle') {
    showToast(PEER_IDLE_TEXT, 3200);
  } else if (code === 'cooldown') {
    showToast(ERROR_COPY.cooldown);
  } else if (code !== 'queue_timeout' && code !== 'peer_left' && fsm.error !== code) {
    // Error panels announce the same copy through qmSrStatus; skip the toast so live regions do not double-announce.
    showToast(ERROR_COPY[code] ?? ERROR_COPY.network);
  }
}

function onCountdownEnter(): void {
  countdownAnnounced = false;
  input.resetInputState();
  resetCameraState();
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
  applyCamera();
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
    if (fsm.phase !== 'queued' || fsm.attemptId !== attempt) return;
    if (!ownRegion || ownRegion === 'XX') ownRegion = msg.region;
    renderUI();
  } else if (msg.t === 'matched') {
    if (fsm.phase !== 'queued' || fsm.attemptId !== attempt) return;
    seed = (msg.seed & 0x7fffffff) || 1;
    creds = msg;
    rivalRegion = msg.peerRegion;
    const [hostCs, guestCs] = matchCallsigns(seed);
    ownCallsign = msg.role === 'host' ? hostCs : guestCs;
    rivalCallsign = msg.role === 'host' ? guestCs : hostCs;
    pillNameCache = '';
    pillRegionCache = '';
    pillFlagKey = '';
    if (view) {
      view.dispose();
      view = null;
    }
    {
      try {
        view = new QuickView(canvas, seed);
        view.setAudio({
          cannon: (power, dist, double) => audio.cannon(power, dist, double),
          splash: (impact, dist) => audio.splash(impact ?? 1, dist),
          hitWood: (power, dist, rake) => audio.hitWood(power, dist, rake),
          reefHit: (power, dist) => audio.reefHit(power, dist),
          lightningWarn: (duration) => audio.lightningWarn(duration),
          lightningStrike: (dist) => audio.lightningStrike(dist),
        });
        view.setFlagAtlas(flagAtlas);
        view.setIdentity(ownCallsign, rivalCallsign, ownFlagCode(), rivalFlagCode());
        syncPillFlag();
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
    pendingPing = null;
    lastRttMs = 0;
    lastPingSentAt = 0;
    awayConceded = false;
    away = false;
    clearBlurTimer();
    relaxAnnounced = false;
    ghostAnnounced = false;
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
    if (fsm.phase !== 'connecting' && fsm.phase !== 'queued') return;
    const code: QuickErrorCode = msg.code === 'version' ? 'version_mismatch' : msg.code === 'busy' ? 'busy' : msg.code === 'rate' ? 'rate_limited' : msg.code === 'unavailable' ? 'relay_unavailable' : 'network';
    dispatch({ t: 'lobbyError', code, attemptId: attempt });
    if (code === 'relay_unavailable') maybeDailyLimit(fsm.attemptId);
  }
}

// Browser WebSockets cannot read an HTTP 503 body; when the lobby is rejected while the daily cap
// is exhausted, /api/stats is the source of truth for the daily_limit error panel.
function maybeDailyLimit(attempt: number): void {
  // Bypass the Worker's 10 s stats cache so a just-consumed last slot is classified reliably.
  // A throttled fresh probe fails closed (503); retry briefly until the Worker's window passes.
  const deadline = Date.now() + 6000;
  const check = (): void => {
    void probeStats(true).then((stats) => {
      if (fsm.attemptId !== attempt || fsm.phase !== 'preflight' || fsm.error === null) return;
      if (stats) {
        if (stats.remainingToday !== 0) return;
        dispatch({ t: 'preflightFail', code: 'daily_limit' });
        renderUI();
        return;
      }
      if (Date.now() < deadline) setTimeout(check, 500);
    });
  };
  check();
}

function codeFromError(msg: string): QuickErrorCode {
  if (msg === 'version') return 'version_mismatch';
  if (msg === 'busy') return 'busy';
  if (msg === 'rate') return 'rate_limited';
  if (msg === 'unavailable') return 'relay_unavailable';
  return 'network';
}

function handleRoomFrame(raw: string, attempt: number, c: MatchedMsg): void {
  const badRoomFrame = (): void => {
    if (fsm.phase !== 'racing' && fsm.phase !== 'sinking') dispatch({ t: 'roomError', code: 'network', attemptId: attempt });
  };
  const parsed = parseJsonFrame(raw, DEFAULT_CONFIG.maxFrameBytes);
  if (!parsed.ok) {
    badRoomFrame();
    return;
  }
  const obj = parsed.value;
  const t = obj.t;
  const isCtrl = t === 'ctrl' && obj.c === 'stop';
  if (t === 'peer' || t === 'error' || isCtrl) {
    const srv = validateRoomServerMsg(obj);
    if (!srv.ok) {
      badRoomFrame();
      return;
    }
    const msg = srv.value;
    if (msg.t === 'peer') {
      if (msg.joined) {
        peerWasJoined = true;
        if (fsm.role === 'guest' && fsm.phase === 'roomConnecting') sendGuestPingNow();
        dispatch({ t: 'peerJoined', attemptId: attempt });
      } else if (peerWasJoined) {
        onPeerLeft();
      }
    } else if (msg.t === 'error') {
      const errCode = codeFromError(msg.code);
      if (errCode !== 'relay_unavailable' && (fsm.phase === 'racing' || fsm.phase === 'sinking')) return;
      dispatch({ t: 'roomError', code: errCode, attemptId: attempt });
    } else {
      dispatch({ t: 'roomError', code: 'relay_unavailable', attemptId: attempt });
    }
    return;
  }
  const peerRole: RoomRole = fsm.role === 'host' ? 'guest' : 'host';
  const val = validateRoomClientMsg(peerRole, obj, DEFAULT_CONFIG);
  if (!val.ok) {
    badRoomFrame();
    return;
  }
  if (fsm.role === 'host') handleHostPeerFrame(val.value, c);
  else handleGuestPeerFrame(val.value, c, attempt);
}

function onPeerLeft(): void {
  creds = null;
  if (fsm.phase === 'racing') {
    if (fsm.role === 'host' && host && !host.finishSent) {
      const fin = host.forceOutcome(0, 'disconnect');
      if (fin) room.send(fin);
    }
    dispatch({ t: 'peerLeft', attemptId: fsm.attemptId });
    room.close(1000, 'peer_left');
    roomGen++;
    syncPill();
  } else {
    dispatch({ t: 'peerLeft', attemptId: fsm.attemptId });
    room.close(1000, 'peer_left');
    roomGen++;
    syncPill();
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
          scheduleRoomClose(60, 'finish');
        }
      }
    } else if (msg.c === 'bye') {
      onPeerLeft();
    } else if (msg.c === 'ping') {
      room.send({ v: 1, t: 'ctrl', c: 'pong', id: msg.id, ts: msg.ts });
    }
  }
}

function handleGuestPeerFrame(msg: ReturnType<typeof validateRoomClientMsg> extends infer R ? R extends { ok: true; value: infer V } ? V : never : never, c: MatchedMsg, attempt: number): void {
  if (msg.t === 'snap') {
    if (!guest) return;
    const v = validateSnap(msg, DEFAULT_CONFIG);
    if (!v.ok) {
      if (fsm.phase !== 'racing' && fsm.phase !== 'sinking') dispatch({ t: 'roomError', code: 'network', attemptId: attempt });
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
    if (fsm.phase !== 'racing' && fsm.phase !== 'sinking') return;
    const v = validateEv(msg, DEFAULT_CONFIG);
    if (!v.ok) return;
    const decoded = guest.onEvents(v.value, DEFAULT_CONFIG);
    for (const ev of decoded) fxQueue = enqueueFx(fxQueue, ev, performance.now());
    return;
  }
  if (msg.t === 'ctrl') {
    if (msg.c === 'start') {
      if (msg.seed !== ((c.seed & 0x7fffffff) || 1) || msg.rulesetHash !== RULESET_HASH || msg.tick !== 0 || msg.countdownTicks !== 90 || msg.hostSlot !== 0) {
        if (fsm.phase !== 'racing' && fsm.phase !== 'sinking') dispatch({ t: 'roomError', code: 'version_mismatch', attemptId: attempt });
        return;
      }
      if (fsm.phase === 'roomConnecting' && fsm.role === 'guest') {
        if (!guest) guest = new GuestSession({ seed, predictSelf: true, cfg: DEFAULT_CONFIG });
        const rtt = lastRttMs > 0 ? lastRttMs : pendingPing ? Math.max(0, performance.now() - pendingPing.at) : 0;
        dispatch({ t: 'startReceived', countdownMs: guestCountdownMsForRtt(rtt, DEFAULT_CONFIG.countdownMs), attemptId: attempt });
      }
    } else if (msg.c === 'finish') {
      onGuestFinish(msg.winner, msg.reason, msg.tick, attempt);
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

function onGuestFinish(winner: OutcomeWinner, reason: OutcomeReason, tick: number, attempt: number): void {
  if (fsm.attemptId !== attempt) return;
  const invalidSemantic = winner === 'draw' && (reason === 'surrender' || reason === 'disconnect' || reason === 'idle');
  if (!Number.isSafeInteger(tick) || tick < 0 || invalidSemantic || fsm.outcome !== null) return;
  if (fsm.phase !== 'racing') return;
  if (guest) guest.outcome = { winner, reason, tick };
  outcomeT = 0;
  room.close(1000, 'finish');
  roomGen++;
  creds = null;
  dispatch({ t: 'finishReceived', winner, reason, tick, attemptId: attempt });
}

// ---------- UI ----------
function setPanel(name: string | null): void {
  if (activePanel === name) return;
  const prev = activePanel;
  if (name !== null && prev === null) {
    const ae = document.activeElement;
    if (ae instanceof HTMLElement && ae !== document.body && !overlayLayer.contains(ae)) lastFocusOutside = ae;
  }
  activePanel = name;
  for (const [k, el] of Object.entries(panels)) el.hidden = k !== name;
  const modal = name !== null;
  overlayLayer.style.pointerEvents = name ? 'auto' : 'none';
  hud.inert = modal;
  canvas.inert = modal;
  if (modal) input.clear();
  if (name) {
    const el = panels[name]!;
    const heading = el.querySelector<HTMLElement>('h2');
    if (heading) {
      heading.tabIndex = -1;
      heading.focus();
    } else {
      el.querySelector<HTMLElement>('.qm-panel')?.focus();
    }
  } else {
    const target = lastFocusOutside;
    lastFocusOutside = null;
    if (target && target.isConnected && !target.hidden) target.focus();
  }
}

function queueElapsedMs(now: number): number {
  return fsm.queueStartedAt !== null ? Math.max(0, now - fsm.queueStartedAt) : 0;
}

function fmtElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function resetCameraState(): void {
  camMode = 'chase';
  camLook = 0;
  camZoom = 1;
}

function applyCamera(): void {
  view?.setCamera(camMode, camLook, camZoom);
}

function cycleCamera(): void {
  if (fsm.phase !== 'racing' || away || document.hidden) return;
  const order: Array<'chase' | 'wide' | 'tactical'> = ['chase', 'wide', 'tactical'];
  camMode = order[(order.indexOf(camMode) + 1) % order.length];
  applyCamera();
  showToast(`CAMERA: ${camMode.toUpperCase()}`);
}

function resetCameraChase(): void {
  if (fsm.phase !== 'racing' || away || document.hidden) return;
  camMode = 'chase';
  camLook = 0;
  camZoom = 1;
  applyCamera();
  showToast('CAMERA: CHASE');
}

function renderUI(): void {
  setOwnRegionUI();
  syncIdentityText();
  const now = performance.now();
  const phase = fsm.phase;
  if (phase !== 'racing' && phase !== 'sinking') hideRivalPill();
  pill.hidden = !(phase === 'racing' || phase === 'sinking');
  const portrait = isTouchPortrait();
  const showHud = phase === 'countdown' || phase === 'racing' || phase === 'sinking';
  hud.hidden = !showHud;

  if (rotateActive && phase === 'racing') {
    rotateText.textContent = 'Rotate your device to landscape to continue. You will concede in 3 seconds if it stays upright.';
    setPanel('rotate');
    return;
  }
  if (leaveConfirmOpen) {
    setPanel('leave');
    return;
  }
  if (phase === 'idle' || phase === 'preflight') {
    if (fsm.error) {
      applyPreflightGate(false);
      errorTitle.textContent = errorPanelTitle(fsm.error);
      errorText.textContent = ERROR_COPY[fsm.error] ?? ERROR_COPY.relay_unavailable;
      errorRetry.textContent = errorRetryLabel(fsm.error);
      setPanel('error');
      announceOnce(`error|${fsm.attemptId}|${fsm.error}`, errorText.textContent);
    } else {
      applyPreflightGate(portrait);
      relayStatus.textContent = !healthChecked ? 'Checking relay…' : health.healthy ? HEALTHY_LABEL : UNHEALTHY_LABEL;
      findBtn.disabled = searching || portrait;
      findBtn.textContent = searching ? 'CHECKING RELAY…' : health.healthy ? 'FIND RIVAL' : 'TRY AGAIN';
      setPanel('preflight');
      announceOnce('preflight|' + (healthChecked ? (health.healthy ? 'ok' : 'down') : 'check'), 'Broadside Quick Match preflight');
    }
    return;
  }
  if (phase === 'connecting') {
    applyPreflightGate(portrait);
    relayStatus.textContent = 'Connecting to relay…';
    findBtn.disabled = true;
    setPanel('preflight');
    announceOnce('connecting', 'Connecting to relay');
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
    if (relaxed && !relaxAnnounced) {
      relaxAnnounced = true;
      announceOnce('queue-relaxed', queueStatus.textContent);
    } else if (!relaxed) {
      announceOnce('queue-searching', queueStatus.textContent);
    }
    return;
  }
  if (phase === 'matched' || phase === 'roomConnecting') {
    rivalLabel.textContent = rivalCopy();
    connectStatus.textContent = phase === 'matched' ? 'Preparing the match…' : 'Opening the relay room…';
    setPanel('matched');
    announceOnce(`matched|${fsm.attemptId}`, 'Matched. ' + rivalCopy());
    return;
  }
  if (phase === 'countdown') {
    const deadline = runtimeTimers.get('countdown')?.deadline;
    const left = deadline ? Math.max(0, deadline - now) : 0;
    countdownText.textContent = String(Math.max(1, Math.ceil(left / 500)));
    setPanel('countdown');
    if (!countdownAnnounced) {
      countdownAnnounced = true;
      announceOnce(`countdown|${fsm.attemptId}`, 'Match starting');
    }
    return;
  }
  if (phase === 'racing') {
    setPanel(null);
    pill.hidden = false;
    syncPill();
    return;
  }
  if (phase === 'sinking') {
    setPanel(null);
    pill.hidden = false;
    syncPill();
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
    announceOnce(`result|${fsm.attemptId}`, resultTitle.textContent + ' ' + resultDetail.textContent);
    return;
  }
  setPanel(null);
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
    const relaxed = elapsed >= DEFAULT_CONFIG.relaxAfterMs;
    queueStatus.textContent = relaxed ? 'Opening the search to all regions…' : 'Looking for a stranger in another region…';
    queueTimer.textContent = fmtElapsed(elapsed);
    const showGhost = ghostOffered || elapsed >= DEFAULT_CONFIG.ghostOfferMs;
    ghostBtn.hidden = !showGhost;
    ghostNote.hidden = !showGhost;
    if (relaxed && !relaxAnnounced) {
      relaxAnnounced = true;
      announceOnce('queue-relaxed', queueStatus.textContent);
    }
    if (showGhost && !ghostAnnounced) {
      ghostAnnounced = true;
      announceOnce('ghost-offer', 'Storm ghost available');
    }
  }
  if (phase === 'result') {
    const cdDeadline = runtimeTimers.get('requeueCooldown')?.deadline;
    const cdLeft = cdDeadline ? Math.max(0, cdDeadline - now) : 0;
    newRivalBtn.disabled = cdLeft > 0;
    newRivalBtn.textContent = cdLeft > 0 ? `FIND NEW RIVAL (${Math.ceil(cdLeft / 1000)}s)` : 'FIND NEW RIVAL';
    if (cdLeft <= 0 && !cooldownReadyAnnounced) {
      cooldownReadyAnnounced = true;
      announceOnce(`cooldown-ready|${fsm.attemptId}`, 'Ready to search again');
    }
  }
  if (phase === 'racing') syncPill();
  if (phase === 'preflight' && activePanel === 'preflight') {
    relayStatus.textContent = !healthChecked ? 'Checking relay…' : health.healthy ? HEALTHY_LABEL : UNHEALTHY_LABEL;
    findBtn.disabled = searching || isTouchPortrait();
    findBtn.textContent = searching ? 'CHECKING RELAY…' : health.healthy ? 'FIND RIVAL' : 'TRY AGAIN';
  }
  const v = view;
  const frame = v?.getFrame() ?? null;
  const model = v?.hud(frame) ?? null;
  if (model && v) {
    const timer = phase === 'countdown' ? `COUNTDOWN ${Math.max(1, Math.ceil(((runtimeTimers.get('countdown')?.deadline ?? now) - now) / 500))}` : `${(model.timeLeftMs / 1000).toFixed(1)}s`;
    timerEl.textContent = timer;

    const selfHullPct = Math.max(0, (model.self.hull / (model.self.hullMax || 100)) * 100);
    const foeHullPct = Math.max(0, (model.foe.hull / (model.foe.hullMax || 100)) * 100);
    selfHullFill.style.width = `${selfHullPct}%`;
    foeHullFill.style.width = `${foeHullPct}%`;
    selfHullFill.classList.toggle('low', model.self.lowHull);
    foeHullFill.classList.toggle('low', model.foe.lowHull);
    selfHullNum.textContent = String(Math.max(0, Math.round(model.self.hull)));
    foeHullNum.textContent = String(Math.max(0, Math.round(model.foe.hull)));

    const doubleReload = v.doubleReloadForSelf();
    const hud = quickBroadsideHud({
      self: {
        x: model.self.x,
        z: model.self.z,
        yaw: model.self.yaw,
        reloadPort: model.self.reloadPort,
        reloadStar: model.self.reloadStar,
      },
      foe: { x: model.foe.x, z: model.foe.z, dead: model.foe.dead },
      doublePort: doubleReload.port,
      doubleStar: doubleReload.star,
    });
    setPips(portPips, hud.port.loaded);
    setPips(starPips, hud.star.loaded);
    portBox.classList.toggle('fire', hud.port.fire);
    starBox.classList.toggle('fire', hud.star.fire);
    portBox.classList.toggle('double-reload', hud.port.doubleReload);
    starBox.classList.toggle('double-reload', hud.star.doubleReload);
    portState.textContent = hud.port.cueText;
    starState.textContent = hud.star.cueText;

    const throttlePct = Math.round(Math.max(0, Math.min(1, input.currentThrottle())) * 100);
    throttleFill.style.width = `${throttlePct}%`;
    throttleVal.textContent = `${throttlePct}%`;
    speedEl.textContent = `${(model.self.speed * 1.94384).toFixed(0)} kn`;
    const hdg = Math.round(((model.self.yaw * 180) / Math.PI + 360) % 360);
    hdgEl.textContent = `HDG ${String(hdg).padStart(3, '0')}°`;
    const fx = Math.sin(model.self.yaw);
    const fz = Math.cos(model.self.yaw);
    const wdx = v.waves.dx[0];
    const wdz = v.waves.dz[0];
    const seaAng = Math.atan2(fz * wdx - fx * wdz, fx * wdx + fz * wdz);
    vaneEl.style.transform = `rotate(${((-seaAng * 180) / Math.PI).toFixed(1)}deg)`;

    const hold = input.fireHoldState();
    const charge = quickChargeHud(
      hold.held && hold.startedAt !== null ? now - hold.startedAt : null,
      {
        held: hold.held && phase === 'racing' && !away && !document.hidden,
        anyLoaded: hud.port.loaded || hud.star.loaded,
        ready: hud.ready,
        inArc: hud.inArc,
        dist: hud.dist,
      },
    );
    fireCharge.hidden = charge.hidden;
    if (charge.hidden) {
      fireCharge.classList.remove('ready');
      chargeReadySent = false;
    } else {
      fireChargeFill.style.width = `${charge.pct}%`;
      fireChargeLabel.textContent = charge.label;
      fireCharge.classList.toggle('ready', charge.ready);
      if (charge.ready && !chargeReadySent) {
        chargeReadySent = true;
        try { audio.chargeReady(); } catch { /* ignore */ }
      }
    }

    const hideFoe = model.foe.dead || phase === 'sinking' || phase === 'result';
    const mk = hideFoe ? null : v.projectFoePoint(13);
    if (mk && mk.visible && !mk.dead) {
      enemyMarker.hidden = false;
      enemyMarker.style.left = `${mk.x}px`;
      enemyMarker.style.top = `${mk.y}px`;
      enemyMarker.classList.toggle('ready', hud.markerReady);
      enemyMarker.classList.toggle('inarc', hud.markerInArc);
      enemyMarker.classList.toggle('farrange', hud.markerFarRange);
      enemyMarkerDist.textContent = hud.markerCue;
    } else {
      enemyMarker.hidden = true;
    }
    const ar = hideFoe ? null : v.projectFoePoint(8);
    if (!ar || ar.dead) {
      enemyArrow.hidden = true;
    } else if (ar.visible) {
      enemyArrow.hidden = true;
    } else {
      enemyArrow.hidden = false;
      enemyArrow.classList.toggle('ready', hud.markerReady);
      enemyArrow.classList.toggle('inarc', hud.markerInArc);
      enemyArrow.classList.toggle('farrange', hud.markerFarRange);
      const w = window.innerWidth;
      const h = window.innerHeight;
      let ax: number;
      let ay: number;
      if (!ar.infront) {
        const rel = v.cameraBearingTo(model.foe.x, model.foe.z);
        ax = rel >= 0 ? 42 : w - 42;
        ay = h * 0.55;
      } else {
        ax = Math.max(42, Math.min(w - 42, ar.x));
        ay = Math.max(42, Math.min(h - 42, ar.y));
      }
      enemyArrow.style.left = `${ax}px`;
      enemyArrow.style.top = `${ay}px`;
      const dx = ax - w / 2;
      const dy = ay - h / 2;
      const deg = (Math.atan2(dx, -dy) * 180) / Math.PI;
      enemyArrow.style.transform = `translate(-50%, -50%) rotate(${deg.toFixed(1)}deg)`;
    }
  } else {
    fireCharge.hidden = true;
    fireCharge.classList.remove('ready');
    chargeReadySent = false;
    enemyMarker.hidden = true;
    enemyArrow.hidden = true;
  }
  if (toastUntil > 0 && now >= toastUntil) {
    toastEl.hidden = true;
    toastEl.textContent = '';
    toastUntil = 0;
  }
  if (debugMode) {
    debugEl.hidden = false;
    debugEl.textContent = JSON.stringify(debugSnapshot().net);
  }
}

function setPips(container: HTMLElement, ready: boolean): void {
  for (const pip of Array.from(container.children)) pip.classList.toggle('ready', ready);
}

// ---------- actions ----------
async function startSearchFlow(): Promise<void> {
  if (searching) return;
  if (isTouchPortrait()) {
    if (fsm.phase === 'preflight') renderUI();
    return;
  }
  searching = true;
  renderUI();
  const [geo, stats] = await Promise.all([probeGeo(), probeStats(false, 1500)]);
  health = geo;
  healthChecked = true;
  ownRegion = geo.country;
  searching = false;
  if (document.hidden) {
    if (fsm.phase === 'preflight') dispatch({ t: 'preflightFail', code: 'interrupted' });
    renderUI();
    return;
  }
  if (isTouchPortrait()) {
    if (fsm.phase === 'preflight') renderUI();
    return;
  }
  if (!geo.healthy) {
    if (fsm.phase === 'preflight') dispatch({ t: 'preflightFail', code: 'relay_unavailable' });
    else dispatch({ t: 'lobbyError', code: 'relay_unavailable' });
    renderUI();
    return;
  }
  if (stats && stats.remainingToday === 0) {
    if (fsm.phase === 'preflight') dispatch({ t: 'preflightFail', code: 'daily_limit' });
    else dispatch({ t: 'lobbyError', code: 'daily_limit' });
    renderUI();
    return;
  }
  if (fsm.phase === 'preflight') {
    ghostOffered = false;
    relaxAnnounced = false;
    ghostAnnounced = false;
    awayConceded = false;
    away = false;
    dispatch({ t: 'startSearch', healthOk: true });
  }
}

function cancelOrLeave(): void {
  if (leaveConfirmOpen) {
    leaveConfirmOpen = false;
  }
  rotateActive = false;
  if (awayReason === 'portrait') clearBlurTimer();
  const fromPanel = fsm.phase !== 'preflight' && fsm.phase !== 'idle';
  if (fsm.phase === 'racing' || fsm.phase === 'sinking') {
    dispatch({ t: 'leave', attemptId: fsm.attemptId });
  } else {
    dispatch({ t: 'cancel', attemptId: fsm.attemptId });
  }
  renderUI();
  if (fromPanel && fsm.phase === 'preflight') {
    if (findBtn.disabled) {
      preflightTitle.tabIndex = -1;
      preflightTitle.focus();
    } else {
      findBtn.focus();
    }
  }
}

function concedeNow(): void {
  leaveConfirmOpen = false;
  if (fsm.phase === 'racing') {
    if (fsm.role === 'guest' && room.isOpen) {
      room.send({ v: 1, t: 'ctrl', c: 'surrender' });
      dispatch({ t: 'surrender' });
      scheduleRoomClose(80, 'surrender');
    } else if (fsm.role === 'host' && host) {
      const fin = host.forceOutcome(1, 'surrender');
      if (fin && room.isOpen) {
        room.send(fin);
        hostFinishSent = true;
      }
      dispatch({ t: 'surrender' });
      scheduleRoomClose(80, 'surrender');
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
  location.href = '/duel?practice=1';
}

function onErrorRetry(): void {
  if (fsm.error === 'version_mismatch') {
    location.reload();
    return;
  }
  if (isTouchPortrait()) {
    dispatch({ t: 'preflightOk' });
    renderUI();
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
  if (isTouchPortrait()) {
    resetMatchObjects();
    dispatch({ t: 'leave' });
    renderUI();
    return;
  }
  requeueBusy = true;
  const [geo, stats] = await Promise.all([probeGeo(), probeStats(false, 1500)]);
  health = geo;
  healthChecked = true;
  ownRegion = geo.country;
  requeueBusy = false;
  if (isTouchPortrait()) {
    resetMatchObjects();
    dispatch({ t: 'leave' });
    renderUI();
    return;
  }
  if (!geo.healthy) {
    resetMatchObjects();
    dispatch({ t: 'leave' });
    dispatch({ t: 'preflightFail', code: 'relay_unavailable' });
    renderUI();
    return;
  }
  if (stats && stats.remainingToday === 0) {
    resetMatchObjects();
    dispatch({ t: 'leave' });
    dispatch({ t: 'preflightFail', code: 'daily_limit' });
    renderUI();
    return;
  }
  ghostOffered = false;
  resetMatchObjects();
  dispatch({ t: 'requeue', attemptId: fsm.attemptId });
  renderUI();
}

function resetMatchObjects(): void {
  host = null;
  guest = null;
  creds = null;
  ownCallsign = '';
  rivalCallsign = '';
  rivalRegion = 'XX';
  pillNameCache = '';
  pillRegionCache = '';
  pillFlagKey = '';
  pillLayoutKey = '';
  pillShipsBottom = 0;
  pillBottomTop = 0;
  pillLastDistance = NaN;
  input.resetInputState();
  resetCameraState();
  hideRivalPill();
  syncIdentityText();
  hostFinishSent = false;
  away = false;
  awayConceded = false;
  cooldownReadyAnnounced = false;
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
findBtn.addEventListener('click', () => {
  if (isTouchPortrait()) return;
  startAudio();
  void startSearchFlow();
});
regionToggle.addEventListener('click', () => {
  regionHidden = !regionHidden;
  storeShowRegionPref(!regionHidden);
  setOwnRegionUI();
  applyIdentityToView();
  announceOnce('region-' + (regionHidden ? 'hidden' : 'shown'), regionHidden ? 'Region and own ship flag hidden on this screen; your rival still receives the approximate region' : 'Region and own ship flag shown on this screen');
});
cancelBtn.addEventListener('click', () => cancelOrLeave());
matchedCancel.addEventListener('click', () => cancelOrLeave());
ghostBtn.addEventListener('click', () => onQueueGhost());
errorRetry.addEventListener('click', () => {
  startAudio();
  onErrorRetry();
});
newRivalBtn.addEventListener('click', () => {
  startAudio();
  void onNewRival();
});
leaveBtn.addEventListener('click', () => openLeaveConfirm());
stayBtn.addEventListener('click', () => {
  leaveConfirmOpen = false;
  renderUI();
  leaveBtn.focus();
});
concedeBtn.addEventListener('click', () => concedeNow());
camBtn.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); });
camResetBtn.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); });
camBtn.addEventListener('click', () => {
  startAudio();
  cycleCamera();
});
camResetBtn.addEventListener('click', () => {
  startAudio();
  resetCameraChase();
});
function openLeaveConfirm(): void {
  if (fsm.phase !== 'racing' && fsm.phase !== 'sinking') {
    cancelOrLeave();
    return;
  }
  leaveConfirmOpen = true;
  renderUI();
}

function clearBlurTimer(): void {
  if (blurTimer !== null) {
    window.clearTimeout(blurTimer);
    blurTimer = null;
  }
  awayReason = null;
}

function bestEffortBye(): void {
  try {
    if (room.isOpen) room.send({ v: 1, t: 'ctrl', c: 'bye' });
    lobby.send({ v: 1, t: 'bye' });
  } catch {
    // best effort
  }
}

function closeSockets(reason: string): void {
  lobby.close(1000, reason);
  room.close(1000, reason);
  roomGen++;
  creds = null;
  pendingPing = null;
  syncPill();
}

function sendGuestPingNow(): void {
  if (!room.isOpen) return;
  const now = performance.now();
  pingId++;
  pendingPing = { id: pingId, at: now };
  lastPingSentAt = now;
  room.send({ v: 1, t: 'ctrl', c: 'ping', id: pingId, ts: Math.round(now) });
}

function scheduleRoomClose(delayMs: number, reason: string, opts: { bye?: boolean } = {}): void {
  const attempt = fsm.attemptId;
  const gen = roomGen;
  window.setTimeout(() => {
    if (fsm.attemptId !== attempt || roomGen !== gen || !room.isOpen) return;
    if (opts.bye) room.send({ v: 1, t: 'ctrl', c: 'bye' });
    room.close(1000, reason);
    roomGen++;
    creds = null;
    pendingPing = null;
    syncPill();
  }, delayMs);
}

function reconcileDeadlines(): void {
  const now = performance.now();
  for (const [id, t] of Array.from(runtimeTimers.entries())) {
    if (now >= t.deadline) {
      clearTimeout(t.handle);
      runtimeTimers.delete(id);
      dispatch({ t: 'timerFired', id, attemptId: fsm.attemptId, gen: t.gen });
    }
  }
}

function awayConcede(source: string): void {
  if (awayConceded || fsm.phase !== 'racing') return;
  awayConceded = true;
  away = true;
  leaveConfirmOpen = false;
  rotateActive = false;
  clearBlurTimer();
  input.clear();
  releaseWakeLock();
  showToast(source === 'portrait' ? 'Rotated upright — conceding' : 'You left the duel — conceding', 2400);
  if (fsm.role === 'guest') {
    if (room.isOpen) room.send({ v: 1, t: 'ctrl', c: 'surrender' });
    dispatch({ t: 'surrender', attemptId: fsm.attemptId });
    if (room.isOpen) scheduleRoomClose(80, 'surrender');
  } else if (fsm.role === 'host') {
    if (host && !hostFinishSent) {
      const fin = host.forceOutcome(1, 'disconnect');
      if (fin) {
        if (room.isOpen && room.send(fin)) hostFinishSent = true;
        dispatch({ t: 'finishReceived', winner: fin.winner, reason: fin.reason, tick: fin.tick, attemptId: fsm.attemptId });
      } else {
        dispatch({ t: 'surrender', attemptId: fsm.attemptId });
      }
    } else {
      dispatch({ t: 'surrender', attemptId: fsm.attemptId });
    }
    if (room.isOpen) scheduleRoomClose(60, source);
  } else {
    dispatch({ t: 'surrender', attemptId: fsm.attemptId });
  }
}

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (rotateActive) return;
    if (leaveConfirmOpen) {
      leaveConfirmOpen = false;
      renderUI();
      leaveBtn.focus();
    } else if (fsm.phase === 'racing') {
      openLeaveConfirm();
    } else if (fsm.phase === 'queued' || fsm.phase === 'roomConnecting' || fsm.phase === 'countdown' || fsm.phase === 'matched') {
      cancelOrLeave();
    }
  }
  if (e.key === 'Tab' && activePanel) {
    const el = panels[activePanel];
    if (!el) return;
    const focusables = Array.from(el.querySelectorAll<HTMLElement>('button, a[href], summary, input, select, textarea, [tabindex]')).filter(
      (n) => n.tabIndex >= 0 && !n.hasAttribute('disabled') && !n.hidden && n.getClientRects().length > 0 && !n.closest('[hidden]'),
    );
    if (focusables.length === 0) {
      e.preventDefault();
      return;
    }
    const first = focusables[0]!;
    const last = focusables[focusables.length - 1]!;
    const active = document.activeElement as HTMLElement | null;
    const activeInside = active !== null && el.contains(active);
    const activeFocusable = active !== null && focusables.includes(active);
    if (e.shiftKey) {
      if (!activeInside || !activeFocusable || active === first) {
        e.preventDefault();
        last.focus();
      }
    } else if (!activeInside || !activeFocusable || active === last) {
      e.preventDefault();
      first.focus();
    }
  }
});

function armAwayGrace(reason: 'blur' | 'portrait'): void {
  if (blurTimer !== null) {
    // Portrait takes over an existing blur grace with a fresh full window and the right source;
    // blur never shortens a portrait grace.
    if (reason !== 'portrait' || awayReason === 'portrait') return;
    clearBlurTimer();
  }
  const attempt = fsm.attemptId;
  awayReason = reason;
  blurTimer = window.setTimeout(() => {
    blurTimer = null;
    const why = awayReason;
    awayReason = null;
    if (fsm.attemptId !== attempt || document.hidden) return;
    if (fsm.phase !== 'racing') return;
    if (why === 'portrait') {
      if (!isTouchPortrait()) return;
      awayConcede('portrait');
      return;
    }
    if (windowFocused) return;
    awayConcede('blur');
  }, BLUR_AWAY_GRACE_MS);
}

function syncOrientation(): void {
  syncDeviceUi();
  const portrait = isTouchPortrait();
  if (portrait && fsm.phase === 'countdown') {
    input.clear();
    dispatch({ t: 'interrupt', attemptId: fsm.attemptId });
    renderUI();
    return;
  }
  const inMatch = fsm.phase === 'racing';
  if (portrait && inMatch) {
    if (!rotateActive) {
      rotateActive = true;
      input.clear();
    }
    if (!awayConceded) armAwayGrace('portrait');
    renderUI();
    return;
  }
  if (!portrait) {
    const hadPortrait = rotateActive || awayReason === 'portrait';
    rotateActive = false;
    if (hadPortrait) input.clear();
    if (awayReason === 'portrait') clearBlurTimer();
    if (hadPortrait && fsm.phase === 'racing' && !windowFocused && !awayConceded) armAwayGrace('blur');
    renderUI();
    return;
  }
  if (rotateActive) {
    rotateActive = false;
    if (awayReason === 'portrait') clearBlurTimer();
  }
  if (fsm.phase === 'queued' || fsm.phase === 'matched' || fsm.phase === 'roomConnecting' || fsm.phase === 'connecting') {
    cancelOrLeave();
    return;
  }
  renderUI();
}

window.addEventListener('blur', () => {
  windowFocused = false;
  if (document.hidden) return;
  if (fsm.phase === 'countdown') {
    dispatch({ t: 'interrupt', attemptId: fsm.attemptId });
    return;
  }
  if (fsm.phase !== 'racing') return;
  showToast('Focus lost — return within 3 seconds or you concede', BLUR_AWAY_GRACE_MS);
  armAwayGrace('blur');
});

window.addEventListener('focus', () => {
  windowFocused = true;
  clearBlurTimer();
  if (away && fsm.phase === 'racing' && !awayConceded) {
    away = false;
    announceOnce('resumed', 'Match resumed');
  }
  if (isTouchPortrait() && fsm.phase === 'racing') {
    rotateActive = true;
    input.clear();
    if (!awayConceded) armAwayGrace('portrait');
    renderUI();
  }
  if (fsm.phase === 'racing') {
    lastFrameMs = performance.now();
    guestAcc = 0;
    guestLastMs = performance.now();
    hostAcc = 0;
    hostLastMs = performance.now();
    pendingPing = null;
    lastPingSentAt = 0;
    void acquireWakeLock();
  }
  reconcileDeadlines();
  syncPill();
});

window.addEventListener('pagehide', () => {
  clearBlurTimer();
  releaseWakeLock();
  if (fsm.phase === 'racing') {
    if (fsm.role === 'guest' && room.isOpen) room.send({ v: 1, t: 'ctrl', c: 'surrender' });
    else if (fsm.role === 'host' && host && !hostFinishSent) {
      const fin = host.forceOutcome(1, 'disconnect');
      if (fin) {
        room.send(fin);
        hostFinishSent = true;
      }
    }
  }
  bestEffortBye();
  room.close(1000, 'pagehide');
  roomGen++;
  lobby.close(1000, 'pagehide');
  creds = null;
  pendingPing = null;
  syncPill();
  dispatch({ t: 'pagehide', attemptId: fsm.attemptId });
  try {
    audio.dispose();
  } catch {
    // ignore
  }
});

window.addEventListener('pageshow', () => {
  pendingPing = null;
  lastPingSentAt = 0;
  reconcileDeadlines();
  if (fsm.phase === 'racing' && !room.isOpen) {
    dispatch({ t: 'socketClosed', attemptId: fsm.attemptId });
  }
  lastFrameMs = performance.now();
  guestAcc = 0;
  guestLastMs = performance.now();
  hostAcc = 0;
  hostLastMs = performance.now();
  void acquireWakeLock();
  syncPill();
  renderUI();
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    clearBlurTimer();
    input.clear();
    try {
      audio.setHidden(true);
      audio.suspend();
    } catch {
      // ignore
    }
    releaseWakeLock();
    if (fsm.phase === 'racing') {
      awayConcede('hidden');
    } else if (
      fsm.phase === 'connecting' || fsm.phase === 'queued' || fsm.phase === 'matched' ||
      fsm.phase === 'roomConnecting' || fsm.phase === 'countdown'
    ) {
      dispatch({ t: 'interrupt', attemptId: fsm.attemptId });
    } else if (fsm.phase === 'sinking') {
      bestEffortBye();
      closeSockets('hidden');
    }
  } else {
    try {
      audio.setHidden(false);
      audio.sync();
    } catch {
      // ignore
    }
    lastFrameMs = performance.now();
    guestAcc = 0;
    guestLastMs = performance.now();
    hostAcc = 0;
    hostLastMs = performance.now();
    pendingPing = null;
    lastPingSentAt = 0;
    reconcileDeadlines();
    if (fsm.phase === 'racing') {
      away = false;
      if (isTouchPortrait()) {
        rotateActive = true;
        if (!awayConceded) armAwayGrace('portrait');
      } else if (windowFocused) clearBlurTimer();
      else armAwayGrace('blur');
      void acquireWakeLock();
    }
    syncOrientation();
    syncPill();
  }
});

window.addEventListener('offline', () => {
  clearBlurTimer();
  input.clear();
  syncPill();
  showToast('Offline — connection lost', 2400);
  const active =
    fsm.phase === 'racing' || fsm.phase === 'sinking' || fsm.phase === 'countdown' || fsm.phase === 'queued' ||
    fsm.phase === 'connecting' || fsm.phase === 'roomConnecting' || fsm.phase === 'matched';
  if (!active) return;
  bestEffortBye();
  closeSockets('offline');
  dispatch({ t: 'socketClosed', attemptId: fsm.attemptId, closeCode: 1006 });
});

window.addEventListener('online', () => {
  pendingPing = null;
  lastPingSentAt = 0;
  reconcileDeadlines();
  syncPill();
  showToast('');
  announceOnce('online', 'Connection restored');
});

const onPointerMediaChange = (): void => {
  input.clear();
  syncOrientation();
  syncDeviceUi();
};
coarseQuery.addEventListener('change', onPointerMediaChange);
fineQuery.addEventListener('change', onPointerMediaChange);
portraitQuery.addEventListener('change', syncOrientation);
window.addEventListener('resize', syncOrientation);
window.addEventListener('orientationchange', syncOrientation);
window.visualViewport?.addEventListener('resize', syncOrientation);
window.addEventListener('storage', (e) => {
  if (e.key === null || e.key === DUEL_SOUND_KEY || e.key === DUEL_MUTE_KEY) applyQuickAudioPrefs();
});

// ---------- loops ----------
function hostTick(): void {
  if (!host || fsm.role !== 'host' || host.finishSent) return;
  if (away || document.hidden) return;
  if (fsm.phase !== 'countdown' && fsm.phase !== 'racing') return;
  const racing = fsm.phase === 'racing' && host.state.tick >= COUNTDOWN_TICKS;
  const local: PvpInput = input.read(true, racing);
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
    scheduleRoomClose(60, 'finish');
  }
}

let lastGuestSendAt = 0;
function guestLoopTick(): void {
  if (!guest || fsm.role !== 'guest' || fsm.phase !== 'racing') return;
  guestTick++;
  const axes = input.read(false, true);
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
    if (fsm.phase === 'racing' && !away && !document.hidden) {
      const axes = input.cameraAxes();
      const lookRate = 1.8;
      // Local camera uses wall-clock frame time so look/zoom stay responsive on slow (software GL) frames.
      if (axes.look < 0) camLook = Math.max(-Math.PI / 3, camLook - lookRate * presentDt);
      if (axes.look > 0) camLook = Math.min(Math.PI / 3, camLook + lookRate * presentDt);
      if (axes.look === 0) {
        camLook *= Math.exp(-6 * presentDt);
        if (Math.abs(camLook) < 1e-4) camLook = 0;
      }
      if (axes.zoom < 0) camZoom = Math.max(0.75, camZoom - 0.7 * presentDt);
      if (axes.zoom > 0) camZoom = Math.min(1.35, camZoom + 0.7 * presentDt);
    }
    v.setCamera(camMode, camLook, camZoom);
    try {
      if (fsm.role === 'host' && host && viewResetDone && (fsm.phase === 'countdown' || fsm.phase === 'racing' || fsm.phase === 'sinking' || fsm.phase === 'result')) {
        v.outcomeT = outcomeT;
        v.renderHost(host.state, dtSeconds);
      } else if (fsm.role === 'guest' && guest && viewResetDone && (fsm.phase === 'countdown' || fsm.phase === 'racing' || fsm.phase === 'sinking' || fsm.phase === 'result')) {
        const sample = guest.sample(nowMs, deltaMs);
        if (sample) {
          // release queued FX when the presentation tick reaches the event tick or wall-clock fallback expires
          if (fxQueue.length > 0 && (fsm.phase === 'racing' || fsm.phase === 'sinking')) {
            const due = takeDueFx(fxQueue, sample.tick, performance.now());
            fxQueue = due.rest;
            if (due.due.length > 0) v.applyWireEvents(due.due, sample.tick);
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
  updateRivalPill();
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

function debugSnapshot(): {
  net: ReturnType<typeof toNetDebug>;
  phase: string;
  tick: number;
  rttMs: number;
  hardSnaps: number;
  audio: string;
  audioVolume: number;
  audioMuted: boolean;
  input: ReturnType<LocalInput['debugState']>;
  framing: ReturnType<QuickView['debugFraming']> | null;
  fx: { firedApplied: number; muzzleCues: number; shells: number; queuedFx: number };
  camera: { mode: 'chase' | 'wide' | 'tactical'; lookYaw: number; zoom: number };
  quality: string | null;
  reducedMotion: boolean;
  visible: boolean;
  away: boolean;
  pill: string;
  cooldownMs: number;
  identity: {
    ownCallsign: string;
    rivalCallsign: string;
    ownRegion: string;
    rivalRegion: string;
    ownFlag: string | null;
    rivalFlag: string | null;
    pillVisible: boolean;
    pillText: string;
  };
} {
  const net = toNetDebug(fsm, debugMetrics());
  const applied = rivalCallsign ? view?.debugIdentityFlags() : null;
  const ownFlag = applied ? applied.player : ownFlagCode();
  const rivalFlag = applied ? applied.enemy : rivalFlagCode();
  const fx = view ? view.debugFx(fxQueue.length) : { firedApplied: 0, muzzleCues: 0, shells: 0, queuedFx: fxQueue.length };
  return {
    net,
    phase: fsm.phase,
    tick: net.tick,
    rttMs: net.rttMs,
    hardSnaps: guest?.hardSnaps ?? 0,
    audio: audio.state,
    audioVolume: audio.getVolume(),
    audioMuted: audio.getMuted(),
    input: input.debugState(),
    framing: fsm.phase === 'racing' && view ? view.debugFraming() : null,
    fx: Object.freeze({ ...fx }),
    camera: Object.freeze({ mode: camMode, lookYaw: camLook, zoom: camZoom }),
    quality: view?.qualityTier ?? null,
    reducedMotion: view?.reducedMotion ?? false,
    visible: !document.hidden,
    away,
    pill: pill.textContent,
    cooldownMs: Math.max(0, Math.round((runtimeTimers.get('requeueCooldown')?.deadline ?? 0) - performance.now())),
    identity: Object.freeze({
      ownCallsign,
      rivalCallsign,
      ownRegion,
      rivalRegion,
      ownFlag,
      rivalFlag,
      pillVisible: !rivalPill.hidden,
      pillText: rivalPill.hidden ? '' : (rivalPill.textContent ?? ''),
    }),
  };
}

let hostAcc = 0;
let hostLastMs = 0;
function hostClock(): void {
  if (fsm.role !== 'host' || (fsm.phase !== 'countdown' && fsm.phase !== 'racing') || away || document.hidden) {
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
  if (fsm.role !== 'guest' || fsm.phase !== 'racing' || away || document.hidden) {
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
  syncDeviceUi();
  observePillGeometry();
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
  void loadFlagAtlas().then((atlas) => {
    flagAtlas = atlas;
    if (view) view.setFlagAtlas(atlas);
    syncPillFlag();
  });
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
