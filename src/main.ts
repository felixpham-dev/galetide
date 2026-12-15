import './styles.css';
import { GameView, type SurfViewData, type SurfViewMark } from './render/scene.ts';
import { dailySeed } from './sim/rng.ts';
import { makeOneWaveSet, sampleWave } from './sim/waves.ts';
import { makeSurf, stepSurf, SURF_FIXED_DT, type SurfState } from './sim/surf.ts';
import type { BoatState } from './sim/boat.ts';
import { GameAudio } from './audio.ts';

function $(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing #${id}`);
  return el;
}

// Keep the old 12-gate race reachable at ?mode=race (served as race.html).
const rawParams = new URLSearchParams(location.search);
if (rawParams.get('mode') === 'race') {
  location.replace(new URL(`race.html${location.search}${location.hash}`, location.href).href);
}

const canvas = $('scene') as HTMLCanvasElement;
const hud = $('hud');
const menu = $('menu');
const results = $('results');
const hudDist = $('hud-dist');
const hudMult = $('hud-mult');
const hudScore = $('hud-score');
const hudBest = $('hud-best');
const hudGap = $('hud-gap');
const hudCloseout = $('hud-closeout');
const closeoutBox = $('closeout-box');
const hudTuckState = $('hud-tuck-state');
const hudCharge = $('hud-charge');
const ghostTag = $('ghost-tag');
const toastEl = $('toast');
const menuInfo = $('menu-info');
const resReason = $('res-reason');
const resScore = $('res-score');
const resDist = $('res-dist');
const resMult = $('res-mult');
const resBuoys = $('res-buoys');
const resBest = $('res-best');
const newBestEl = $('new-best');
const shareBtn = $('share-btn');
const postcardBtn = $('postcard-btn');
const shareStatus = $('share-status');
const speedFx = $('speedfx');
const droplets = $('droplets');

interface WaveBest {
  score: number;
  distance: number;
  mult: number;
  buoys: number;
}

const seedParam = rawParams.get('seed');
const seed = seedParam && /^\d{1,9}$/.test(seedParam) ? parseInt(seedParam, 10) : dailySeed();
const isDaily = seed === dailySeed();
const bestKey = `galetide.wave.best.${seed}`;
const dateStr = isDaily ? new Date().toISOString().slice(0, 10) : String(seed);

let friendScore: number | null = null;
{
  const m = location.hash.match(/^#s=(\d+)/);
  if (m) friendScore = parseInt(m[1], 10);
}

const waves = makeOneWaveSet(seed);
const view = new GameView(canvas, waves);
const audio = new GameAudio();

let best: WaveBest | null = null;
let phase: 'menu' | 'racing' | 'dead' | 'results' = 'menu';
let surf: SurfState = makeSurf(waves, seed);
let menuTime = 0;
let resultsElapsed = 0;
let deadTimer = 0;
let peakMult = 1;
let flash = 0;
let lightningTimer = 5;
let toastTimer = 0;
let pointerHold = false;
let lastShareUrl = '';
const keys = new Set<string>();

function fmtScore(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}

function sampleBoatY(z: number, t: number, ampScale: number): number {
  return sampleWave(waves, 0, z, t, ampScale).y + 0.45;
}

function viewBoat(s: SurfState): BoatState {
  return {
    x: s.x,
    y: s.y,
    z: s.z,
    yaw: 0,
    speed: s.speed,
    vy: s.vy,
    pitch: s.pitch,
    roll: s.roll,
    steer: 0,
    airborne: s.airborne,
    airTime: s.airTime,
    airPopped: false,
    wipeout: s.dead ? 1 : 0,
    invuln: 0,
    boostMeter: 0,
    boosting: false,
    surge: 0,
    surgeTimer: 0,
    upset: 0,
    time: s.t,
  };
}

function loadBest(): WaveBest | null {
  try {
    const raw = localStorage.getItem(bestKey);
    if (!raw) return null;
    const rec = JSON.parse(raw) as WaveBest;
    if (typeof rec.score !== 'number' || !Number.isFinite(rec.score)) return null;
    return rec;
  } catch {
    return null;
  }
}

function saveBest(rec: WaveBest): void {
  try {
    localStorage.setItem(bestKey, JSON.stringify(rec));
  } catch {
    // best effort only (private mode)
  }
}

function updateMenuInfo(): void {
  const parts: string[] = [];
  parts.push(isDaily ? `Daily swell · ${dateStr}` : `Swell ${seed}`);
  parts.push(best ? `Best ${fmtScore(best.score)} · ${Math.round(best.distance)} m` : 'No best yet');
  if (friendScore !== null) parts.push(`Friend scored ${fmtScore(friendScore)}`);
  menuInfo.textContent = parts.join('  ·  ');
}

function showToast(text: string, cls?: 'ahead' | 'behind' | 'perfect'): void {
  toastEl.textContent = text;
  toastEl.classList.remove('ahead', 'behind', 'perfect');
  if (cls) toastEl.classList.add(cls);
  toastEl.classList.add('show');
  toastTimer = 1.2;
}

function setPhase(next: 'menu' | 'racing' | 'dead' | 'results'): void {
  phase = next;
  menu.hidden = next !== 'menu';
  results.hidden = next !== 'results';
  hud.hidden = next !== 'racing' && next !== 'dead';
  if (next !== 'racing') {
    speedFx.style.opacity = '0';
    droplets.style.opacity = '0';
  }
  ghostTag.hidden = true;
}

function startWave(): void {
  surf = makeSurf(waves, seed);
  deadTimer = 0;
  resultsElapsed = 0;
  peakMult = 1;
  flash = 0;
  lightningTimer = 4 + Math.random() * 3;
  toastTimer = 0;
  toastEl.classList.remove('show', 'ahead', 'behind', 'perfect');
  pointerHold = false;
  keys.clear();
  view.resetCameraSurf(surf.x, surf.y, surf.z);
  setPhase('racing');
  audio.start();
  updateHud();
}

function updateHud(): void {
  hudDist.textContent = `${Math.max(0, Math.round(surf.z))} m`;
  hudMult.textContent = `x${surf.mult.toFixed(1)}`;
  hudScore.textContent = fmtScore(Math.max(0, surf.score));
  hudBest.textContent = best ? fmtScore(best.score) : '—';
  const gap = Math.max(0, surf.gap);
  hudGap.textContent = `${Math.floor(gap)} m`;
  hudCloseout.style.width = `${Math.max(0, Math.min(100, (gap / 55) * 100))}%`;
  closeoutBox.classList.toggle('danger', gap < 10 || surf.dead);
  hudTuckState.textContent = surf.airborne
    ? 'AIR'
    : surf.tuck > 0.55
      ? 'TUCKED'
      : 'HOLD';
  hudCharge.style.width = `${Math.round(surf.charge * 100)}%`;
}

function beginDeath(reason: 'closeout' | 'wipeout'): void {
  if (phase !== 'racing') return;
  deadTimer = 0.55;
  setPhase('dead');
  hudTuckState.textContent = reason === 'closeout' ? 'SWALLOWED' : 'WIPEOUT';
}

function finishWave(): void {
  const finalScore = Math.round(surf.score);
  const finalDist = Math.max(0, surf.z);
  const prevBest = best;
  const isBest = !prevBest || finalScore > prevBest.score;
  if (isBest) {
    best = {
      score: finalScore,
      distance: finalDist,
      mult: peakMult,
      buoys: surf.buoys,
    };
    saveBest(best);
    updateMenuInfo();
  }

  resReason.textContent =
    surf.deadReason === 'closeout'
      ? 'SWALLOWED BY THE CLOSEOUT'
      : surf.deadReason === 'wipeout'
        ? 'BAD LANDING'
        : 'WAVE COMPLETE';
  resScore.textContent = fmtScore(finalScore);
  resDist.textContent = `${Math.round(finalDist)} m`;
  resMult.textContent = `x${peakMult.toFixed(1)}`;
  resBuoys.textContent = String(surf.buoys);
  resBest.textContent = fmtScore(best ? best.score : finalScore);
  newBestEl.hidden = !isBest;
  lastShareUrl = `${location.origin}${location.pathname}?seed=${seed}#s=${finalScore}`;
  shareStatus.textContent = isBest
    ? 'New best! Save the postcard or send the link to a friend.'
    : 'Save the postcard or send the link to a friend.';
  setPhase('results');
}

function step(dt: number): void {
  const holdNow = keys.has('Space') || pointerHold;
  const events = stepSurf(surf, holdNow, waves, dt);
  peakMult = Math.max(peakMult, surf.mult);

  if (events.pop !== undefined) {
    const q = events.pop;
    view.splashAt(surf.x, surf.y - 0.3, surf.z, 16, 0.7 + q * 0.6);
    audio.splash(4 + q * 4);
    view.addShake(0.08 + q * 0.1);
  }
  if (events.buoy !== undefined) {
    audio.gate();
    view.splashAt(surf.x, surf.y, surf.z, 14, 0.9);
    showToast(events.buoy === 'high' ? 'RING +' : 'BUOY +', 'perfect');
  }
  if (events.landed) {
    if (events.landed.clean) {
      const impact = events.landed.impact;
      view.splashAt(surf.x, surf.y - 0.3, surf.z, 26, Math.max(0.4, Math.min(1.4, impact / 8)));
      audio.splash(impact);
      view.addShake(Math.max(0.12, Math.min(0.6, impact * 0.05)));
    } else {
      view.splashAt(surf.x, surf.y, surf.z, 55, 1.5);
      audio.wipeout();
      view.addShake(1.1);
      showToast('WIPEOUT', 'behind');
      beginDeath('wipeout');
      return;
    }
  }
  if (events.swallowed) {
    view.splashAt(surf.x, surf.y + 0.5, surf.z, 80, 1.8);
    audio.wipeout();
    view.addShake(1.4);
    showToast('CLOSEOUT', 'behind');
    beginDeath('closeout');
  }
}

function updateLightning(dt: number): void {
  flash = Math.max(0, flash - dt * 2.8);
  if (phase === 'racing' && surf.storm > 0.35) {
    lightningTimer -= dt;
    if (lightningTimer <= 0) {
      flash = 1;
      lightningTimer = 3.4 + Math.random() * 4.5;
      audio.thunder(0.25 + Math.random() * 0.25);
    }
  }
}

function visibleMarks(time: number): SurfViewMark[] {
  const out: SurfViewMark[] = [];
  for (const m of surf.marks) {
    if (m.collected) continue;
    if (m.z < surf.z - 4) continue;
    if (m.z > surf.z + 260) break;
    out.push({
      x: 0,
      y: m.kind === 'low' ? sampleWave(waves, 0, m.z, time, surf.ampScale).y + 1.0 : 4.4,
      z: m.z,
      kind: m.kind,
    });
    if (out.length >= 6) break;
  }
  return out;
}

function makePostcard(): void {
  const src = view.snapshot();
  const w = 1200;
  const h = 630;
  const card = document.createElement('canvas');
  card.width = w;
  card.height = h;
  const ctx = card.getContext('2d');
  if (!ctx) return;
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
  ctx.drawImage(src, cx, cy, cw, ch, 0, 0, w, h);

  const grad = ctx.createLinearGradient(0, h * 0.35, 0, h);
  grad.addColorStop(0, 'rgba(5,12,18,0)');
  grad.addColorStop(1, 'rgba(5,12,18,0.88)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  ctx.fillStyle = 'rgba(232,242,248,0.78)';
  ctx.font = '600 22px "Segoe UI", system-ui, sans-serif';
  ctx.fillText('GALETIDE — ONE WAVE', 54, 62);

  ctx.fillStyle = '#6fe3f2';
  ctx.font = '800 132px "Segoe UI", system-ui, sans-serif';
  ctx.fillText(fmtScore(surf.score), 50, h - 150);

  ctx.fillStyle = '#e8f2f8';
  ctx.font = '600 28px "Segoe UI", system-ui, sans-serif';
  ctx.fillText(
    `${Math.round(surf.z)} m  ·  POCKET x${peakMult.toFixed(1)}  ·  ${surf.buoys} buoy${surf.buoys === 1 ? '' : 's'}`,
    54,
    h - 96,
  );

  ctx.fillStyle = 'rgba(138,163,181,0.9)';
  ctx.font = '500 20px "Segoe UI", system-ui, sans-serif';
  ctx.fillText(`Swell ${dateStr} · galetide.pages.dev`, 54, h - 48);

  card.toBlob((blob) => {
    if (!blob) {
      shareStatus.textContent = 'Could not create postcard in this browser.';
      return;
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `galetide-wave-${dateStr}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    shareStatus.textContent = 'Postcard saved.';
  }, 'image/png');
}

function bindInput(): void {
  const isControl = (code: string) =>
    ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Space'].includes(code);
  window.addEventListener('keydown', (e) => {
    if (isControl(e.code)) e.preventDefault();
    keys.add(e.code);
    if (e.repeat) return;
    if (e.code === 'KeyR') {
      if (phase !== 'menu') startWave();
    } else if (e.code === 'Space' || e.code === 'Enter') {
      if (phase === 'menu' || phase === 'results') startWave();
    }
  });
  window.addEventListener('keyup', (e) => keys.delete(e.code));
  window.addEventListener('blur', () => {
    keys.clear();
    pointerHold = false;
  });

  window.addEventListener('pointerdown', (e) => {
    if (phase !== 'racing') return;
    const target = e.target as HTMLElement | null;
    if (target && target.closest('button, a, .overlay')) return;
    pointerHold = true;
    e.preventDefault();
  });
  const release = () => {
    pointerHold = false;
  };
  window.addEventListener('pointerup', release);
  window.addEventListener('pointercancel', release);

  $('start-btn').addEventListener('click', startWave);
  $('again-btn').addEventListener('click', startWave);
  shareBtn.addEventListener('click', () => {
    if (!lastShareUrl) return;
    const done = () => {
      shareStatus.textContent = `Link copied (${lastShareUrl.length} chars)`;
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard
        .writeText(lastShareUrl)
        .then(done)
        .catch(() => {
          shareStatus.textContent = lastShareUrl;
        });
    } else {
      shareStatus.textContent = lastShareUrl;
    }
  });
  postcardBtn.addEventListener('click', makePostcard);
}

async function init(): Promise<void> {
  best = loadBest();
  updateMenuInfo();
  bindInput();
  view.resetCameraSurf(0, sampleBoatY(0, 0, 0.9), 0);
  setPhase('menu');

  let last = performance.now();
  let acc = 0;
  const frame = (now: number) => {
    const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
    last = now;

    if (phase === 'menu') {
      menuTime += dt;
      surf.y = sampleBoatY(0, menuTime, 0.9);
      surf.t = menuTime;
    } else if (phase === 'racing') {
      acc += dt;
      let steps = 0;
      while (acc >= SURF_FIXED_DT && steps < 5 && phase === 'racing') {
        step(SURF_FIXED_DT);
        acc -= SURF_FIXED_DT;
        steps++;
      }
      if (steps === 5) acc = 0;
      updateHud();
      const spd = surf.speed;
      const fx = Math.max(0, Math.min(0.6, (spd - 11) / 22)) + (surf.tuck > 0.55 ? 0.22 : 0);
      speedFx.style.opacity = Math.min(0.85, fx).toFixed(2);
      droplets.style.opacity =
        surf.storm > 0.35 ? Math.min(0.8, (surf.storm - 0.35) * 1.2).toFixed(2) : '0';
    } else if (phase === 'dead') {
      deadTimer -= dt;
      if (deadTimer <= 0) finishWave();
    } else {
      resultsElapsed += dt;
      const bob = sampleWave(waves, 0, surf.z, surf.t + resultsElapsed, surf.ampScale).y + 0.45;
      surf.y += (bob - surf.y) * Math.min(1, 5 * dt);
      surf.pitch *= 1 - Math.min(1, 4 * dt);
      surf.roll *= 1 - Math.min(1, 4 * dt);
    }

    updateLightning(dt);
    if (toastTimer > 0) {
      toastTimer -= dt;
      if (toastTimer <= 0) toastEl.classList.remove('show');
    }

    const viewTime =
      phase === 'menu' ? menuTime : phase === 'results' ? surf.t + resultsElapsed : surf.t;
    const surfView: SurfViewData = {
      wallZ: surf.wallZ,
      tuck: phase === 'menu' ? 0 : surf.tuck,
      marks: visibleMarks(viewTime),
    };
    view.update(
      dt,
      viewBoat(surf),
      null,
      viewTime,
      phase === 'menu' ? 0.45 : phase === 'results' ? 0.6 : surf.storm,
      phase === 'menu' ? 0.9 : surf.ampScale,
      flash,
      -1,
      surfView,
    );
    if (audio.ready) {
      audio.update(
        phase === 'menu' ? 0.4 : surf.storm,
        phase === 'racing' ? surf.speed : 0,
        phase === 'racing' && surf.tuck > 0.5 && !surf.airborne,
        phase === 'racing' && surf.airborne,
        false,
        dt,
      );
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

void init();
