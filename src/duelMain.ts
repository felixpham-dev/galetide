import './styles.css';
import { GameView, readViewportSize, type DuelFxEventParams } from './render/scene.ts';
import { GameAudio } from './audio.ts';
import { redirectToFallback } from './deviceGate.ts';
import { makeDuelWaveSet } from './sim/waves.ts';
import {
  bearingTo,
  BROADSIDE_MIN_RANGE,
  BROADSIDE_MAX_RANGE,
  CINDER_BLAST_RADIUS,
  DEFAULT_PLAYER_MODS,
  DOUBLE_HOLD_TIME,
  DUEL_FIXED_DT,
  lowHullTempestActive,
  lowHullThreshold,
  makeDuel,
  playerBroadsideBears,
  stepDuel,
  wrapAngle,
  type BroadsideSide,
  type DuelEvents,
  type DuelState,
  type ShipState,
} from './sim/duel.ts';
import {
  RUN_BEST_KEY,
  RUN_LENGTH,
  RUN_STAGES,
  RUN_STREAK_KEY,
  applyRefit,
  applyRepair,
  stageDuelOptions,
  stageSeed,
  type RefitId,
} from './sim/ladder.ts';
import { dailySeed } from './sim/rng.ts';
import { GHOST_HZ, encodeGhost, ghostAt, type Ghost, type GhostSample } from './sim/ghost.ts';
import { TOUCH_RESTART_CONFIRM_MS, TouchControls, type TouchControl } from './sim/touchControls.ts';
import {
  canResume,
  isActivePhase,
  isPortraitViewport,
  shouldAutoPause,
  shouldShowRotateOverlay,
  type AutoPauseReason,
} from './sim/viewportPolicy.ts';
import {
  DUEL_DAILY_CASUAL_KEY,
  DUEL_DAILY_KEY,
  DUEL_GHOST_MAX_SAMPLES,
  DUEL_GHOST_VERSION,
  buildChallengeUrl,
  compareDuelResults,
  currentDailyStreak,
  dailyDateLabel,
  decodeDuelChallenge,
  emptyDailyState,
  isChallengeHashShape,
  ghostSampleFromShip,
  normalizeDailyState,
  recordDailyResult,
  type DecodedDuelChallenge,
  type DuelDailyState,
  type DuelOutcomeMeta,
} from './sim/duelGhost.ts';
import {
  DUEL_CASUAL_KEY,
  DUEL_MOTION_KEY,
  DUEL_QUALITY_KEY,
  DUEL_SHAKE_KEY,
  DUEL_SOUND_KEY,
  DUEL_MUTE_KEY,
  DUEL_ONBOARDED_KEY,
  bootQuality,
  clampFrameDt,
  clampQualityPref,
  commitPendingQuality,
  effectiveReduceMotion,
  encodeCasualMode,
  encodeMotionPref,
  encodeQualityPref,
  encodeShakePref,
  encodeSoundVolume,
  encodeMuted,
  makeQualityMonitor,
  observeQualityFrame,
  parseCasualMode,
  parseMotionPref,
  parseOnboarded,
  parseQualityPref,
  parseShakePref,
  parseSoundVolume,
  parseMuted,
  fpsFrameDue,
  qualityFpsCap,
  qualityPostfx,
  resetQualityWindow,
  setQualityPreference,
  shakeScale,
  type DuelMotionPref,
  type DuelQualityPref,
  type DuelQualityTier,
  type DuelShakePref,
} from './sim/duelSettings.ts';

const ids = {
  canvas: 'scene',
  hud: 'duel-hud',
  hullPlayer: 'hull-player',
  hullPlayerNum: 'hull-player-num',
  hullEnemy: 'hull-enemy',
  hullEnemyNum: 'hull-enemy-num',
  portBox: 'port-box',
  starBox: 'star-box',
  portPips: 'port-pips',
  starPips: 'star-pips',
  portState: 'port-state',
  starState: 'star-state',
  throttleFill: 'throttle-fill',
  throttleVal: 'throttle-val',
  speed: 'duel-speed',
  hdg: 'duel-hdg',
  vane: 'sea-vane',
  arrow: 'enemy-arrow',
  marker: 'enemy-marker',
  markerDist: 'enemy-marker-dist',
  toast: 'duel-toast',
  countdown: 'countdown',
  pause: 'duel-pause',
  result: 'duel-result',
  resultSub: 'duel-result-sub',
  resultTitle: 'duel-result-title',
  resTime: 'res-time',
  resHull: 'res-hull',
  resSalvos: 'res-salvos',
  resHits: 'res-hits',
  runHud: 'run-hud',
  runStage: 'run-stage',
  runBest: 'run-best',
  captainBark: 'captain-bark',
  fuseWarning: 'fuse-warning',
  tempestBanner: 'tempest-banner',
  fireCharge: 'fire-charge',
  fireChargeFill: 'fire-charge-fill',
  fireChargeLabel: 'fire-charge-label',
  resCaptain: 'res-captain',
  resStamp: 'res-stamp',
  runRefit: 'run-refit',
  resumeBtn: 'resume-btn',
  refitHull: 'refit-hull',
  refitRepair: 'refit-repair',
  refitQuick: 'refit-quick',
  refitPlated: 'refit-plated',
  refitHelm: 'refit-helm',
  duelAgain: 'duel-again',
  modeTag: 'duel-mode-tag',
  challengeBanner: 'challenge-banner',
  resDaily: 'res-daily',
  resChallenge: 'res-challenge',
  runOffer: 'run-offer',
  shareBtn: 'share-btn',
  postcardBtn: 'postcard-btn',
  shareStatus: 'share-status',
  shareUrl: 'share-url',
  posterModal: 'poster-modal',
  posterImg: 'poster-img',
  posterClose: 'poster-close',
  posterDownload: 'poster-download',
  posterStatus: 'poster-status',
  soundMuteBtn: 'sound-mute-btn',
  audioResumeBtn: 'audio-resume-btn',
  skipPracticeBtn: 'skip-practice-btn',
  settingCasual: 'setting-casual',
  qualityAuto: 'quality-auto',
  qualityHigh: 'quality-high',
  qualityMedium: 'quality-medium',
  qualityLow: 'quality-low',
  motionAuto: 'motion-auto',
  motionReduce: 'motion-reduce',
  motionFull: 'motion-full',
  shakeOff: 'shake-off',
  shakeLow: 'shake-low',
  shakeFull: 'shake-full',
  soundRange: 'sound-range',
  soundVal: 'sound-val',
  touchControls: 'touch-controls',
  touchSteerLeft: 'touch-steer-left',
  touchSteerRight: 'touch-steer-right',
  touchThrottle: 'touch-throttle',
  touchThrottleFill: 'touch-throttle-fill',
  touchThrottleLabel: 'touch-throttle-label',
  touchCasualControls: 'touch-casual-controls',
  touchBoost: 'touch-boost',
  touchBrake: 'touch-brake',
  touchFire: 'touch-fire',
  touchPause: 'touch-pause',
  touchCamera: 'touch-camera',
  touchCameraReset: 'touch-camera-reset',
  touchRestart: 'touch-restart',
  srStatus: 'sr-status',
  rotateOverlay: 'rotate-overlay',
  rotatePauseBtn: 'rotate-pause-btn',
  contextOverlay: 'context-overlay',
  contextResumeBtn: 'context-resume-btn',
} as const;
function el(id: keyof typeof ids): HTMLElement {
  const found = document.getElementById(ids[id]);
  if (!found) throw new Error(`missing #${ids[id]}`);
  return found;
}

const isRun =
  document.body.dataset.mode === 'run' ||
  location.pathname.replace(/\/+$/, '').endsWith('/run');
const params = new URLSearchParams(location.search);
const todaySeed = dailySeed();
const seedParam = params.get('seed');
const seed =
  seedParam && /^\d{1,9}$/.test(seedParam)
    ? parseInt(seedParam, 10)
    : (isRun ? 20261215 : todaySeed);
const isDaily = !isRun && seed === todaySeed;
const lowOverride = params.get('low') === '1';
const coarsePointer = window.matchMedia('(pointer: coarse)').matches;
const touchCapable = coarsePointer || (navigator.maxTouchPoints ?? 0) > 0;
document.body.classList.toggle('touch-input', touchCapable);
const touchControls = new TouchControls();
let touchRestartTimer: number | null = null;
let suppressNextClickUntil = 0;
const desktopOverride = params.get('desktop') === '1';
const bundleSrc = (() => {
  try {
    return new URL(import.meta.url).pathname;
  } catch {
    return null;
  }
})();
const lowCores =
  ((navigator as Navigator & { hardwareConcurrency?: number }).hardwareConcurrency ?? 8) <= 4;
let qualityPref: DuelQualityPref = parseQualityPref(readStoredRaw(DUEL_QUALITY_KEY));
let currentQualityTier: DuelQualityTier = 'high';
let qualityMonitor = makeQualityMonitor('auto', 'high');
let motionPref: DuelMotionPref = parseMotionPref(readStoredRaw(DUEL_MOTION_KEY));
let shakePref: DuelShakePref = parseShakePref(readStoredRaw(DUEL_SHAKE_KEY));
let soundVolume = parseSoundVolume(readStoredRaw(DUEL_SOUND_KEY));
let soundMuted = parseMuted(readStoredRaw(DUEL_MUTE_KEY));
let casualMode = parseCasualMode(readStoredRaw(DUEL_CASUAL_KEY));
let onboarded = parseOnboarded(readStoredRaw(DUEL_ONBOARDED_KEY));
const osMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
let reducedMotionActive = false;
let linkCasualLock: boolean | null = null;
const skipPracticeParam = params.get('practice') === '0';
const forcePractice = params.get('practice') === '1';
const hasFixedChallenge = isRun || isChallengeHashShape(location.hash) || !!seedParam;
let practiceMode =
  !skipPracticeParam && !hasFixedChallenge && (forcePractice || !onboarded);
let attemptCasual = !isRun && casualMode;

const waves = makeDuelWaveSet(seed);
let view: GameView;
try {
  view = new GameView(el('canvas') as unknown as HTMLCanvasElement, waves, seed);
} catch {
  redirectToFallback('webgl2');
  const fallbackError = new Error('galetide boot fallback') as Error & { galetideFallback?: boolean };
  fallbackError.galetideFallback = true;
  throw fallbackError;
}
const highPostfxSupported = view.supportsHighPostfx();
if (lowOverride) qualityPref = 'low';
else qualityPref = clampQualityPref(qualityPref, { coarse: coarsePointer, canHigh: highPostfxSupported });
currentQualityTier = bootQuality(qualityPref, {
  lowOverride,
  coarse: coarsePointer,
  lowCores,
  canHigh: highPostfxSupported,
});
qualityMonitor = makeQualityMonitor(qualityPref, currentQualityTier, {
  coarse: coarsePointer,
  canHigh: highPostfxSupported,
});
view.enableDuel({ low: currentQualityTier === 'low', postfx: qualityPostfx(currentQualityTier) });
const loseContextExt = view.renderer.getContext().getExtension('WEBGL_lose_context') as {
  loseContext(): void;
  restoreContext(): void;
} | null;
const audio = new GameAudio();

const STORM = 0.85;

function readStoredRaw(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function writeStoredRaw(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage unavailable; settings still apply for this page.
  }
}
function readStoredInt(key: string): number | null {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return null;
    const n = parseInt(raw, 10);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}
function writeStoredInt(key: string, value: number): void {
  try {
    localStorage.setItem(key, String(value));
  } catch {
    // Storage unavailable (private mode / blocked); run state still works in memory.
  }
}

let duel: DuelState = makeDuel(waves, seed, { hazards: true, casual: !isRun && casualMode });
let phase: 'countdown' | 'racing' | 'sinking' | 'over' | 'refit' = 'countdown';
let countdown = 1.5;
let countdownTotal = 1.5;
let paused = false;
let pauseReason: AutoPauseReason | null = null;
let contextLost = false;
let contextOverlayOpen = false;
let loopRunning = false;
let rafId = 0;
let framesRendered = 0;
let framesGated = 0;
let lastRender = 0;
let lastDtMs = 0;
let lastFrameAt = performance.now();
let lastRafAt = 0;
let rafTickMs = 0;
let frameHandler: ((now: number) => void) | null = null;
let skipAudioAfterPause = false;
let lastAutoPauseReason: AutoPauseReason | null = null;
let throttleTarget = 0.5;
let fireQueued = false;
let fireQueuedDouble = false;
let fireHeld = false;
let fireHoldStart = 0;
let fireChargeReadySent = false;
let holdSource: 'key' | 'pointer' | 'touch' | null = null;
let holdPointerId: number | null = null;
let sinkTimer = 0;
let sinkAudioPending = false;
let salvos = 0;
let hits = 0;
let rakes = 0;
let hazardDamage = { player: 0, enemy: 0 };
let lightningHits = 0;
let lightningWarns = 0;
let reefHits = 0;
let reefShellHits = 0;
let shotsByType = { normal: 0, double: 0 };
let flash = 0;
let lightningTimer = 4 + Math.random() * 3;
let toastTimer = 0;
let stormCur = 0.15;
let hitStop = 0;
let hitStopCooldown = 0;
let lastPlayerShotDouble = false;
let doubleReload = { player: { port: false, star: false }, enemy: { port: false, star: false } };
let fuseLitNotified = false;
let fuseAnnounced = false;
let barkTimer = 0;
let stageStarts = 0;
let sessionTime = 0;
const keys = new Set<string>();
let camMode: 'chase' | 'wide' | 'tactical' = 'chase';
let camLook = 0;
let camZoom = 1;
let coachActive = false;
let coachOn = false;
let coachStage = 0;
let coachLine = -1;
let coachLineShownAt = 0;
let qualityWarmupUntil = 0;

let runStage = 0;
let runHull = 100;
let runMods = { ...DEFAULT_PLAYER_MODS };
let runBest = Math.max(0, Math.min(RUN_LENGTH, readStoredInt(RUN_BEST_KEY) ?? 0));
let runStreak = Math.max(0, readStoredInt(RUN_STREAK_KEY) ?? 0);

function persistRun(): void {
  writeStoredInt(RUN_BEST_KEY, runBest);
  writeStoredInt(RUN_STREAK_KEY, runStreak);
}

function readDailyState(key: string): DuelDailyState {
  try {
    const raw = localStorage.getItem(key);
    return raw ? normalizeDailyState(JSON.parse(raw)) : emptyDailyState();
  } catch {
    return emptyDailyState();
  }
}
function persistDaily(key: string, state: DuelDailyState): void {
  try {
    localStorage.setItem(key, JSON.stringify(state));
  } catch {
    // Storage unavailable; daily state still lives in memory for this page.
  }
}

let dailyState: DuelDailyState = readDailyState(DUEL_DAILY_KEY);
let dailyCasualState: DuelDailyState = readDailyState(DUEL_DAILY_CASUAL_KEY);
let raceTime = 0;
let ghostSamples: GhostSample[] = [];
let ghostSampleAcc = 0;
let ghostDuration = 0;
let incoming: DecodedDuelChallenge = {
  version: null,
  versionOk: false,
  assisted: false,
  result: null,
  ghost: null,
  ghostCode: null,
  ghostDropped: null,
};
let incomingMeta: DuelOutcomeMeta | null = null;
let incomingGhost: Ghost | null = null;
let shareUrl = '';
let shareUrlPromise: Promise<string | null> | null = null;
let shareGhostIncluded = false;
let sharePrepToken = 0;
let shareActionSeq = 0;
let posterActionSeq = 0;
let sharePending = false;
let posterSharePending = false;
let posterDownloadAt = 0;
let posterBlob: Blob | null = null;
let posterToken = 0;
let posterBusy = false;
let posterObjectUrl: string | null = null;
let posterRevokeTimer: number | null = null;

function useCasualForAttempt(): boolean {
  if (isRun) return false;
  if (linkCasualLock !== null) return linkCasualLock;
  return casualMode;
}

function applyComfort(): void {
  reducedMotionActive = effectiveReduceMotion(motionPref, osMotionQuery.matches);
  document.documentElement.dataset.motion = reducedMotionActive ? 'reduce' : 'full';
  view.setDuelComfort(reducedMotionActive, shakeScale(shakePref));
  if (reducedMotionActive) {
    hitStop = 0;
    hitStopCooldown = 0;
  }
}

function markOnboarded(): void {
  if (onboarded) return;
  onboarded = true;
  writeStoredRaw(DUEL_ONBOARDED_KEY, '1');
}
function finishPractice(): void {
  if (!practiceMode) return;
  markOnboarded();
  practiceMode = false;
}

function flushPendingQuality(): void {
  const when = performance.now();
  const next = commitPendingQuality(qualityMonitor, when);
  if (!next) return;
  currentQualityTier = next;
  view.setDuelQuality(next);
  resetFrameClock();
  qualityWarmupUntil = when + 500;
  if (phase === 'over' || phase === 'racing') showToast(`QUALITY: ${next.toUpperCase()}`);
  updatePauseUI();
}

function updateModeTag(): void {
  const tag = el('modeTag');
  if (isRun) {
    tag.hidden = true;
    return;
  }
  tag.hidden = false;
  const casualNow = duel.playerCasual;
  if (practiceMode) {
    tag.textContent = `PRACTICE · ROOKIE${casualNow ? ' · CASUAL' : ''}`;
  } else if (isDaily) {
    const label = dailyDateLabel(seed) ?? String(seed);
    const state = attemptCasual ? dailyCasualState : dailyState;
    const streak = currentDailyStreak(state, todaySeed);
    tag.textContent = `${attemptCasual ? 'CASUAL DAILY' : 'DAILY DUEL'} · ${label}${streak > 0 ? ` · STREAK ${streak}` : ''}`;
  } else {
    tag.textContent = `BROADSIDE DUEL · SEED ${seed}${casualNow ? ' · CASUAL' : ''}`;
  }
  tag.classList.toggle('daily', isDaily);
}

function updateChallengeBanner(): void {
  const b = el('challengeBanner');
  if (isRun || (!incomingMeta && !incomingGhost)) {
    b.hidden = true;
    return;
  }
  let text = '';
  if (incomingMeta) {
    const m = incomingMeta;
    text = `GHOST CHALLENGE — ${m.outcome === 'win' ? 'WIN' : 'LOSS'} · ${m.time.toFixed(1)}s · ${m.hull} HULL`;
  } else {
    text = 'GHOST CHALLENGE — REPLAY';
  }
  if (incoming.assisted) text += ' · CASUAL';
  if (incomingGhost) text += ' · GHOST SHIP ABOARD';
  else if (incoming.ghostDropped) text += ' · RESULT ONLY';
  b.textContent = text;
  b.hidden = false;
}

function currentMeta(outcome: 'win' | 'lose'): DuelOutcomeMeta {
  return {
    outcome,
    time: raceTime,
    hull: Math.max(0, Math.round(duel.player.hull)),
    salvos,
    hits,
  };
}

function setShareStatus(text: string): void {
  const node = el('shareStatus');
  if (node.textContent === text) node.textContent = '';
  node.textContent = text;
}

function setPosterStatus(text: string): void {
  const node = el('posterStatus');
  if (node.textContent === text) node.textContent = '';
  node.textContent = text;
}

function releasePosterUrl(): void {
  if (posterRevokeTimer !== null) {
    window.clearTimeout(posterRevokeTimer);
    posterRevokeTimer = null;
  }
  if (posterObjectUrl) {
    try {
      URL.revokeObjectURL(posterObjectUrl);
    } catch {
      // Ignore revoke failures; the URL is released with the document.
    }
    posterObjectUrl = null;
  }
}

function closePosterModal(): void {
  const modal = el('posterModal');
  if (!modal.hidden) modal.hidden = true;
  const img = el('posterImg') as HTMLImageElement;
  img.removeAttribute('src');
  setPosterStatus('');
  releasePosterUrl();
}

function schedulePosterRevoke(): void {
  if (posterRevokeTimer !== null) window.clearTimeout(posterRevokeTimer);
  posterRevokeTimer = window.setTimeout(() => {
    posterRevokeTimer = null;
    if (document.hidden) {
      schedulePosterRevoke();
      return;
    }
    if (!el('posterModal').hidden) closePosterModal();
    else releasePosterUrl();
  }, 60000);
}

function resetSharePosterState(): void {
  sharePrepToken++;
  shareActionSeq++;
  posterActionSeq++;
  shareUrl = '';
  shareUrlPromise = null;
  shareGhostIncluded = false;
  const input = el('shareUrl') as HTMLInputElement;
  input.hidden = true;
  input.value = '';
  (el('shareBtn') as HTMLButtonElement).disabled = false;
  posterToken++;
  posterBlob = null;
  posterBusy = false;
  (el('postcardBtn') as HTMLButtonElement).disabled = false;
  closePosterModal();
  setShareStatus('');
  setPosterStatus('');
}

function prepareShareLink(): Promise<string | null> {
  const token = ++sharePrepToken;
  shareActionSeq++;
  shareUrl = '';
  shareUrlPromise = null;
  shareGhostIncluded = false;
  const input = el('shareUrl') as HTMLInputElement;
  input.hidden = true;
  input.value = '';
  const btn = el('shareBtn') as HTMLButtonElement;
  if (isRun || practiceMode || duel.outcome === null) {
    btn.disabled = true;
    return Promise.resolve(null);
  }
  const meta = currentMeta(duel.outcome);
  const assisted = attemptCasual;
  const base = `${location.origin}${location.pathname}`;
  const fallback = buildChallengeUrl(base, seed, meta, null, { assisted });
  btn.disabled = true;
  setShareStatus('Preparing link…');
  const finish = (url: string, ghostIncluded: boolean): string => {
    if (token !== sharePrepToken) return url;
    shareUrl = url;
    shareGhostIncluded = ghostIncluded;
    btn.disabled = false;
    if (el('shareStatus').textContent === 'Preparing link…') setShareStatus('');
    return url;
  };
  const samples = ghostSamples;
  const duration = ghostDuration;
  if (samples.length === 0) {
    shareUrlPromise = Promise.resolve(finish(fallback.url, false));
    return shareUrlPromise;
  }
  shareUrlPromise = encodeGhost(samples, duration)
    .catch(() => null)
    .then((code) => {
      const built = buildChallengeUrl(base, seed, meta, code, { assisted });
      return finish(built.url, built.ghostIncluded);
    });
  return shareUrlPromise;
}

function hideSelectableShareUrl(): void {
  const input = el('shareUrl') as HTMLInputElement;
  input.hidden = true;
  input.value = '';
}

function showSelectableShareUrl(url: string, token = shareActionSeq): void {
  if (token !== shareActionSeq) return;
  const input = el('shareUrl') as HTMLInputElement;
  input.value = url;
  input.hidden = false;
  input.focus();
  input.select();
  setShareStatus('Copy failed — select the link below.');
}

function legacyCopyShareLink(url: string, note: string, token = shareActionSeq): void {
  if (token !== shareActionSeq) return;
  let copied = false;
  try {
    const ta = document.createElement('textarea');
    ta.value = url;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    ta.style.pointerEvents = 'none';
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, url.length);
    copied = typeof document.execCommand === 'function' && document.execCommand('copy');
    ta.remove();
  } catch {
    copied = false;
  }
  if (token !== shareActionSeq) return;
  if (copied) {
    hideSelectableShareUrl();
    setShareStatus(`Link copied (${url.length} chars, ${note})`);
    const btn = el('shareBtn') as HTMLButtonElement;
    if (!btn.hidden && !btn.disabled) btn.focus({ preventScroll: true });
    return;
  }
  showSelectableShareUrl(url, token);
}

function copyShareLinkFallback(url: string, token = shareActionSeq): void {
  const note = shareGhostIncluded ? 'with ghost' : 'seed + result only (ghost omitted)';
  const clipboard = navigator.clipboard;
  if (clipboard && typeof clipboard.writeText === 'function') {
    try {
      const pending = clipboard.writeText(url);
      if (pending && typeof pending.then === 'function') {
        pending.then(
          () => {
            if (token !== shareActionSeq) return;
            hideSelectableShareUrl();
            setShareStatus(`Link copied (${url.length} chars, ${note})`);
          },
          () => legacyCopyShareLink(url, note, token),
        );
        return;
      }
      if (token === shareActionSeq) {
        hideSelectableShareUrl();
        setShareStatus(`Link copied (${url.length} chars, ${note})`);
      }
      return;
    } catch {
      legacyCopyShareLink(url, note, token);
      return;
    }
  }
  legacyCopyShareLink(url, note, token);
}

function shareChallengeLink(): void {
  if (sharePending) return;
  const url = shareUrl;
  if (!url) {
    setShareStatus('Link is still preparing.');
    return;
  }
  const token = ++shareActionSeq;
  const title = 'GALETIDE — Broadside Duel';
  const text = 'Beat my duel in the storm.';
  const nav = navigator as Navigator & { share?: (data: ShareData) => Promise<void> };
  if (touchCapable && typeof nav.share === 'function') {
    try {
      const pending = nav.share.call(navigator, { title, text, url });
      if (pending && typeof pending.then === 'function') {
        sharePending = true;
        pending.then(
          () => {
            sharePending = false;
            if (token !== shareActionSeq) return;
            hideSelectableShareUrl();
            setShareStatus('Shared.');
          },
          (err: unknown) => {
            sharePending = false;
            if (token !== shareActionSeq) return;
            if (err && typeof err === 'object' && (err as { name?: string }).name === 'AbortError') {
              setShareStatus('Share cancelled.');
              return;
            }
            copyShareLinkFallback(url, token);
          },
        );
        return;
      }
      hideSelectableShareUrl();
      setShareStatus('Shared.');
      return;
    } catch (err) {
      if (err && typeof err === 'object' && (err as { name?: string }).name === 'AbortError') {
        setShareStatus('Share cancelled.');
        return;
      }
    }
  }
  copyShareLinkFallback(url, token);
}

function wrapPosterText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
): number {
  const words = text.split(' ');
  let line = '';
  let cy = y;
  for (const word of words) {
    const test = line ? `${line} ${word}` : word;
    if (ctx.measureText(test).width > maxWidth && line) {
      ctx.fillText(line, x, cy);
      line = word;
      cy += 42;
    } else {
      line = test;
    }
  }
  if (line) ctx.fillText(line, x, cy);
  return cy;
}

function snapshotLooksBlank(src: HTMLCanvasElement): boolean {
  try {
    const probe = document.createElement('canvas');
    probe.width = 16;
    probe.height = 9;
    const pctx = probe.getContext('2d');
    if (!pctx) return false;
    pctx.drawImage(src, 0, 0, 16, 9);
    const data = pctx.getImageData(0, 0, 16, 9).data;
    let min = 255;
    let max = 0;
    let alpha = 0;
    for (let i = 0; i < data.length; i += 4) {
      const lum = (data[i] + data[i + 1] + data[i + 2]) / 3;
      if (lum < min) min = lum;
      if (lum > max) max = lum;
      alpha += data[i + 3];
    }
    return alpha === 0 || max - min < 2;
  } catch {
    return true;
  }
}

async function buildPosterBlob(): Promise<Blob | null> {
  let src: HTMLCanvasElement;
  try {
    src = view.snapshot();
  } catch {
    return Promise.resolve(null);
  }
  if (!src || src.width <= 0 || src.height <= 0 || snapshotLooksBlank(src)) {
    return Promise.resolve(null);
  }
  const w = 1200;
  const h = 630;
  const card = document.createElement('canvas');
  card.width = w;
  card.height = h;
  const ctx = card.getContext('2d');
  if (!ctx) return Promise.resolve(null);
  ctx.fillStyle = '#081821';
  ctx.fillRect(0, 0, w, h);
  const sw = src.width;
  const sh = src.height;
  const targetAspect = w / h;
  let cw = sw;
  let ch = sh;
  let cx = 0;
  let cy = 0;
  if (sw / sh > targetAspect) {
    cw = sh * targetAspect;
    cx = (sw - cw) / 2;
  } else {
    ch = sw / targetAspect;
    cy = (sh - ch) / 2;
  }
  try {
    ctx.drawImage(src, cx, cy, cw, ch, 0, 0, w, h);
  } catch {
    return Promise.resolve(null);
  }

  const grad = ctx.createLinearGradient(0, h * 0.28, 0, h);
  grad.addColorStop(0, 'rgba(5,12,18,0)');
  grad.addColorStop(0.55, 'rgba(5,12,18,0.72)');
  grad.addColorStop(1, 'rgba(5,12,18,0.95)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  ctx.strokeStyle = 'rgba(255,209,102,0.55)';
  ctx.lineWidth = 3;
  ctx.strokeRect(22, 22, w - 44, h - 44);

  const win = duel.outcome === 'win';
  ctx.fillStyle = 'rgba(232,242,248,0.82)';
  ctx.font = '700 22px "Segoe UI", system-ui, sans-serif';
  ctx.fillText('GALETIDE — LAST BROADSIDE', 56, 68);

  ctx.save();
  ctx.translate(w - 190, 96);
  ctx.rotate(-0.09);
  ctx.strokeStyle = win ? '#ffd166' : '#ff8a80';
  ctx.fillStyle = win ? '#ffd166' : '#ff8a80';
  ctx.lineWidth = 6;
  ctx.strokeRect(-140, -40, 280, 84);
  ctx.font = '900 44px "Segoe UI", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(win ? 'WANTED' : 'SUNK', 0, 12);
  ctx.restore();

  const runStageInfo = isRun ? RUN_STAGES[runStage] : null;
  let title = win ? 'ENEMY SHIP SUNK' : 'YOUR SHIP SANK';
  let sub = win ? 'Brought to bay in the storm' : 'Lost beneath the swell';
  if (runStageInfo) {
    title = win ? `${runStageInfo.captain}` : `${runStageInfo.shipName}`;
    sub = win ? `${runStageInfo.shipName} brought to bay` : `${runStageInfo.captain} holds the sea`;
  }
  ctx.fillStyle = win ? '#ffd166' : '#ff8a80';
  ctx.font = '900 62px "Segoe UI", system-ui, sans-serif';
  ctx.fillText(title, 56, 190);
  ctx.fillStyle = '#e8f2f8';
  ctx.font = '600 26px "Segoe UI", system-ui, sans-serif';
  ctx.fillText(sub, 56, 234);

  const hullLeft = Math.max(0, Math.round(duel.player.hull));
  ctx.fillStyle = '#f4fbff';
  ctx.font = '700 30px "Segoe UI", system-ui, sans-serif';
  wrapPosterText(
    ctx,
    `TIME ${raceTime.toFixed(1)}s  ·  HULL LEFT ${hullLeft}  ·  SALVOS ${salvos}  ·  HITS ${hits}`,
    56,
    520,
    w - 112,
  );
  ctx.fillStyle = 'rgba(168,193,204,0.95)';
  ctx.font = '500 21px "Segoe UI", system-ui, sans-serif';
  const label = isDaily && dailyDateLabel(seed)
    ? `Daily Duel · ${dailyDateLabel(seed)}`
    : `Duel · seed ${seed}`;
  const footer = `${isRun ? `Storm Run ${runStage + 1}/${RUN_LENGTH}` : label} · ${location.host}${location.pathname}`;
  wrapPosterText(ctx, footer, 56, 588, w - 112);

  return new Promise<Blob | null>((resolve) => {
    let settled = false;
    const done = (blob: Blob | null): void => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve(blob && blob.size > 0 ? blob : null);
    };
    const timer = window.setTimeout(() => done(null), 5000);
    try {
      card.toBlob((blob) => done(blob), 'image/png');
    } catch {
      done(null);
    }
  });
}

function preparePoster(): void {
  const token = ++posterToken;
  posterBlob = null;
  posterBusy = false;
  const btn = el('postcardBtn') as HTMLButtonElement;
  if (el('postcardBtn').hidden) {
    btn.disabled = true;
    return;
  }
  btn.disabled = true;
  posterBusy = true;
  void buildPosterBlob().then(
    (blob) => {
      if (token !== posterToken) return;
      posterBusy = false;
      posterBlob = blob;
      btn.disabled = false;
    },
    () => {
      if (token !== posterToken) return;
      posterBusy = false;
      posterBlob = null;
      btn.disabled = false;
    },
  );
}

function openPosterFallback(blob: Blob, fileName: string): void {
  releasePosterUrl();
  let url: string;
  try {
    url = URL.createObjectURL(blob);
  } catch {
    setShareStatus('Could not create poster in this browser.');
    return;
  }
  posterObjectUrl = url;
  const img = el('posterImg') as HTMLImageElement;
  img.src = url;
  img.alt = `GALETIDE match poster — ${fileName}`;
  const link = el('posterDownload') as HTMLAnchorElement;
  link.href = url;
  link.download = fileName;
  setShareStatus('');
  setPosterStatus('');
  el('posterModal').hidden = false;
  const panel = el('posterModal').querySelector<HTMLElement>('.panel');
  if (panel) panel.scrollTop = 0;
  setPosterStatus('Poster ready — long-press the image to save.');
  schedulePosterRevoke();
}

function makePostcard(): void {
  if (posterBusy || posterSharePending) return;
  const blob = posterBlob;
  if (!blob) {
    setShareStatus('Could not create poster in this browser.');
    return;
  }
  const fileName = `galetide-last-broadside-${seed}.png`;
  const token = posterToken;
  const action = ++posterActionSeq;
  const stillCurrent = (): boolean => token === posterToken && action === posterActionSeq;
  const file = typeof File !== 'undefined' ? new File([blob], fileName, { type: 'image/png' }) : null;
  const nav = navigator as Navigator & {
    share?: (data: ShareData) => Promise<void>;
    canShare?: (data: ShareData) => boolean;
  };
  if (touchCapable && file && typeof nav.share === 'function' && typeof nav.canShare === 'function') {
    let canFiles = false;
    try {
      canFiles = nav.canShare.call(navigator, { files: [file] });
    } catch {
      canFiles = false;
    }
    if (canFiles) {
      try {
        const pending = nav.share.call(navigator, {
          files: [file],
          title: 'GALETIDE — Last Broadside',
          text: 'My last broadside in the storm.',
        });
        if (pending && typeof pending.then === 'function') {
          posterSharePending = true;
          pending.then(
            () => {
              posterSharePending = false;
              if (stillCurrent()) setShareStatus('Poster shared.');
            },
            (err: unknown) => {
              posterSharePending = false;
              if (!stillCurrent()) return;
              if (err && typeof err === 'object' && (err as { name?: string }).name === 'AbortError') {
                setShareStatus('Share cancelled.');
                return;
              }
              openPosterFallback(blob, fileName);
            },
          );
          return;
        }
        if (stillCurrent()) setShareStatus('Poster shared.');
        return;
      } catch (err) {
        if (err && typeof err === 'object' && (err as { name?: string }).name === 'AbortError') {
          if (stillCurrent()) setShareStatus('Share cancelled.');
          return;
        }
      }
    }
  }
  if (!touchCapable) {
    const now = performance.now();
    if (now < posterDownloadAt) return;
    posterDownloadAt = now + 1000;
    releasePosterUrl();
    let url: string | null = null;
    try {
      url = URL.createObjectURL(blob);
      posterObjectUrl = url;
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setShareStatus('Poster download started.');
      schedulePosterRevoke();
    } catch {
      if (url) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // Ignore.
        }
        posterObjectUrl = null;
      }
      setShareStatus('Could not create poster in this browser.');
    }
    return;
  }
  openPosterFallback(blob, fileName);
}

async function loadIncomingChallenge(): Promise<void> {
  if (isRun || !isChallengeHashShape(location.hash)) return;
  try {
    incoming = await decodeDuelChallenge(location.hash);
  } catch {
    incoming = {
      version: null,
      versionOk: false,
      assisted: false,
      result: null,
      ghost: null,
      ghostCode: null,
      ghostDropped: null,
    };
  }
  incomingMeta = incoming.result;
  incomingGhost = incoming.versionOk ? incoming.ghost : null;
  linkCasualLock = incoming.versionOk ? incoming.assisted : null;
}

function setPressed(btn: HTMLElement, pressed: boolean): void {
  btn.setAttribute('aria-pressed', pressed ? 'true' : 'false');
}

function updatePauseUI(): void {
  const casualBtn = el('settingCasual') as HTMLButtonElement;
  const casualLocked = isRun || linkCasualLock !== null || practiceMode;
  const shownCasual = practiceMode ? true : useCasualForAttempt();
  casualBtn.hidden = isRun;
  casualBtn.disabled = casualLocked;
  casualBtn.textContent = practiceMode
    ? 'CASUAL ASSIST: PRACTICE'
    : `CASUAL ASSIST: ${shownCasual ? 'ON' : 'OFF'}`;
  setPressed(casualBtn, shownCasual);
  el('skipPracticeBtn').hidden = !practiceMode || isRun;

  const qPref: DuelQualityPref = lowOverride ? 'low' : qualityPref;
  const qualityButtons: [keyof typeof ids, DuelQualityPref][] = [
    ['qualityAuto', 'auto'],
    ['qualityHigh', 'high'],
    ['qualityMedium', 'medium'],
    ['qualityLow', 'low'],
  ];
  const highAllowed = view.supportsHighPostfx();
  for (const [key, pref] of qualityButtons) {
    const btn = el(key) as HTMLButtonElement;
    setPressed(btn, qPref === pref);
    btn.disabled = lowOverride || (pref === 'high' && !highAllowed);
  }
  const motionButtons: [keyof typeof ids, DuelMotionPref][] = [
    ['motionAuto', 'auto'],
    ['motionReduce', 'reduce'],
    ['motionFull', 'full'],
  ];
  for (const [key, pref] of motionButtons) setPressed(el(key), motionPref === pref);
  const shakeButtons: [keyof typeof ids, DuelShakePref][] = [
    ['shakeOff', 'off'],
    ['shakeLow', 'low'],
    ['shakeFull', 'full'],
  ];
  for (const [key, pref] of shakeButtons) setPressed(el(key), shakePref === pref);
  (el('soundRange') as HTMLInputElement).value = String(soundVolume);
  el('soundVal').textContent = soundMuted ? 'MUTED' : String(soundVolume);
  const muteBtn = el('soundMuteBtn') as HTMLButtonElement;
  setPressed(muteBtn, soundMuted);
  muteBtn.textContent = soundMuted ? 'UNMUTE' : 'MUTE';
  muteBtn.setAttribute('aria-label', soundMuted ? 'Unmute sound' : 'Mute sound');
  (el('soundRange') as HTMLInputElement).setAttribute('aria-valuetext', soundMuted ? `Muted, volume ${soundVolume}` : String(soundVolume));
  (el('audioResumeBtn') as HTMLButtonElement).hidden = !audio.needsResumePrompt;
}

function chooseQuality(pref: DuelQualityPref): void {
  if (lowOverride) return;
  const safePref = clampQualityPref(pref, { coarse: coarsePointer, canHigh: view.supportsHighPostfx() });
  qualityPref = safePref;
  writeStoredRaw(DUEL_QUALITY_KEY, encodeQualityPref(safePref));
  const when = performance.now();
  const tier = setQualityPreference(qualityMonitor, safePref, when);
  if (tier) {
    currentQualityTier = tier;
    view.setDuelQuality(tier);
    resetFrameClock();
    qualityWarmupUntil = when + 500;
  }
  updatePauseUI();
}
function chooseMotion(pref: DuelMotionPref): void {
  motionPref = pref;
  writeStoredRaw(DUEL_MOTION_KEY, encodeMotionPref(pref));
  applyComfort();
  updatePauseUI();
}
function chooseShake(pref: DuelShakePref): void {
  shakePref = pref;
  writeStoredRaw(DUEL_SHAKE_KEY, encodeShakePref(pref));
  applyComfort();
  updatePauseUI();
}
function setSoundVolume(volume: number): void {
  soundVolume = parseSoundVolume(encodeSoundVolume(volume));
  writeStoredRaw(DUEL_SOUND_KEY, encodeSoundVolume(soundVolume));
  audio.setVolume(soundVolume / 100);
  updatePauseUI();
}
function setSoundMuted(muted: boolean): void {
  soundMuted = !!muted;
  writeStoredRaw(DUEL_MUTE_KEY, encodeMuted(soundMuted));
  audio.setMuted(soundMuted);
  updatePauseUI();
}
function chooseCasual(on: boolean): void {
  if (isRun || linkCasualLock !== null || practiceMode) return;
  casualMode = on;
  writeStoredRaw(DUEL_CASUAL_KEY, encodeCasualMode(on));
  document.body.classList.toggle('casual-mode', casualMode);
  updatePauseUI();
}

function coachEnabled(): boolean {
  if (isChallengeHashShape(location.hash) || seedParam) return false;
  if (isRun) return touchCapable && !onboarded && params.get('tips') !== '1';
  if (params.get('tips') === '1') return true;
  return practiceMode;
}

function hideCoachLine(): void {
  el('captainBark').hidden = true;
  el('captainBark').classList.remove('coach');
  coachLine = -1;
  coachActive = false;
}

function showCoachLine(stage: number): void {
  const bark = el('captainBark');
  const lines = touchCapable
    ? attemptCasual
      ? [
          'Hold ◀ / ▶ to steer; hold BOOST / BRAKE on the right.',
          'When a gun panel says FIRE, tap FIRE.',
          'Hold FIRE 0.45s, then release, to fire a double-shot.',
        ]
      : [
          'Hold ◀ / ▶ to steer; drag THROTTLE to set speed.',
          'When a gun panel says FIRE, tap FIRE.',
          'Hold FIRE 0.45s, then release, to fire a double-shot.',
        ]
    : attemptCasual
      ? [
          'Auto-sail holds cruise — W boosts, S brakes. A/D steers.',
          'When a gun panel says FIRE, press SPACE or click.',
          'Hold SPACE or click, then release, to fire a double-shot.',
        ]
      : [
          'W/S sets speed, A/D steers. Keep a broadside toward the enemy.',
          'When a gun panel says FIRE, press SPACE or click.',
          'Hold SPACE or click, then release, to fire a double-shot.',
        ];
  bark.textContent = lines[stage] ?? '';
  bark.classList.add('coach');
  bark.hidden = false;
  coachLine = stage;
  coachActive = true;
}

function updateCoach(): void {
  if (phase !== 'racing' || paused || !coachOn) return;
  if (coachStage >= 3) return;
  if (salvos >= 3 || raceTime >= 45) {
    hideCoachLine();
    coachStage = 3;
    markOnboarded();
    return;
  }
  if (coachStage === 0) {
    if (coachLine !== 0) {
      showCoachLine(0);
      coachLineShownAt = raceTime;
    }
    if (raceTime - coachLineShownAt >= 4.5 || salvos > 0) {
      hideCoachLine();
      coachStage = 1;
    }
  } else if (coachStage === 1) {
    if (coachLine !== 1) {
      showCoachLine(1);
      coachLineShownAt = raceTime;
    }
    if (salvos > 0) {
      hideCoachLine();
      coachStage = lastPlayerShotDouble ? 3 : 2;
      if (coachStage >= 3) markOnboarded();
    } else if (raceTime - coachLineShownAt >= 6) {
      hideCoachLine();
      coachStage = 3;
      markOnboarded();
    }
  } else if (coachStage === 2) {
    if (coachLine !== 2) {
      showCoachLine(2);
      coachLineShownAt = raceTime;
    }
    if (raceTime - coachLineShownAt >= 5.5 || salvos >= 3) {
      hideCoachLine();
      coachStage = 3;
      markOnboarded();
    }
  }
}

function showToast(text: string, cls?: 'ahead' | 'behind' | 'perfect' | 'miss' | 'rake'): void {
  const t = el('toast');
  t.textContent = text;
  t.classList.remove('ahead', 'behind', 'perfect', 'miss', 'rake');
  if (cls) t.classList.add(cls);
  t.classList.add('show');
  toastTimer = 1.0;
}

function setPips(containerId: keyof typeof ids, ready: boolean): void {
  const pips = el(containerId).children;
  for (let i = 0; i < pips.length; i++) {
    pips[i].classList.toggle('ready', ready);
  }
}

function updateRunHud(): void {
  el('runHud').hidden = !isRun;
  if (!isRun) return;
  const stage = RUN_STAGES[runStage];
  el('runStage').textContent = `FIGHT ${runStage + 1}/${RUN_LENGTH} · ${stage.captain.toUpperCase()}`;
  el('runBest').textContent = `BEST ${runBest}/${RUN_LENGTH} · STREAK ${runStreak}`;
}

function clearTouchRestartTimer(): void {
  if (touchRestartTimer !== null) {
    clearTimeout(touchRestartTimer);
    touchRestartTimer = null;
  }
}

function syncTouchUi(): void {
  if (!touchCapable) return;
  const snap = touchControls.snapshot();
  const held = new Set(snap.controls);
  el('touchSteerLeft').classList.toggle('active', held.has('steer-left'));
  el('touchSteerRight').classList.toggle('active', held.has('steer-right'));
  el('touchBoost').classList.toggle('active', held.has('boost'));
  el('touchBrake').classList.toggle('active', held.has('brake'));
  el('touchFire').classList.toggle('active', held.has('fire'));
  const standard = snap.scheme === 'standard';
  el('touchThrottle').hidden = !standard;
  el('touchCasualControls').hidden = standard;
  const restart = el('touchRestart');
  restart.textContent = snap.restartArmed ? 'CONFIRM?' : 'RESTART';
  restart.setAttribute('aria-label', snap.restartArmed ? 'Confirm restart' : 'Restart');
  const pct = Math.round(Math.max(0, Math.min(1, snap.throttle ?? 0.5)) * 100);
  el('touchThrottleFill').style.width = `${pct}%`;
  el('touchThrottleLabel').textContent = `${pct}%`;
}

function cancelTouchInput(reason: string): void {
  touchControls.cancelAll(reason);
  clearTouchRestartTimer();
  syncTouchUi();
}

let activeModal: HTMLElement | null = null;
let previousFocus: HTMLElement | null = null;

function srAnnounce(text: string): void {
  const node = el('srStatus');
  if (node.textContent === text) node.textContent = '';
  node.textContent = text;
}

function syncTouchCopy(): void {
  for (const node of document.querySelectorAll<HTMLElement>('.help-touch')) node.hidden = !touchCapable;
  for (const node of document.querySelectorAll<HTMLElement>('.help-keyboard')) node.hidden = touchCapable;
}

const MODAL_FOCUS_SELECTOR =
  'button:not([disabled]):not([hidden]), a[href], input:not([disabled]):not([hidden]), select:not([disabled]):not([hidden]), textarea:not([disabled]):not([hidden]), [tabindex]:not([tabindex="-1"])';

function modalFocusables(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(MODAL_FOCUS_SELECTOR)].filter(
    (node) => !node.closest('[hidden]') && node.getClientRects().length > 0,
  );
}

function syncModalState(): void {
  const overlays = [...document.querySelectorAll<HTMLElement>('.overlay')];
  const top =
    overlays.filter((o) => !o.hidden && getComputedStyle(o).display !== 'none').pop() ?? null;
  if (top === activeModal) return;
  const previousModal = activeModal;
  if (!activeModal && top) {
    const current = document.activeElement;
    previousFocus = current instanceof HTMLElement && current !== document.body ? current : null;
  }
  activeModal = top;
  for (const child of Array.from(document.body.children)) {
    if (!(child instanceof HTMLElement)) continue;
    child.inert = top !== null && child !== top && child.id !== ids.srStatus;
  }
  if (top) {
    const focusables = modalFocusables(top);
    let target: HTMLElement | null = null;
    if (previousModal?.id === ids.posterModal && top.id === ids.result) {
      const postcard = el('postcardBtn');
      if (postcard instanceof HTMLElement && focusables.includes(postcard)) target = postcard;
    }
    target ??= focusables[0] ?? top.querySelector<HTMLElement>('.panel');
    target?.focus({ preventScroll: true });
  } else if (
    previousFocus &&
    previousFocus.isConnected &&
    !previousFocus.closest('[hidden]') &&
    !previousFocus.closest('[inert]')
  ) {
    const restore = previousFocus;
    previousFocus = null;
    restore.focus({ preventScroll: true });
  } else {
    previousFocus = null;
    const current = document.activeElement;
    if (current instanceof HTMLElement && current !== document.body && !current.closest('[inert]')) {
      current.blur();
    }
    const canvas = el('canvas');
    if (!document.hidden && document.activeElement !== canvas && !canvas.closest('[inert]')) {
      canvas.focus({ preventScroll: true });
    }
  }
}

function syncOverlayVisibility(): void {
  const size = readViewportSize();
  const rotate = el('rotateOverlay');
  const pause = el('pause');
  const context = el('contextOverlay');
  const rotateWasVisible = !rotate.hidden;
  const pauseWasVisible = !pause.hidden;
  const contextVisible = contextLost || contextOverlayOpen;
  const rotateVisible =
    !contextVisible &&
    shouldShowRotateOverlay(
      touchCapable,
      size.width,
      size.height,
      phase,
      paused,
      pauseReason,
    );
  rotate.hidden = !rotateVisible;
  const pauseVisible = paused && !rotateVisible && !contextVisible;
  pause.hidden = !pauseVisible;
  context.hidden = !contextVisible;
  if (rotateVisible && !rotateWasVisible) {
    srAnnounce('Rotate device to landscape to play. Game paused.');
  } else if (pauseVisible && !pauseWasVisible) {
    srAnnounce('Game paused. Tap Resume to continue.');
  }
}

function syncContextUi(): void {
  const btn = el('contextResumeBtn') as HTMLButtonElement;
  btn.disabled = contextLost;
  btn.textContent = contextLost ? 'RESTORING GRAPHICS…' : 'TAP TO RESUME';
}

function resumeFromContext(): void {
  if (contextLost) return;
  contextOverlayOpen = false;
  if (paused) {
    if (pauseReason === 'user') {
      syncOverlayVisibility();
      return;
    }
    if (!resumeGame()) syncOverlayVisibility();
    return;
  }
  syncOverlayVisibility();
  if (frameHandler && !document.hidden) startLoop();
}

function cancelHold(): void {
  const source = holdSource;
  const pointerId = holdPointerId;
  holdSource = null;
  holdPointerId = null;
  fireHeld = false;
  fireHoldStart = 0;
  fireChargeReadySent = false;
  if (source === 'key') touchControls.cancelExternalFire('key');
  else if (source === 'pointer') touchControls.cancelExternalFire('mouse');
  else if (source === 'touch' && pointerId !== null) {
    touchControls.cancel(pointerId);
    syncTouchUi();
  }
}

let frameAcc = 0;
const SINK_DURATION = 1.2;
const SINK_SKIP_AFTER = 0.3;

function finishSink(): void {
  if (phase !== 'sinking') return;
  phase = 'over';
  frameAcc = 0;
  hitStop = 0;
  sinkAudioPending = false;
  showResult();
}

function startStage(initial = false): void {
  if (!contextLost) contextOverlayOpen = false;
  flushPendingQuality();
  stageStarts++;
  attemptCasual = practiceMode ? true : useCasualForAttempt();
  if (isRun) {
    duel = makeDuel(waves, stageSeed(seed, runStage), stageDuelOptions(runStage, runHull, runMods));
  } else if (practiceMode) {
    duel = makeDuel(waves, seed, {
      casual: attemptCasual,
      difficulty: 'rookie',
      grace: 6,
      hazards: false,
    });
  } else {
    duel = makeDuel(waves, seed, { hazards: true, casual: attemptCasual });
  }
  view.setDuelEnemyKind(duel.preset.kind);
  phase = 'countdown';
  countdown = initial ? 0.9 : 0.35;
  countdownTotal = countdown;
  paused = false;
  pauseReason = null;
  throttleTarget = 0.5;
  fireQueued = false;
  fireQueuedDouble = false;
  cancelHold();
  clearTouchRestartTimer();
  touchControls.reset();
  touchControls.setScheme(duel.playerCasual ? 'casual' : 'standard');
  syncTouchUi();
  sinkTimer = 0;
  sinkAudioPending = false;
  raceTime = 0;
  ghostSamples = [];
  ghostSampleAcc = 0;
  ghostDuration = 0;
  resetSharePosterState();
  salvos = 0;
  hits = 0;
  rakes = 0;
  hazardDamage = { player: 0, enemy: 0 };
  lightningHits = 0;
  lightningWarns = 0;
  reefHits = 0;
  reefShellHits = 0;
  shotsByType = { normal: 0, double: 0 };
  flash = 0;
  lightningTimer = 4 + Math.random() * 3;
  stormCur = 0.15;
  toastTimer = 0;
  keys.clear();
  hitStop = 0;
  hitStopCooldown = 0;
  lastPlayerShotDouble = false;
  doubleReload = { player: { port: false, star: false }, enemy: { port: false, star: false } };
  fuseLitNotified = false;
  fuseAnnounced = false;
  barkTimer = isRun ? 6.0 : 0;
  camMode = 'chase';
  camLook = 0;
  camZoom = 1;
  coachOn = coachEnabled();
  coachStage = 0;
  coachLine = -1;
  coachActive = false;
  qualityWarmupUntil = performance.now() + 1500;
  document.body.classList.toggle('casual-mode', !isRun && attemptCasual);
  view.setVisualSeed(isRun ? stageSeed(seed, runStage) : seed);
  view.setDuelGhost(null);
  view.resetCameraDuel(duel);
  view.setDuelCamera(camMode, camLook, camZoom);
  el('hud').hidden = false;
  el('result').hidden = true;
  el('result').dataset.outcome = '';
  el('runRefit').hidden = true;
  el('pause').hidden = true;
  el('rotateOverlay').hidden = true;
  el('arrow').hidden = true;
  el('marker').hidden = true;
  el('countdown').hidden = false;
  el('countdown').textContent = 'READY';
  el('toast').classList.remove('show', 'ahead', 'behind', 'perfect', 'miss', 'rake');
  document.body.classList.remove('low-hull', 'tempest');
  el('fuseWarning').hidden = true;
  el('tempestBanner').hidden = true;
  el('fireCharge').hidden = true;
  el('fireCharge').classList.remove('ready');
  el('resCaptain').hidden = true;
  el('resStamp').hidden = true;
  el('resDaily').hidden = true;
  el('resChallenge').hidden = true;
  el('shareStatus').textContent = '';
  el('shareBtn').hidden = isRun || practiceMode;
  el('postcardBtn').hidden = practiceMode;
  const bark = el('captainBark');
  bark.classList.remove('coach');
  if (isRun) {
    el('runHud').hidden = false;
    bark.textContent = RUN_STAGES[runStage].intro;
    bark.hidden = false;
  } else {
    el('runHud').hidden = true;
    bark.hidden = true;
  }
  updateRunHud();
  updateModeTag();
  updateChallengeBanner();
  updatePauseUI();
  updateHud();
  syncOrientationState();
  (document.activeElement as HTMLElement | null)?.blur?.();
  if (frameHandler && !paused && !contextLost && !contextOverlayOpen && !document.hidden) startLoop();
}

function restart(initial = false): void {
  if (isRun) {
    runStage = 0;
    runHull = 100;
    runMods = { ...DEFAULT_PLAYER_MODS };
  } else if (practiceMode && phase === 'over') {
    finishPractice();
  }
  startStage(initial);
}

function requestHitStop(ms: number): void {
  if (phase !== 'racing' || reducedMotionActive) return;
  if (hitStopCooldown > 0) return;
  hitStop = Math.max(hitStop, ms / 1000);
  hitStopCooldown = 0.06;
}

function handleEvents(events: DuelEvents): void {
  let enemyHitCount = 0;
  let enemyHitDmg = 0;
  let enemyRakeCount = 0;
  let playerHitCount = 0;
  let playerHitDmg = 0;
  let playerMisses = 0;
  let playerNearMiss = false;

  for (const f of events.fired) {
    const ship = f.owner === 'player' ? duel.player : duel.enemy;
    const distCheck = f.owner === 'player' ? 0 : 16;
    view.broadsideFx(ship, f.side, f.double);
    audio.cannon(f.owner === 'player' ? 1 : 0.72, distCheck, f.double);
    view.duelRecoil(ship, f.double ? 1.6 : 1, f.side);
    view.addShake(f.owner === 'player' ? 0.18 : 0.1);
    doubleReload[f.owner][f.side === 1 ? 'port' : 'star'] = f.double;
    if (f.owner === 'player') {
      salvos++;
      shotsByType[f.double ? 'double' : 'normal']++;
      lastPlayerShotDouble = f.double;
    }
  }
  for (const h of events.hits) {
    const ship = h.target === 'player' ? duel.player : duel.enemy;
    const attacker = h.target === 'player' ? duel.enemy : duel.player;
    const dist = Math.hypot(h.x - attacker.x, h.z - attacker.z);
    view.woodHitFx(ship, h.x, h.y, h.z, h.rake);
    audio.hitWood(1, h.target === 'player' ? 0.1 : dist * 0.015, h.rake);
    const hitSide: BroadsideSide =
      (attacker.x - ship.x) * Math.cos(ship.yaw) - (attacker.z - ship.z) * Math.sin(ship.yaw) >= 0 ? 1 : -1;
    view.duelRecoil(ship, 0.7, hitSide);
    view.addShake(h.target === 'player' ? 0.3 : 0.16);
    if (h.target === 'enemy') {
      hits++;
      enemyHitCount++;
      enemyHitDmg += h.damage;
      if (h.rake) {
        rakes++;
        enemyRakeCount++;
      }
    } else {
      playerHitCount++;
      playerHitDmg += h.damage;
    }
  }
  for (const s of events.splashes) {
    const dist = s.owner === 'player'
      ? Math.hypot(s.x - duel.enemy.x, s.z - duel.enemy.z)
      : Math.hypot(s.x - duel.player.x, s.z - duel.player.z);
    view.splashFx(s.x, s.y, s.z, 1);
    audio.splash(5, dist * 0.015);
    if (s.owner === 'player' && phase === 'racing' && duel.outcome === null) {
      playerMisses++;
      if (s.near) playerNearMiss = true;
    }
  }
  if (enemyHitCount > 0) {
    if (enemyRakeCount === enemyHitCount && enemyRakeCount > 0) {
      showToast(`RAKE${enemyHitCount > 1 ? ` x${enemyHitCount}` : ''}  -${enemyHitDmg}`, 'rake');
    } else {
      showToast(enemyHitCount > 1 ? `HIT x${enemyHitCount}  -${enemyHitDmg}` : `HIT  -${enemyHitDmg}`, 'perfect');
    }
    el('hullEnemy').animate([{ filter: 'brightness(2.2)' }, { filter: 'brightness(1)' }], { duration: 260 });
  } else if (playerMisses > 0) {
    showToast(playerNearMiss ? 'MISS — WIDE' : 'MISS — SHORT', 'miss');
  }
  if (playerHitCount > 0) {
    showToast(playerHitCount > 1 ? `HULL HIT x${playerHitCount}  -${playerHitDmg}` : `HULL HIT  -${playerHitDmg}`, 'behind');
    el('hullPlayer').animate([{ filter: 'brightness(2.2)' }, { filter: 'brightness(1)' }], { duration: 260 });
  }
  for (const ex of events.explosions) {
    view.explosionFx(ex.x, ex.y, ex.z, ex.radius);
    const dist = Math.hypot(ex.x - duel.player.x, ex.z - duel.player.z);
    audio.explosion(1, dist * 0.015);
    view.addShake(ex.hit ? 0.75 : 0.5);
    if (ex.hit) showToast(`CINDER BLAST  -${ex.damage}`, 'behind');
    else showToast('CINDER DETONATED', 'perfect');
  }

  for (const h of events.hazards) {
    if (h.kind === 'lightningWarn') {
      lightningWarns++;
      audio.lightningWarn(h.duration);
    } else if (h.kind === 'lightningStrike') {
      view.lightningStrikeFx(h.x, h.y, h.z, h.radius);
      const dist = Math.hypot(h.x - duel.player.x, h.z - duel.player.z);
      audio.lightningStrike(dist * 0.015);
      view.addShake(h.playerHit ? 0.7 : 0.35);
      if (h.playerHit) {
        view.hitKick(0.8);
        showToast(`LIGHTNING  -${h.playerDamage}`, 'behind');
      } else if (h.enemyHit) {
        showToast(`ENEMY STRUCK  -${h.enemyDamage}`, 'perfect');
      }
      hazardDamage.player += h.playerDamage;
      hazardDamage.enemy += h.enemyDamage;
      lightningHits += Number(h.playerHit) + Number(h.enemyHit);
    } else if (h.kind === 'reefShipHit') {
      const ship = h.target === 'player' ? duel.player : duel.enemy;
      const dist = Math.hypot(h.x - duel.player.x, h.z - duel.player.z);
      view.reefShipFx(ship, h.x, h.y, h.z);
      audio.reefHit(1, dist * 0.015);
      view.addShake(h.target === 'player' ? 0.35 : 0.18);
      if (h.target === 'player') showToast(`REEF  -${h.damage}`, 'behind');
      else showToast(`ENEMY HIT REEF  -${h.damage}`, 'perfect');
      hazardDamage[h.target] += h.damage;
      reefHits++;
    } else {
      view.reefShellFx(h.x, h.y, h.z);
      const dist = Math.hypot(h.x - duel.player.x, h.z - duel.player.z);
      audio.reefHit(0.65, dist * 0.015);
      reefShellHits++;
    }
  }

  if (events.hits.length > 0 || events.explosions.length > 0) {
    let stopMs = 10;
    const lethal = duel.enemy.dead || duel.enemy.hull <= 0 || duel.player.dead || duel.player.hull <= 0;
    if (lethal) stopMs = 35;
    else if (events.explosions.length > 0) stopMs = 20;
    else if (enemyHitCount > 0 && lastPlayerShotDouble) stopMs = 20;
    requestHitStop(stopMs);
  }
}

function showResult(): void {
  const win = duel.outcome === 'win';
  resetSharePosterState();
  paused = false;
  pauseReason = null;
  flushPendingQuality();
  cancelHold();
  cancelTouchInput('overlay');
  el('pause').hidden = true;
  el('rotateOverlay').hidden = true;
  sinkAudioPending = false;
  fireQueued = false;
  fireQueuedDouble = false;
  hideCoachLine();
  el('fireCharge').hidden = true;
  el('fireCharge').classList.remove('ready');

  if (isRun) {
    if (win && runStage < RUN_LENGTH - 1) {
      runBest = Math.max(runBest, Math.min(RUN_LENGTH, runStage + 1));
      writeStoredInt(RUN_BEST_KEY, runBest);
      runHull = Math.max(1, Math.min(100, Math.round(duel.player.hull)));
      phase = 'refit';
      keys.clear();
      el('countdown').hidden = true;
      el('result').hidden = true;
      el('result').dataset.outcome = '';
      el('arrow').hidden = true;
      el('marker').hidden = true;
      el('fuseWarning').hidden = true;
      el('tempestBanner').hidden = true;
      document.body.classList.remove('low-hull', 'tempest');
      audio.setTempest(false);
      el('runRefit').hidden = false;
      el('refitHull').textContent = `HULL ${runHull} / 100`;
      updateRunHud();
      audio.uiConfirm();
      (el('refitRepair') as HTMLButtonElement).disabled = runHull >= 100;
      (el('refitPlated') as HTMLButtonElement).disabled = runMods.firstHitHalf;
      const panel = el('runRefit').querySelector<HTMLElement>('.panel');
      if (panel) {
        panel.tabIndex = -1;
        panel.focus();
      }
      return;
    }
    const stage = RUN_STAGES[runStage];
    if (win) {
      runBest = Math.max(runBest, RUN_LENGTH);
      runStreak += 1;
    } else {
      runBest = Math.max(runBest, Math.min(RUN_LENGTH, runStage));
      runStreak = 0;
    }
    persistRun();
    el('result').dataset.outcome = win ? 'win' : 'loss';
    if (win) {
      el('resultSub').textContent = 'RUN COMPLETE';
      el('resultTitle').textContent = `${stage.captain.toUpperCase()} BROUGHT TO BAY`;
      el('resCaptain').textContent = `${stage.shipName} — ${stage.win}`;
      el('resCaptain').hidden = false;
      el('resStamp').textContent = 'WANTED';
      el('resStamp').hidden = false;
    } else {
      el('resultSub').textContent = 'DEFEATED';
      el('resultTitle').textContent = `${stage.shipName.toUpperCase()} CLAIMS YOUR HULL`;
      el('resCaptain').textContent = `${stage.captain} — ${stage.loss}`;
      el('resCaptain').hidden = false;
      el('resStamp').hidden = true;
    }
    el('duelAgain').textContent = 'RUN AGAIN';
    el('resTime').textContent = `${raceTime.toFixed(1)}s`;
    el('resHull').textContent = String(Math.max(0, Math.round(duel.player.hull)));
    el('resSalvos').textContent = String(salvos);
    el('resHits').textContent = String(hits);
    el('resDaily').hidden = true;
    el('resChallenge').hidden = true;
    el('shareBtn').hidden = true;
    el('postcardBtn').hidden = false;
    el('runOffer').hidden = true;
    el('shareStatus').textContent = '';
    el('result').hidden = false;
    preparePoster();
    updateRunHud();
    audio.stinger(win);
    el('duelAgain').focus();
    return;
  }

  if (practiceMode) {
    markOnboarded();
    el('result').dataset.outcome = win ? 'win' : 'loss';
    el('resultSub').textContent = 'DRILL COMPLETE';
    el('resultTitle').textContent = win ? 'YOU HAVE THE HELM' : 'KEEP YOUR FEET';
    el('resCaptain').textContent = win
      ? 'Practice rules: Rookie gunner, no hazards. Now try it against a live ship.'
      : 'Practice rules: Rookie gunner, no hazards. Sail again when ready.';
    el('resCaptain').hidden = false;
    el('resStamp').hidden = true;
    el('duelAgain').textContent = 'SAIL REAL DUEL';
    el('resTime').textContent = `${raceTime.toFixed(1)}s`;
    el('resHull').textContent = String(Math.max(0, Math.round(duel.player.hull)));
    el('resSalvos').textContent = String(salvos);
    el('resHits').textContent = String(hits);
    el('resDaily').hidden = true;
    el('resChallenge').hidden = true;
    el('challengeBanner').hidden = true;
    el('shareBtn').hidden = true;
    el('postcardBtn').hidden = true;
    el('runOffer').hidden = false;
    el('shareStatus').textContent = '';
    updateModeTag();
    el('result').hidden = false;
    audio.stinger(win);
    el('duelAgain').focus();
    return;
  }

  el('resultSub').textContent = win ? 'VICTORY' : 'DEFEATED';
  el('resultTitle').textContent = win ? 'ENEMY SHIP SUNK' : 'YOUR SHIP SANK';
  el('result').dataset.outcome = win ? 'win' : 'loss';
  el('resCaptain').hidden = true;
  el('resStamp').hidden = true;
  el('duelAgain').textContent = 'SAIL AGAIN';
  el('resTime').textContent = `${raceTime.toFixed(1)}s`;
  el('resHull').textContent = String(Math.max(0, Math.round(duel.player.hull)));
  el('resSalvos').textContent = String(salvos);
  el('resHits').textContent = String(hits);

  const meta = currentMeta(win ? 'win' : 'lose');
  if (isDaily) {
    const state = attemptCasual ? dailyCasualState : dailyState;
    const rec = recordDailyResult(state, todaySeed, meta.outcome, raceTime, meta.hull);
    if (attemptCasual) dailyCasualState = rec.state;
    else dailyState = rec.state;
    persistDaily(attemptCasual ? DUEL_DAILY_CASUAL_KEY : DUEL_DAILY_KEY, rec.state);
    const first = rec.state.firstWin ? 'WIN' : 'LOSS';
    const firstTime = rec.state.firstTime !== null ? ` ${rec.state.firstTime.toFixed(1)}s` : '';
    const prefix = attemptCasual ? 'CASUAL DAILY' : 'DAILY';
    const streakLabel = attemptCasual ? 'CASUAL STREAK' : 'STREAK';
    el('resDaily').textContent = rec.counted
      ? `${prefix} FIRST TRY — ${first} ${raceTime.toFixed(1)}s · HULL ${meta.hull} · ${streakLabel} ${rec.state.streak}`
      : `${attemptCasual ? 'CASUAL' : 'DAILY'} PRACTICE — first try ${first}${firstTime} · ${streakLabel} ${rec.state.streak}`;
    el('resDaily').hidden = false;
  } else {
    el('resDaily').hidden = true;
  }
  if (incomingMeta) {
    const line = el('resChallenge');
    if (incoming.versionOk && incoming.version === DUEL_GHOST_VERSION && incoming.assisted === attemptCasual) {
      const cmp = compareDuelResults(meta, incomingMeta);
      const target = `${incomingMeta.outcome === 'win' ? 'WIN' : 'LOSS'} · ${incomingMeta.time.toFixed(1)}s · ${incomingMeta.hull} hull`;
      line.className = `res-challenge${cmp > 0 ? ' win' : cmp < 0 ? ' loss' : ''}`;
      line.textContent =
        cmp > 0
          ? `GHOST BEATEN — you ${raceTime.toFixed(1)}s / ${meta.hull} hull vs ghost ${target}`
          : cmp < 0
            ? `GHOST WON — you ${raceTime.toFixed(1)}s / ${meta.hull} hull vs ghost ${target}`
            : `GHOST TIED — ${target}`;
    } else {
      line.className = 'res-challenge';
      line.textContent =
        incoming.versionOk && incoming.version === DUEL_GHOST_VERSION
          ? 'GHOST RESULT — UNRANKED (different ruleset)'
          : 'GHOST RESULT — UNRANKED (incompatible version)';
    }
    line.hidden = false;
  } else {
    el('resChallenge').hidden = true;
  }
  el('resCaptain').hidden = true;
  el('challengeBanner').hidden = true;
  el('shareBtn').hidden = false;
  el('postcardBtn').hidden = false;
  el('runOffer').hidden = false;
  el('shareStatus').textContent = '';
  prepareShareLink();
  updateModeTag();
  el('result').hidden = false;
  preparePoster();
  audio.stinger(win);
  el('duelAgain').focus();
}

function sideCue(
  side: BroadsideSide,
  ang: number,
  minA: number,
  maxA: number,
): { angleBearing: boolean; deg: number; turn: 'LEFT' | 'RIGHT' } {
  const eps = 1e-9;
  const a = side === 1 ? ang : -ang;
  const angleBearing = a >= minA - eps && a <= maxA + eps;
  let aim: number;
  if (side === 1) aim = ang < minA ? minA : ang > maxA ? maxA : ang;
  else aim = ang > -minA ? -minA : ang < -maxA ? -maxA : ang;
  const delta = wrapAngle(ang - aim);
  return {
    angleBearing,
    deg: Math.max(1, Math.round((Math.abs(delta) * 180) / Math.PI)),
    turn: delta >= 0 ? 'LEFT' : 'RIGHT',
  };
}

function renderSide(
  ship: ShipState,
  enemy: ShipState,
  side: BroadsideSide,
  boxKey: keyof typeof ids,
  pipsKey: keyof typeof ids,
  stateKey: keyof typeof ids,
): void {
  const reload = side === 1 ? ship.reloadPort : ship.reloadStar;
  const loaded = reload <= 0;
  const bears = playerBroadsideBears(duel, enemy.x, enemy.z, side);
  const ang = bearingTo(ship, enemy.x, enemy.z);
  const dist = Math.hypot(enemy.x - ship.x, enemy.z - ship.z);
  const cue = sideCue(side, ang, duel.hand.minAngle, duel.hand.maxAngle);
  setPips(pipsKey, loaded);
  const box = el(boxKey);
  box.classList.toggle('fire', loaded && bears);
  const isDouble =
    ship.side === 'player'
      ? side === 1
        ? doubleReload.player.port
        : doubleReload.player.star
      : side === 1
        ? doubleReload.enemy.port
        : doubleReload.enemy.star;
  box.classList.toggle('double-reload', isDouble);
  if (loaded) {
    if (!cue.angleBearing) {
      el(stateKey).textContent = `TURN ${cue.turn} ${cue.deg}°`;
    } else if (dist < BROADSIDE_MIN_RANGE) {
      el(stateKey).textContent = 'TOO CLOSE';
    } else if (dist > BROADSIDE_MAX_RANGE) {
      el(stateKey).textContent = 'TOO FAR';
    } else {
      el(stateKey).textContent = 'FIRE';
    }
  } else {
    el(stateKey).textContent = `${reload.toFixed(1)}s`;
  }
}

function updateHud(): void {
  const p = duel.player;
  const e = duel.enemy;

  if (p.reloadPort <= 0) doubleReload.player.port = false;
  if (p.reloadStar <= 0) doubleReload.player.star = false;
  if (e.reloadPort <= 0) doubleReload.enemy.port = false;
  if (e.reloadStar <= 0) doubleReload.enemy.star = false;

  if (duel.enemyFuse >= 0 && !e.dead) {
    if (!fuseAnnounced) {
      fuseAnnounced = true;
      showToast(`FUSE LIT — CLEAR ${CINDER_BLAST_RADIUS}m`, 'behind');
    }
    if (!fuseLitNotified && audio.ready) {
      fuseLitNotified = true;
      audio.fuseLit();
    }
  } else if (duel.enemyFuse < 0) {
    fuseAnnounced = false;
    fuseLitNotified = false;
  }
  const fuseEl = el('fuseWarning');
  fuseEl.hidden = !(duel.enemyFuse >= 0 && phase === 'racing' && !e.dead);
  fuseEl.textContent = `FUSE ${Math.max(0, duel.enemyFuse).toFixed(1)}s — CLEAR ${CINDER_BLAST_RADIUS}m`;

  const showTempest = lowHullTempestActive(duel) && phase !== 'over' && phase !== 'refit';
  document.body.classList.toggle('tempest', showTempest);
  el('tempestBanner').hidden = !showTempest;
  audio.setTempest(showTempest);

  const pHull = el('hullPlayer');
  const eHull = el('hullEnemy');
  pHull.style.width = `${Math.max(0, (p.hull / p.hullMax) * 100)}%`;
  eHull.style.width = `${Math.max(0, (e.hull / e.hullMax) * 100)}%`;
  pHull.classList.toggle('low', p.hull <= lowHullThreshold(p));
  eHull.classList.toggle('low', e.hull <= lowHullThreshold(e));
  el('hullPlayerNum').textContent = String(Math.max(0, Math.round(p.hull)));
  el('hullEnemyNum').textContent = String(Math.max(0, Math.round(e.hull)));

  renderSide(p, e, 1, 'portBox', 'portPips', 'portState');
  renderSide(p, e, -1, 'starBox', 'starPips', 'starState');

  el('throttleFill').style.width = `${Math.round(throttleTarget * 100)}%`;
  el('throttleVal').textContent = `${Math.round(throttleTarget * 100)}%`;
  el('speed').textContent = `${(p.speed * 1.94384).toFixed(0)} kn`;
  const hdg = Math.round(((p.yaw * 180) / Math.PI + 360) % 360);
  el('hdg').textContent = `HDG ${String(hdg).padStart(3, '0')}°`;

  // Sea-direction vane: arrow points where the dominant swell travels relative to the bow.
  const fx = Math.sin(p.yaw);
  const fz = Math.cos(p.yaw);
  const wdx = waves.dx[0];
  const wdz = waves.dz[0];
  const seaAng = Math.atan2(fz * wdx - fx * wdz, fx * wdx + fz * wdz);
  el('vane').style.transform = `rotate(${((-seaAng * 180) / Math.PI).toFixed(1)}deg)`;

  const dist = Math.hypot(e.x - p.x, e.z - p.z);
  const ang = bearingTo(p, e.x, e.z);
  const minA = duel.hand.minAngle;
  const maxA = duel.hand.maxAngle;
  const portCue = sideCue(1, ang, minA, maxA);
  const starCue = sideCue(-1, ang, minA, maxA);
  const portAngle = portCue.angleBearing;
  const starAngle = starCue.angleBearing;
  const portBears = playerBroadsideBears(duel, e.x, e.z, 1);
  const starBears = playerBroadsideBears(duel, e.x, e.z, -1);
  const inArc = portAngle || starAngle;
  const inRange = dist >= BROADSIDE_MIN_RANGE && dist <= BROADSIDE_MAX_RANGE;
  const portReady = p.reloadPort <= 0;
  const starReady = p.reloadStar <= 0;
  const ready = (portBears && portReady) || (starBears && starReady);

  let cueText = `ENEMY · ${Math.round(dist)}m`;
  if (ready) {
    cueText = 'FIRE [SPACE]';
  } else if (inArc && !inRange) {
    cueText = dist < BROADSIDE_MIN_RANGE ? 'TOO CLOSE' : 'TOO FAR';
  } else if (!inArc && (portReady || starReady)) {
    let pick = portCue;
    if (portReady && starReady) pick = portCue.deg <= starCue.deg ? portCue : starCue;
    else if (starReady) pick = starCue;
    cueText = `TURN ${pick.turn} ${pick.deg}°`;
  }

  document.body.classList.toggle(
    'low-hull',
    p.hull <= lowHullThreshold(p) && !p.dead && phase !== 'over' && phase !== 'refit',
  );

  const charge = el('fireCharge');
  if (fireHeld && phase === 'racing' && !paused) {
    const elapsed = (performance.now() - fireHoldStart) / (DOUBLE_HOLD_TIME * 1000);
    const charged = elapsed >= 1;
    const anyLoaded = portReady || starReady;
    charge.hidden = false;
    el('fireChargeFill').style.width = `${Math.min(1, elapsed) * 100}%`;
    let chargeLabel = anyLoaded ? 'HOLD FOR DOUBLE' : 'RELOADING — HOLD';
    if (charged) {
      if (ready) chargeLabel = 'DOUBLE READY — RELEASE';
      else if (!anyLoaded) chargeLabel = 'RELOADING — RELEASE';
      else if (!inArc) chargeLabel = 'TURN TO AIM — RELEASE';
      else chargeLabel = dist < BROADSIDE_MIN_RANGE ? 'TOO CLOSE — RELEASE' : 'TOO FAR — RELEASE';
    }
    el('fireChargeLabel').textContent = chargeLabel;
    charge.classList.toggle('ready', charged && ready);
    if (charged && ready && !fireChargeReadySent) {
      fireChargeReadySent = true;
      audio.chargeReady();
    }
  } else {
    charge.hidden = true;
    charge.classList.remove('ready');
  }

  // Enemy marker above the ship when on-screen.
  const marker = el('marker');
  if (e.dead || phase === 'over' || phase === 'sinking' || phase === 'refit') {
    marker.hidden = true;
  } else {
    const proj = view.projectPoint(e.x, e.y + 13, e.z);
    if (proj.visible) {
      marker.hidden = false;
      marker.style.left = `${proj.x}px`;
      marker.style.top = `${proj.y}px`;
      marker.classList.toggle('ready', ready);
      marker.classList.toggle('inarc', inArc && !ready);
      marker.classList.toggle('farrange', !inRange);
      el('markerDist').textContent = cueText;
    } else {
      marker.hidden = true;
    }
  }

  // Enemy edge arrow when off-screen.
  const arrow = el('arrow');
  if (e.dead || phase === 'over' || phase === 'sinking' || phase === 'refit') {
    arrow.hidden = true;
  } else {
    const proj = view.projectPoint(e.x, e.y + 8, e.z);
    if (proj.visible) {
      arrow.hidden = true;
    } else {
      arrow.hidden = false;
      arrow.classList.toggle('ready', ready);
      arrow.classList.toggle('inarc', inArc && !ready);
      arrow.classList.toggle('farrange', !inRange);
      const { width: w, height: h } = readViewportSize();
      let ax: number;
      let ay: number;
      if (!proj.infront) {
        const rel = view.cameraBearingTo(e.x, e.z);
        ax = rel >= 0 ? 42 : w - 42;
        ay = h * 0.55;
      } else {
        ax = Math.max(42, Math.min(w - 42, proj.x));
        ay = Math.max(42, Math.min(h - 42, proj.y));
      }
      arrow.style.left = `${ax}px`;
      arrow.style.top = `${ay}px`;
      const dx = ax - w / 2;
      const dy = ay - h / 2;
      const deg = (Math.atan2(dx, -dy) * 180) / Math.PI;
      arrow.style.transform = `translate(-50%, -50%) rotate(${deg.toFixed(1)}deg)`;
    }
  }

  updateRunHud();
}

function cycleCamera(): void {
  const order: Array<'chase' | 'wide' | 'tactical'> = ['chase', 'wide', 'tactical'];
  camMode = order[(order.indexOf(camMode) + 1) % order.length];
  view.setDuelCamera(camMode, camLook, camZoom);
  showToast(`CAMERA: ${camMode.toUpperCase()}`);
}

function trySkipTransition(): boolean {
  if (paused) return false;
  if (phase === 'countdown' && countdownTotal - countdown >= 0.12) {
    countdown = Math.min(countdown, 0.001);
    return true;
  }
  if (phase === 'sinking' && sinkTimer <= SINK_DURATION - SINK_SKIP_AFTER) {
    finishSink();
    return true;
  }
  return false;
}

function pauseGame(reason: AutoPauseReason): boolean {
  if (paused) {
    // Backgrounding can fire blur before visibilitychange; keep the stronger hidden reason.
    if (reason === 'hidden' && pauseReason !== null && pauseReason !== 'user' && pauseReason !== 'hidden') {
      pauseReason = 'hidden';
      lastAutoPauseReason = 'hidden';
    }
    return false;
  }
  if (!shouldAutoPause(phase, paused)) return false;
  paused = true;
  pauseReason = reason;
  skipAudioAfterPause = true;
  if (reason !== 'user') lastAutoPauseReason = reason;
  // Pending quality is applied after context restore instead (GL is unusable while lost).
  if (!contextLost) flushPendingQuality();
  keys.clear();
  cancelHold();
  cancelTouchInput('pause');
  fireQueued = false;
  fireQueuedDouble = false;
  hideCoachLine();
  audio.suspend();
  stopLoop();
  updatePauseUI();
  syncOverlayVisibility();
  return true;
}

function resumeGame(): boolean {
  if (!paused || contextLost || contextOverlayOpen) return false;
  const size = readViewportSize();
  if (!canResume(touchCapable, size.width, size.height, phase)) {
    if (pauseReason === 'user') pauseReason = 'rotate';
    syncOverlayVisibility();
    srAnnounce('Rotate device to landscape to resume.');
    return false;
  }
  paused = false;
  pauseReason = null;
  syncOverlayVisibility();
  qualityWarmupUntil = performance.now() + 500;
  const current = document.activeElement;
  if (current instanceof HTMLElement) current.blur();
  if (!document.hidden) startLoop();
  srAnnounce('Resumed.');
  return true;
}

function syncOrientationState(): void {
  if (contextLost || contextOverlayOpen) return;
  const size = readViewportSize();
  if (
    touchCapable &&
    isPortraitViewport(size.width, size.height) &&
    isActivePhase(phase) &&
    !paused
  ) {
    pauseGame('rotate');
    return;
  }
  syncOverlayVisibility();
}

function togglePause(): void {
  if (contextLost || contextOverlayOpen) return;
  if (paused) {
    resumeGame();
    return;
  }
  if (!isActivePhase(phase)) return;
  if (!el('rotateOverlay').hidden) return;
  pauseGame('user');
}

function startHold(source: 'key' | 'pointer' | 'touch', pointerId?: number): boolean {
  if (phase !== 'racing' || paused || holdSource !== null) return false;
  const now = performance.now();
  if (source === 'key' || source === 'pointer') {
    if (!touchControls.startExternalFire(source === 'key' ? 'key' : 'mouse', now)) return false;
  }
  holdSource = source;
  holdPointerId = source === 'key' ? null : (pointerId ?? null);
  fireHeld = true;
  fireHoldStart = now;
  fireChargeReadySent = false;
  return true;
}

function releaseFire(durationMs: number, source: 'key' | 'pointer' | 'touch', pointerId?: number): void {
  if (!fireHeld) return;
  if (holdSource !== source) return;
  if ((source === 'pointer' || source === 'touch') && holdPointerId !== (pointerId ?? null)) return;
  holdSource = null;
  holdPointerId = null;
  fireHeld = false;
  fireChargeReadySent = false;
  const now = performance.now();
  if (source === 'key') touchControls.releaseExternalFire('key', now);
  else if (source === 'pointer') touchControls.releaseExternalFire('mouse', now);
  if (phase === 'racing' && !paused) {
    const doubleShot = durationMs >= DOUBLE_HOLD_TIME * 1000;
    fireQueued = true;
    fireQueuedDouble = doubleShot;
    if (doubleShot) {
      const p = duel.player;
      const e = duel.enemy;
      const canFire =
        (p.reloadPort <= 0 && playerBroadsideBears(duel, e.x, e.z, 1)) ||
        (p.reloadStar <= 0 && playerBroadsideBears(duel, e.x, e.z, -1));
      if (!canFire) {
        const dist = Math.hypot(e.x - p.x, e.z - p.z);
        showToast(
          p.reloadPort > 0 && p.reloadStar > 0
            ? 'RELOADING'
            : dist < BROADSIDE_MIN_RANGE
              ? 'TOO CLOSE'
              : dist > BROADSIDE_MAX_RANGE
                ? 'TOO FAR'
                : 'TURN TO AIM',
          'miss',
        );
      }
    }
  }
}

function bindInput(): void {
  window.addEventListener('pointerdown', () => { skipAudioAfterPause = false; }, true);
  window.addEventListener('touchend', () => {
    if (!skipAudioAfterPause) audio.start();
  }, { capture: true, passive: true });
  window.addEventListener('click', () => {
    if (skipAudioAfterPause) {
      skipAudioAfterPause = false;
      return;
    }
    audio.start();
  }, true);
  const isControl = (code: string) =>
    ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Space'].includes(code);
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Tab' && activeModal) {
      e.preventDefault();
      const items = modalFocusables(activeModal);
      if (items.length === 0) {
        activeModal.querySelector<HTMLElement>('.panel')?.focus();
        return;
      }
      const current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const at = current ? items.indexOf(current) : -1;
      const next = e.shiftKey
        ? at <= 0
          ? items.length - 1
          : at - 1
        : at < 0 || at >= items.length - 1
          ? 0
          : at + 1;
      items[next].focus();
      return;
    }
    const target = e.target as Element | null;
    const interactive = !!(target?.closest?.(
      'button, a, input, select, textarea, [contenteditable="true"]',
    ));
    const isTextInput = !!(target?.closest?.(
      'input, select, textarea, [contenteditable="true"]',
    ));
    if (contextLost || contextOverlayOpen) {
      if (contextOverlayOpen && !contextLost && e.code === 'Escape') {
        e.preventDefault();
        audio.start();
        resumeFromContext();
        return;
      }
      if (!interactive) e.preventDefault();
      return;
    }
    if (isControl(e.code) && !interactive) e.preventDefault();
    audio.start();
    if (!interactive) keys.add(e.code);
    if (e.repeat) return;
    if (e.code === 'Escape') {
      if (!el('posterModal').hidden) {
        closePosterModal();
        return;
      }
      togglePause();
      return;
    }
    if (isTextInput) return;
    if (e.code === 'KeyR') {
      if (paused || phase === 'refit') return;
      if (interactive && phase !== 'over') return;
      cancelHold();
      if (isRun) {
        // Sinking is already decided and refit is mid-run: don't reroll/erase the run.
        if (phase === 'countdown' || phase === 'racing') {
          startStage(phase === 'countdown');
        } else if (phase === 'over') {
          restart();
        }
      } else {
        restart();
      }
      return;
    }
    if (interactive) return;
    if (e.code === 'Enter') {
      if (trySkipTransition()) return;
      if (phase === 'over' && !paused) restart();
      return;
    }
    if (e.code === 'Space' || e.code === 'KeyF') {
      if (trySkipTransition()) return;
      if (phase === 'racing' && !paused) startHold('key');
      return;
    }
    if (phase === 'racing' && !paused && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (e.code === 'KeyC') {
        cycleCamera();
        return;
      }
      if (e.code === 'KeyV') {
        camMode = 'chase';
        camLook = 0;
        camZoom = 1;
        view.setDuelCamera(camMode, camLook, camZoom);
        showToast('CAMERA: CHASE');
        return;
      }
    }
    if (
      e.code === 'KeyG' &&
      !isRun &&
      !paused &&
      linkCasualLock === null &&
      !practiceMode &&
      phase !== 'racing' &&
      phase !== 'sinking'
    ) {
      chooseCasual(!casualMode);
      if (phase === 'countdown') startStage(true);
      showToast(`CASUAL ASSIST: ${casualMode ? 'ON' : 'OFF'}`);
    }
  });
  window.addEventListener('keyup', (e) => {
    keys.delete(e.code);
    if (e.code === 'Space' || e.code === 'KeyF') {
      releaseFire(performance.now() - fireHoldStart, 'key');
    }
  });
  window.addEventListener('blur', () => {
    keys.clear();
    cancelHold();
    cancelTouchInput('blur');
    fireQueued = false;
    fireQueuedDouble = false;
    pauseGame(document.hidden ? 'hidden' : 'blur');
  });
  window.addEventListener('orientationchange', () => {
    keys.clear();
    cancelHold();
    cancelTouchInput('orientation');
    fireQueued = false;
    fireQueuedDouble = false;
    syncOrientationState();
    // iOS updates layout dimensions after orientationchange; re-check once settled.
    window.setTimeout(() => syncOrientationState(), 250);
  });
  window.matchMedia('(orientation: portrait)').addEventListener?.('change', () => {
    syncOrientationState();
  });
  window.addEventListener('resize', () => syncOrientationState());
  window.visualViewport?.addEventListener('resize', () => syncOrientationState());

  window.addEventListener('pointerdown', (e) => {
    audio.start();
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target && target.closest('button, a, .overlay, input, select, textarea, label, .touch-controls')) return;
    if (trySkipTransition()) {
      e.preventDefault();
      return;
    }
    if (e.pointerType !== 'mouse') return;
    if (phase !== 'racing' || paused) return;
    if (!startHold('pointer', e.pointerId)) return;
    try {
      (e.target as Element | null)?.setPointerCapture?.(e.pointerId);
    } catch {
      // Capture is best-effort; blur/pointercancel still cancel the hold.
    }
    e.preventDefault();
  });
  window.addEventListener('pointerup', (e) => {
    releaseFire(performance.now() - fireHoldStart, 'pointer', e.pointerId);
  });
  window.addEventListener('pointercancel', (e) => {
    if (holdSource === 'pointer' && holdPointerId === e.pointerId) cancelHold();
  });
  window.addEventListener('lostpointercapture', (e) => {
    if (holdSource === 'pointer' && holdPointerId === e.pointerId) cancelHold();
  });

  el('duelAgain').addEventListener('click', () => {
    audio.start();
    restart();
  });
  el('resumeBtn').addEventListener('click', () => {
    audio.start();
    togglePause();
  });
  el('contextResumeBtn').addEventListener('click', () => {
    audio.start();
    resumeFromContext();
  });
  el('rotatePauseBtn').addEventListener('click', () => {
    audio.start();
    if (!paused || el('rotateOverlay').hidden) return;
    pauseReason = 'user';
    syncOverlayVisibility();
  });
  el('skipPracticeBtn').addEventListener('click', () => {
    if (!practiceMode || isRun) return;
    audio.start();
    audio.uiConfirm();
    finishPractice();
    paused = false;
    pauseReason = null;
    el('pause').hidden = true;
    startStage(false);
  });
  el('settingCasual').addEventListener('click', () => {
    audio.start();
    chooseCasual(!casualMode);
  });
  const qualityChoices: [keyof typeof ids, DuelQualityPref][] = [
    ['qualityAuto', 'auto'],
    ['qualityHigh', 'high'],
    ['qualityMedium', 'medium'],
    ['qualityLow', 'low'],
  ];
  for (const [key, pref] of qualityChoices) {
    el(key).addEventListener('click', () => {
      audio.start();
      chooseQuality(pref);
    });
  }
  const motionChoices: [keyof typeof ids, DuelMotionPref][] = [
    ['motionAuto', 'auto'],
    ['motionReduce', 'reduce'],
    ['motionFull', 'full'],
  ];
  for (const [key, pref] of motionChoices) {
    el(key).addEventListener('click', () => {
      audio.start();
      chooseMotion(pref);
    });
  }
  const shakeChoices: [keyof typeof ids, DuelShakePref][] = [
    ['shakeOff', 'off'],
    ['shakeLow', 'low'],
    ['shakeFull', 'full'],
  ];
  for (const [key, pref] of shakeChoices) {
    el(key).addEventListener('click', () => {
      audio.start();
      chooseShake(pref);
    });
  }
  const soundRange = el('soundRange') as HTMLInputElement;
  soundRange.addEventListener('input', () => {
    audio.start();
    setSoundVolume(parseInt(soundRange.value, 10));
  });

  const refitChoices: [keyof typeof ids, RefitId | 'repair'][] = [
    ['refitRepair', 'repair'],
    ['refitQuick', 'quick_powder'],
    ['refitPlated', 'plated_hull'],
    ['refitHelm', 'sharp_helm'],
  ];
  for (const [key, choice] of refitChoices) {
    el(key).addEventListener('click', () => {
      if (phase !== 'refit') return;
      audio.start();
      audio.uiConfirm();
      if (choice === 'repair') runHull = applyRepair(runHull);
      else runMods = applyRefit(runMods, choice);
      el('runRefit').hidden = true;
      runStage++;
      startStage(false);
    });
  }
  el('shareBtn').addEventListener('click', () => {
    audio.start();
    shareChallengeLink();
  });
  el('postcardBtn').addEventListener('click', () => {
    audio.start();
    makePostcard();
  });
  el('soundMuteBtn').addEventListener('click', () => {
    audio.start();
    setSoundMuted(!soundMuted);
  });
  el('audioResumeBtn').addEventListener('click', () => {
    audio.start();
    updatePauseUI();
  });
  el('posterClose').addEventListener('click', () => {
    audio.start();
    closePosterModal();
  });
  el('posterDownload').addEventListener('click', () => {
    audio.start();
    setPosterStatus('Download started.');
    schedulePosterRevoke();
  });
  (el('shareUrl') as HTMLInputElement).addEventListener('focus', (e) => {
    (e.target as HTMLInputElement).select();
  });
}

function isTouchControl(value: string | undefined): value is TouchControl {
  return (
    value === 'steer-left' ||
    value === 'steer-right' ||
    value === 'throttle' ||
    value === 'boost' ||
    value === 'brake' ||
    value === 'fire'
  );
}

function updateTouchThrottleFromX(clientX: number): void {
  const rect = el('touchThrottle').getBoundingClientRect();
  if (rect.width <= 0) return;
  touchControls.setThrottle((clientX - rect.left) / rect.width);
  syncTouchUi();
}

function handleTouchRestart(): void {
  if (contextLost || contextOverlayOpen || paused || phase === 'refit' || !el('rotateOverlay').hidden) return;
  if (!touchControls.requestRestart(performance.now())) {
    syncTouchUi();
    clearTouchRestartTimer();
    touchRestartTimer = window.setTimeout(() => {
      touchRestartTimer = null;
      if (touchControls.cancelRestart()) syncTouchUi();
    }, TOUCH_RESTART_CONFIRM_MS + 1);
    return;
  }
  clearTouchRestartTimer();
  cancelHold();
  cancelTouchInput('restart');
  if (isRun) {
    if (phase === 'countdown' || phase === 'racing') startStage(phase === 'countdown');
    else if (phase === 'over') restart();
  } else {
    restart();
  }
}

function bindTouchControls(): void {
  const root = el('touchControls');
  root.hidden = !touchCapable;
  if (!touchCapable) return;

  root.addEventListener('contextmenu', (e) => e.preventDefault());
  el('canvas').addEventListener('contextmenu', (e) => e.preventDefault());
  window.addEventListener('pointerdown', () => { suppressNextClickUntil = 0; }, true);
  window.addEventListener('pointercancel', () => { suppressNextClickUntil = 0; }, true);
  window.addEventListener('keydown', () => { suppressNextClickUntil = 0; }, true);
  document.addEventListener('click', (e) => {
    if (suppressNextClickUntil === 0) return;
    const active = performance.now() <= suppressNextClickUntil;
    suppressNextClickUntil = 0;
    if (!active) return;
    e.preventDefault();
    e.stopPropagation();
  }, true);
  root.addEventListener('click', (e) => {
    const target = e.target as HTMLElement | null;
    if (target?.closest('.touch-btn, .touch-throttle-slider')) {
      e.preventDefault();
      e.stopPropagation();
    }
  });

  root.addEventListener('pointerdown', (e) => {
    const target = e.target as HTMLElement | null;
    if (!target) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    audio.start();

    const actionBtn = target.closest<HTMLElement>('.touch-top-btn');
    if (actionBtn) {
      e.preventDefault();
      e.stopPropagation();
      suppressNextClickUntil = performance.now() + 600;
      actionBtn.blur();
      if (actionBtn.id === ids.touchPause) {
        togglePause();
      } else if (actionBtn.id === ids.touchCamera) {
        if (phase === 'racing' && !paused) {
          touchControls.pulseCamera();
          cycleCamera();
          syncTouchUi();
        }
      } else if (actionBtn.id === ids.touchCameraReset) {
        if (phase === 'racing' && !paused) {
          camMode = 'chase';
          camLook = 0;
          camZoom = 1;
          view.setDuelCamera(camMode, camLook, camZoom);
          showToast('CAMERA: CHASE');
        }
      } else if (actionBtn.id === ids.touchRestart) {
        handleTouchRestart();
      }
      return;
    }

    if (target.closest('#touch-throttle')) {
      e.preventDefault();
      e.stopPropagation();
      if (!touchControls.claim(e.pointerId, 'throttle', performance.now())) return;
      try {
        el('touchThrottle').setPointerCapture?.(e.pointerId);
      } catch {
        // Capture is best-effort; pointercancel/lostpointercapture still cancel.
      }
      updateTouchThrottleFromX(e.clientX);
      return;
    }

    const controlEl = target.closest<HTMLElement>('[data-touch-control]');
    const control = controlEl?.dataset.touchControl;
    if (!controlEl || !isTouchControl(control) || control === 'throttle') return;
    e.preventDefault();
    e.stopPropagation();

    if (control === 'fire') {
      if (phase !== 'racing' || paused) return;
      if (!touchControls.claim(e.pointerId, 'fire', performance.now())) return;
      if (!startHold('touch', e.pointerId)) {
        touchControls.cancel(e.pointerId);
        syncTouchUi();
        return;
      }
      try {
        controlEl.setPointerCapture?.(e.pointerId);
      } catch {
        // Capture is best-effort; pointercancel/lostpointercapture still cancel.
      }
      syncTouchUi();
      return;
    }

    if (!touchControls.claim(e.pointerId, control, performance.now())) return;
    try {
      controlEl.setPointerCapture?.(e.pointerId);
    } catch {
      // Capture is best-effort; pointercancel/lostpointercapture still cancel.
    }
    syncTouchUi();
  });

  root.addEventListener('pointermove', (e) => {
    if (touchControls.controlOf(e.pointerId) !== 'throttle') return;
    e.preventDefault();
    e.stopPropagation();
    updateTouchThrottleFromX(e.clientX);
  });

  root.addEventListener('pointerup', (e) => {
    const control = touchControls.controlOf(e.pointerId);
    if (control === null) return;
    e.preventDefault();
    e.stopPropagation();
    const released = touchControls.release(e.pointerId, performance.now());
    if (released?.control === 'fire') releaseFire(released.durationMs, 'touch', e.pointerId);
    syncTouchUi();
  });

  const cancelPointer = (e: PointerEvent): void => {
    const control = touchControls.controlOf(e.pointerId);
    if (control === null) return;
    e.preventDefault();
    e.stopPropagation();
    touchControls.cancel(e.pointerId);
    if (control === 'fire' && holdSource === 'touch' && holdPointerId === e.pointerId) {
      cancelHold();
    } else {
      syncTouchUi();
    }
  };
  root.addEventListener('pointercancel', cancelPointer);
  root.addEventListener('lostpointercapture', cancelPointer, true);
}

function resetFrameClock(): void {
  lastFrameAt = performance.now();
  lastRender = 0;
  lastDtMs = 0;
  lastRafAt = 0;
  rafTickMs = 0;
}

function startLoop(): void {
  if (loopRunning || !frameHandler || paused || contextLost || contextOverlayOpen || document.hidden) return;
  loopRunning = true;
  resetFrameClock();
  rafId = requestAnimationFrame(frameHandler);
}

function stopLoop(): void {
  loopRunning = false;
  if (rafId) {
    cancelAnimationFrame(rafId);
    rafId = 0;
  }
  resetQualityWindow(qualityMonitor);
}

async function init(): Promise<void> {
  await loadIncomingChallenge();
  applyComfort();
  audio.setVolume(soundVolume / 100);
  audio.setMuted(soundMuted);
  audio.onStateChange = () => updatePauseUI();
  updatePauseUI();
  syncTouchCopy();
  const modalObserver = new MutationObserver((records) => {
    if (records.some((record) => record.target instanceof Element && record.target.classList.contains('overlay'))) {
      syncModalState();
    }
  });
  modalObserver.observe(document.body, { attributes: true, attributeFilter: ['hidden'], subtree: true });
  view.onContextLost = () => {
    if (contextLost) return;
    contextLost = true;
    contextOverlayOpen = true;
    syncContextUi();
    stopLoop();
    if (!paused) pauseGame('blur');
    syncOverlayVisibility();
    srAnnounce('Graphics context lost. Game paused.');
  };
  view.onContextRestored = () => {
    if (!contextLost) return;
    contextLost = false;
    flushPendingQuality();
    qualityWarmupUntil = performance.now() + 500;
    syncContextUi();
    syncOverlayVisibility();
    srAnnounce('Graphics restored. Tap to resume.');
    if (activeModal?.id === ids.contextOverlay) {
      (el('contextResumeBtn') as HTMLButtonElement).focus({ preventScroll: true });
    }
  };
  // Reconcile a context lost between GameView construction and callback wiring.
  if (view.getDuelQuality().contextLost) view.onContextLost?.();
  syncContextUi();
  syncModalState();
  bindInput();
  bindTouchControls();
  restart(true);

  if (params.get('debug') === '1') {
    (window as unknown as { __galetideDebug?: unknown }).__galetideDebug = {
      snapshot: () => {
        const touch = touchControls.snapshot();
        const layoutInfo = view.getLayoutInfo();
        const viewport = readViewportSize();
        const vv = window.visualViewport;
        return {
        mode: isRun ? 'run' : 'duel',
        seed,
        isDaily,
        raceTime,
        practiceMode,
        playerCasual: duel.playerCasual,
        attemptCasual,
        casualMode,
        onboarded,
        linkCasualLock,
        coach: { on: coachOn, stage: coachStage, active: coachActive },
        camera: { mode: camMode, lookYaw: camLook, zoom: camZoom },
        quality: {
          ...view.getDuelQuality(),
          pref: qualityPref,
          pending: qualityMonitor.pending,
          changes: qualityMonitor.changes,
          downgrades: qualityMonitor.downgrades,
          upgrades: qualityMonitor.upgrades,
          outliers: qualityMonitor.outliers,
          samples: qualityMonitor.samples.length,
          slowWindows: qualityMonitor.slowWindows,
          fastWindows: qualityMonitor.fastWindows,
          warmup: performance.now() < qualityWarmupUntil,
          fpsCap: qualityFpsCap(currentQualityTier),
        },
        loop: {
          running: loopRunning,
          rendered: framesRendered,
          gated: framesGated,
          cap: qualityFpsCap(currentQualityTier),
          lastDtMs,
          tickMs: rafTickMs,
        },
        context: { lost: contextLost },
        comfort: {
          motionPref,
          reduceMotion: reducedMotionActive,
          shakePref,
          shakeScale: shakeScale(shakePref),
          soundVolume,
          soundMuted,
        },
        audio: {
          state: audio.state,
          running: audio.running,
          ready: audio.ready,
          pendingResume: audio.pendingResume,
          needsResumePrompt: audio.needsResumePrompt,
          muted: audio.getMuted(),
          effectiveVolume: audio.effectiveVolume(),
        },
        share: {
          url: shareUrl,
          ghostIncluded: shareGhostIncluded,
          ready: !(el('shareBtn') as HTMLButtonElement).disabled,
          fallbackVisible: !(el('shareUrl') as HTMLInputElement).hidden,
          posterModal: !el('posterModal').hidden,
          posterReady: posterBlob !== null,
          posterBusy,
        },
        cues: view.getDuelFxTelemetry().cues,
        dailyState: { ...dailyState, currentStreak: currentDailyStreak(dailyState, todaySeed) },
        dailyCasualState: {
          ...dailyCasualState,
          currentStreak: currentDailyStreak(dailyCasualState, todaySeed),
        },
        challenge: {
          result: incomingMeta ? { ...incomingMeta } : null,
          hasGhost: incomingGhost !== null,
          versionOk: incoming.versionOk,
          version: incoming.version,
          assisted: incoming.assisted,
          ghostDropped: incoming.ghostDropped,
        },
        ghost: {
          samples: ghostSamples.length,
          duration: ghostDuration,
          shareUrl,
          shareGhostIncluded,
        },
        runStage,
        runHull,
        runMods: { ...runMods },
        runBest,
        runStreak,
        phase,
        paused,
        countdown,
        t: duel.t,
        outcome: duel.outcome,
        player: { ...duel.player },
        enemy: { ...duel.enemy },
        salvos,
        hits,
        rakes,
        hazardDamage: { ...hazardDamage },
        lightningHits,
        lightningWarns,
        reefHits,
        reefShellHits,
        hazards: {
          enabled: duel.reefs.length > 0,
          reefs: duel.reefs.length,
          nextAt: duel.lightning.nextAt,
          strikesDone: duel.lightning.strikesDone,
          zone: duel.lightning.zone ? { ...duel.lightning.zone } : null,
        },
        shotsByType: { ...shotsByType },
        enemyFuse: duel.enemyFuse,
        shells: duel.shells.length,
        fireHeld,
        hitStop,
        stageStarts,
        sessionTime,
        device: {
          viewport: { width: window.innerWidth, height: window.innerHeight, dpr: window.devicePixelRatio },
          screen: { width: screen.width, height: screen.height },
          maxTouchPoints: navigator.maxTouchPoints ?? 0,
          coarsePointer,
          lowCores,
          highPostfxSupported: view.supportsHighPostfx(),
          gate: { desktopOverride },
          bundle: { src: bundleSrc },
        },
        touch: {
          overlay:
            touchCapable &&
            !el('touchControls').hidden &&
            getComputedStyle(el('touchControls')).display !== 'none',
          ...touch,
        },
        layout: {
          orientation: viewport.width >= viewport.height ? 'landscape' : 'portrait',
          portrait: isPortraitViewport(viewport.width, viewport.height),
          width: viewport.width,
          height: viewport.height,
          source: viewport.source,
          visualViewport: vv ? { width: vv.width, height: vv.height, scale: vv.scale } : null,
          canvas: layoutInfo.canvas,
          renderer: layoutInfo.renderer,
          cameraAspect: layoutInfo.cameraAspect,
          resizeCount: layoutInfo.resizeCount,
        },
        lifecycle: {
          autoPaused: paused && pauseReason !== null && pauseReason !== 'user',
          pauseReason,
          lastAutoPauseReason,
          rotateOverlay:
            !el('rotateOverlay').hidden && getComputedStyle(el('rotateOverlay')).display !== 'none',
          resumePrompt:
            paused &&
            isActivePhase(phase) &&
            el('rotateOverlay').hidden &&
            pauseReason !== null &&
            pauseReason !== 'user' &&
            canResume(touchCapable, viewport.width, viewport.height, phase),
          modal: activeModal?.id ?? null,
          inertCount: document.querySelectorAll('[inert]').length,
          activeElement:
            document.activeElement instanceof HTMLElement
              ? document.activeElement.id || document.activeElement.tagName
              : null,
        },
        };
      },
      perf: () => ({
        calls: view.renderer.info.render.calls,
        triangles: view.renderer.info.render.triangles,
        points: view.renderer.info.render.points,
        textures: view.renderer.info.memory.textures,
        geometries: view.renderer.info.memory.geometries,
      }),
      fx: () => view.getDuelFxTelemetry(),
      fxEvent: (name: string, p: DuelFxEventParams = {}) => {
        const next: DuelFxEventParams = { ...p };
        if (name === 'broadside') {
          next.x ??= duel.player.x;
          next.y ??= duel.player.y;
          next.z ??= duel.player.z;
          next.yaw ??= duel.player.yaw;
          next.side ??= 1;
        } else if (name === 'explosion') {
          next.x ??= duel.enemy.x;
          next.y ??= duel.enemy.y;
          next.z ??= duel.enemy.z;
        } else if (name === 'strike' || name === 'splash') {
          next.x ??= duel.player.x;
          next.y ??= duel.player.y;
          next.z ??= duel.player.z;
        }
        return view.triggerDuelFxEvent(name, next);
      },
      setHull: (ph: number, eh: number) => {
        duel.player.hull = ph;
        duel.enemy.hull = eh;
      },
      setShips: (px: number, pz: number, pyaw: number, ex: number, ez: number, eyaw: number) => {
        if (![px, pz, pyaw, ex, ez, eyaw].every(Number.isFinite)) return false;
        duel.player.x = px;
        duel.player.z = pz;
        duel.player.yaw = pyaw;
        duel.enemy.x = ex;
        duel.enemy.z = ez;
        duel.enemy.yaw = eyaw;
        return true;
      },
      setReloads: (pp: number, ps: number, ep: number, es: number) => {
        duel.player.reloadPort = pp;
        duel.player.reloadStar = ps;
        duel.enemy.reloadPort = ep;
        duel.enemy.reloadStar = es;
      },
      feedQuality: (frames: number[], startMs = performance.now()) => {
        let t = startMs;
        for (const ms of frames) {
          observeQualityFrame(qualityMonitor, ms, t, true);
          t += ms;
        }
        return { pending: qualityMonitor.pending, changes: qualityMonitor.changes };
      },
      setQuality: (pref: DuelQualityPref) => {
        chooseQuality(pref);
        return currentQualityTier;
      },
      commitQuality: () => {
        flushPendingQuality();
        return {
          tier: currentQualityTier,
          pending: qualityMonitor.pending,
          changes: qualityMonitor.changes,
          upgrades: qualityMonitor.upgrades,
          downgrades: qualityMonitor.downgrades,
        };
      },
      restart: () => {
        if (contextLost || contextOverlayOpen) return false;
        restart();
        return true;
      },
      loseContext: () => {
        if (!loseContextExt) return false;
        loseContextExt.loseContext();
        return true;
      },
      restoreContext: () => {
        if (!loseContextExt) return false;
        loseContextExt.restoreContext();
        return true;
      },
      setCasual: (on: boolean) => {
        if (isRun || linkCasualLock !== null || practiceMode) return false;
        casualMode = on;
        writeStoredRaw(DUEL_CASUAL_KEY, encodeCasualMode(on));
        updatePauseUI();
        return casualMode;
      },
      skipPractice: () => {
        if (!practiceMode || isRun) return false;
        finishPractice();
        paused = false;
        pauseReason = null;
        el('pause').hidden = true;
        startStage(false);
        return true;
      },
      openResult: (outcome: 'win' | 'lose' = 'win') => {
        if (isRun || (phase !== 'racing' && phase !== 'countdown')) return false;
        duel.outcome = outcome === 'lose' ? 'lose' : 'win';
        if (outcome === 'lose') duel.player.dead = true;
        else duel.enemy.dead = true;
        phase = 'over';
        showResult();
        return true;
      },
      openRefit: (hull = 70) => {
        if (!isRun || (phase !== 'racing' && phase !== 'countdown')) return false;
        if (runStage >= RUN_LENGTH - 1) return false;
        duel.outcome = 'win';
        duel.enemy.dead = true;
        duel.player.hull = Math.max(1, Math.min(100, hull));
        phase = 'over';
        showResult();
        return true;
      },
    };
  }

  const onAppHidden = (): void => {
    audio.setHidden(true);
    keys.clear();
    cancelHold();
    cancelTouchInput('hidden');
    fireQueued = false;
    fireQueuedDouble = false;
    hideCoachLine();
    pauseGame('hidden');
    stopLoop();
  };
  const onAppVisible = (): void => {
    if (document.hidden) return;
    audio.setHidden(false);
    qualityWarmupUntil = performance.now() + 800;
    resetFrameClock();
    syncOrientationState();
    if (!paused && !contextLost && !contextOverlayOpen && !document.hidden) startLoop();
  };
  window.addEventListener('pagehide', () => {
    closePosterModal();
    onAppHidden();
  });
  window.addEventListener('pageshow', () => {
    onAppVisible();
  });
  document.addEventListener('freeze', () => {
    onAppHidden();
  });
  document.addEventListener('resume', () => {
    onAppVisible();
  });
  window.addEventListener('hashchange', () => {
    if (isRun) return;
    location.reload();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) onAppHidden();
    else onAppVisible();
  });
  osMotionQuery.addEventListener('change', () => {
    if (motionPref === 'auto') {
      applyComfort();
      updatePauseUI();
    }
  });
  const frame = (now: number): void => {
    if (!loopRunning) return;
    if (lastRafAt > 0) {
      const tick = now - lastRafAt;
      if (tick > 0 && tick < 100) rafTickMs = rafTickMs > 0 ? rafTickMs * 0.8 + tick * 0.2 : tick;
    }
    lastRafAt = now;
    if (!fpsFrameDue(lastRender, now, qualityFpsCap(currentQualityTier))) {
      framesGated++;
      rafId = requestAnimationFrame(frame);
      return;
    }
    lastRender = now;
    framesRendered++;
    const rawMs = Math.max(0, now - lastFrameAt);
    const dt = clampFrameDt(rawMs);
    lastFrameAt = now;
    lastDtMs = dt * 1000;
    sessionTime += dt;
    observeQualityFrame(
      qualityMonitor,
      rawMs,
      now,
      phase === 'racing' &&
        !paused &&
        !contextLost &&
        document.visibilityState === 'visible' &&
        now >= qualityWarmupUntil,
      rafTickMs > 0 ? rafTickMs : undefined,
    );

    let hitStopping = false;
    if (!paused) {
      hitStopping = (phase === 'racing' || phase === 'sinking') && hitStop > 0;
      if (hitStop > 0) hitStop = Math.max(0, hitStop - dt);
      if (!hitStopping && hitStop <= 0 && hitStopCooldown > 0) {
        hitStopCooldown = Math.max(0, hitStopCooldown - dt);
      }
      if (phase === 'sinking' && sinkAudioPending && hitStop <= 0) {
        audio.sinking(SINK_DURATION);
        sinkAudioPending = false;
      }

      if (phase === 'countdown') {
        countdown -= dt;
        if (countdown <= 0) {
          phase = 'racing';
          frameAcc = 0;
          raceTime = 0;
          ghostSampleAcc = 0;
          if (!isRun && !practiceMode) ghostSamples = [ghostSampleFromShip(duel.player)];
          el('countdown').hidden = true;
          showToast('SAIL!', 'perfect');
        } else {
          el('countdown').textContent = String(Math.max(1, Math.ceil(countdown)));
        }
      }

      const stepping = phase === 'countdown' || phase === 'racing' || phase === 'sinking';
      if (stepping && !hitStopping) {
        frameAcc += dt;
        let steps = 0;
        while (frameAcc >= DUEL_FIXED_DT && steps < 5) {
          if (phase === 'countdown') {
            handleEvents(stepDuel(duel, { throttle: 0, rudder: 0, fire: false, frozen: true }, DUEL_FIXED_DT));
          } else if (phase === 'racing') {
            const touchThrottle = touchControls.throttle();
            const keyUp = keys.has('KeyW') || keys.has('ArrowUp');
            const keyDown = keys.has('KeyS') || keys.has('ArrowDown');
            if (duel.playerCasual) {
              const up = keyUp || touchThrottle === 1;
              const down = keyDown || touchThrottle === 0;
              const goal = down ? 0 : up ? 1 : 0.5;
              const rate = goal > throttleTarget ? 4.0 : 5.0;
              const delta = goal - throttleTarget;
              const step = rate * DUEL_FIXED_DT;
              throttleTarget += Math.abs(delta) <= step ? delta : Math.sign(delta) * step;
              throttleTarget = Math.max(0, Math.min(1, throttleTarget));
            } else if (touchThrottle !== null && !keyUp && !keyDown) {
              throttleTarget = Math.max(0, Math.min(1, touchThrottle));
            } else {
              if (keyUp) throttleTarget = Math.min(1, throttleTarget + 1.4 * DUEL_FIXED_DT);
              if (keyDown) throttleTarget = Math.max(0, throttleTarget - 1.8 * DUEL_FIXED_DT);
            }
            let rudder: number = touchControls.steer();
            if (keys.has('KeyA') || keys.has('ArrowLeft')) rudder += 1;
            if (keys.has('KeyD') || keys.has('ArrowRight')) rudder -= 1;
            rudder = Math.max(-1, Math.min(1, rudder));
            const fire = fireQueued;
            const doubleShot = fireQueuedDouble;
            fireQueued = false;
            fireQueuedDouble = false;
            handleEvents(stepDuel(duel, { throttle: throttleTarget, rudder, fire, doubleShot }, DUEL_FIXED_DT));
            raceTime += DUEL_FIXED_DT;
            if (!isRun && !practiceMode && ghostSamples.length < DUEL_GHOST_MAX_SAMPLES) {
              ghostSampleAcc += DUEL_FIXED_DT;
              const interval = 1 / GHOST_HZ;
              while (ghostSampleAcc >= interval && ghostSamples.length < DUEL_GHOST_MAX_SAMPLES) {
                ghostSampleAcc -= interval;
                ghostSamples.push(ghostSampleFromShip(duel.player));
              }
            }
            if (duel.outcome) {
              ghostDuration = Math.min(600, Math.max(raceTime, (ghostSamples.length - 1) / GHOST_HZ));
              phase = 'sinking';
              sinkTimer = SINK_DURATION;
              frameAcc = 0;
              if (hitStop > 0) sinkAudioPending = true;
              else audio.sinking(SINK_DURATION);
              showToast(duel.outcome === 'win' ? 'ENEMY SUNK' : 'SUNK', duel.outcome === 'win' ? 'perfect' : 'behind');
              break;
            }
          } else {
            handleEvents(stepDuel(duel, { throttle: 0, rudder: 0, fire: false }, DUEL_FIXED_DT));
            sinkTimer -= DUEL_FIXED_DT;
            if (sinkTimer <= 0) {
              finishSink();
              break;
            }
          }
          frameAcc -= DUEL_FIXED_DT;
          steps++;
          if (phase === 'racing' && hitStop > 0) {
            frameAcc = 0;
            break;
          }
        }
        if (steps >= 5) frameAcc = 0;
      }

      // Lightning.
      flash = Math.max(0, flash - dt * 3.0);
      if (!hitStopping && phase !== 'over' && phase !== 'refit') {
        lightningTimer -= dt;
        if (lightningTimer <= 0) {
          flash = 1;
          view.triggerLightning();
          lightningTimer = lowHullTempestActive(duel)
            ? 2.0 + Math.random() * 2.5
            : 3.4 + Math.random() * 4.5;
          audio.thunder(0.25 + Math.random() * 0.25);
        }
      }
    }

    // Storm mood ramps with the countdown, then holds at full storm.
    const stormTarget =
      phase === 'countdown'
        ? 0.2 + 0.65 * (1 - Math.max(0, countdown) / Math.max(0.1, countdownTotal))
        : phase === 'over' || phase === 'refit'
          ? 0.68
          : STORM;
    stormCur += (stormTarget - stormCur) * Math.min(1, 1.6 * dt);

    if (toastTimer > 0) {
      toastTimer -= dt;
      if (toastTimer <= 0) el('toast').classList.remove('show');
    }
    if (barkTimer > 0 && !paused) {
      barkTimer = Math.max(0, barkTimer - dt);
      if (barkTimer <= 0) el('captainBark').hidden = true;
    }

    if (phase === 'racing' && !paused) {
      const lookRate = 1.8;
      if (keys.has('KeyQ')) camLook = Math.max(-Math.PI / 3, camLook - lookRate * dt);
      if (keys.has('KeyE')) camLook = Math.min(Math.PI / 3, camLook + lookRate * dt);
      if (!keys.has('KeyQ') && !keys.has('KeyE')) {
        camLook *= Math.exp(-6 * dt);
        if (Math.abs(camLook) < 1e-4) camLook = 0;
      }
      if (keys.has('KeyZ')) camZoom = Math.max(0.75, camZoom - 0.7 * dt);
      if (keys.has('KeyX')) camZoom = Math.min(1.35, camZoom + 0.7 * dt);
    }

    const showTempest = lowHullTempestActive(duel) && phase !== 'over' && phase !== 'refit';
    const ghostPose =
      incomingGhost && (phase === 'countdown' || phase === 'racing')
        ? ghostAt(incomingGhost, phase === 'racing' ? raceTime : 0)
        : null;
    view.setDuelGhost(ghostPose);
    view.setDuelCamera(camMode, camLook, camZoom);
    view.updateDuel(paused || hitStopping ? 0 : dt, duel, duel.t, stormCur, duel.ampScale, flash, showTempest);
    updateHud();
    updateCoach();

    if (audio.ready) {
      const adt = paused || hitStopping ? 0 : dt;
      audio.update(stormCur, duel.player.speed, false, false, false, adt, false);
      if (phase === 'racing' || phase === 'sinking') audio.hullStress(duel.player.hull, adt);
    }
    if (loopRunning) rafId = requestAnimationFrame(frame);
  };
  frameHandler = frame;
  startLoop();
}

void init().catch(() => {
  redirectToFallback('init');
});
