import './styles.css';
import { GameView } from './render/scene.ts';
import { dailySeed } from './sim/rng.ts';
import { makeWaveSet, sampleWave, type WaveSet } from './sim/waves.ts';
import { makeCourse, gateTest, type Course } from './sim/course.ts';
import { createBoat, stepBoat, FIXED_DT, type BoatState } from './sim/boat.ts';
import {
  GHOST_HZ,
  ghostAt,
  encodeGhost,
  decodeGhost,
  type Ghost,
  type GhostSample,
} from './sim/ghost.ts';
import { GameAudio } from './audio.ts';

function $(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing #${id}`);
  return el;
}

const canvas = $('scene') as HTMLCanvasElement;
const hud = $('hud');
const menu = $('menu');
const results = $('results');
const hudTime = $('hud-time');
const hudGate = $('hud-gate');
const hudStorm = $('hud-storm');
const hudScore = $('hud-score');
const hudBoost = $('hud-boost');
const ghostTag = $('ghost-tag');
const toastEl = $('toast');
const menuInfo = $('menu-info');
const resTime = $('res-time');
const resBest = $('res-best');
const resGates = $('res-gates');
const resAir = $('res-air');
const resScore = $('res-score');
const newBestEl = $('new-best');
const shareBtn = $('share-btn') as HTMLButtonElement;
const shareStatus = $('share-status');

interface BestRecord {
  time: number;
  score: number;
  gates: number;
  ghost?: string;
}

const seedParam = new URLSearchParams(location.search).get('seed');
const seed =
  seedParam && /^\d{1,9}$/.test(seedParam) ? parseInt(seedParam, 10) : dailySeed();
const isDaily = seed === dailySeed();
const bestKey = `galetide.best.${seed}`;

const waves: WaveSet = makeWaveSet(seed);
const course: Course = makeCourse(seed);
const view = new GameView(canvas, waves);
view.setCourse(course);
const audio = new GameAudio();

let best: BestRecord | null = null;
let localGhost: Ghost | null = null;
let friendGhost: Ghost | null = null;

let phase: 'menu' | 'racing' | 'results' = 'menu';
let boat: BoatState = createBoat(0, 0, 0.45, Math.PI);
let menuTime = 0;
let raceTime = 0;
let resultsElapsed = 0;
let viewTime = 0;
let gateIndex = 0;
let gatePassed = 0;
let gateMissed = 0;
let airTotal = 0;
let score = 0;
let storm = 0;
let flash = 0;
let lightningTimer = 5;
let toastTimer = 0;
let activeGhost: Ghost | null = null;
let ghostSamples: GhostSample[] = [];
let ghostSampleTimer = 0;
let lastGhostCode: string | null = null;
let lastDuration = 0;
let lastScore = 0;
const keys = new Set<string>();
const touch = { left: false, right: false, boost: false };

function fmtTime(t: number): string {
  const cs = Math.max(0, Math.floor(t * 100));
  const m = Math.floor(cs / 6000);
  const s = Math.floor((cs % 6000) / 100);
  const c = cs % 100;
  return `${m}:${String(s).padStart(2, '0')}.${String(c).padStart(2, '0')}`;
}

function sampleBoat(): GhostSample {
  return {
    x: boat.x,
    y: boat.y,
    z: boat.z,
    yaw: boat.yaw,
    pitch: boat.pitch,
    roll: boat.roll,
  };
}

function loadBest(): BestRecord | null {
  try {
    const raw = localStorage.getItem(bestKey);
    if (!raw) return null;
    const rec = JSON.parse(raw) as BestRecord;
    if (typeof rec.time !== 'number' || !Number.isFinite(rec.time) || rec.time <= 0) return null;
    return rec;
  } catch {
    return null;
  }
}

function saveBest(rec: BestRecord): void {
  try {
    localStorage.setItem(bestKey, JSON.stringify(rec));
  } catch {
    // storage may be unavailable in private mode; best effort only
  }
}

function updateMenuInfo(): void {
  const parts: string[] = [];
  parts.push(isDaily ? `Daily seed · ${new Date().toISOString().slice(0, 10)}` : `Seed ${seed}`);
  parts.push(best ? `Best ${fmtTime(best.time)} · ${best.score} pts` : 'No best yet');
  if (friendGhost) parts.push(`Friend's ghost ${fmtTime(friendGhost.duration)}`);
  menuInfo.textContent = parts.join('  ·  ');
}

function showToast(text: string): void {
  toastEl.textContent = text;
  toastEl.classList.add('show');
  toastTimer = 1.5;
}

function setPhase(next: 'menu' | 'racing' | 'results'): void {
  phase = next;
  menu.hidden = next !== 'menu';
  results.hidden = next !== 'results';
  hud.hidden = next !== 'racing';
}

function startRace(): void {
  raceTime = 0;
  resultsElapsed = 0;
  gateIndex = 0;
  gatePassed = 0;
  gateMissed = 0;
  airTotal = 0;
  score = 0;
  storm = 0;
  flash = 0;
  lightningTimer = 4 + Math.random() * 3;
  ghostSamples = [];
  ghostSampleTimer = 0;
  lastGhostCode = null;
  lastDuration = 0;
  lastScore = 0;
  shareBtn.disabled = true;
  shareStatus.textContent = '';
  toastTimer = 0;
  toastEl.classList.remove('show');

  const startWave = sampleWave(waves, 0, 0, 0, 0.62);
  boat = createBoat(0, 0, startWave.y + 0.45, Math.PI);
  ghostSamples.push(sampleBoat());
  activeGhost = friendGhost ?? localGhost;
  view.resetCamera(boat);
  for (let i = 0; i < course.gates.length; i++) view.setGateVisual(i, 'pending');

  if (activeGhost) {
    ghostTag.textContent = friendGhost
      ? `Racing friend's ghost · ${fmtTime(friendGhost.duration)}`
      : `Racing your best ghost · ${fmtTime(activeGhost.duration)}`;
    ghostTag.hidden = false;
  } else {
    ghostTag.hidden = true;
  }

  setPhase('racing');
  audio.start();
  updateHud();
}

function finishRace(): void {
  ghostSamples.push(sampleBoat());
  lastDuration = raceTime;
  lastScore = score;
  const prevBest = best;
  const isBest = !prevBest || lastDuration < prevBest.time;

  resTime.textContent = fmtTime(lastDuration);
  resBest.textContent = fmtTime(isBest ? lastDuration : prevBest.time);
  resGates.textContent = `${gatePassed}/${course.gates.length}${
    gateMissed ? ` · ${gateMissed} missed` : ''
  }`;
  resAir.textContent = `${airTotal.toFixed(1)}s`;
  resScore.textContent = String(lastScore);
  newBestEl.hidden = !isBest;
  shareBtn.disabled = true;
  shareStatus.textContent = 'Encoding ghost…';
  setPhase('results');

  const samples = ghostSamples.slice();
  void encodeGhost(samples, lastDuration).then((code) => {
    lastGhostCode = code;
    shareBtn.disabled = false;
    shareStatus.textContent = `Ghost code ready (${code.length} chars)`;
    if (isBest) {
      const rec: BestRecord = {
        time: lastDuration,
        score: lastScore,
        gates: gatePassed,
        ghost: code,
      };
      best = rec;
      localGhost = { samples, duration: lastDuration };
      saveBest(rec);
      updateMenuInfo();
    }
  });
}

function step(dt: number): void {
  raceTime += dt;
  const stormTarget = Math.min(1, gateIndex / Math.max(1, course.gates.length - 1));
  storm += (stormTarget - storm) * Math.min(1, dt * 1.6);
  const ampScale = 0.62 + 0.73 * storm;

  const steer =
    (keys.has('KeyD') || keys.has('ArrowRight') || touch.right ? 1 : 0) -
    (keys.has('KeyA') || keys.has('ArrowLeft') || touch.left ? 1 : 0);
  const boost =
    keys.has('ShiftLeft') ||
    keys.has('ShiftRight') ||
    keys.has('KeyW') ||
    keys.has('ArrowUp') ||
    keys.has('Space') ||
    touch.boost;

  const prev = { x: boat.x, z: boat.z };
  const events = stepBoat(boat, { steer, boost }, waves, raceTime, ampScale, dt);

  if (gateIndex < course.gates.length) {
    const res = gateTest(course.gates[gateIndex], prev, boat);
    if (res) {
      view.setGateVisual(gateIndex, res === 'pass' ? 'passed' : 'missed');
      if (res === 'pass') {
        gatePassed++;
        score += 100;
        boat.boostMeter = Math.min(100, boat.boostMeter + 12);
        audio.gate();
        showToast('GATE CLEAR +100');
      } else {
        gateMissed++;
        showToast('MISSED GATE');
      }
      gateIndex++;
      if (gateIndex >= course.gates.length) {
        finishRace();
        return;
      }
    }
  }

  ghostSampleTimer += dt;
  if (ghostSampleTimer >= 1 / GHOST_HZ) {
    ghostSampleTimer -= 1 / GHOST_HZ;
    ghostSamples.push(sampleBoat());
  }

  if (events.landed) {
    const { impact, airTime, clean } = events.landed;
    if (clean) {
      airTotal += airTime;
      if (airTime > 0.3) {
        const pts = Math.round(airTime * 80);
        score += pts;
        showToast(`BIG AIR +${pts}`);
      }
      if (events.splashed) {
        view.splashAt(boat.x, boat.y - 0.3, boat.z, 26, events.splashed);
        audio.splash(impact);
      }
      view.addShake(Math.min(0.6, impact * 0.05));
    } else {
      view.splashAt(boat.x, boat.y, boat.z, 50, 1.4);
      view.addShake(0.9);
      audio.wipeout();
      showToast('WIPEOUT');
    }
  } else if (events.wipedOut) {
    view.splashAt(boat.x, boat.y, boat.z, 50, 1.4);
    view.addShake(0.9);
    audio.wipeout();
    showToast('WIPEOUT');
  }
}

function updateHud(): void {
  hudTime.textContent = fmtTime(raceTime);
  hudGate.textContent = `${gateIndex} / ${course.gates.length}`;
  hudStorm.textContent = storm < 0.33 ? 'CALM' : storm < 0.66 ? 'SQUALL' : 'TEMPEST';
  hudScore.textContent = String(score);
  hudBoost.style.width = `${Math.max(0, Math.min(100, boat.boostMeter))}%`;
}

function updateLightning(dt: number): void {
  flash = Math.max(0, flash - dt * 2.8);
  if (phase === 'racing' && storm > 0.22) {
    lightningTimer -= dt;
    if (lightningTimer <= 0) {
      flash = 1;
      lightningTimer = 3.2 + Math.random() * 4.5;
      audio.thunder(0.25 + Math.random() * 0.25);
    }
  }
}

function bindInput(): void {
  const isControl = (code: string) =>
    ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Space'].includes(code);
  window.addEventListener('keydown', (e) => {
    if (isControl(e.code)) e.preventDefault();
    keys.add(e.code);
    if (e.repeat) return;
    if (e.code === 'KeyR') {
      if (phase !== 'menu') startRace();
    } else if (e.code === 'Enter' || e.code === 'Space') {
      if (phase !== 'racing') startRace();
    }
  });
  window.addEventListener('keyup', (e) => keys.delete(e.code));
  window.addEventListener('blur', () => keys.clear());

  $('start-btn').addEventListener('click', startRace);
  $('again-btn').addEventListener('click', startRace);
  shareBtn.addEventListener('click', () => {
    if (!lastGhostCode) return;
    const url = `${location.origin}${location.pathname}?seed=${seed}#g=${lastGhostCode}`;
    const done = () => {
      shareStatus.textContent = `Link copied (${url.length} chars)`;
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard
        .writeText(url)
        .then(done)
        .catch(() => {
          shareStatus.textContent = url;
        });
    } else {
      shareStatus.textContent = url;
    }
  });

  const touchRoot = $('touch');
  for (const btn of Array.from(touchRoot.querySelectorAll('button'))) {
    const act = btn.dataset.act;
    const set = (on: boolean) => {
      if (act === 'left') touch.left = on;
      else if (act === 'right') touch.right = on;
      else if (act === 'boost') touch.boost = on;
    };
    btn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      set(true);
      btn.setPointerCapture?.(e.pointerId);
    });
    const off = () => set(false);
    btn.addEventListener('pointerup', off);
    btn.addEventListener('pointercancel', off);
    btn.addEventListener('lostpointercapture', off);
  }
}

async function init(): Promise<void> {
  best = loadBest();
  if (best?.ghost) {
    try {
      localGhost = await decodeGhost(best.ghost);
    } catch {
      localGhost = null;
    }
  }
  const hash = location.hash;
  if (hash.startsWith('#g=')) {
    try {
      const g = await decodeGhost(hash.slice(3));
      if (g) friendGhost = g;
    } catch {
      friendGhost = null;
    }
  }
  updateMenuInfo();
  bindInput();

  const startWave = sampleWave(waves, 0, 0, 0, 0.62);
  boat = createBoat(0, 0, startWave.y + 0.45, Math.PI);
  view.resetCamera(boat);
  setPhase('menu');

  let last = performance.now();
  let acc = 0;
  const frame = (now: number) => {
    const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
    last = now;

    if (phase === 'menu') {
      menuTime += dt;
      boat.y = sampleWave(waves, 0, 0, menuTime, 0.62).y + 0.45;
      viewTime = menuTime;
    } else if (phase === 'racing') {
      acc += dt;
      let steps = 0;
      while (acc >= FIXED_DT && steps < 5 && phase === 'racing') {
        step(FIXED_DT);
        acc -= FIXED_DT;
        steps++;
      }
      if (steps === 5) acc = 0;
      viewTime = raceTime;
      updateHud();
    } else {
      resultsElapsed += dt;
      viewTime = raceTime + resultsElapsed;
      const gy = sampleWave(waves, boat.x, boat.z, viewTime, 0.62 + 0.73 * storm).y + 0.45;
      boat.y += (gy - boat.y) * Math.min(1, 6 * dt);
      boat.pitch *= 1 - Math.min(1, 4 * dt);
      boat.roll *= 1 - Math.min(1, 4 * dt);
    }

    updateLightning(dt);

    if (toastTimer > 0) {
      toastTimer -= dt;
      if (toastTimer <= 0) toastEl.classList.remove('show');
    }

    const ghostSample = phase === 'racing' && activeGhost ? ghostAt(activeGhost, raceTime) : null;
    view.update(
      dt,
      boat,
      ghostSample,
      viewTime,
      storm,
      0.62 + 0.73 * storm,
      flash,
      phase === 'racing' ? gateIndex : -1,
    );

    if (audio.ready) {
      audio.update(
        storm,
        phase === 'racing' ? boat.speed : 0,
        phase === 'racing' && boat.boosting,
        phase === 'racing' && boat.airborne,
        dt,
      );
    }

    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

void init();
