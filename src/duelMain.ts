import './styles.css';
import { GameView } from './render/scene.ts';
import { GameAudio } from './audio.ts';
import { makeDuelWaveSet } from './sim/waves.ts';
import {
  broadsideBears,
  bearingTo,
  CINDER_BLAST_RADIUS,
  DEFAULT_PLAYER_MODS,
  DOUBLE_HOLD_TIME,
  DUEL_FIXED_DT,
  lowHullTempestActive,
  lowHullThreshold,
  makeDuel,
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
import {
  DUEL_DAILY_KEY,
  DUEL_GHOST_MAX_SAMPLES,
  buildChallengeUrl,
  compareDuelResults,
  currentDailyStreak,
  dailyDateLabel,
  decodeDuelChallenge,
  emptyDailyState,
  ghostSampleFromShip,
  normalizeDailyState,
  recordDailyResult,
  type DecodedDuelChallenge,
  type DuelDailyState,
  type DuelOutcomeMeta,
} from './sim/duelGhost.ts';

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
  shareBtn: 'share-btn',
  postcardBtn: 'postcard-btn',
  shareStatus: 'share-status',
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
const lowQuality =
  params.get('low') === '1' ||
  window.matchMedia('(pointer: coarse)').matches ||
  ((navigator as Navigator & { hardwareConcurrency?: number }).hardwareConcurrency ?? 8) <= 4;

const waves = makeDuelWaveSet(seed);
const view = new GameView(el('canvas') as unknown as HTMLCanvasElement, waves);
view.enableDuel({ low: lowQuality, postfx: !lowQuality });
const audio = new GameAudio();

const STORM = 0.85;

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

let duel: DuelState = makeDuel(waves, seed, { hazards: true });
let phase: 'countdown' | 'racing' | 'sinking' | 'over' | 'refit' = 'countdown';
let countdown = 1.5;
let countdownTotal = 1.5;
let paused = false;
let throttleTarget = 0.5;
let fireQueued = false;
let fireQueuedDouble = false;
let fireHeld = false;
let fireHoldStart = 0;
let fireChargeReadySent = false;
let holdSource: 'key' | 'pointer' | null = null;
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

let runStage = 0;
let runHull = 100;
let runMods = { ...DEFAULT_PLAYER_MODS };
let runBest = Math.max(0, Math.min(RUN_LENGTH, readStoredInt(RUN_BEST_KEY) ?? 0));
let runStreak = Math.max(0, readStoredInt(RUN_STREAK_KEY) ?? 0);

function persistRun(): void {
  writeStoredInt(RUN_BEST_KEY, runBest);
  writeStoredInt(RUN_STREAK_KEY, runStreak);
}

function readDailyState(): DuelDailyState {
  try {
    const raw = localStorage.getItem(DUEL_DAILY_KEY);
    return raw ? normalizeDailyState(JSON.parse(raw)) : emptyDailyState();
  } catch {
    return emptyDailyState();
  }
}
function persistDaily(): void {
  try {
    localStorage.setItem(DUEL_DAILY_KEY, JSON.stringify(dailyState));
  } catch {
    // Storage unavailable; daily state still lives in memory for this page.
  }
}

let dailyState: DuelDailyState = readDailyState();
let raceTime = 0;
let ghostSamples: GhostSample[] = [];
let ghostSampleAcc = 0;
let ghostDuration = 0;
let incoming: DecodedDuelChallenge = {
  version: null,
  versionOk: false,
  result: null,
  ghost: null,
  ghostCode: null,
  ghostDropped: null,
};
let incomingMeta: DuelOutcomeMeta | null = null;
let incomingGhost: Ghost | null = null;
let shareUrl = '';
let shareUrlPromise: Promise<string> | null = null;
let shareGhostIncluded = false;

function updateModeTag(): void {
  const tag = el('modeTag');
  if (isRun) {
    tag.hidden = true;
    return;
  }
  tag.hidden = false;
  if (isDaily) {
    const label = dailyDateLabel(seed) ?? String(seed);
    const streak = currentDailyStreak(dailyState, todaySeed);
    tag.textContent = `DAILY DUEL · ${label}${streak > 0 ? ` · STREAK ${streak}` : ''}`;
  } else {
    tag.textContent = `BROADSIDE DUEL · SEED ${seed}`;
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

function prepareShareLink(): void {
  if (isRun || duel.outcome === null) {
    shareUrl = '';
    shareUrlPromise = null;
    shareGhostIncluded = false;
    return;
  }
  const meta = currentMeta(duel.outcome);
  const base = `${location.origin}${location.pathname}`;
  const fallback = buildChallengeUrl(base, seed, meta, null);
  shareUrl = fallback.url;
  shareGhostIncluded = false;
  const samples = ghostSamples;
  const duration = ghostDuration;
  if (samples.length === 0) {
    shareUrlPromise = Promise.resolve(fallback.url);
    return;
  }
  shareUrlPromise = encodeGhost(samples, duration)
    .catch(() => null)
    .then((code) => {
      const built = buildChallengeUrl(base, seed, meta, code);
      shareUrl = built.url;
      shareGhostIncluded = built.ghostIncluded;
      return built.url;
    });
}

async function copyShareLink(): Promise<void> {
  const status = el('shareStatus');
  if (!shareUrlPromise && !shareUrl) return;
  const url = shareUrlPromise ? await shareUrlPromise : shareUrl;
  if (!url) return;
  const note = shareGhostIncluded ? 'with ghost' : 'seed + result only';
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(url);
      status.textContent = `Link copied (${url.length} chars, ${note})`;
    } else {
      status.textContent = url;
    }
  } catch {
    status.textContent = url;
  }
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

function makePostcard(): void {
  const status = el('shareStatus');
  const src = view.snapshot();
  const w = 1200;
  const h = 630;
  const card = document.createElement('canvas');
  card.width = w;
  card.height = h;
  const ctx = card.getContext('2d');
  if (!ctx) {
    status.textContent = 'Could not create poster in this browser.';
    return;
  }
  ctx.fillStyle = '#081821';
  ctx.fillRect(0, 0, w, h);
  const sw = src.width;
  const sh = src.height;
  if (sw > 0 && sh > 0) {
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
      // Keep the flat storm backdrop if the frame cannot be copied.
    }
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
  ctx.fillText(`${isRun ? `Storm Run ${runStage + 1}/${RUN_LENGTH}` : label} · galetide.pages.dev/duel`, 56, 588);

  card.toBlob((blob) => {
    if (!blob) {
      status.textContent = 'Could not create poster in this browser.';
      return;
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `galetide-last-broadside-${seed}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    status.textContent = 'Poster saved.';
  }, 'image/png');
}

async function loadIncomingChallenge(): Promise<void> {
  if (isRun || location.hash.length <= 1) return;
  try {
    incoming = await decodeDuelChallenge(location.hash);
  } catch {
    incoming = {
      version: null,
      versionOk: false,
      result: null,
      ghost: null,
      ghostCode: null,
      ghostDropped: null,
    };
  }
  incomingMeta = incoming.result;
  incomingGhost = incoming.versionOk ? incoming.ghost : null;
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

function cancelHold(): void {
  holdSource = null;
  holdPointerId = null;
  fireHeld = false;
  fireHoldStart = 0;
  fireChargeReadySent = false;
}

function startStage(initial = false): void {
  stageStarts++;
  if (isRun) {
    duel = makeDuel(waves, stageSeed(seed, runStage), stageDuelOptions(runStage, runHull, runMods));
  } else {
    duel = makeDuel(waves, seed, { hazards: true });
  }
  view.setDuelEnemyKind(duel.preset.kind);
  phase = 'countdown';
  countdown = initial ? 1.5 : 0.8;
  countdownTotal = countdown;
  paused = false;
  throttleTarget = 0.5;
  fireQueued = false;
  fireQueuedDouble = false;
  cancelHold();
  sinkTimer = 0;
  sinkAudioPending = false;
  raceTime = 0;
  ghostSamples = [];
  ghostSampleAcc = 0;
  ghostDuration = 0;
  shareUrl = '';
  shareUrlPromise = null;
  shareGhostIncluded = false;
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
  view.setDuelGhost(null);
  view.resetCameraDuel(duel);
  el('hud').hidden = false;
  el('result').hidden = true;
  el('result').dataset.outcome = '';
  el('runRefit').hidden = true;
  el('pause').hidden = true;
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
  el('shareBtn').hidden = isRun;
  el('postcardBtn').hidden = false;
  if (isRun) {
    el('runHud').hidden = false;
    const bark = el('captainBark');
    bark.textContent = RUN_STAGES[runStage].intro;
    bark.hidden = false;
  } else {
    el('runHud').hidden = true;
    el('captainBark').hidden = true;
  }
  updateRunHud();
  updateModeTag();
  updateChallengeBanner();
  updateHud();
  (document.activeElement as HTMLElement | null)?.blur?.();
}

function restart(initial = false): void {
  if (isRun) {
    runStage = 0;
    runHull = 100;
    runMods = { ...DEFAULT_PLAYER_MODS };
  }
  startStage(initial);
}

function requestHitStop(ms: number): void {
  if (phase !== 'racing') return;
  if (hitStopCooldown > 0) return;
  hitStop = Math.max(hitStop, ms / 1000);
  hitStopCooldown = 0.12;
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
    let stopMs = 25;
    const lethal = duel.enemy.dead || duel.enemy.hull <= 0 || duel.player.dead || duel.player.hull <= 0;
    if (lethal) stopMs = 80;
    else if (events.explosions.length > 0) stopMs = 50;
    else if (enemyHitCount > 0 && lastPlayerShotDouble) stopMs = 50;
    requestHitStop(stopMs);
  }
}

function showResult(): void {
  const win = duel.outcome === 'win';
  cancelHold();
  sinkAudioPending = false;
  fireQueued = false;
  fireQueuedDouble = false;
  el('captainBark').hidden = true;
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
    el('shareStatus').textContent = '';
    el('result').hidden = false;
    updateRunHud();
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
    const rec = recordDailyResult(dailyState, todaySeed, meta.outcome, raceTime, meta.hull);
    dailyState = rec.state;
    persistDaily();
    const first = dailyState.firstWin ? 'WIN' : 'LOSS';
    const firstTime = dailyState.firstTime !== null ? ` ${dailyState.firstTime.toFixed(1)}s` : '';
    el('resDaily').textContent = rec.counted
      ? `DAILY FIRST TRY — ${first} ${raceTime.toFixed(1)}s · HULL ${meta.hull} · STREAK ${dailyState.streak}`
      : `DAILY PRACTICE — first try ${first}${firstTime} · STREAK ${dailyState.streak}`;
    el('resDaily').hidden = false;
  } else {
    el('resDaily').hidden = true;
  }
  if (incomingMeta) {
    const cmp = compareDuelResults(meta, incomingMeta);
    const target = `${incomingMeta.outcome === 'win' ? 'WIN' : 'LOSS'} · ${incomingMeta.time.toFixed(1)}s · ${incomingMeta.hull} hull`;
    const line = el('resChallenge');
    line.className = `res-challenge${cmp > 0 ? ' win' : cmp < 0 ? ' loss' : ''}`;
    line.textContent =
      cmp > 0
        ? `GHOST BEATEN — you ${raceTime.toFixed(1)}s / ${meta.hull} hull vs ghost ${target}`
        : cmp < 0
          ? `GHOST WON — you ${raceTime.toFixed(1)}s / ${meta.hull} hull vs ghost ${target}`
          : `GHOST TIED — ${target}`;
    line.hidden = false;
  } else {
    el('resChallenge').hidden = true;
  }
  el('resCaptain').hidden = true;
  el('challengeBanner').hidden = true;
  el('shareBtn').hidden = false;
  el('postcardBtn').hidden = false;
  el('shareStatus').textContent = '';
  prepareShareLink();
  updateModeTag();
  el('result').hidden = false;
  audio.stinger(win);
  el('duelAgain').focus();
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
  const bears = broadsideBears(ship, enemy.x, enemy.z, side);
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
    if (bears) {
      el(stateKey).textContent = 'FIRE';
    } else {
      const toT = Math.atan2(enemy.x - ship.x, enemy.z - ship.z);
      const desired = toT - side * (Math.PI / 2);
      const diff = wrapAngle(desired - ship.yaw);
      el(stateKey).textContent = diff >= 0 ? 'TURN PORT' : 'TURN STBD';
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
  const portBears = broadsideBears(p, e.x, e.z, 1);
  const starBears = broadsideBears(p, e.x, e.z, -1);
  const inArc = portBears || starBears;
  const inRange = dist >= 25 && dist <= 150;
  const ready =
    (portBears && p.reloadPort <= 0) || (starBears && p.reloadStar <= 0);

  document.body.classList.toggle(
    'low-hull',
    p.hull <= lowHullThreshold(p) && !p.dead && phase !== 'over' && phase !== 'refit',
  );

  const charge = el('fireCharge');
  if (fireHeld && phase === 'racing' && !paused) {
    const elapsed = (performance.now() - fireHoldStart) / (DOUBLE_HOLD_TIME * 1000);
    const readyDouble = elapsed >= 1;
    charge.hidden = false;
    el('fireChargeFill').style.width = `${Math.min(1, elapsed) * 100}%`;
    el('fireChargeLabel').textContent = readyDouble ? 'DOUBLE READY — RELEASE' : 'HOLD FOR DOUBLE';
    charge.classList.toggle('ready', readyDouble);
    if (readyDouble && !fireChargeReadySent) {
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
      el('markerDist').textContent = `${Math.round(dist)}m`;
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
      const w = window.innerWidth;
      const h = window.innerHeight;
      let ax: number;
      let ay: number;
      if (!proj.infront) {
        const rel = bearingTo(p, e.x, e.z);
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

function togglePause(): void {
  if (phase !== 'racing' && phase !== 'countdown' && phase !== 'sinking') return;
  paused = !paused;
  el('pause').hidden = !paused;
  if (paused) {
    keys.clear();
    cancelHold();
    fireQueued = false;
    fireQueuedDouble = false;
    el('resumeBtn').focus();
  } else {
    (document.activeElement as HTMLElement | null)?.blur?.();
  }
}

function startHold(source: 'key' | 'pointer', pointerId?: number): void {
  if (phase !== 'racing' || paused || holdSource !== null) return;
  holdSource = source;
  holdPointerId = source === 'pointer' ? (pointerId ?? null) : null;
  fireHeld = true;
  fireHoldStart = performance.now();
  fireChargeReadySent = false;
}

function releaseFire(durationMs: number, source: 'key' | 'pointer', pointerId?: number): void {
  if (!fireHeld) return;
  if (holdSource !== source) return;
  if (source === 'pointer' && holdPointerId !== (pointerId ?? null)) return;
  holdSource = null;
  holdPointerId = null;
  fireHeld = false;
  fireChargeReadySent = false;
  if (phase === 'racing' && !paused) {
    fireQueued = true;
    fireQueuedDouble = durationMs >= DOUBLE_HOLD_TIME * 1000;
  }
}

function bindInput(): void {
  const isControl = (code: string) =>
    ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Space'].includes(code);
  window.addEventListener('keydown', (e) => {
    const interactive = !!(e.target as Element | null)?.closest?.(
      'button, a, input, select, textarea, [contenteditable="true"]',
    );
    if (isControl(e.code) && !interactive) e.preventDefault();
    audio.start();
    if (!interactive) keys.add(e.code);
    if (e.repeat) return;
    if (e.code === 'KeyR') {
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
    } else if (e.code === 'Escape') {
      togglePause();
    } else if (interactive) {
      return;
    } else if (e.code === 'Space') {
      startHold('key');
    } else if (e.code === 'Enter') {
      if (phase === 'over') restart();
    }
  });
  window.addEventListener('keyup', (e) => {
    keys.delete(e.code);
    if (e.code === 'Space') releaseFire(performance.now() - fireHoldStart, 'key');
  });
  window.addEventListener('blur', () => {
    keys.clear();
    cancelHold();
    fireQueued = false;
    fireQueuedDouble = false;
  });

  window.addEventListener('pointerdown', (e) => {
    audio.start();
    if (phase !== 'racing' || paused || e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target && target.closest('button, a, .overlay')) return;
    startHold('pointer', e.pointerId);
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
    void copyShareLink();
  });
  el('postcardBtn').addEventListener('click', () => {
    audio.start();
    makePostcard();
  });
}

async function init(): Promise<void> {
  await loadIncomingChallenge();
  bindInput();
  restart(true);

  if (params.get('debug') === '1') {
    (window as unknown as { __galetideDebug?: unknown }).__galetideDebug = {
      snapshot: () => ({
        mode: isRun ? 'run' : 'duel',
        seed,
        isDaily,
        raceTime,
        dailyState: { ...dailyState, currentStreak: currentDailyStreak(dailyState, todaySeed) },
        challenge: {
          result: incomingMeta ? { ...incomingMeta } : null,
          hasGhost: incomingGhost !== null,
          versionOk: incoming.versionOk,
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
      }),
      perf: () => ({
        calls: view.renderer.info.render.calls,
        triangles: view.renderer.info.render.triangles,
        points: view.renderer.info.render.points,
      }),
      setHull: (ph: number, eh: number) => {
        duel.player.hull = ph;
        duel.enemy.hull = eh;
      },
      setReloads: (pp: number, ps: number, ep: number, es: number) => {
        duel.player.reloadPort = pp;
        duel.player.reloadStar = ps;
        duel.enemy.reloadPort = ep;
        duel.enemy.reloadStar = es;
      },
    };
  }

  let last = performance.now();
  let acc = 0;
  const frame = (now: number): void => {
    const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
    last = now;
    sessionTime += dt;

    let hitStopping = false;
    if (!paused) {
      hitStopping = (phase === 'racing' || phase === 'sinking') && hitStop > 0;
      if (hitStop > 0) hitStop = Math.max(0, hitStop - dt);
      if (!hitStopping && hitStop <= 0 && hitStopCooldown > 0) {
        hitStopCooldown = Math.max(0, hitStopCooldown - dt);
      }
      if (phase === 'sinking' && sinkAudioPending && hitStop <= 0) {
        audio.sinking(2.2);
        sinkAudioPending = false;
      }

      if (phase === 'countdown') {
        countdown -= dt;
        if (countdown <= 0) {
          phase = 'racing';
          acc = 0;
          raceTime = 0;
          ghostSampleAcc = 0;
          if (!isRun) ghostSamples = [ghostSampleFromShip(duel.player)];
          el('countdown').hidden = true;
          showToast('SAIL!', 'perfect');
        } else {
          el('countdown').textContent = String(Math.max(1, Math.ceil(countdown)));
        }
      }

      const stepping = phase === 'countdown' || phase === 'racing' || phase === 'sinking';
      if (stepping && !hitStopping) {
        acc += dt;
        let steps = 0;
        while (acc >= DUEL_FIXED_DT && steps < 5) {
          if (phase === 'countdown') {
            handleEvents(stepDuel(duel, { throttle: 0, rudder: 0, fire: false, frozen: true }, DUEL_FIXED_DT));
          } else if (phase === 'racing') {
            if (keys.has('KeyW') || keys.has('ArrowUp')) {
              throttleTarget = Math.min(1, throttleTarget + 1.4 * DUEL_FIXED_DT);
            }
            if (keys.has('KeyS') || keys.has('ArrowDown')) {
              throttleTarget = Math.max(0, throttleTarget - 1.8 * DUEL_FIXED_DT);
            }
            let rudder = 0;
            if (keys.has('KeyA') || keys.has('ArrowLeft')) rudder += 1;
            if (keys.has('KeyD') || keys.has('ArrowRight')) rudder -= 1;
            const fire = fireQueued;
            const doubleShot = fireQueuedDouble;
            fireQueued = false;
            fireQueuedDouble = false;
            handleEvents(stepDuel(duel, { throttle: throttleTarget, rudder, fire, doubleShot }, DUEL_FIXED_DT));
            raceTime += DUEL_FIXED_DT;
            if (!isRun && ghostSamples.length < DUEL_GHOST_MAX_SAMPLES) {
              ghostSampleAcc += DUEL_FIXED_DT;
              const interval = 1 / GHOST_HZ;
              while (ghostSampleAcc >= interval && ghostSamples.length < DUEL_GHOST_MAX_SAMPLES) {
                ghostSampleAcc -= interval;
                ghostSamples.push(ghostSampleFromShip(duel.player));
              }
            }
            if (duel.outcome) {
              ghostDuration = Math.max(raceTime, (ghostSamples.length - 1) / GHOST_HZ);
              phase = 'sinking';
              sinkTimer = 2.2;
              acc = 0;
              if (hitStop > 0) sinkAudioPending = true;
              else audio.sinking(2.2);
              showToast(duel.outcome === 'win' ? 'ENEMY SUNK' : 'SUNK', duel.outcome === 'win' ? 'perfect' : 'behind');
              break;
            }
          } else {
            handleEvents(stepDuel(duel, { throttle: 0, rudder: 0, fire: false }, DUEL_FIXED_DT));
            sinkTimer -= DUEL_FIXED_DT;
            if (sinkTimer <= 0) {
              phase = 'over';
              acc = 0;
              showResult();
              break;
            }
          }
          acc -= DUEL_FIXED_DT;
          steps++;
          if (phase === 'racing' && hitStop > 0) {
            acc = 0;
            break;
          }
        }
        if (steps >= 5) acc = 0;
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

    const showTempest = lowHullTempestActive(duel) && phase !== 'over' && phase !== 'refit';
    const ghostPose =
      incomingGhost && (phase === 'countdown' || phase === 'racing')
        ? ghostAt(incomingGhost, phase === 'racing' ? raceTime : 0)
        : null;
    view.setDuelGhost(ghostPose);
    view.updateDuel(paused || hitStopping ? 0 : dt, duel, duel.t, stormCur, duel.ampScale, flash, showTempest);
    updateHud();

    if (audio.ready) {
      const adt = paused || hitStopping ? 0 : dt;
      audio.update(stormCur, duel.player.speed, false, false, false, adt, false);
      if (phase === 'racing' || phase === 'sinking') audio.hullStress(duel.player.hull, adt);
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

void init();
