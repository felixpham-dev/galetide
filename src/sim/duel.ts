// Greybox broadside duel sim: two tall ships, kinematic arcade sailing, auto-lead broadsides.
// Pure fixed-step logic (no DOM) so selfcheck can drive it headlessly.
import { G, sampleWave, type WaveSet } from './waves.ts';
import { mulberry32 } from './rng.ts';

export const DUEL_FIXED_DT = 1 / 60;
export const ARENA_RADIUS = 320;
export const SHIP_SPEED_MAX = 11;
export const SHIP_ACCEL = 1.8;
export const SHIP_DECEL = 2.6;
export const SHIP_TURN_RATE = (14 * Math.PI) / 180;
export const HULL_MAX = 100;
export const GUNS_PER_SIDE = 4;
export const BALL_DAMAGE = 6;
export const BROADSIDE_RELOAD = 5.0;
export const BROADSIDE_MIN_RANGE = 25;
export const BROADSIDE_MAX_RANGE = 150;
export const BROADSIDE_MIN_ANGLE = (60 * Math.PI) / 180;
export const BROADSIDE_MAX_ANGLE = (120 * Math.PI) / 180;
export const SHELL_SPEED = 80;
export const SHELL_SPREAD = (3.5 * Math.PI) / 180;
export const SINK_TIME = 2.2;
export const AI_TICK = 0.2;
export const AI_REACTION = 0.9;
export const START_DISTANCE = 110;
export const SHIP_COLLISION_DIST = 24;
export const SHIP_HIT_RADIUS = 4;
export const SHIP_HIT_OFFSETS = [-10, 0, 10] as const;
const HULL_HALF_LENGTH = 14;
const HULL_HALF_BEAM = 4;
const MUZZLE_HEIGHT = 1.5;
const GUN_OFFSETS = [-5.25, -1.75, 1.75, 5.25] as const;

export type ShipSide = 'player' | 'enemy';
/** Port = +1 (left of the ship, world +x at yaw 0), starboard = -1. */
export type BroadsideSide = 1 | -1;

export interface ShipState {
  side: ShipSide;
  x: number;
  y: number;
  z: number;
  yaw: number;
  speed: number;
  throttle: number;
  rudder: number;
  hull: number;
  reloadPort: number;
  reloadStar: number;
  pitch: number;
  roll: number;
  dead: boolean;
  sinkT: number;
}

export interface ShellState {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  owner: ShipSide;
  age: number;
}

export type AiState = 'approach' | 'broadside' | 'cross';

export interface DuelAi {
  state: AiState;
  tick: number;
  react: number;
}

export interface DuelState {
  t: number;
  waves: WaveSet;
  ampScale: number;
  rnd: () => number;
  player: ShipState;
  enemy: ShipState;
  shells: ShellState[];
  outcome: 'win' | 'lose' | null;
  outcomeT: number;
  ai: DuelAi;
}

export interface DuelInput {
  throttle: number;
  rudder: number;
  fire: boolean;
}

export interface DuelEvents {
  fired: { owner: ShipSide; side: BroadsideSide; x: number; y: number; z: number }[];
  hits: { x: number; y: number; z: number; target: ShipSide; damage: number }[];
  splashes: { x: number; y: number; z: number; owner: ShipSide; near: boolean }[];
}

export interface BallisticSolution {
  vx: number;
  vy: number;
  vz: number;
  time: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function wrapAngle(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

/** Signed angle from ship bow to target, positive = port (left), negative = starboard. */
export function bearingTo(ship: ShipState, x: number, z: number): number {
  const fx = Math.sin(ship.yaw);
  const fz = Math.cos(ship.yaw);
  const dx = x - ship.x;
  const dz = z - ship.z;
  return Math.atan2(fz * dx - fx * dz, fx * dx + fz * dz);
}

export function distanceBetween(a: ShipState, b: ShipState): number {
  return Math.hypot(b.x - a.x, b.z - a.z);
}

export function broadsideBears(ship: ShipState, tx: number, tz: number, side: BroadsideSide): boolean {
  const dist = Math.hypot(tx - ship.x, tz - ship.z);
  if (dist < BROADSIDE_MIN_RANGE || dist > BROADSIDE_MAX_RANGE) return false;
  const ang = bearingTo(ship, tx, tz);
  const mag = Math.abs(ang);
  if (mag < BROADSIDE_MIN_ANGLE || mag > BROADSIDE_MAX_ANGLE) return false;
  return side === 1 ? ang > 0 : ang < 0;
}

/** Best loaded side that currently bears on target; 0 if none. */
export function pickFireSide(ship: ShipState, tx: number, tz: number): BroadsideSide | 0 {
  if (ship.reloadPort <= 0 && broadsideBears(ship, tx, tz, 1)) return 1;
  if (ship.reloadStar <= 0 && broadsideBears(ship, tx, tz, -1)) return -1;
  return 0;
}

function makeShip(side: ShipSide, x: number, z: number, yaw: number, waves: WaveSet, ampScale: number): ShipState {
  const ship: ShipState = {
    side,
    x,
    y: sampleWave(waves, x, z, 0, ampScale).y,
    z,
    yaw,
    speed: 0,
    throttle: 0,
    rudder: 0,
    hull: HULL_MAX,
    reloadPort: 0,
    reloadStar: 0,
    pitch: 0,
    roll: 0,
    dead: false,
    sinkT: 0,
  };
  fitBuoyancy(ship, waves, 0, ampScale, 1);
  return ship;
}

export function makeDuel(waves: WaveSet, seed: number): DuelState {
  const half = START_DISTANCE / 2;
  const ampScale = 0.9;
  const player = makeShip('player', 0, -half, 0, waves, ampScale);
  const enemy = makeShip('enemy', 0, half, Math.PI, waves, ampScale);
  player.throttle = 0.5;
  return {
    t: 0,
    waves,
    ampScale,
    rnd: mulberry32(seed ^ 0x2f6e2b1),
    player,
    enemy,
    shells: [],
    outcome: null,
    outcomeT: 0,
    ai: { state: 'approach', tick: 0, react: 0 },
  };
}

export function emptyEvents(): DuelEvents {
  return { fired: [], hits: [], splashes: [] };
}

function fitBuoyancy(ship: ShipState, waves: WaveSet, t: number, ampScale: number, blend: number): void {
  const fx = Math.sin(ship.yaw);
  const fz = Math.cos(ship.yaw);
  // Lateral +1 is port (+x at yaw 0).
  const lx = Math.cos(ship.yaw);
  const lz = -Math.sin(ship.yaw);
  const cy = sampleWave(waves, ship.x, ship.z, t, ampScale).y;
  const bowY = sampleWave(waves, ship.x + fx * HULL_HALF_LENGTH, ship.z + fz * HULL_HALF_LENGTH, t, ampScale).y;
  const sternY = sampleWave(waves, ship.x - fx * HULL_HALF_LENGTH, ship.z - fz * HULL_HALF_LENGTH, t, ampScale).y;
  const portY = sampleWave(waves, ship.x + lx * HULL_HALF_BEAM, ship.z + lz * HULL_HALF_BEAM, t, ampScale).y;
  const starY = sampleWave(waves, ship.x - lx * HULL_HALF_BEAM, ship.z - lz * HULL_HALF_BEAM, t, ampScale).y;
  const targetPitch = clamp(Math.atan2(bowY - sternY, HULL_HALF_LENGTH * 2), (-10 * Math.PI) / 180, (10 * Math.PI) / 180);
  const targetRoll = clamp(Math.atan2(portY - starY, HULL_HALF_BEAM * 2), (-8 * Math.PI) / 180, (8 * Math.PI) / 180);
  const k = Math.min(1, blend);
  ship.pitch = clamp(ship.pitch + (targetPitch - ship.pitch) * k, (-10 * Math.PI) / 180, (10 * Math.PI) / 180);
  ship.roll = clamp(ship.roll + (targetRoll - ship.roll) * k, (-8 * Math.PI) / 180, (8 * Math.PI) / 180);
  ship.y = cy;
}

function advanceShip(ship: ShipState, dt: number, waves: WaveSet, t: number, ampScale: number): void {
  const target = clamp(ship.throttle, 0, 1) * SHIP_SPEED_MAX;
  if (ship.speed < target) ship.speed = Math.min(target, ship.speed + SHIP_ACCEL * dt);
  else ship.speed = Math.max(target, ship.speed - SHIP_DECEL * dt);
  // Rudder authority fades at very low speed so a stopped ship still turns, slowly.
  const authority = clamp(ship.speed / 4, 0.25, 1);
  ship.yaw = wrapAngle(ship.yaw + clamp(ship.rudder, -1, 1) * SHIP_TURN_RATE * authority * dt);
  const fx = Math.sin(ship.yaw);
  const fz = Math.cos(ship.yaw);
  ship.x += fx * ship.speed * dt;
  ship.z += fz * ship.speed * dt;
  fitBuoyancy(ship, waves, t, ampScale, 4 * dt);
}

function clampToArena(ship: ShipState): void {
  const r = Math.hypot(ship.x, ship.z);
  if (r > ARENA_RADIUS) {
    const s = ARENA_RADIUS / r;
    ship.x *= s;
    ship.z *= s;
  }
}

// Low-arc ballistic launch: returns initial velocity so a shell of `speed` passes through aim.
export function solveBallistic(
  mx: number,
  my: number,
  mz: number,
  ax: number,
  ay: number,
  az: number,
  speed: number,
  gravity = G,
): BallisticSolution | null {
  const dx = ax - mx;
  const dz = az - mz;
  const dy = ay - my;
  const h = Math.hypot(dx, dz);
  if (h < 0.5) return null;
  const v2 = speed * speed;
  const disc = v2 * v2 - gravity * (gravity * h * h + 2 * dy * v2);
  let vh: number;
  let vy: number;
  if (disc >= 0) {
    const tan = (v2 - Math.sqrt(disc)) / (gravity * h);
    const ang = Math.atan(tan);
    vh = speed * Math.cos(ang);
    vy = speed * Math.sin(ang);
  } else {
    // Target out of ballistic range: fire flat-ish, it will fall short for a water splash.
    vh = speed * 0.98;
    const t = h / vh;
    vy = (dy + 0.5 * gravity * t * t) / t;
  }
  return { vx: (dx / h) * vh, vy, vz: (dz / h) * vh, time: h / vh };
}

function fireBroadside(duel: DuelState, ship: ShipState, side: BroadsideSide, events: DuelEvents): void {
  if (side === 1) ship.reloadPort = BROADSIDE_RELOAD;
  else ship.reloadStar = BROADSIDE_RELOAD;

  const target = ship.side === 'player' ? duel.enemy : duel.player;
  const fx = Math.sin(ship.yaw);
  const fz = Math.cos(ship.yaw);
  const lx = Math.cos(ship.yaw) * side;
  const lz = -Math.sin(ship.yaw) * side;
  const tvx = Math.sin(target.yaw) * target.speed;
  const tvz = Math.cos(target.yaw) * target.speed;

  let mx = 0;
  let my = 0;
  let mz = 0;
  for (let g = 0; g < GUNS_PER_SIDE; g++) {
    const off = GUN_OFFSETS[g];
    mx = ship.x + lx * (HULL_HALF_BEAM + 0.4) + fx * off;
    my = ship.y + MUZZLE_HEIGHT;
    mz = ship.z + lz * (HULL_HALF_BEAM + 0.4) + fz * off;
    // Lead the target with its current velocity; shells are fast so one iteration is enough.
    const dist = Math.hypot(target.x - mx, target.z - mz);
    const tFlight = dist / SHELL_SPEED;
    const ax = target.x + tvx * tFlight;
    const ay = target.y + MUZZLE_HEIGHT;
    const az = target.z + tvz * tFlight;
    const sol = solveBallistic(mx, my, mz, ax, ay, az, SHELL_SPEED);
    if (!sol) continue;
    // Deterministic spread around the ballistic solution.
    const yawSpread = (duel.rnd() * 2 - 1) * SHELL_SPREAD;
    const pitchSpread = (duel.rnd() * 2 - 1) * SHELL_SPREAD;
    const cs = Math.cos(yawSpread);
    const sn = Math.sin(yawSpread);
    const vx = sol.vx * cs - sol.vz * sn;
    const vz = sol.vx * sn + sol.vz * cs;
    const vh = Math.hypot(vx, vz);
    const vy = sol.vy + vh * Math.tan(pitchSpread);
    duel.shells.push({ x: mx, y: my, z: mz, vx, vy, vz, owner: ship.side, age: 0 });
    if (g === 0) events.fired.push({ owner: ship.side, side, x: mx, y: my, z: mz });
  }
}

/** Segment vs sphere. Returns true when the segment touches the sphere. */
function segmentHitsSphere(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cy: number,
  cz: number,
  r: number,
): boolean {
  const dx = bx - ax;
  const dy = by - ay;
  const dz = bz - az;
  const fx = ax - cx;
  const fy = ay - cy;
  const fz = az - cz;
  const A = dx * dx + dy * dy + dz * dz;
  const C = fx * fx + fy * fy + fz * fz - r * r;
  if (C <= 0) return true;
  if (A < 1e-9) return false;
  const B = 2 * (fx * dx + fy * dy + fz * dz);
  const disc = B * B - 4 * A * C;
  if (disc < 0) return false;
  const t = (-B - Math.sqrt(disc)) / (2 * A);
  return t >= 0 && t <= 1;
}

function shellHitsShip(shell: ShellState, ox: number, oy: number, oz: number, ship: ShipState): boolean {
  const fx = Math.sin(ship.yaw);
  const fz = Math.cos(ship.yaw);
  const cy = ship.y + MUZZLE_HEIGHT;
  for (const off of SHIP_HIT_OFFSETS) {
    if (segmentHitsSphere(ox, oy, oz, shell.x, shell.y, shell.z, ship.x + fx * off, cy, ship.z + fz * off, SHIP_HIT_RADIUS)) {
      return true;
    }
  }
  return false;
}

function updateShells(duel: DuelState, dt: number, events: DuelEvents): void {
  const targetable = duel.outcome === null;
  for (let i = duel.shells.length - 1; i >= 0; i--) {
    const sh = duel.shells[i];
    const ox = sh.x;
    const oy = sh.y;
    const oz = sh.z;
    sh.vy -= G * dt;
    sh.x += sh.vx * dt;
    sh.y += sh.vy * dt;
    sh.z += sh.vz * dt;
    sh.age += dt;

    let consumed = false;
    if (targetable) {
      const target = sh.owner === 'player' ? duel.enemy : duel.player;
      if (!target.dead && shellHitsShip(sh, ox, oy, oz, target)) {
        target.hull = Math.max(0, target.hull - BALL_DAMAGE);
        events.hits.push({ x: sh.x, y: sh.y, z: sh.z, target: target.side, damage: BALL_DAMAGE });
        if (target.hull <= 0) {
          target.dead = true;
          target.sinkT = 0;
        }
        consumed = true;
      }
    }
    if (!consumed) {
      const waveY = sampleWave(duel.waves, sh.x, sh.z, duel.t, duel.ampScale).y;
      if (sh.y <= waveY + 0.2) {
        const target = sh.owner === 'player' ? duel.enemy : duel.player;
        const near = Math.hypot(sh.x - target.x, sh.z - target.z) < 18;
        events.splashes.push({ x: sh.x, y: waveY, z: sh.z, owner: sh.owner, near });
        consumed = true;
      }
    }
    if (consumed || sh.age > 8 || Math.hypot(sh.x, sh.z) > ARENA_RADIUS + 500) {
      duel.shells.splice(i, 1);
    }
  }
}

function steerTo(ship: ShipState, desiredYaw: number): void {
  const diff = wrapAngle(desiredYaw - ship.yaw);
  ship.rudder = clamp(diff * 3, -1, 1);
}

function updateAi(duel: DuelState, dt: number): void {
  const enemy = duel.enemy;
  const player = duel.player;
  duel.ai.tick -= dt;
  if (duel.ai.tick > 0) return;
  duel.ai.tick += AI_TICK;

  const dx = player.x - enemy.x;
  const dz = player.z - enemy.z;
  const dist = Math.hypot(dx, dz);
  const toTarget = Math.atan2(dx, dz);

  // Arena boundary override: head back toward the center at full sail.
  if (Math.hypot(enemy.x, enemy.z) > ARENA_RADIUS - 30) {
    steerTo(enemy, Math.atan2(-enemy.x, -enemy.z));
    enemy.throttle = 1;
    return;
  }

  // Prefer the side the target is already on (no needless 180s); only swap to the other
  // loaded battery when the preferred one is still reloading.
  const ang = bearingTo(enemy, player.x, player.z);
  const preferSide: BroadsideSide = ang >= 0 ? 1 : -1;
  const preferReload = preferSide === 1 ? enemy.reloadPort : enemy.reloadStar;
  const otherReload = preferSide === 1 ? enemy.reloadStar : enemy.reloadPort;
  const side: BroadsideSide =
    preferReload > otherReload + 0.05 && otherReload <= 0 ? ((-preferSide) as BroadsideSide) : preferSide;
  const anyLoaded = enemy.reloadPort <= 0 || enemy.reloadStar <= 0;

  if (duel.ai.state === 'approach') {
    steerTo(enemy, toTarget);
    enemy.throttle = 1;
    if (dist <= 100) duel.ai.state = 'broadside';
  } else if (duel.ai.state === 'broadside') {
    if (dist > 160) {
      duel.ai.state = 'approach';
      steerTo(enemy, toTarget);
      enemy.throttle = 1;
      return;
    }
    if (!anyLoaded) {
      duel.ai.state = 'cross';
      steerTo(enemy, toTarget);
      enemy.throttle = 0.75;
      return;
    }
    // Present the loaded side: target sits 90 deg off the beam.
    steerTo(enemy, toTarget - side * (Math.PI / 2));
    enemy.throttle = dist > 110 ? 0.85 : dist < 70 ? 0.35 : 0.55;
  } else {
    // Both batteries reloading: show bow-on while closing the reload window.
    steerTo(enemy, toTarget);
    enemy.throttle = 0.75;
    if (anyLoaded) duel.ai.state = 'broadside';
  }
}

export function stepDuel(duel: DuelState, input: DuelInput, dt: number): DuelEvents {
  const events = emptyEvents();
  const { waves, ampScale, player, enemy } = duel;

  if (duel.outcome !== null) {
    duel.outcomeT += dt;
    for (const s of [player, enemy]) {
      if (s.dead) s.sinkT = Math.min(1, s.sinkT + dt / SINK_TIME);
    }
    updateShells(duel, dt, events);
    return events;
  }

  duel.t += dt;

  player.throttle = clamp(input.throttle, 0, 1);
  player.rudder = clamp(input.rudder, -1, 1);
  advanceShip(player, dt, waves, duel.t, ampScale);
  updateAi(duel, dt);
  advanceShip(enemy, dt, waves, duel.t, ampScale);

  // Hulls push apart (no ramming damage in the greybox).
  const cdx = player.x - enemy.x;
  const cdz = player.z - enemy.z;
  const cdist = Math.hypot(cdx, cdz);
  if (cdist > 1e-4 && cdist < SHIP_COLLISION_DIST) {
    const push = (SHIP_COLLISION_DIST - cdist) / 2;
    const nx = cdx / cdist;
    const nz = cdz / cdist;
    player.x += nx * push;
    player.z += nz * push;
    enemy.x -= nx * push;
    enemy.z -= nz * push;
  }
  clampToArena(player);
  clampToArena(enemy);

  player.reloadPort = Math.max(0, player.reloadPort - dt);
  player.reloadStar = Math.max(0, player.reloadStar - dt);
  enemy.reloadPort = Math.max(0, enemy.reloadPort - dt);
  enemy.reloadStar = Math.max(0, enemy.reloadStar - dt);

  if (input.fire) {
    const side = pickFireSide(player, enemy.x, enemy.z);
    if (side !== 0) fireBroadside(duel, player, side, events);
  }

  // AI fires after a short reaction delay once a loaded side bears.
  const aiSide = pickFireSide(enemy, player.x, player.z);
  if (aiSide !== 0) {
    duel.ai.react += dt;
    if (duel.ai.react >= AI_REACTION) {
      fireBroadside(duel, enemy, aiSide, events);
      duel.ai.react = 0;
    }
  } else {
    duel.ai.react = 0;
  }

  updateShells(duel, dt, events);

  if (enemy.dead) {
    duel.outcome = 'win';
    duel.outcomeT = 0;
  } else if (player.dead) {
    duel.outcome = 'lose';
    duel.outcomeT = 0;
  }

  return events;
}
