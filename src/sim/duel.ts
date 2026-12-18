// Greybox broadside duel sim: two tall ships, kinematic arcade sailing, auto-lead broadsides.
// Pure fixed-step logic (no DOM) so selfcheck can drive it headlessly.
import { G, sampleWave, type WaveSet } from './waves.ts';
import { mulberry32 } from './rng.ts';
import {
  makeReefs,
  REEF_SHIP_RADIUS,
  REEF_DAMAGE,
  REEF_SLOW_MULT,
  REEF_HIT_COOLDOWN,
  LIGHTNING_RADIUS,
  LIGHTNING_TELEGRAPH,
  LIGHTNING_DAMAGE,
  LIGHTNING_RELOAD_PENALTY,
  LIGHTNING_MAX_STRIKES,
  type Reef,
  type LightningState,
  type HazardEvent,
} from './hazards.ts';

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
export const AI_TICK = 0.2;
export const AI_REACTION = 0.9;
export const START_DISTANCE = 110;
export const SHIP_COLLISION_DIST = 27;
export const SHIP_HIT_RADIUS = 4;
export const SHIP_HIT_OFFSETS = [-10, 0, 10] as const;
const HULL_HALF_LENGTH = 14;
const HULL_HALF_BEAM = 4;
const MUZZLE_HEIGHT = 1.5;
const GUN_OFFSETS = [-5.25, -1.75, 1.75, 5.25] as const;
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
export const CINDER_FUSE_TIME = 2.5;
export const CINDER_FUSE_DIST = 30;
export const CINDER_BLAST_RADIUS = 35;
export const CINDER_BLAST_DAMAGE = 35;

export type ShipSide = 'player' | 'enemy';
/** Port = +1 (left of the ship, world +x at yaw 0), starboard = -1. */
export type BroadsideSide = 1 | -1;

export type EnemyKind = 'duel' | 'cinder' | 'longtom' | 'barnacle';

export interface EnemyPreset {
  kind: EnemyKind;
  hull: number;
  speed: number;
  turn: number;
  reload: number;
  damage: number;
  react: number;
  minRange: number;
  maxRange: number;
  supportsDouble: boolean;
}

export const ENEMY_PRESETS: Record<EnemyKind, EnemyPreset> = {
  duel: {
    kind: 'duel',
    hull: HULL_MAX,
    speed: SHIP_SPEED_MAX,
    turn: SHIP_TURN_RATE,
    reload: BROADSIDE_RELOAD,
    damage: BALL_DAMAGE,
    react: AI_REACTION,
    minRange: BROADSIDE_MIN_RANGE,
    maxRange: BROADSIDE_MAX_RANGE,
    supportsDouble: true,
  },
  cinder: {
    kind: 'cinder',
    hull: 28,
    speed: 11,
    turn: (12 * Math.PI) / 180,
    reload: 0,
    damage: 0,
    react: 0,
    minRange: 0,
    maxRange: 0,
    supportsDouble: false,
  },
  longtom: {
    kind: 'longtom',
    hull: 100,
    speed: 10,
    turn: (11 * Math.PI) / 180,
    reload: 6,
    damage: 6,
    react: 0.3,
    minRange: 100,
    maxRange: 170,
    supportsDouble: false,
  },
  barnacle: {
    kind: 'barnacle',
    hull: 160,
    speed: 6.5,
    turn: (9 * Math.PI) / 180,
    reload: 8,
    damage: 9,
    react: 1.4,
    minRange: 25,
    maxRange: 150,
    supportsDouble: true,
  },
};

export interface PlayerMods {
  reloadMul: number;
  turnMul: number;
  firstHitHalf: boolean;
}

export const DEFAULT_PLAYER_MODS: PlayerMods = { reloadMul: 1, turnMul: 1, firstHitHalf: false };

export interface DuelOptions {
  enemyKind?: EnemyKind;
  enemyHull?: number;
  playerHull?: number;
  playerMods?: Partial<PlayerMods>;
  hazards?: boolean;
  casual?: boolean;
  difficulty?: 'standard' | 'rookie';
  /** Seconds at the start of a run before the enemy may fire or ignite the Cinder fuse. */
  grace?: number;
}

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

export type AiState = 'approach' | 'broadside' | 'cross';

export interface DuelAi {
  state: AiState;
  tick: number;
  react: number;
}

export interface DuelState {
  t: number;
  runT: number;
  grace: number;
  waves: WaveSet;
  ampScale: number;
  rnd: () => number;
  player: ShipState;
  enemy: ShipState;
  shells: ShellState[];
  outcome: 'win' | 'lose' | null;
  outcomeT: number;
  ai: DuelAi;
  preset: EnemyPreset;
  mods: PlayerMods;
  playerCasual: boolean;
  hand: PlayerHandling;
  firstHitUsed: boolean;
  enemyFuse: number;
  reefs: Reef[];
  reefCooldown: [number, number];
  lightning: LightningState;
}

export interface DuelInput {
  throttle: number;
  rudder: number;
  fire: boolean;
  doubleShot?: boolean;
  /** Pre-fight READY countdown: bob in place without AI/throttle movement. */
  frozen?: boolean;
}

export interface DuelEvents {
  fired: { owner: ShipSide; side: BroadsideSide; x: number; y: number; z: number; double: boolean }[];
  hits: { x: number; y: number; z: number; target: ShipSide; damage: number; rake: boolean }[];
  splashes: { x: number; y: number; z: number; owner: ShipSide; near: boolean }[];
  explosions: { x: number; y: number; z: number; owner: ShipSide; radius: number; damage: number; hit: boolean }[];
  hazards: HazardEvent[];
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

function broadsideBearsWith(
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

function broadsideBearsRange(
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

export function playerBroadsideBears(
  duel: DuelState,
  tx: number,
  tz: number,
  side: BroadsideSide,
): boolean {
  return broadsideBearsWith(
    duel.player,
    tx,
    tz,
    side,
    BROADSIDE_MIN_RANGE,
    BROADSIDE_MAX_RANGE,
    duel.hand.minAngle,
    duel.hand.maxAngle,
    1e-12,
  );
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

function pickPlayerFireSide(duel: DuelState, tx: number, tz: number): BroadsideSide | 0 {
  const p = duel.player;
  if (p.reloadPort <= 0 && playerBroadsideBears(duel, tx, tz, 1)) return 1;
  if (p.reloadStar <= 0 && playerBroadsideBears(duel, tx, tz, -1)) return -1;
  return 0;
}

function makeShip(
  side: ShipSide,
  x: number,
  z: number,
  yaw: number,
  waves: WaveSet,
  ampScale: number,
  hullMax: number = HULL_MAX,
): ShipState {
  const ship: ShipState = {
    side,
    x,
    y: sampleWave(waves, x, z, 0, ampScale).y,
    z,
    yaw,
    speed: 0,
    throttle: 0,
    rudder: 0,
    hull: hullMax,
    hullMax,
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

function rookiePreset(base: EnemyPreset): EnemyPreset {
  return {
    kind: base.kind,
    hull: base.kind === 'cinder' ? base.hull : Math.max(1, Math.round(base.hull * 0.75)),
    speed: base.speed * 0.95,
    turn: base.turn * 0.85,
    reload: base.reload * 1.25,
    damage: base.damage * 0.75,
    react: base.react * 2,
    minRange: base.minRange,
    maxRange: base.maxRange,
    supportsDouble: base.supportsDouble,
  };
}

export function makeDuel(waves: WaveSet, seed: number, opts: DuelOptions = {}): DuelState {
  const half = START_DISTANCE / 2;
  const ampScale = 0.9;
  const casual = opts.casual === true;
  const grace = typeof opts.grace === 'number' && Number.isFinite(opts.grace) ? Math.max(0, opts.grace) : 0;
  const hand = casual ? CASUAL_PLAYER_HANDLING : STANDARD_PLAYER_HANDLING;
  const basePreset = ENEMY_PRESETS[opts.enemyKind ?? 'duel'];
  const preset = opts.difficulty === 'rookie' ? rookiePreset(basePreset) : basePreset;
  const reloadMul = opts.playerMods?.reloadMul;
  const turnMul = opts.playerMods?.turnMul;
  const mods: PlayerMods = {
    reloadMul: Number.isFinite(reloadMul) ? (reloadMul as number) : DEFAULT_PLAYER_MODS.reloadMul,
    turnMul: Number.isFinite(turnMul) ? (turnMul as number) : DEFAULT_PLAYER_MODS.turnMul,
    firstHitHalf: opts.playerMods?.firstHitHalf ?? DEFAULT_PLAYER_MODS.firstHitHalf,
  };
  const player = makeShip('player', 0, -half, 0, waves, ampScale, HULL_MAX);
  const enemy = makeShip('enemy', 0, half, Math.PI, waves, ampScale, preset.hull);
  const playerHull = opts.playerHull ?? HULL_MAX;
  const enemyHull = opts.enemyHull ?? preset.hull;
  player.hull = Number.isFinite(playerHull) ? clamp(playerHull, 1, HULL_MAX) : HULL_MAX;
  enemy.hull = Number.isFinite(enemyHull) ? clamp(enemyHull, 1, preset.hull) : preset.hull;
  player.throttle = 0.5;
  const hazardsOn = opts.hazards === true;
  let reefs: Reef[] = [];
  let lightning: LightningState = { nextAt: Infinity, zone: null, strikesDone: 0, nextGap: 0 };
  if (hazardsOn) {
    reefs = makeReefs(seed);
    // Separate stream so hazard timing never perturbs the shell spread stream.
    const hrnd = mulberry32(seed ^ 0x9e3779b9);
    lightning = { nextAt: 10 + hrnd() * 2, zone: null, strikesDone: 0, nextGap: 10 + hrnd() * 4 };
  }
  return {
    t: 0,
    runT: 0,
    grace,
    waves,
    ampScale,
    rnd: mulberry32(seed ^ 0x2f6e2b1),
    player,
    enemy,
    shells: [],
    outcome: null,
    outcomeT: 0,
    ai: { state: 'approach', tick: 0, react: 0 },
    preset,
    mods,
    playerCasual: casual,
    hand,
    firstHitUsed: false,
    enemyFuse: -1,
    reefs,
    reefCooldown: [0, 0],
    lightning,
  };
}

export function emptyEvents(): DuelEvents {
  return { fired: [], hits: [], splashes: [], explosions: [], hazards: [] };
}

/** Small-hull enemies (Cinder 28) shouldn't start "low" at full health. */
export function lowHullThreshold(ship: ShipState): number {
  return Math.min(LOW_HULL_TEMPEST, ship.hullMax * LOW_HULL_FRACTION);
}

export function lowHullTempestActive(duel: DuelState): boolean {
  return (
    (!duel.player.dead && duel.player.hull <= lowHullThreshold(duel.player)) ||
    (!duel.enemy.dead && duel.enemy.hull <= lowHullThreshold(duel.enemy))
  );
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

function advanceShip(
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

function fireBroadside(
  duel: DuelState,
  ship: ShipState,
  side: BroadsideSide,
  events: DuelEvents,
  double = false,
): void {
  const isPlayer = ship.side === 'player';
  const lowHull = !isPlayer && ship.hull <= lowHullThreshold(ship) ? LOW_HULL_RELOAD_MULT : 1;
  let reload: number;
  if (isPlayer) {
    reload = (double ? DOUBLE_RELOAD : BROADSIDE_RELOAD) * duel.mods.reloadMul;
  } else {
    reload = double
      ? duel.preset.reload * (DOUBLE_RELOAD / BROADSIDE_RELOAD) * lowHull
      : duel.preset.reload * lowHull;
  }
  if (side === 1) ship.reloadPort = reload;
  else ship.reloadStar = reload;

  const baseDamage = isPlayer
    ? double
      ? DOUBLE_DAMAGE
      : BALL_DAMAGE
    : double
      ? (duel.preset.damage * DOUBLE_DAMAGE) / BALL_DAMAGE
      : duel.preset.damage;
  const spread = double ? DOUBLE_SPREAD : SHELL_SPREAD;
  const totalShots = double ? DOUBLE_GUNS : GUNS_PER_SIDE;

  const target = isPlayer ? duel.enemy : duel.player;
  const fx = Math.sin(ship.yaw);
  const fz = Math.cos(ship.yaw);
  const lx = Math.cos(ship.yaw) * side;
  const lz = -Math.sin(ship.yaw) * side;
  const tvx = Math.sin(target.yaw) * target.speed;
  const tvz = Math.cos(target.yaw) * target.speed;

  let mx = 0;
  let my = 0;
  let mz = 0;
  for (let g = 0; g < totalShots; g++) {
    const off = GUN_OFFSETS[double ? g >> 1 : g];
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
    const yawSpread = (duel.rnd() * 2 - 1) * spread;
    const pitchSpread = (duel.rnd() * 2 - 1) * spread;
    const cs = Math.cos(yawSpread);
    const sn = Math.sin(yawSpread);
    const vx = sol.vx * cs - sol.vz * sn;
    const vz = sol.vx * sn + sol.vz * cs;
    const vh = Math.hypot(vx, vz);
    const vy = sol.vy + vh * Math.tan(pitchSpread);
    duel.shells.push({ x: mx, y: my, z: mz, vx, vy, vz, owner: ship.side, damage: baseDamage, age: 0 });
    if (g === 0) events.fired.push({ owner: ship.side, side, x: mx, y: my, z: mz, double });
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

function segmentHitsCircleXZ(ax: number, az: number, bx: number, bz: number, cx: number, cz: number, r: number): boolean {
  const dx = bx - ax;
  const dz = bz - az;
  const len2 = dx * dx + dz * dz;
  let t = len2 > 1e-12 ? ((cx - ax) * dx + (cz - az) * dz) / len2 : 0;
  t = clamp(t, 0, 1);
  const px = ax + dx * t;
  const pz = az + dz * t;
  return Math.hypot(cx - px, cz - pz) <= r;
}

function lineBlockedByReef(duel: DuelState, ax: number, az: number, bx: number, bz: number): boolean {
  for (const r of duel.reefs) {
    if (segmentHitsCircleXZ(ax, az, bx, bz, r.x, r.z, r.radius + 1)) return true;
  }
  return false;
}

function shellHitsShip(shell: ShellState, ox: number, oy: number, oz: number, ship: ShipState): number | null {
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

function applyFirstHitGuard(duel: DuelState, target: ShipState, raw: number): number {
  if (target.side === 'player' && duel.mods.firstHitHalf && !duel.firstHitUsed && raw > 0) {
    duel.firstHitUsed = true;
    return Math.max(1, Math.round(raw * 0.5));
  }
  return raw;
}

function applyHazardDamage(duel: DuelState, target: ShipState, raw: number): number {
  const damage = applyFirstHitGuard(duel, target, raw);
  target.hull = Math.max(0, target.hull - damage);
  if (target.hull <= 0) {
    target.dead = true;
    target.sinkT = 0;
    if (target.side === 'enemy') duel.enemyFuse = -1;
  }
  return damage;
}

function updateHazards(duel: DuelState, dt: number, events: DuelEvents): void {
  duel.reefCooldown[0] = Math.max(0, duel.reefCooldown[0] - dt);
  duel.reefCooldown[1] = Math.max(0, duel.reefCooldown[1] - dt);
  const ships: ShipState[] = [duel.player, duel.enemy];
  for (let i = 0; i < ships.length; i++) {
    const ship = ships[i];
    if (ship.dead) continue;
    for (const reef of duel.reefs) {
      const dx = ship.x - reef.x;
      const dz = ship.z - reef.z;
      const dist = Math.hypot(dx, dz);
      const boundary = reef.radius + REEF_SHIP_RADIUS;
      if (dist >= boundary) continue;
      let nx = dx;
      let nz = dz;
      let len = dist;
      if (len < 1e-4) {
        nx = Math.sin(ship.yaw);
        nz = Math.cos(ship.yaw);
        len = 1;
      }
      ship.x = reef.x + (nx / len) * boundary;
      ship.z = reef.z + (nz / len) * boundary;
      if (duel.reefCooldown[i] > 0) continue;
      const damage = applyHazardDamage(duel, ship, REEF_DAMAGE);
      ship.speed *= REEF_SLOW_MULT;
      duel.reefCooldown[i] = REEF_HIT_COOLDOWN;
      events.hazards.push({ kind: 'reefShipHit', target: ship.side, x: ship.x, y: ship.y, z: ship.z, damage });
    }
  }

  const L = duel.lightning;
  if (L.zone) {
    L.zone.timer -= dt;
    while (L.zone && L.zone.timer <= 1e-9) {
      const z = L.zone;
      const playerHit = !duel.player.dead && Math.hypot(duel.player.x - z.x, duel.player.z - z.z) <= z.radius;
      const enemyHit = !duel.enemy.dead && Math.hypot(duel.enemy.x - z.x, duel.enemy.z - z.z) <= z.radius;
      let playerDamage = 0;
      let enemyDamage = 0;
      if (playerHit) playerDamage = applyHazardDamage(duel, duel.player, LIGHTNING_DAMAGE);
      if (enemyHit) enemyDamage = applyHazardDamage(duel, duel.enemy, LIGHTNING_DAMAGE);
      if (playerHit && !duel.player.dead) {
        duel.player.reloadPort += LIGHTNING_RELOAD_PENALTY;
        duel.player.reloadStar += LIGHTNING_RELOAD_PENALTY;
      }
      if (enemyHit && !duel.enemy.dead) {
        duel.enemy.reloadPort += LIGHTNING_RELOAD_PENALTY;
        duel.enemy.reloadStar += LIGHTNING_RELOAD_PENALTY;
      }
      const y = sampleWave(duel.waves, z.x, z.z, duel.t, duel.ampScale).y;
      events.hazards.push({
        kind: 'lightningStrike',
        x: z.x,
        y,
        z: z.z,
        radius: z.radius,
        playerHit,
        enemyHit,
        playerDamage,
        enemyDamage,
        reloadPenalty: LIGHTNING_RELOAD_PENALTY,
      });
      L.zone = null;
      L.strikesDone++;
      L.nextAt = L.strikesDone < LIGHTNING_MAX_STRIKES ? duel.t + L.nextGap : Infinity;
    }
  }
  if (
    !L.zone &&
    Number.isFinite(L.nextAt) &&
    duel.t >= L.nextAt &&
    duel.outcome === null &&
    !duel.player.dead &&
    !duel.enemy.dead
  ) {
    const target: 'player' | 'enemy' = L.strikesDone % 2 === 0 ? 'player' : 'enemy';
    const ship = target === 'player' ? duel.player : duel.enemy;
    L.zone = { x: ship.x, z: ship.z, radius: LIGHTNING_RADIUS, timer: LIGHTNING_TELEGRAPH, target };
    L.nextAt = Infinity;
    events.hazards.push({
      kind: 'lightningWarn',
      x: L.zone.x,
      z: L.zone.z,
      radius: LIGHTNING_RADIUS,
      duration: LIGHTNING_TELEGRAPH,
      target,
    });
  }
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
      const off = target.dead ? null : shellHitsShip(sh, ox, oy, oz, target);
      if (off !== null) {
        let raw = sh.damage;
        let rake = false;
        if (off !== 0) {
          const tfx = Math.sin(target.yaw);
          const tfz = Math.cos(target.yaw);
          const vh = Math.hypot(sh.vx, sh.vz);
          // A bow/stern hit whose shell runs along the hull axis is a raking shot.
          if (vh > 1e-9 && Math.abs((sh.vx * tfx + sh.vz * tfz) / vh) >= Math.cos(RAKE_ANGLE)) {
            rake = true;
            raw = Math.round(sh.damage * RAKE_DAMAGE_MULT);
          }
        }
        const damage = applyFirstHitGuard(duel, target, raw);
        target.hull = Math.max(0, target.hull - damage);
        events.hits.push({ x: sh.x, y: sh.y, z: sh.z, target: target.side, damage, rake });
        if (target.hull <= 0) {
          target.dead = true;
          target.sinkT = 0;
          if (target.side === 'enemy') duel.enemyFuse = -1;
        }
        consumed = true;
      }
    }
    if (!consumed) {
      for (const r of duel.reefs) {
        if (Math.min(oy, sh.y) <= r.height && segmentHitsCircleXZ(ox, oz, sh.x, sh.z, r.x, r.z, r.radius)) {
          events.hazards.push({ kind: 'reefShellHit', x: sh.x, y: sh.y, z: sh.z, owner: sh.owner });
          consumed = true;
          break;
        }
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
  const kind = duel.preset.kind;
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

  // Lightning telegraphed on the enemy: clear the circle at full sail.
  const lzone = duel.lightning.zone;
  if (lzone && lzone.timer > 0 && !enemy.dead) {
    const ldx = enemy.x - lzone.x;
    const ldz = enemy.z - lzone.z;
    const ldist = Math.hypot(ldx, ldz);
    if (ldist < lzone.radius + 6) {
      steerTo(enemy, ldist > 0.5 ? Math.atan2(ldx, ldz) : enemy.yaw);
      if (kind === 'cinder' && duel.enemyFuse >= 0) {
        enemy.throttle = 0;
      } else {
        enemy.throttle = 1;
        // Escape speed floor covers the radius within the telegraph even after a 0.2s AI tick delay.
        enemy.speed = Math.max(
          enemy.speed,
          Math.min(duel.preset.speed, (LIGHTNING_RADIUS / LIGHTNING_TELEGRAPH) * 1.45),
        );
      }
      return;
    }
  }

  // Reefs: pass around at a tangent with reduced throttle so the turn tightens (unless the cinder is holding lit).
  if (!(kind === 'cinder' && duel.enemyFuse >= 0)) {
    const efx = Math.sin(enemy.yaw);
    const efz = Math.cos(enemy.yaw);
    const look = Math.max(enemy.speed, 3) * 1.4;
    const px = enemy.x + efx * look;
    const pz = enemy.z + efz * look;
    const clearance = Math.max(24, enemy.speed * 3.6);
    let threat: Reef | null = null;
    let threatDist = Infinity;
    for (const r of duel.reefs) {
      const boundary = r.radius + REEF_SHIP_RADIUS;
      const dist = Math.hypot(enemy.x - r.x, enemy.z - r.z);
      const predDist = Math.hypot(px - r.x, pz - r.z);
      const trigger = boundary + clearance;
      if (dist >= trigger && predDist >= trigger) continue;
      const toReef = Math.atan2(r.x - enemy.x, r.z - enemy.z);
      const rel = Math.abs(wrapAngle(toReef - enemy.yaw));
      if (dist >= boundary + 8 && rel > Math.PI / 2) continue;
      if (dist < threatDist) {
        threat = r;
        threatDist = dist;
      }
    }
    if (threat) {
      const toReef = Math.atan2(threat.x - enemy.x, threat.z - enemy.z);
      const left = wrapAngle(toReef + Math.PI / 2);
      const right = wrapAngle(toReef - Math.PI / 2);
      const turnLeft = Math.abs(wrapAngle(left - enemy.yaw));
      const turnRight = Math.abs(wrapAngle(right - enemy.yaw));
      let desired = turnLeft < turnRight ? left : right;
      if (turnLeft === turnRight) {
        // Deterministic tie-break toward the target side.
        desired =
          Math.abs(wrapAngle(left - toTarget)) <= Math.abs(wrapAngle(right - toTarget)) ? left : right;
      }
      steerTo(enemy, desired);
      const turnErr = Math.abs(wrapAngle(desired - enemy.yaw));
      enemy.throttle = turnErr > Math.PI / 2 ? 0.5 : 0.65;
      return;
    }
  }

  if (kind === 'cinder') {
    duel.ai.state = 'approach';
    steerTo(enemy, toTarget);
    enemy.throttle = duel.enemyFuse >= 0 ? 0 : 1;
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

  if (kind === 'longtom') {
    if (dist > 165) {
      duel.ai.state = 'approach';
      steerTo(enemy, toTarget);
      enemy.throttle = 1;
      return;
    }
    if (duel.ai.state === 'approach') {
      steerTo(enemy, toTarget);
      enemy.throttle = 1;
      duel.ai.state = 'broadside';
      return;
    }
    if (duel.ai.state === 'broadside') {
      if (!anyLoaded) {
        duel.ai.state = 'cross';
        steerTo(enemy, toTarget);
        enemy.throttle = 0.5;
        return;
      }
      steerTo(enemy, toTarget - preferSide * (Math.PI / 2));
      enemy.throttle = dist < 130 ? 0 : dist > 150 ? 0.85 : 0.4;
      return;
    }
    steerTo(enemy, toTarget);
    enemy.throttle = 0.5;
    if (anyLoaded) duel.ai.state = 'broadside';
    return;
  }

  if (kind === 'barnacle') {
    // Never crosses or falls back to bow-on approach; at long range angle toward the broadside arc edge to keep closing.
    duel.ai.state = 'broadside';
    const offset = dist > 160 ? Math.PI / 3 : Math.PI / 2;
    steerTo(enemy, toTarget - preferSide * offset);
    enemy.throttle = dist > 110 ? 0.85 : dist < 70 ? 0.35 : 0.55;
    return;
  }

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

function updateCinderFuse(duel: DuelState, dt: number, events: DuelEvents): void {
  const { player, enemy } = duel;
  if (enemy.dead) return;
  if (duel.enemyFuse < 0) {
    if (duel.runT >= duel.grace && Math.hypot(player.x - enemy.x, player.z - enemy.z) <= CINDER_FUSE_DIST) {
      duel.enemyFuse = CINDER_FUSE_TIME;
    }
  }
  if (duel.enemyFuse >= 0 && !enemy.dead) {
    duel.enemyFuse = Math.max(0, duel.enemyFuse - dt);
    if (duel.enemyFuse === 0) {
      const hit = Math.hypot(player.x - enemy.x, player.z - enemy.z) <= CINDER_BLAST_RADIUS;
      const raw = hit ? CINDER_BLAST_DAMAGE : 0;
      const damage = applyFirstHitGuard(duel, player, raw);
      if (hit) {
        player.hull = Math.max(0, player.hull - damage);
        if (player.hull <= 0) {
          player.dead = true;
          player.sinkT = 0;
        }
      }
      events.explosions.push({
        x: enemy.x,
        y: enemy.y,
        z: enemy.z,
        owner: 'enemy',
        radius: CINDER_BLAST_RADIUS,
        damage,
        hit,
      });
      duel.enemyFuse = -1;
      enemy.hull = 0;
      enemy.dead = true;
      enemy.sinkT = 0;
    }
  }
}

export function stepDuel(duel: DuelState, input: DuelInput, dt: number): DuelEvents {
  const events = emptyEvents();
  const { waves, ampScale, player, enemy, preset } = duel;

  if (duel.outcome !== null) {
    duel.lightning.zone = null;
    duel.outcomeT += dt;
    for (const s of [player, enemy]) {
      if (s.dead) s.sinkT = Math.min(1, s.sinkT + dt / SINK_TIME);
    }
    updateShells(duel, dt, events);
    return events;
  }

  duel.t += dt;

  if (input.frozen) {
    fitBuoyancy(player, waves, duel.t, ampScale, 1);
    fitBuoyancy(enemy, waves, duel.t, ampScale, 1);
    return events;
  }

  duel.runT += dt;

  player.throttle = clamp(input.throttle, 0, 1);
  player.rudder = clamp(input.rudder, -1, 1);
  advanceShip(
    player,
    dt,
    waves,
    duel.t,
    ampScale,
    SHIP_SPEED_MAX,
    duel.hand.turnRate * duel.mods.turnMul,
    duel.hand.accel,
    duel.hand.decel,
    duel.hand.authorityMin,
    duel.hand.authoritySpeed,
  );
  updateAi(duel, dt);
  advanceShip(enemy, dt, waves, duel.t, ampScale, preset.speed, preset.turn);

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

  updateHazards(duel, dt, events);

  if (!player.dead && !enemy.dead && input.fire) {
    const side = pickPlayerFireSide(duel, enemy.x, enemy.z);
    if (side !== 0) fireBroadside(duel, player, side, events, input.doubleShot === true);
  }

  // AI fires after a short reaction delay once a loaded side bears.
  if (preset.kind !== 'cinder' && !enemy.dead && !player.dead && duel.runT >= duel.grace) {
    const blocked = lineBlockedByReef(duel, enemy.x, enemy.z, player.x, player.z);
    const aiSide = blocked ? 0 : pickFireSide(enemy, player.x, player.z, preset.minRange, preset.maxRange);
    if (aiSide !== 0) {
      duel.ai.react += dt;
      if (duel.ai.react >= preset.react) {
        const dist = Math.hypot(player.x - enemy.x, player.z - enemy.z);
        const doubleShot =
          preset.supportsDouble && dist < 65 && Math.min(player.reloadPort, player.reloadStar) > 1.2;
        fireBroadside(duel, enemy, aiSide, events, doubleShot);
        duel.ai.react = 0;
      }
    } else {
      duel.ai.react = 0;
    }
  }

  updateShells(duel, dt, events);
  if (preset.kind === 'cinder') updateCinderFuse(duel, dt, events);

  if (player.dead && enemy.dead) {
    duel.outcome = 'lose';
    duel.outcomeT = 0;
  } else if (enemy.dead) {
    duel.outcome = 'win';
    duel.outcomeT = 0;
  } else if (player.dead) {
    duel.outcome = 'lose';
    duel.outcomeT = 0;
  }
  if (duel.outcome !== null) duel.lightning.zone = null;

  return events;
}
