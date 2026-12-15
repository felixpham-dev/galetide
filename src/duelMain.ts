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
  wrapAngle,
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
} as const;
function el(id: keyof typeof ids): HTMLElement {
  const found = document.getElementById(ids[id]);
  if (!found) throw new Error(`missing #${ids[id]}`);
  return found;
}

const params = new URLSearchParams(location.search);
const seedParam = params.get('seed');
const seed = seedParam && /^\d{1,9}$/.test(seedParam) ? parseInt(seedParam, 10) : 20261215;
const lowQuality =
  params.get('low') === '1' ||
  window.matchMedia('(pointer: coarse)').matches ||
  ((navigator as Navigator & { hardwareConcurrency?: number }).hardwareConcurrency ?? 8) <= 4;

const waves = makeDuelWaveSet(seed);
const view = new GameView(el('canvas') as unknown as HTMLCanvasElement, waves);
view.enableDuel({ low: lowQuality, postfx: !lowQuality });
const audio = new GameAudio();

const STORM = 0.85;

let duel: DuelState = makeDuel(waves, seed);
let phase: 'countdown' | 'racing' | 'sinking' | 'over' = 'countdown';
let countdown = 1.5;
let countdownTotal = 1.5;
let paused = false;
let throttleTarget = 0.5;
let fireQueued = false;
let sinkTimer = 0;
let salvos = 0;
let hits = 0;
let flash = 0;
let lightningTimer = 4 + Math.random() * 3;
let toastTimer = 0;
let stormCur = 0.15;
const keys = new Set<string>();

function showToast(text: string, cls?: 'ahead' | 'behind' | 'perfect' | 'miss'): void {
  const t = el('toast');
  t.textContent = text;
  t.classList.remove('ahead', 'behind', 'perfect', 'miss');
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

function restart(initial = false): void {
  duel = makeDuel(waves, seed);
  phase = 'countdown';
  countdown = initial ? 1.5 : 0.8;
  countdownTotal = countdown;
  paused = false;
  throttleTarget = 0.5;
  fireQueued = false;
  sinkTimer = 0;
  salvos = 0;
  hits = 0;
  flash = 0;
  stormCur = 0.15;
  lightningTimer = 4 + Math.random() * 3;
  toastTimer = 0;
  keys.clear();
  view.resetCameraDuel(duel);
  el('hud').hidden = false;
  el('result').hidden = true;
  el('result').dataset.outcome = '';
  el('pause').hidden = true;
  el('arrow').hidden = true;
  el('marker').hidden = true;
  el('countdown').hidden = false;
  el('countdown').textContent = 'READY';
  el('toast').classList.remove('show', 'ahead', 'behind', 'perfect', 'miss');
  document.body.classList.remove('low-hull');
  updateHud();
}

function handleEvents(events: DuelEvents): void {
  let enemyHitCount = 0;
  let enemyHitDmg = 0;
  let playerHitCount = 0;
  let playerHitDmg = 0;
  let playerMisses = 0;
  let playerNearMiss = false;

  for (const f of events.fired) {
    const ship = f.owner === 'player' ? duel.player : duel.enemy;
    view.broadsideFx(ship, f.side);
    audio.cannon(f.owner === 'player' ? 1 : 0.72, f.owner === 'player' ? 0 : 16);
    view.addShake(f.owner === 'player' ? 0.18 : 0.1);
    if (f.owner === 'player') salvos++;
  }
  for (const h of events.hits) {
    const ship = h.target === 'player' ? duel.player : duel.enemy;
    const attacker = h.target === 'player' ? duel.enemy : duel.player;
    const dist = Math.hypot(h.x - attacker.x, h.z - attacker.z);
    view.woodHitFx(ship, h.x, h.y, h.z);
    audio.hitWood(1, h.target === 'player' ? 0.1 : dist * 0.015);
    view.addShake(h.target === 'player' ? 0.3 : 0.16);
    if (h.target === 'enemy') {
      hits++;
      enemyHitCount++;
      enemyHitDmg += h.damage;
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
    if (s.owner === 'player') {
      playerMisses++;
      if (s.near) playerNearMiss = true;
    }
  }
  if (enemyHitCount > 0) {
    showToast(enemyHitCount > 1 ? `HIT x${enemyHitCount}  -${enemyHitDmg}` : `HIT  -${enemyHitDmg}`, 'perfect');
    el('hullEnemy').animate([{ filter: 'brightness(2.2)' }, { filter: 'brightness(1)' }], { duration: 260 });
  } else if (playerMisses > 0) {
    showToast(playerNearMiss ? 'MISS — WIDE' : 'MISS — SHORT', 'miss');
  }
  if (playerHitCount > 0) {
    showToast(playerHitCount > 1 ? `HULL HIT x${playerHitCount}  -${playerHitDmg}` : `HULL HIT  -${playerHitDmg}`, 'behind');
    el('hullPlayer').animate([{ filter: 'brightness(2.2)' }, { filter: 'brightness(1)' }], { duration: 260 });
  }
}

function showResult(): void {
  const win = duel.outcome === 'win';
  el('resultSub').textContent = win ? 'VICTORY' : 'DEFEATED';
  el('resultTitle').textContent = win ? 'ENEMY SHIP SUNK' : 'YOUR SHIP SANK';
  el('result').dataset.outcome = win ? 'win' : 'loss';
  el('resTime').textContent = `${duel.t.toFixed(1)}s`;
  el('resHull').textContent = String(Math.max(0, Math.round(duel.player.hull)));
  el('resSalvos').textContent = String(salvos);
  el('resHits').textContent = String(hits);
  el('result').hidden = false;
  audio.stinger(win);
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

  const dist = Math.hypot(e.x - p.x, e.z - p.z);
  const portBears = broadsideBears(p, e.x, e.z, 1);
  const starBears = broadsideBears(p, e.x, e.z, -1);
  const inArc = portBears || starBears;
  const inRange = dist >= 25 && dist <= 150;
  const ready =
    (portBears && p.reloadPort <= 0) || (starBears && p.reloadStar <= 0);

  document.body.classList.toggle('low-hull', p.hull <= 30 && !p.dead && phase !== 'over');

  // Enemy marker above the ship when on-screen.
  const marker = el('marker');
  if (e.dead || phase === 'over' || phase === 'sinking') {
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
  if (e.dead || phase === 'over') {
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

  if (params.get('debug') === '1') {
    (window as unknown as { __galetideDebug?: unknown }).__galetideDebug = {
      snapshot: () => ({
        phase,
        paused,
        countdown,
        t: duel.t,
        outcome: duel.outcome,
        player: { ...duel.player },
        enemy: { ...duel.enemy },
        salvos,
        hits,
        shells: duel.shells.length,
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
              audio.sinking(2.2);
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
      flash = Math.max(0, flash - dt * 3.0);
      if (phase !== 'over') {
        lightningTimer -= dt;
        if (lightningTimer <= 0) {
          flash = 1;
          view.triggerLightning();
          lightningTimer = 3.4 + Math.random() * 4.5;
          audio.thunder(0.25 + Math.random() * 0.25);
        }
      }
    }

    // Storm mood ramps with the countdown, then holds at full storm.
    const stormTarget =
      phase === 'countdown'
        ? 0.2 + 0.65 * (1 - Math.max(0, countdown) / Math.max(0.1, countdownTotal))
        : phase === 'over'
          ? 0.68
          : STORM;
    stormCur += (stormTarget - stormCur) * Math.min(1, 1.6 * dt);

    if (toastTimer > 0) {
      toastTimer -= dt;
      if (toastTimer <= 0) el('toast').classList.remove('show');
    }

    view.updateDuel(paused ? 0 : dt, duel, duel.t, stormCur, duel.ampScale, flash);
    updateHud();

    if (audio.ready) {
      const adt = paused ? 0 : dt;
      audio.update(stormCur, duel.player.speed, false, false, false, adt, false);
      if (phase === 'racing' || phase === 'sinking') audio.hullStress(duel.player.hull, adt);
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

init();
