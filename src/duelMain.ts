import './styles.css';
import { GameView } from './render/scene.ts';
import { GameAudio } from './audio.ts';
import { makeDuelWaveSet } from './sim/waves.ts';
import {
  broadsideBears,
  bearingTo,
  DUEL_FIXED_DT,
  makeDuel,
  stepDuel,
  type BroadsideSide,
  type DuelEvents,
  type DuelState,
  type ShipState,
} from './sim/duel.ts';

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
} as const;
function el(id: keyof typeof ids): HTMLElement {
  const found = document.getElementById(ids[id]);
  if (!found) throw new Error(`missing #${ids[id]}`);
  return found;
}

const params = new URLSearchParams(location.search);
const seedParam = params.get('seed');
const seed = seedParam && /^\d{1,9}$/.test(seedParam) ? parseInt(seedParam, 10) : 20261215;

const waves = makeDuelWaveSet(seed);
const view = new GameView(el('canvas') as unknown as HTMLCanvasElement, waves);
view.enableDuel();
const audio = new GameAudio();

const STORM = 0.85;

let duel: DuelState = makeDuel(waves, seed);
let phase: 'countdown' | 'racing' | 'sinking' | 'over' = 'countdown';
let countdown = 1.5;
let paused = false;
let throttleTarget = 0.5;
let fireQueued = false;
let sinkTimer = 0;
let salvos = 0;
let hits = 0;
let flash = 0;
let lightningTimer = 4 + Math.random() * 3;
let toastTimer = 0;
const keys = new Set<string>();

function showToast(text: string, cls?: 'ahead' | 'behind' | 'perfect'): void {
  const t = el('toast');
  t.textContent = text;
  t.classList.remove('ahead', 'behind', 'perfect');
  if (cls) t.classList.add(cls);
  t.classList.add('show');
  toastTimer = 0.9;
}

function setPips(containerId: keyof typeof ids, ready: boolean): void {
  const pips = el(containerId).children;
  for (let i = 0; i < pips.length; i++) {
    pips[i].classList.toggle('ready', ready);
  }
}

function restart(initial = false): void {
  duel = makeDuel(waves, seed);
  phase = 'countdown';
  countdown = initial ? 1.5 : 0.8;
  paused = false;
  throttleTarget = 0.5;
  fireQueued = false;
  sinkTimer = 0;
  salvos = 0;
  hits = 0;
  flash = 0;
  lightningTimer = 4 + Math.random() * 3;
  toastTimer = 0;
  keys.clear();
  view.resetCameraDuel(duel);
  el('hud').hidden = false;
  el('result').hidden = true;
  el('pause').hidden = true;
  el('arrow').hidden = true;
  el('countdown').hidden = false;
  el('countdown').textContent = String(Math.max(1, Math.ceil(countdown)));
  el('toast').classList.remove('show', 'ahead', 'behind', 'perfect');
  updateHud();
}

function handleEvents(events: DuelEvents): void {
  for (const f of events.fired) {
    audio.cannon(f.owner === 'player' ? 1 : 0.75);
    view.addShake(f.owner === 'player' ? 0.25 : 0.14);
    view.splashAt(f.x, f.y, f.z, 6, 0.55);
    if (f.owner === 'player') salvos++;
  }
  for (const h of events.hits) {
    audio.hitWood();
    view.splashAt(h.x, h.y, h.z, 12, 0.7);
    view.addShake(0.35);
    if (h.target === 'enemy') {
      hits++;
      showToast('HIT', 'perfect');
    } else {
      showToast('HULL HIT', 'behind');
    }
  }
  for (const s of events.splashes) {
    audio.splash(3);
    view.splashAt(s.x, s.y, s.z, 10, 0.65);
  }
}

function showResult(): void {
  const win = duel.outcome === 'win';
  el('resultSub').textContent = win ? 'VICTORY' : 'DEFEATED';
  el('resultTitle').textContent = win ? 'ENEMY SHIP SUNK' : 'YOUR SHIP SANK';
  el('resTime').textContent = `${duel.t.toFixed(1)}s`;
  el('resHull').textContent = String(Math.max(0, Math.round(duel.player.hull)));
  el('resSalvos').textContent = String(salvos);
  el('resHits').textContent = String(hits);
  el('result').hidden = false;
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
  el(boxKey).classList.toggle('fire', loaded && bears);
  el(stateKey).textContent = loaded ? (bears ? 'FIRE' : 'READY') : `${reload.toFixed(1)}s`;
}

function updateHud(): void {
  const p = duel.player;
  const e = duel.enemy;
  const pHull = el('hullPlayer');
  const eHull = el('hullEnemy');
  pHull.style.width = `${Math.max(0, p.hull)}%`;
  eHull.style.width = `${Math.max(0, e.hull)}%`;
  pHull.classList.toggle('low', p.hull <= 30);
  eHull.classList.toggle('low', e.hull <= 30);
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

  // Enemy edge arrow when off-screen.
  const arrow = el('arrow');
  if (e.dead || phase === 'over') {
    arrow.hidden = true;
  } else {
    const proj = view.projectPoint(e.x, e.y + 8, e.z);
    if (proj.visible) {
      arrow.hidden = true;
    } else {
      arrow.hidden = false;
      const w = window.innerWidth;
      const h = window.innerHeight;
      let ax: number;
      let ay: number;
      if (!proj.infront) {
        const rel = bearingTo(p, e.x, e.z);
        ax = rel >= 0 ? 40 : w - 40;
        ay = h * 0.55;
      } else {
        ax = Math.max(40, Math.min(w - 40, proj.x));
        ay = Math.max(40, Math.min(h - 40, proj.y));
      }
      arrow.style.left = `${ax}px`;
      arrow.style.top = `${ay}px`;
      const dx = ax - w / 2;
      const dy = ay - h / 2;
      const deg = (Math.atan2(dx, -dy) * 180) / Math.PI;
      arrow.style.transform = `translate(-50%, -50%) rotate(${deg.toFixed(1)}deg)`;
    }
  }
}

function togglePause(): void {
  if (phase !== 'racing' && phase !== 'countdown' && phase !== 'sinking') return;
  paused = !paused;
  el('pause').hidden = !paused;
  if (paused) keys.clear();
}

function bindInput(): void {
  const isControl = (code: string) =>
    ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Space'].includes(code);
  window.addEventListener('keydown', (e) => {
    if (isControl(e.code)) e.preventDefault();
    audio.start();
    keys.add(e.code);
    if (e.repeat) return;
    if (e.code === 'KeyR') {
      restart();
    } else if (e.code === 'Escape') {
      togglePause();
    } else if (e.code === 'Space') {
      if (phase === 'racing' && !paused) fireQueued = true;
    } else if (e.code === 'Enter') {
      if (phase === 'over') restart();
    }
  });
  window.addEventListener('keyup', (e) => keys.delete(e.code));
  window.addEventListener('blur', () => keys.clear());

  window.addEventListener('pointerdown', (e) => {
    audio.start();
    if (phase !== 'racing' || paused) return;
    const target = e.target as HTMLElement | null;
    if (target && target.closest('button, a, .overlay')) return;
    fireQueued = true;
    e.preventDefault();
  });

  document.getElementById('duel-again')!.addEventListener('click', () => {
    audio.start();
    restart();
  });
  document.getElementById('resume-btn')!.addEventListener('click', () => {
    audio.start();
    togglePause();
  });
}

function init(): void {
  bindInput();
  restart(true);

  let last = performance.now();
  let acc = 0;
  const frame = (now: number): void => {
    const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
    last = now;

    if (!paused) {
      if (phase === 'countdown') {
        countdown -= dt;
        if (countdown <= 0) {
          phase = 'racing';
          acc = 0;
          el('countdown').hidden = true;
          showToast('SAIL!', 'perfect');
        } else {
          el('countdown').textContent = String(Math.max(1, Math.ceil(countdown)));
        }
      }

      const stepping = phase === 'countdown' || phase === 'racing' || phase === 'sinking';
      if (stepping) {
        acc += dt;
        let steps = 0;
        while (acc >= DUEL_FIXED_DT && steps < 5) {
          if (phase === 'countdown') {
            handleEvents(stepDuel(duel, { throttle: 0, rudder: 0, fire: false }, DUEL_FIXED_DT));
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
            fireQueued = false;
            handleEvents(stepDuel(duel, { throttle: throttleTarget, rudder, fire }, DUEL_FIXED_DT));
            if (duel.outcome) {
              phase = 'sinking';
              sinkTimer = 2.2;
              acc = 0;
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
        }
        if (steps >= 5) acc = 0;
      }

      // Lightning.
      flash = Math.max(0, flash - dt * 2.8);
      if (phase !== 'over') {
        lightningTimer -= dt;
        if (lightningTimer <= 0) {
          flash = 1;
          lightningTimer = 3.4 + Math.random() * 4.5;
          audio.thunder(0.25 + Math.random() * 0.25);
        }
      }
    }

    if (toastTimer > 0) {
      toastTimer -= dt;
      if (toastTimer <= 0) el('toast').classList.remove('show');
    }

    view.updateDuel(paused ? 0 : dt, duel, duel.t, STORM, duel.ampScale, flash);
    updateHud();

    if (audio.ready) {
      audio.update(STORM, 0, false, false, false, paused ? 0 : dt, false);
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

init();
