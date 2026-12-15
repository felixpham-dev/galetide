import './styles.css';
import { GameView } from './render/scene.ts';
import { dailySeed } from './sim/rng.ts';
import { makeWaveSet, sampleWave, type WaveSet } from './sim/waves.ts';
import { makeCourse, gateCrossing, stormTargetFor, type Course } from './sim/course.ts';
import { createBoat, stepBoat, FIXED_DT, SURGE_DURATION, type BoatState } from './sim/boat.ts';
import { checkRocks } from './sim/hazards.ts';
import {
  GHOST_HZ,
  ghostAt,
  ghostGateSplits,
  encodeGhost,
  decodeGhost,
  type Ghost,
  type GhostSample,
} from './sim/ghost.ts';
import { makeParGhost } from './sim/par.ts';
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
const hudSplit = $('hud-split');
const hudStorm = $('hud-storm');
const hudScore = $('hud-score');
const hudCombo = $('hud-combo');
const hudBoost = $('hud-boost');
const hudSurge = $('hud-surge');
const hudSurgeState = $('hud-surge-state');
const surgeBox = $('surge-box');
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
const speedFx = $('speedfx');
const droplets = $('droplets');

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
const parGhost: Ghost = makeParGhost(waves, course);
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
let rogueTimer = 0;
let flash = 0;
let lightningTimer = 5;
let toastTimer = 0;
let activeGhost: Ghost | null = null;
let rivalSplits: (number | null)[] = [];
let rivalLabel = '';
let ghostSamples: GhostSample[] = [];
let ghostSampleTimer = 0;
let lastGhostCode: string | null = null;
let lastDuration = 0;
let lastScore = 0;
let comboMult = 1;
let comboTimer = 0;
let prevBoost = false;
let pendingExtreme = false;
let rockCleared: boolean[] = [];
const keys = new Set<string>();
const touch = { left: false, right: false, boost: false, gas: false };

function fmtTime(t: number): string {
  const cs = Math.max(0, Math.floor(t * 100));
  const m = Math.floor(cs / 6000);
  const s = Math.floor((cs % 6000) / 100);
  const c = cs % 100;
  return `${m}:${String(s).padStart(2, '0')}.${String(c).padStart(2, '0')}`;
}

function fmtDelta(d: number): string {
  const sign = d <= 0 ? '−' : '+';
  return `${sign}${Math.abs(d).toFixed(2)}s`;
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

function showToast(text: string, cls?: 'ahead' | 'behind' | 'perfect'): void {
  toastEl.textContent = text;
  toastEl.classList.remove('ahead', 'behind', 'perfect');
  if (cls) toastEl.classList.add(cls);
  toastEl.classList.add('show');
  toastTimer = 1.5;
}

function setPhase(next: 'menu' | 'racing' | 'results'): void {
  phase = next;
  menu.hidden = next !== 'menu';
  results.hidden = next !== 'results';
  hud.hidden = next !== 'racing';
  if (next !== 'racing') {
    speedFx.style.opacity = '0';
    droplets.style.opacity = '0';
  }
}

function addCombo(amount: number): void {
  comboMult = Math.min(3, comboMult + amount);
  comboTimer = 4;
}

function award(base: number): number {
  const pts = Math.round(base * comboMult);
  score += pts;
  return pts;
}

function setSplitDisplay(delta: number | null): void {
  hudSplit.classList.remove('ahead', 'behind');
  if (delta === null) {
    hudSplit.textContent = '—';
    return;
  }
  hudSplit.textContent = fmtDelta(delta);
  hudSplit.classList.add(delta <= 0 ? 'ahead' : 'behind');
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
  rogueTimer = 0;
  flash = 0;
  lightningTimer = 4 + Math.random() * 3;
  ghostSamples = [];
  ghostSampleTimer = 0;
  lastGhostCode = null;
  lastDuration = 0;
  lastScore = 0;
  comboMult = 1;
  comboTimer = 0;
  prevBoost = false;
  pendingExtreme = false;
  rockCleared = course.rocks.map(() => false);
  shareBtn.disabled = true;
  shareStatus.textContent = '';
  toastTimer = 0;
  toastEl.classList.remove('show', 'ahead', 'behind', 'perfect');
  setSplitDisplay(null);

  const startWave = sampleWave(waves, 0, 0, 0, 0.62);
  boat = createBoat(0, 0, startWave.y + 0.45, Math.PI);
  ghostSamples.push(sampleBoat());

  if (friendGhost) {
    activeGhost = friendGhost;
    rivalLabel = `Racing friend's ghost · ${fmtTime(friendGhost.duration)}`;
  } else if (localGhost) {
    activeGhost = localGhost;
    rivalLabel = `Racing your best · ${fmtTime(localGhost.duration)}`;
  } else {
    activeGhost = parGhost;
    rivalLabel = `Racing rival par · ${fmtTime(parGhost.duration)}`;
  }
  rivalSplits = ghostGateSplits(activeGhost, course.gates);

  view.resetCamera(boat);
  for (let i = 0; i < course.gates.length; i++) view.setGateVisual(i, 'pending');

  ghostTag.textContent = rivalLabel;
  ghostTag.hidden = false;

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
  const stormTarget = stormTargetFor(gateIndex, course.gates.length);
  storm += (stormTarget - storm) * Math.min(1, dt * 2.2);

  let rogueFactor = 1;
  if (rogueTimer > 0) {
    rogueTimer = Math.max(0, rogueTimer - dt);
    const elapsed = 6 - rogueTimer;
    rogueFactor = 1 + 0.42 * Math.sin((Math.PI * elapsed) / 6);
  }
  const ampScale = (0.62 + 0.73 * storm) * rogueFactor;

  if (comboTimer > 0) comboTimer -= dt;
  else if (comboMult > 1) comboMult = Math.max(1, comboMult - dt * 0.5);

  const steer =
    (keys.has('KeyD') || keys.has('ArrowRight') || touch.right ? 1 : 0) -
    (keys.has('KeyA') || keys.has('ArrowLeft') || touch.left ? 1 : 0);
  const gas = keys.has('KeyW') || keys.has('ArrowUp') || touch.gas;
  const brake = keys.has('KeyS') || keys.has('ArrowDown');
  const boost = keys.has('ShiftLeft') || keys.has('ShiftRight') || touch.boost;
  const boostPressed = boost && !prevBoost;
  prevBoost = boost;
  const extreme = pendingExtreme;
  pendingExtreme = false;

  const prev = { x: boat.x, z: boat.z };
  const events = stepBoat(
    boat,
    { steer, throttle: gas ? 1 : 0, brake, boost, boostPressed, extreme },
    waves,
    raceTime,
    ampScale,
    dt,
  );

  const rockEv = checkRocks(boat, course.rocks, rockCleared);
  if (rockEv.hit !== undefined) {
    const rock = course.rocks[rockEv.hit];
    comboMult = 1;
    comboTimer = 0;
    view.splashAt(rock.x, boat.y + 0.4, rock.z, 70, 1.7);
    view.addShake(1.2);
    audio.wipeout();
    showToast('ROCK STRIKE', 'behind');
  }
  for (let k = 0; k < rockEv.closeCalls.length; k++) {
    const pts = award(30);
    addCombo(0.2);
    showToast(`CLOSE CALL +${pts}`, 'perfect');
    audio.splash(3);
  }

  if (gateIndex < course.gates.length) {
    const gate = course.gates[gateIndex];
    const cross = gateCrossing(gate, prev, boat, boat.y);
    if (cross) {
      const res = cross.result;
      const prevGateIndex = gateIndex;
      view.setGateVisual(gateIndex, res === 'pass' ? 'passed' : 'missed');
      const rivalSplit = rivalSplits[gateIndex];
      const delta =
        rivalSplit !== null && rivalSplit !== undefined ? raceTime - rivalSplit : null;
      if (res === 'pass') {
        gatePassed++;
        const base =
          gate.kind === 'crest' ? 150 : gate.kind === 'narrow' ? 120 : 100;
        award(base);
        const nearMiss = cross.lateral > gate.radius - 1.9;
        if (nearMiss) {
          award(25);
          addCombo(0.25);
        } else if (gate.kind === 'crest') {
          addCombo(0.35);
        } else {
          addCombo(0.12);
        }
        boat.boostMeter = Math.min(100, boat.boostMeter + 12);
        boat.surge = Math.min(100, boat.surge + (gate.kind === 'crest' ? 16 : 5));
        audio.gate();
        if (delta !== null) setSplitDisplay(delta);
        const label =
          gate.kind === 'crest' ? 'CREST GATE' : gate.kind === 'narrow' ? 'NARROW GATE' : 'GATE';
        const cls = delta === null ? undefined : delta <= 0 ? 'ahead' : 'behind';
        const tight = nearMiss ? ' · TIGHT' : '';
        showToast(
          delta !== null ? `${label} ${fmtDelta(delta)}${tight}` : `${label} CLEAR${tight}`,
          cls,
        );
      } else {
        gateMissed++;
        comboMult = 1;
        comboTimer = 0;
        if (delta !== null) setSplitDisplay(delta);
        showToast(gate.kind === 'crest' ? 'TOO LOW' : 'MISSED GATE', 'behind');
      }
      gateIndex++;

      // Scripted storm beats.
      if (prevGateIndex < 3 && gateIndex >= 3) {
        flash = Math.max(flash, 0.9);
        audio.thunder(0.05);
        showToast('SQUALL LINE', 'behind');
      } else if (prevGateIndex < 6 && gateIndex >= 6) {
        rogueTimer = 6;
        flash = Math.max(flash, 0.6);
        audio.thunder(0.1);
        showToast('ROGUE SET — CATCH A CREST', 'behind');
      } else if (prevGateIndex < 9 && gateIndex >= 9) {
        flash = 1;
        lightningTimer = 0.6;
        audio.thunder(0.05);
        showToast('TEMPEST', 'behind');
      }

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

  if (events.extremeStarted) {
    audio.surge();
    view.addShake(0.5);
    showToast('EXTREME BOOST', 'perfect');
  }
  if (events.perfectLaunch) {
    const pts = award(70);
    addCombo(0.35);
    audio.splash(4);
    view.addShake(0.25);
    showToast(`PERFECT LAUNCH +${pts}`, 'perfect');
  }

  if (events.landed) {
    const { impact, airTime, clean, perfect } = events.landed;
    if (clean) {
      airTotal += airTime;
      if (airTime > 0.3) {
        const pts = award(Math.round(airTime * 80) + (perfect ? 40 : 0));
        addCombo(perfect ? 0.45 : 0.25);
        showToast(
          perfect ? `PERFECT LANDING +${pts}` : `BIG AIR +${pts}`,
          perfect ? 'perfect' : undefined,
        );
      } else if (airTime > 0) {
        addCombo(0.05);
      }
      if (events.splashed) {
        view.splashAt(boat.x, boat.y - 0.3, boat.z, 26, events.splashed);
        audio.splash(impact);
      }
      view.addShake(Math.min(0.6, impact * 0.05));
    } else {
      comboMult = 1;
      comboTimer = 0;
      view.splashAt(boat.x, boat.y, boat.z, 50, 1.4);
      view.addShake(0.9);
      audio.wipeout();
      showToast('WIPEOUT');
    }
  } else if (events.wipedOut) {
    comboMult = 1;
    comboTimer = 0;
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
  hudCombo.textContent = `x${comboMult.toFixed(1)}`;
  hudCombo.classList.toggle('active', comboMult > 1.05);
  hudBoost.style.width = `${Math.max(0, Math.min(100, boat.boostMeter))}%`;
  const extreme = boat.surgeTimer > 0;
  const ready = !extreme && boat.surge >= 99.5;
  surgeBox.classList.toggle('active', extreme);
  surgeBox.classList.toggle('ready', ready);
  const surgePct = extreme ? (boat.surgeTimer / SURGE_DURATION) * 100 : boat.surge;
  hudSurge.style.width = `${Math.max(0, Math.min(100, surgePct))}%`;
  hudSurgeState.textContent = extreme
    ? 'ACTIVE'
    : ready
      ? 'READY — SPACE'
      : `${Math.floor(boat.surge)}%`;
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
    } else if (e.code === 'Space') {
      if (phase === 'racing') pendingExtreme = true;
      else startRace();
    } else if (e.code === 'Enter') {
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
      else if (act === 'gas') touch.gas = on;
    };
    btn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      if (act === 'extreme') {
        if (phase === 'racing') pendingExtreme = true;
        return;
      }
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
      const spd = Math.abs(boat.speed);
      const fxOpacity = boat.surgeTimer > 0
        ? 0.9
        : (boat.boosting ? 0.55 : 0) + Math.max(0, Math.min(0.45, (spd - 18) / 14));
      speedFx.style.opacity = fxOpacity.toFixed(2);
      droplets.style.opacity = storm > 0.35 ? Math.min(0.85, (storm - 0.35) * 1.1).toFixed(2) : '0';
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
    const rogueOn = rogueTimer > 0 ? 1 + 0.42 * Math.sin((Math.PI * (6 - rogueTimer)) / 6) : 1;
    view.update(
      dt,
      boat,
      ghostSample,
      viewTime,
      storm,
      (0.62 + 0.73 * storm) * rogueOn,
      flash,
      phase === 'racing' ? gateIndex : -1,
    );

    if (audio.ready) {
      audio.update(
        storm,
        phase === 'racing' ? boat.speed : 0,
        phase === 'racing' && boat.boosting,
        phase === 'racing' && boat.airborne,
        phase === 'racing' && boat.surgeTimer > 0,
        dt,
      );
    }

    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

void init();
