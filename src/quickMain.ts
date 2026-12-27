// Dev-only local PvP harness (served by Vite at /quick.html; not a production entry).
import { GameView } from './render/scene.ts';
import {
  PVP_AMP_SCALE,
  PVP_COUNTDOWN_TICKS,
  makePvp,
  stepPvp,
  type PvpEvent,
  type PvpFire,
  type PvpInput,
  type PvpSlot,
  type PvpState,
} from './sim/pvp.ts';
import {
  extraRenderZones,
  hudModel,
  resultCopy,
  toRenderDuel,
  type LocalSlot,
} from './render/perspective.ts';
import { makeDuelWaveSet, sampleWave } from './sim/waves.ts';

function byId<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`quick harness missing #${id}`);
  return node as T;
}

function parseSeed(raw: string | null): number {
  if (!raw) return 20261227;
  const n = Math.floor(Math.abs(Number(raw)));
  if (!Number.isFinite(n) || n <= 0) return 20261227;
  return n & 0x7fffffff || 1;
}

const params = new URLSearchParams(location.search);
const seed = parseSeed(params.get('seed'));
const debugMode = params.get('debug') === '1';
let demoOn = params.get('demo') === '1';
let localSlot: LocalSlot = 0;
let state: PvpState = makePvp(seed);
let outcomeT = 0;
let inputSeq = 0;
const fireEdges: [number, number] = [0, 0];
const waveSet = makeDuelWaveSet(seed);
const STEP_MS = 1000 / 60;
const DT = 1 / 60;

const canvas = byId<HTMLCanvasElement>('quickCanvas');
const seedLabel = byId<HTMLElement>('seedLabel');
const timerLabel = byId<HTMLElement>('timerLabel');
const centerTimer = byId<HTMLElement>('centerTimer');
const viewBtn = byId<HTMLButtonElement>('viewBtn');
const restartBtn = byId<HTMLButtonElement>('restartBtn');
const resultRestartBtn = byId<HTMLButtonElement>('resultRestartBtn');
const demoCheck = byId<HTMLInputElement>('demoCheck');
const resultCard = byId<HTMLElement>('resultCard');
const resultTitle = byId<HTMLElement>('resultTitle');
const resultDetail = byId<HTMLElement>('resultDetail');
const selfHullEl = byId<HTMLElement>('selfHull');
const selfReloadEl = byId<HTMLElement>('selfReload');
const selfSpeedEl = byId<HTMLElement>('selfSpeed');
const foeHullEl = byId<HTMLElement>('foeHull');
const foeReloadEl = byId<HTMLElement>('foeReload');
const foeSpeedEl = byId<HTMLElement>('foeSpeed');
const debugPanel = byId<HTMLElement>('debugPanel');
const bootError = byId<HTMLElement>('bootError');
const bootErrorText = byId<HTMLElement>('bootErrorText');
const touchButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('button[data-slot]'));

let bootErrorMsg = '';
let view: GameView | null = null;
try {
  view = new GameView(canvas, waveSet, seed);
  view.enableDuel({ low: false, postfx: view.supportsHighPostfx() });
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  view.setDuelComfort(reduced, 1);
  view.setDuelEnemyKind('duel');
} catch (err) {
  view = null;
  bootErrorMsg = err instanceof Error ? err.message : 'WebGL2 init failed';
  bootError.hidden = false;
  bootErrorText.textContent = `This local harness needs a WebGL2-capable browser (${bootErrorMsg}).`;
}

type Control = 'left' | 'right' | 'thr' | 'fire' | 'dbl';
const keys: [Set<string>, Set<string>] = [new Set(), new Set()];
const touchHeld = [
  { left: false, right: false, thr: false },
  { left: false, right: false, thr: false },
];
const pendingFire: [PvpFire, PvpFire] = [null, null];
const pointerButtons = new Map<number, { slot: PvpSlot; control: Control; button: HTMLButtonElement }>();

function setButtonPressed(button: HTMLButtonElement, pressed: boolean): void {
  if (pressed) button.setAttribute('aria-pressed', 'true');
  else button.removeAttribute('aria-pressed');
}

function clearInputs(): void {
  keys[0].clear();
  keys[1].clear();
  for (const slot of [0, 1] as const) {
    touchHeld[slot].left = false;
    touchHeld[slot].right = false;
    touchHeld[slot].thr = false;
    pendingFire[slot] = null;
  }
  pointerButtons.clear();
  for (const button of touchButtons) setButtonPressed(button, false);
}

function queueFire(slot: PvpSlot, kind: PvpFire): void {
  if (!kind) return;
  pendingFire[slot] = kind;
  fireEdges[slot]++;
}

const MOVE_KEYS: Record<string, { slot: PvpSlot; action: 'up' | 'down' | 'left' | 'right' }> = {
  KeyW: { slot: 0, action: 'up' },
  KeyS: { slot: 0, action: 'down' },
  KeyA: { slot: 0, action: 'left' },
  KeyD: { slot: 0, action: 'right' },
  ArrowUp: { slot: 1, action: 'up' },
  ArrowDown: { slot: 1, action: 'down' },
  ArrowLeft: { slot: 1, action: 'left' },
  ArrowRight: { slot: 1, action: 'right' },
};
const FIRE_KEYS: Record<string, PvpSlot> = { KeyF: 0, KeyG: 0, Enter: 1 };

window.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const move = MOVE_KEYS[e.code];
  const fireSlot = FIRE_KEYS[e.code];
  if (!move && fireSlot === undefined) return;
  e.preventDefault();
  if (e.repeat) return;
  if (fireSlot !== undefined) {
    const kind: PvpFire = e.code === 'KeyG' || (e.code === 'Enter' && e.shiftKey) ? 'double' : 'tap';
    queueFire(fireSlot, kind);
    return;
  }
  if (move) keys[move.slot].add(e.code);
});
window.addEventListener('keyup', (e) => {
  const move = MOVE_KEYS[e.code];
  if (move) {
    keys[move.slot].delete(e.code);
    if (e.code.startsWith('Arrow')) e.preventDefault();
  }
});
function releasePointer(pointerId: number): void {
  const entry = pointerButtons.get(pointerId);
  if (!entry) return;
  pointerButtons.delete(pointerId);
  setButtonPressed(entry.button, false);
  if (entry.control === 'left' || entry.control === 'right' || entry.control === 'thr') {
    touchHeld[entry.slot][entry.control] = false;
  }
}
for (const button of touchButtons) {
  const slot = (button.dataset.slot === '1' ? 1 : 0) as PvpSlot;
  const control = button.dataset.control as Control;
  button.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    if (pointerButtons.has(e.pointerId)) return;
    pointerButtons.set(e.pointerId, { slot, control, button });
    setButtonPressed(button, true);
    try {
      button.setPointerCapture(e.pointerId);
    } catch {
      // Pointer capture is best-effort; window/pointercancel still release state.
    }
    if (control === 'fire') queueFire(slot, 'tap');
    else if (control === 'dbl') queueFire(slot, 'double');
    else touchHeld[slot][control] = true;
  });
  const release = (e: PointerEvent): void => releasePointer(e.pointerId);
  button.addEventListener('pointerup', release);
  button.addEventListener('pointercancel', release);
  button.addEventListener('lostpointercapture', release);
  button.addEventListener('contextmenu', (e) => e.preventDefault());
}
window.addEventListener('pointerup', (e) => releasePointer(e.pointerId));
window.addEventListener('pointercancel', (e) => releasePointer(e.pointerId));
window.addEventListener('blur', clearInputs);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) clearInputs();
});

function wrapAngleLocal(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function demoInput(slot: PvpSlot): PvpInput {
  const ship = state.ships[slot];
  const foe = state.ships[1 - slot];
  const fx = Math.sin(ship.yaw);
  const fz = Math.cos(ship.yaw);
  const dx = foe.x - ship.x;
  const dz = foe.z - ship.z;
  const bearing = Math.atan2(fz * dx - fx * dz, fx * dx + fz * dz);
  const diff = wrapAngleLocal(bearing - Math.PI / 2);
  const rudder = Math.abs(diff) < 0.06 ? 0 : diff > 0 ? 1 : -1;
  const dist = Math.hypot(dx, dz);
  const throttle = dist < 32 ? 0.2 : dist > 95 ? 1 : 0.55;
  return { throttle, rudder, fire: 'tap' };
}

function readSlotInput(slot: PvpSlot): PvpInput {
  if (demoOn) {
    pendingFire[slot] = null;
    return demoInput(slot);
  }
  const touch = touchHeld[slot];
  const ks = keys[slot];
  const up = touch.thr || ks.has(slot === 0 ? 'KeyW' : 'ArrowUp');
  const down = ks.has(slot === 0 ? 'KeyS' : 'ArrowDown');
  const throttle = up && !down ? 1 : 0;
  let rudder = 0;
  if (touch.left || ks.has(slot === 0 ? 'KeyA' : 'ArrowLeft')) rudder += 1;
  if (touch.right || ks.has(slot === 0 ? 'KeyD' : 'ArrowRight')) rudder -= 1;
  const fire = pendingFire[slot];
  pendingFire[slot] = null;
  return { throttle, rudder: Math.max(-1, Math.min(1, rudder)), fire };
}

function applyFx(ev: PvpEvent[], rd: ReturnType<typeof toRenderDuel>): void {
  const v = view;
  if (!v) return;
  for (const e of ev) {
    switch (e.t) {
      case 'fired': {
        const ship = e.slot === localSlot ? rd.player : rd.enemy;
        v.broadsideFx(ship, e.side, e.double);
        v.addShake(e.slot === localSlot ? 0.18 : 0.1);
        break;
      }
      case 'hit': {
        const target = e.targetSlot === localSlot ? rd.player : rd.enemy;
        v.woodHitFx(target, e.x, e.y, e.z, e.rake);
        v.addShake(e.targetSlot === localSlot ? 0.3 : 0.16);
        break;
      }
      case 'splash':
        v.splashFx(e.x, e.y, e.z, e.near ? 1 : 0.8);
        break;
      case 'reef': {
        const ship = e.slot === localSlot ? rd.player : rd.enemy;
        v.reefShipFx(ship, e.x, e.y, e.z);
        v.addShake(e.slot === localSlot ? 0.35 : 0.18);
        break;
      }
      case 'reefShellHit':
        v.reefShellFx(e.x, e.y, e.z);
        break;
      case 'lightningStrike': {
        const time = state.tick / 60;
        for (const zone of e.zones) {
          const y = sampleWave(waveSet, zone.x, zone.z, time, PVP_AMP_SCALE).y;
          v.lightningStrikeFx(zone.x, y, zone.z, zone.radius);
        }
        v.addShake(e.hitSlots[localSlot] ? 0.7 : 0.35);
        break;
      }
      case 'lightningWarn':
        break;
    }
  }
}

function simulateTick(withFx: boolean): void {
  const inputs: [PvpInput, PvpInput] = [readSlotInput(0), readSlotInput(1)];
  inputSeq++;
  const ev = stepPvp(state, inputs, DT);
  if (withFx && ev.length > 0 && view) applyFx(ev, toRenderDuel(state, localSlot, outcomeT));
}

function simulateSettled(): boolean {
  if (state.outcome === null) return false;
  if (state.shells.length > 0) return false;
  for (const ship of state.ships) if (ship.dead && ship.sinkT < 1) return false;
  return true;
}

function renderNow(dtSeconds: number): void {
  const v = view;
  if (!v) return;
  const rd = toRenderDuel(state, localSlot, outcomeT);
  const extra = extraRenderZones(state, localSlot)[0] ?? null;
  v.updateDuel(dtSeconds, rd, state.tick / 60, 0.85, PVP_AMP_SCALE, 0, false, extra);
}

function setText(node: HTMLElement, text: string): void {
  if (node.textContent !== text) node.textContent = text;
}

function fmtReload(v: number): string {
  return v <= 0 ? 'READY' : `${v.toFixed(1)}s`;
}

function fmtSpeed(v: number): string {
  return v.toFixed(1);
}

function snapshot(): Record<string, unknown> {
  const hud = hudModel(state, localSlot);
  const rc = resultCopy(state.outcome, localSlot);
  const layout = view ? view.getLayoutInfo() : null;
  return {
    seed,
    tick: state.tick,
    localSlot,
    viewLabel: localSlot === 0 ? 'HOST' : 'GUEST',
    hulls: [state.ships[0].hull, state.ships[1].hull],
    outcome: state.outcome,
    timeLeftMs: state.timeLeftMs,
    shells: state.shells.length,
    zones: state.lightning.zones.length,
    inputSeq,
    fireEdges: [fireEdges[0], fireEdges[1]],
    demo: demoOn,
    result: rc,
    hud: {
      selfSlot: hud.self.slot,
      foeSlot: hud.foe.slot,
      selfHull: hud.self.hull,
      foeHull: hud.foe.hull,
      selfLowHull: hud.self.lowHull,
    },
    text: {
      seed: seedLabel.textContent,
      timer: timerLabel.textContent,
      selfHull: selfHullEl.textContent,
      selfReload: selfReloadEl.textContent,
      selfSpeed: selfSpeedEl.textContent,
      foeHull: foeHullEl.textContent,
      resultTitle: resultTitle.textContent,
      resultDetail: resultDetail.textContent,
      resultHidden: resultCard.hidden,
    },
    layout,
    viewport: {
      innerW: window.innerWidth,
      innerH: window.innerHeight,
      clientW: document.documentElement.clientWidth,
      scrollW: document.documentElement.scrollWidth,
      bodyScrollW: document.body.scrollWidth,
      canvasClientW: canvas.clientWidth,
      canvasClientH: canvas.clientHeight,
    },
    bootError: bootErrorMsg,
  };
}

function updateHud(): void {
  const hud = hudModel(state, localSlot);
  const rc = resultCopy(state.outcome, localSlot);
  seedLabel.textContent = `seed ${seed}`;
  viewBtn.textContent = localSlot === 0 ? 'VIEW: HOST' : 'VIEW: GUEST';
  const timer = state.outcome
    ? `FINAL @ ${state.outcome.tick}`
    : state.tick < PVP_COUNTDOWN_TICKS
      ? `COUNTDOWN ${Math.ceil((PVP_COUNTDOWN_TICKS - state.tick) / 60)}`
      : `${(state.timeLeftMs / 1000).toFixed(1)}s`;
  setText(timerLabel, timer);
  setText(centerTimer, timer);
  setText(selfHullEl, `HULL ${Math.max(0, Math.ceil(hud.self.hull))}${hud.self.dead ? ' · SUNK' : ''}`);
  setText(selfReloadEl, `PORT ${fmtReload(hud.self.reloadPort)} · STAR ${fmtReload(hud.self.reloadStar)}`);
  setText(selfSpeedEl, `SPD ${fmtSpeed(hud.self.speed)}`);
  setText(foeHullEl, `HULL ${Math.max(0, Math.ceil(hud.foe.hull))}${hud.foe.dead ? ' · SUNK' : ''}`);
  setText(foeReloadEl, `PORT ${fmtReload(hud.foe.reloadPort)} · STAR ${fmtReload(hud.foe.reloadStar)}`);
  setText(foeSpeedEl, `SPD ${fmtSpeed(hud.foe.speed)}`);
  if (rc.kind === 'running') {
    resultCard.hidden = true;
  } else {
    resultCard.hidden = false;
    setText(resultTitle, rc.title);
    setText(resultDetail, rc.detail);
  }
  debugPanel.hidden = !debugMode;
  if (debugMode) {
    const snap = snapshot();
    setText(
      debugPanel,
      `tick=${String(snap.tick)} seed=${seed} view=${String(snap.viewLabel)} hulls=${JSON.stringify(snap.hulls)} ` +
        `outcome=${JSON.stringify(state.outcome)} seq=${inputSeq} fireEdges=${fireEdges[0]}/${fireEdges[1]} ` +
        `shells=${state.shells.length} zones=${state.lightning.zones.length}`,
    );
  }
}

function setPerspective(slot: LocalSlot): void {
  localSlot = slot;
  if (view) view.resetCameraDuel(toRenderDuel(state, localSlot, outcomeT));
  updateHud();
  renderNow(0);
}

function restart(): void {
  state = makePvp(seed);
  outcomeT = 0;
  inputSeq = 0;
  fireEdges[0] = 0;
  fireEdges[1] = 0;
  clearInputs();
  if (view) {
    view.resetCameraDuel(toRenderDuel(state, localSlot, 0));
    view.setDuelEnemyKind('duel');
  }
  acc = 0;
  lastFrameMs = performance.now();
  updateHud();
  renderNow(0);
}

demoCheck.checked = demoOn;
demoCheck.addEventListener('change', () => {
  demoOn = demoCheck.checked;
  pendingFire[0] = null;
  pendingFire[1] = null;
});
viewBtn.addEventListener('click', () => setPerspective(localSlot === 0 ? 1 : 0));
restartBtn.addEventListener('click', restart);
resultRestartBtn.addEventListener('click', restart);

if (debugMode) {
  (window as unknown as { __quickDebug?: unknown }).__quickDebug = {
    snapshot,
    step: (ticks = 1): Record<string, unknown> => {
      const n = Number.isFinite(ticks) ? Math.max(0, Math.min(7000, Math.floor(ticks))) : 0;
      for (let i = 0; i < n; i++) {
        if (state.outcome !== null) break;
        simulateTick(false);
      }
      updateHud();
      renderNow(0);
      return snapshot();
    },
    setPerspective,
    restart,
    setDemo: (on: boolean): void => {
      demoOn = !!on;
      demoCheck.checked = demoOn;
    },
  };
}

let acc = 0;
let lastFrameMs = performance.now();
function frame(nowMs: number): void {
  requestAnimationFrame(frame);
  let delta = nowMs - lastFrameMs;
  lastFrameMs = nowMs;
  if (!Number.isFinite(delta) || delta < 0) delta = 0;
  if (delta > 250) {
    acc = 0;
    delta = 0;
  }
  acc += delta;
  let ticks = 0;
  while (acc >= STEP_MS && ticks < 4) {
    if (!simulateSettled()) simulateTick(true);
    acc -= STEP_MS;
    ticks++;
  }
  if (acc > 250) acc = 0;
  const renderDt = Math.min(0.05, delta / 1000);
  if (state.outcome !== null) outcomeT = Math.min(10, outcomeT + renderDt);
  renderNow(renderDt);
  updateHud();
}

restart();
requestAnimationFrame(frame);
