// Stateless duel mechanics shared by solo duel.ts and pvp.ts. Keep this module pure:
// no DOM, no timers, no module-global mutable state, no net imports.
import { G, sampleWave, type WaveSample, type WaveSet } from './waves.ts';
import type { Reef } from './hazards.ts';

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

export interface PlayerHandling {
  accel: number;
  decel: number;
  turnRate: number;
  authorityMin: number;
  authoritySpeed: number;
  minAngle: number;
  maxAngle: number;
}

export const STANDARD_PLAYER_HANDLING: PlayerHandling = {
  accel: SHIP_ACCEL,
  decel: SHIP_DECEL,
  turnRate: SHIP_TURN_RATE,
  authorityMin: 0.25,
  authoritySpeed: 4,
  minAngle: BROADSIDE_MIN_ANGLE,
  maxAngle: BROADSIDE_MAX_ANGLE,
};

export const CASUAL_PLAYER_HANDLING: PlayerHandling = {
  accel: 2.4,
  decel: 3.4,
  turnRate: (16 * Math.PI) / 180,
  authorityMin: 0.4,
  authoritySpeed: 2.5,
  minAngle: (50 * Math.PI) / 180,
  maxAngle: (130 * Math.PI) / 180,
};

export const SHELL_SPEED = 80;
export const SHELL_SPREAD = (3.5 * Math.PI) / 180;
export const SINK_TIME = 2.2;
export const START_DISTANCE = 110;
export const SHIP_COLLISION_DIST = 27;
export const SHIP_HIT_RADIUS = 4;
export const SHIP_HIT_OFFSETS = [-10, 0, 10] as const;
export const HULL_HALF_LENGTH = 14;
export const HULL_HALF_BEAM = 4;
export const MUZZLE_HEIGHT = 1.5;
export const GUN_OFFSETS = [-5.25, -1.75, 1.75, 5.25] as const;
export const DOUBLE_GUNS = 8;
export const DOUBLE_DAMAGE = 5;
export const DOUBLE_RELOAD = 7.5;
export const DOUBLE_SPREAD = (6.5 * Math.PI) / 180;
export const DOUBLE_HOLD_TIME = 0.45;
export const RAKE_DAMAGE_MULT = 1.5;
export const RAKE_ANGLE = (35 * Math.PI) / 180;
export const LOW_HULL_TEMPEST = 30;
export const LOW_HULL_FRACTION = 0.3;
export const LOW_HULL_RELOAD_MULT = 0.76;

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
  hullMax: number;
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
  damage: number;
  age: number;
}

export interface BallisticSolution {
  vx: number;
  vy: number;
  vz: number;
  time: number;
}

export function clamp(v: number, lo: number, hi: number): number {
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

export function broadsideBearsWith(
  ship: ShipState,
  tx: number,
  tz: number,
  side: BroadsideSide,
  minRange: number,
  maxRange: number,
  minAngle: number,
  maxAngle: number,
  angleEps = 0,
): boolean {
  const dist = Math.hypot(tx - ship.x, tz - ship.z);
  if (dist < minRange || dist > maxRange) return false;
  const ang = bearingTo(ship, tx, tz);
  const mag = Math.abs(ang);
  if (mag < minAngle - angleEps || mag > maxAngle + angleEps) return false;
  return side === 1 ? ang > 0 : ang < 0;
}

export function broadsideBearsRange(
  ship: ShipState,
  tx: number,
  tz: number,
  side: BroadsideSide,
  minRange: number,
  maxRange: number,
): boolean {
  return broadsideBearsWith(ship, tx, tz, side, minRange, maxRange, BROADSIDE_MIN_ANGLE, BROADSIDE_MAX_ANGLE, 1e-12);
}

export function broadsideBears(ship: ShipState, tx: number, tz: number, side: BroadsideSide): boolean {
  return broadsideBearsRange(ship, tx, tz, side, BROADSIDE_MIN_RANGE, BROADSIDE_MAX_RANGE);
}

/** Best loaded side that currently bears on target; 0 if none. */
export function pickFireSide(
  ship: ShipState,
  tx: number,
  tz: number,
  minRange = BROADSIDE_MIN_RANGE,
  maxRange = BROADSIDE_MAX_RANGE,
): BroadsideSide | 0 {
  if (ship.reloadPort <= 0 && broadsideBearsRange(ship, tx, tz, 1, minRange, maxRange)) return 1;
  if (ship.reloadStar <= 0 && broadsideBearsRange(ship, tx, tz, -1, minRange, maxRange)) return -1;
  return 0;
}

/** Small-hull enemies (Cinder 28) shouldn't start "low" at full health. */
export function lowHullThreshold(ship: ShipState): number {
  return Math.min(LOW_HULL_TEMPEST, ship.hullMax * LOW_HULL_FRACTION);
}

export function lowHullActive(ship: ShipState): boolean {
  return !ship.dead && ship.hull <= lowHullThreshold(ship);
}

export type WaveSampleFn = (set: WaveSet, x: number, z: number, t: number, scale?: number) => WaveSample;

export function fitBuoyancy(ship: ShipState, waves: WaveSet, t: number, ampScale: number, blend: number, sample: WaveSampleFn = sampleWave): void {
  const fx = Math.sin(ship.yaw);
  const fz = Math.cos(ship.yaw);
  // Lateral +1 is port (+x at yaw 0).
  const lx = Math.cos(ship.yaw);
  const lz = -Math.sin(ship.yaw);
  const cy = sample(waves, ship.x, ship.z, t, ampScale).y;
  const bowY = sample(waves, ship.x + fx * HULL_HALF_LENGTH, ship.z + fz * HULL_HALF_LENGTH, t, ampScale).y;
  const sternY = sample(waves, ship.x - fx * HULL_HALF_LENGTH, ship.z - fz * HULL_HALF_LENGTH, t, ampScale).y;
  const portY = sample(waves, ship.x + lx * HULL_HALF_BEAM, ship.z + lz * HULL_HALF_BEAM, t, ampScale).y;
  const starY = sample(waves, ship.x - lx * HULL_HALF_BEAM, ship.z - lz * HULL_HALF_BEAM, t, ampScale).y;
  const targetPitch = clamp(Math.atan2(bowY - sternY, HULL_HALF_LENGTH * 2), (-10 * Math.PI) / 180, (10 * Math.PI) / 180);
  const targetRoll = clamp(Math.atan2(portY - starY, HULL_HALF_BEAM * 2), (-8 * Math.PI) / 180, (8 * Math.PI) / 180);
  const k = Math.min(1, blend);
  ship.pitch = clamp(ship.pitch + (targetPitch - ship.pitch) * k, (-10 * Math.PI) / 180, (10 * Math.PI) / 180);
  ship.roll = clamp(ship.roll + (targetRoll - ship.roll) * k, (-8 * Math.PI) / 180, (8 * Math.PI) / 180);
  ship.y = cy;
}

export function advanceShip(
  ship: ShipState,
  dt: number,
  waves: WaveSet,
  t: number,
  ampScale: number,
  maxSpeed: number,
  turnRate: number,
  accel = SHIP_ACCEL,
  decel = SHIP_DECEL,
  authorityMin = 0.25,
  authoritySpeed = 4,
  sample: WaveSampleFn = sampleWave,
): void {
  const target = clamp(ship.throttle, 0, 1) * maxSpeed;
  if (ship.speed < target) ship.speed = Math.min(target, ship.speed + accel * dt);
  else ship.speed = Math.max(target, ship.speed - decel * dt);
  // Rudder authority fades at very low speed so a stopped ship still turns, slowly.
  const authority = clamp(ship.speed / authoritySpeed, authorityMin, 1);
  ship.yaw = wrapAngle(ship.yaw + clamp(ship.rudder, -1, 1) * turnRate * authority * dt);
  const fx = Math.sin(ship.yaw);
  const fz = Math.cos(ship.yaw);
  ship.x += fx * ship.speed * dt;
  ship.z += fz * ship.speed * dt;
  fitBuoyancy(ship, waves, t, ampScale, 4 * dt, sample);
}

export function clampToArena(ship: ShipState, radius = ARENA_RADIUS): void {
  const r = Math.hypot(ship.x, ship.z);
  if (r > radius) {
    const s = radius / r;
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

export interface BroadsideVolleyResult {
  shells: ShellState[];
  fired: { owner: ShipSide; side: BroadsideSide; x: number; y: number; z: number; double: boolean } | null;
}

/** Build shells for one broadside volley. Mirrors the old solo fire loop exactly, with caller-owned reload/damage. */
export function buildBroadsideVolley(
  shooter: ShipState,
  target: ShipState,
  side: BroadsideSide,
  double: boolean,
  damage: number,
  spread: number,
  rng: () => number,
): BroadsideVolleyResult {
  const shells: ShellState[] = [];
  let fired: BroadsideVolleyResult['fired'] = null;
  const totalShots = double ? DOUBLE_GUNS : GUNS_PER_SIDE;
  const fx = Math.sin(shooter.yaw);
  const fz = Math.cos(shooter.yaw);
  const lx = Math.cos(shooter.yaw) * side;
  const lz = -Math.sin(shooter.yaw) * side;
  const tvx = Math.sin(target.yaw) * target.speed;
  const tvz = Math.cos(target.yaw) * target.speed;

  for (let g = 0; g < totalShots; g++) {
    const off = GUN_OFFSETS[double ? g >> 1 : g];
    const mx = shooter.x + lx * (HULL_HALF_BEAM + 0.4) + fx * off;
    const my = shooter.y + MUZZLE_HEIGHT;
    const mz = shooter.z + lz * (HULL_HALF_BEAM + 0.4) + fz * off;
    // Lead the target with its current velocity; shells are fast so one iteration is enough.
    const dist = Math.hypot(target.x - mx, target.z - mz);
    const tFlight = dist / SHELL_SPEED;
    const ax = target.x + tvx * tFlight;
    const ay = target.y + MUZZLE_HEIGHT;
    const az = target.z + tvz * tFlight;
    const sol = solveBallistic(mx, my, mz, ax, ay, az, SHELL_SPEED);
    if (!sol) continue;
    // Deterministic spread around the ballistic solution.
    const yawSpread = (rng() * 2 - 1) * spread;
    const pitchSpread = (rng() * 2 - 1) * spread;
    const cs = Math.cos(yawSpread);
    const sn = Math.sin(yawSpread);
    const vx = sol.vx * cs - sol.vz * sn;
    const vz = sol.vx * sn + sol.vz * cs;
    const vh = Math.hypot(vx, vz);
    const vy = sol.vy + vh * Math.tan(pitchSpread);
    shells.push({ x: mx, y: my, z: mz, vx, vy, vz, owner: shooter.side, damage, age: 0 });
    if (g === 0) fired = { owner: shooter.side, side, x: mx, y: my, z: mz, double };
  }
  return { shells, fired };
}

/** Segment vs sphere. Returns true when the segment touches the sphere. */
export function segmentHitsSphere(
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

export function segmentHitsCircleXZ(ax: number, az: number, bx: number, bz: number, cx: number, cz: number, r: number): boolean {
  const dx = bx - ax;
  const dz = bz - az;
  const len2 = dx * dx + dz * dz;
  let t = len2 > 1e-12 ? ((cx - ax) * dx + (cz - az) * dz) / len2 : 0;
  t = clamp(t, 0, 1);
  const px = ax + dx * t;
  const pz = az + dz * t;
  return Math.hypot(cx - px, cz - pz) <= r;
}

export function lineBlockedByReef(reefs: readonly Reef[], ax: number, az: number, bx: number, bz: number): boolean {
  for (const r of reefs) {
    if (segmentHitsCircleXZ(ax, az, bx, bz, r.x, r.z, r.radius + 1)) return true;
  }
  return false;
}

export function shellHitsShip(shell: ShellState, ox: number, oy: number, oz: number, ship: ShipState): number | null {
  const fx = Math.sin(ship.yaw);
  const fz = Math.cos(ship.yaw);
  const cy = ship.y + MUZZLE_HEIGHT;
  for (const off of SHIP_HIT_OFFSETS) {
    if (segmentHitsSphere(ox, oy, oz, shell.x, shell.y, shell.z, ship.x + fx * off, cy, ship.z + fz * off, SHIP_HIT_RADIUS)) {
      return off;
    }
  }
  return null;
}

export function isRakingShot(vx: number, vz: number, targetYaw: number): boolean {
  const tfx = Math.sin(targetYaw);
  const tfz = Math.cos(targetYaw);
  const vh = Math.hypot(vx, vz);
  return vh > 1e-9 && Math.abs((vx * tfx + vz * tfz) / vh) >= Math.cos(RAKE_ANGLE);
}
