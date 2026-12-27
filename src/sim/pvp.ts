// Pure host-authoritative PvP simulation (quick-v1). No DOM, no net, no timers/globals.
import { G, makeDuelWaveSet, sampleWave, type WaveSample, type WaveSet } from './waves.ts';
import {
  LIGHTNING_DAMAGE,
  LIGHTNING_RADIUS,
  LIGHTNING_RELOAD_PENALTY,
  LIGHTNING_TELEGRAPH,
  REEF_DAMAGE,
  REEF_HIT_COOLDOWN,
  REEF_MAX_DIST,
  REEF_MAX_RADIUS,
  REEF_MIN_DIST,
  REEF_MIN_RADIUS,
  REEF_MIN_SEP,
  REEF_SHIP_RADIUS,
  REEF_SLOW_MULT,
  REEF_SPAWN_CLEARANCE,
  type Reef,
} from './hazards.ts';
import {
  ARENA_RADIUS,
  BALL_DAMAGE,
  BROADSIDE_MAX_ANGLE,
  BROADSIDE_MAX_RANGE,
  BROADSIDE_MIN_ANGLE,
  BROADSIDE_MIN_RANGE,
  BROADSIDE_RELOAD,
  DOUBLE_DAMAGE,
  DOUBLE_RELOAD,
  DOUBLE_SPREAD,
  DUEL_FIXED_DT,
  HULL_MAX,
  LOW_HULL_RELOAD_MULT,
  RAKE_DAMAGE_MULT,
  SHELL_SPREAD,
  SHIP_COLLISION_DIST,
  SHIP_SPEED_MAX,
  SINK_TIME,
  START_DISTANCE,
  STANDARD_PLAYER_HANDLING,
  advanceShip,
  broadsideBearsWith,
  buildBroadsideVolley,
  clamp,
  clampToArena,
  fitBuoyancy,
  isRakingShot,
  lowHullThreshold,
  segmentHitsCircleXZ,
  shellHitsShip,
  type BroadsideSide,
  type WaveSampleFn,
  type ShellState,
  type ShipSide,
  type ShipState,
} from './duelShared.ts';

export const PVP_COUNTDOWN_TICKS = 90;
export const PVP_MAX_FIGHT_TICKS = 6000;
export const PVP_TIME_LIMIT_MS = 100000;
export const PVP_AMP_SCALE = 1;
const PVP_REEF_COUNT = 4;
const REEF_LANE_CLEARANCE = 18;
const REEF_SPAWN_Z = 55;

export type PvpSlot = 0 | 1;
export type PvpOutcomeReason = 'sunk' | 'timeout' | 'surrender' | 'disconnect' | 'idle';

export interface PvpOutcome {
  winner: PvpSlot | null;
  reason: PvpOutcomeReason;
  tick: number;
}

export interface PvpLightningZone {
  x: number;
  z: number;
  radius: number;
  timer: number;
  slot: PvpSlot;
}

export interface PvpLightningState {
  nextAtTick: number | null;
  nextGapTicks: number;
  zones: PvpLightningZone[];
  roundsDone: number;
}

export interface PvpRngState {
  ship: [number, number];
  hazards: number;
  lightning: number;
}

export interface PvpState {
  seed: number;
  tick: number;
  rngState: PvpRngState;
  ships: [ShipState, ShipState];
  shells: ShellState[];
  reefs: Reef[];
  lightning: PvpLightningState;
  outcome: PvpOutcome | null;
  timeLeftMs: number;
  reefCooldown: [number, number];
}

export type PvpFire = 'tap' | 'double' | null;

export interface PvpInput {
  throttle: number;
  rudder: number;
  fire?: PvpFire;
}

export type PvpEvent =
  | { t: 'fired'; slot: PvpSlot; side: BroadsideSide; x: number; y: number; z: number; double: boolean }
  | { t: 'hit'; slot: PvpSlot; targetSlot: PvpSlot; x: number; y: number; z: number; damage: number; rake: boolean }
  | { t: 'splash'; slot: PvpSlot; x: number; y: number; z: number; near: boolean }
  | { t: 'reef'; slot: PvpSlot; x: number; y: number; z: number; damage: number }
  | { t: 'reefShellHit'; slot: PvpSlot; x: number; y: number; z: number }
  | { t: 'lightningWarn'; zones: PvpLightningZone[] }
  | {
      t: 'lightningStrike';
      round: number;
      tick: number;
      zones: PvpLightningZone[];
      hitSlots: [boolean, boolean];
      damage: [number, number];
      reloadPenalty: number;
    };

export interface PvpInitOptions {
  hazards?: boolean;
  playerHull?: number;
  enemyHull?: number;
}

const PVP_RULES = {
  rulesetHash: 'quick-v1',
  countdownTicks: PVP_COUNTDOWN_TICKS,
  maxFightTicks: PVP_MAX_FIGHT_TICKS,
  timeLimitMs: PVP_TIME_LIMIT_MS,
  hull: HULL_MAX,
  ballDamage: BALL_DAMAGE,
  broadsideReload: BROADSIDE_RELOAD,
  doubleDamage: DOUBLE_DAMAGE,
  doubleReload: DOUBLE_RELOAD,
  doubleSpread: DOUBLE_SPREAD,
  rakeDamageMult: RAKE_DAMAGE_MULT,
  lowHullReloadMult: LOW_HULL_RELOAD_MULT,
  lightningMaxRounds: 2,
} as const;

export { PVP_RULES };

function safeSeed(seed: number): number {
  if (!Number.isFinite(seed)) return 1;
  const n = Math.floor(Math.abs(seed)) & 0x7fffffff;
  return n === 0 ? 1 : n;
}

/** Pure mulberry32 step: no closure, state is a uint32. */
export function nextU32(state: number): { value: number; state: number } {
  const a = (state + 0x6d2b79f5) >>> 0;
  let t = a;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  const value = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  return { value, state: a };
}

function shipSide(slot: PvpSlot): ShipSide {
  return slot === 0 ? 'player' : 'enemy';
}

export function slotOfSide(side: ShipSide): PvpSlot {
  return side === 'player' ? 0 : 1;
}

/** Midpoint of the wave at (x,z) and its 180-degree twin so buoyancy/hazards stay mirror-symmetric. */
function pvpSampleWave(waves: WaveSet, x: number, z: number, t: number, scale = 1): WaveSample {
  const a = sampleWave(waves, x, z, t, scale);
  const b = sampleWave(waves, -x, -z, t, scale);
  return { ...a, y: (a.y + b.y) / 2 };
}
const PVP_SAMPLER: WaveSampleFn = pvpSampleWave;

function makeShip(slot: PvpSlot, seed: number, hull: number): ShipState {
  const waves = makeDuelWaveSet(seed);
  const half = START_DISTANCE / 2;
  const x = 0;
  const z = slot === 0 ? -half : half;
  const yaw = slot === 0 ? 0 : Math.PI;
  const ship: ShipState = {
    side: shipSide(slot),
    x,
    y: pvpSampleWave(waves, x, z, 0, PVP_AMP_SCALE).y,
    z,
    yaw,
    speed: 0,
    throttle: 0,
    rudder: 0,
    hull,
    hullMax: HULL_MAX,
    reloadPort: 0,
    reloadStar: 0,
    pitch: 0,
    roll: 0,
    dead: false,
    sinkT: 0,
  };
  fitBuoyancy(ship, waves, 0, PVP_AMP_SCALE, 1, PVP_SAMPLER);
  ship.throttle = 0.5;
  return ship;
}

function laneDistance(x: number, z: number): number {
  const cz = Math.max(-REEF_SPAWN_Z, Math.min(REEF_SPAWN_Z, z));
  return Math.hypot(x, z - cz);
}

function reefFitsSym(x: number, z: number, radius: number, placed: Reef[]): boolean {
  const offStart0 = Math.hypot(x, z + REEF_SPAWN_Z) < REEF_SPAWN_CLEARANCE;
  const offStart1 = Math.hypot(x, z - REEF_SPAWN_Z) < REEF_SPAWN_CLEARANCE;
  if (offStart0 || offStart1) return false;
  if (laneDistance(x, z) < radius + REEF_LANE_CLEARANCE) return false;
  if (Math.hypot(x, z) < REEF_MIN_SEP / 2 + radius) return false;
  for (const r of placed) {
    if (Math.hypot(x - r.x, z - r.z) < REEF_MIN_SEP) return false;
    if (Math.hypot(-x - r.x, -z - r.z) < REEF_MIN_SEP) return false;
  }
  return true;
}

/** Central-symmetric reef layout: every reef has a 180-degree twin with equal radius/height. */
export function makePvpReefs(rngState: number): { reefs: Reef[]; rngState: number } {
  let state = rngState >>> 0;
  const reefs: Reef[] = [];
  let attempts = 0;
  while (attempts < 512 && reefs.length < PVP_REEF_COUNT) {
    attempts++;
    const r1 = nextU32(state);
    state = r1.state;
    const radius = REEF_MIN_RADIUS + r1.value * (REEF_MAX_RADIUS - REEF_MIN_RADIUS);
    const r2 = nextU32(state);
    state = r2.state;
    const ang = r2.value * Math.PI * 2;
    const r3 = nextU32(state);
    state = r3.state;
    const dist = REEF_MIN_DIST + r3.value * (REEF_MAX_DIST - REEF_MIN_DIST);
    const x = Math.sin(ang) * dist;
    const z = Math.cos(ang) * dist;
    if (!reefFitsSym(x, z, radius, reefs)) continue;
    const height = 5 + radius * 0.75;
    reefs.push({ x, z, radius, height });
    reefs.push({ x: -x, z: -z, radius, height });
  }
  const fallbackRadius = 6.5;
  for (let k = 0; k < 12 && reefs.length < PVP_REEF_COUNT; k++) {
    const ang = (k * Math.PI) / 6;
    const x = Math.sin(ang) * 140;
    const z = Math.cos(ang) * 140;
    if (Math.abs(x) < 1e-6) continue;
    if (!reefFitsSym(x, z, fallbackRadius, reefs)) continue;
    const height = 5 + fallbackRadius * 0.75;
    reefs.push({ x, z, radius: fallbackRadius, height });
    reefs.push({ x: -x, z: -z, radius: fallbackRadius, height });
  }
  return { reefs, rngState: state };
}

function initLightning(rngState: number): { lightning: PvpLightningState; rngState: number } {
  let state = rngState >>> 0;
  const r1 = nextU32(state);
  state = r1.state;
  const r2 = nextU32(state);
  state = r2.state;
  return {
    lightning: {
      nextAtTick: PVP_COUNTDOWN_TICKS + Math.round((10 + r1.value * 2) * 60),
      nextGapTicks: Math.round((10 + r2.value * 4) * 60),
      zones: [],
      roundsDone: 0,
    },
    rngState: state,
  };
}

export function makePvp(seedInput: number, opts: PvpInitOptions = {}): PvpState {
  const seed = safeSeed(seedInput);
  const hazardsOn = opts.hazards !== false;
  const playerHull = Number.isFinite(opts.playerHull) ? clamp(opts.playerHull as number, 0, HULL_MAX) : HULL_MAX;
  const enemyHull = Number.isFinite(opts.enemyHull) ? clamp(opts.enemyHull as number, 0, HULL_MAX) : HULL_MAX;
  let rngState: PvpRngState = {
    ship: [(seed ^ 0x2f6e2b1) >>> 0, (seed ^ 0x51f15e5) >>> 0],
    hazards: (seed ^ 0x51ed270b) >>> 0,
    lightning: (seed ^ 0x9e3779b9) >>> 0,
  };
  let reefs: Reef[] = [];
  if (hazardsOn) {
    const out = makePvpReefs(rngState.hazards);
    reefs = out.reefs;
    rngState = { ...rngState, hazards: out.rngState };
  }
  const lit = initLightning(rngState.lightning);
  rngState = { ...rngState, lightning: lit.rngState };
  return {
    seed,
    tick: 0,
    rngState,
    ships: [makeShip(0, seed, playerHull), makeShip(1, seed, enemyHull)],
    shells: [],
    reefs,
    lightning: hazardsOn ? lit.lightning : { nextAtTick: null, nextGapTicks: 0, zones: [], roundsDone: 2 },
    outcome: null,
    timeLeftMs: PVP_TIME_LIMIT_MS,
    reefCooldown: [0, 0],
  };
}

function normalInput(input: PvpInput | undefined | null): { throttle: number; rudder: number; fire: PvpFire } {
  const throttle = input && Number.isFinite(input.throttle) ? clamp(input.throttle, 0, 1) : 0;
  const rudder = input && Number.isFinite(input.rudder) ? clamp(input.rudder, -1, 1) : 0;
  const fire = input?.fire === 'tap' || input?.fire === 'double' ? input.fire : null;
  return { throttle, rudder, fire };
}

function pickPvpFireSide(ship: ShipState, target: ShipState): BroadsideSide | 0 {
  const minAngle = STANDARD_PLAYER_HANDLING.minAngle ?? BROADSIDE_MIN_ANGLE;
  const maxAngle = STANDARD_PLAYER_HANDLING.maxAngle ?? BROADSIDE_MAX_ANGLE;
  const bears = (side: BroadsideSide): boolean =>
    broadsideBearsWith(ship, target.x, target.z, side, BROADSIDE_MIN_RANGE, BROADSIDE_MAX_RANGE, minAngle, maxAngle, 1e-12);
  if (ship.reloadPort <= 0 && bears(1)) return 1;
  if (ship.reloadStar <= 0 && bears(-1)) return -1;
  return 0;
}

function firePvpBroadside(state: PvpState, slot: PvpSlot, double: boolean, events: PvpEvent[]): void {
  const ship = state.ships[slot];
  const target = state.ships[1 - slot];
  if (ship.dead || target.dead || state.outcome !== null) return;
  const side = pickPvpFireSide(ship, target);
  if (side === 0) return;
  const lowHull = ship.hull <= lowHullThreshold(ship) ? LOW_HULL_RELOAD_MULT : 1;
  const reload = (double ? DOUBLE_RELOAD : BROADSIDE_RELOAD) * lowHull;
  if (side === 1) ship.reloadPort = reload;
  else ship.reloadStar = reload;
  const damage = double ? DOUBLE_DAMAGE : BALL_DAMAGE;
  const spread = double ? DOUBLE_SPREAD : SHELL_SPREAD;
  const stream = slot === 0 ? state.rngState.ship[0] : state.rngState.ship[1];
  let rngState = stream >>> 0;
  const rng = (): number => {
    const r = nextU32(rngState);
    rngState = r.state;
    return r.value;
  };
  const volley = buildBroadsideVolley(ship, target, side, double, damage, spread, rng);
  if (slot === 0) state.rngState.ship[0] = rngState;
  else state.rngState.ship[1] = rngState;
  for (const shell of volley.shells) state.shells.push(shell);
  if (volley.fired) {
    events.push({
      t: 'fired',
      slot,
      side: volley.fired.side,
      x: volley.fired.x,
      y: volley.fired.y,
      z: volley.fired.z,
      double,
    });
  }
}

function updatePvpReefs(state: PvpState, dt: number, events: PvpEvent[]): void {
  state.reefCooldown[0] = Math.max(0, state.reefCooldown[0] - dt);
  state.reefCooldown[1] = Math.max(0, state.reefCooldown[1] - dt);
  for (let slot = 0 as PvpSlot; slot < 2; slot = (slot + 1) as PvpSlot) {
    const ship = state.ships[slot];
    if (ship.dead) continue;
    for (const reef of state.reefs) {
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
      if (state.reefCooldown[slot] > 0) continue;
      const damage = REEF_DAMAGE;
      ship.hull = Math.max(0, ship.hull - damage);
      if (ship.hull <= 0) {
        ship.dead = true;
        ship.sinkT = 0;
      }
      ship.speed *= REEF_SLOW_MULT;
      state.reefCooldown[slot] = REEF_HIT_COOLDOWN;
      events.push({ t: 'reef', slot, x: ship.x, y: ship.y, z: ship.z, damage });
    }
  }
}

function updatePvpLightning(state: PvpState, dt: number, events: PvpEvent[]): void {
  const L = state.lightning;
  for (const zone of L.zones) zone.timer -= dt;
  if (L.zones.length > 0 && L.zones.every((z) => z.timer <= 1e-9)) {
    const zones = L.zones.map((z) => ({ ...z }));
    const hitSlots: [boolean, boolean] = [false, false];
    const damage: [number, number] = [0, 0];
    for (let slot = 0 as PvpSlot; slot < 2; slot = (slot + 1) as PvpSlot) {
      const ship = state.ships[slot];
      if (ship.dead) continue;
      const hit = zones.some((z) => Math.hypot(ship.x - z.x, ship.z - z.z) <= z.radius);
      hitSlots[slot] = hit;
      if (!hit) continue;
      ship.hull = Math.max(0, ship.hull - LIGHTNING_DAMAGE);
      damage[slot] = LIGHTNING_DAMAGE;
      if (ship.hull <= 0) {
        ship.dead = true;
        ship.sinkT = 0;
      }
    }
    for (let slot = 0 as PvpSlot; slot < 2; slot = (slot + 1) as PvpSlot) {
      const ship = state.ships[slot];
      if (hitSlots[slot] && !ship.dead) {
        ship.reloadPort += LIGHTNING_RELOAD_PENALTY;
        ship.reloadStar += LIGHTNING_RELOAD_PENALTY;
      }
    }
    events.push({
      t: 'lightningStrike',
      round: L.roundsDone + 1,
      tick: state.tick,
      zones,
      hitSlots,
      damage,
      reloadPenalty: LIGHTNING_RELOAD_PENALTY,
    });
    L.zones = [];
    L.roundsDone++;
    L.nextAtTick = L.roundsDone < 2 ? state.tick + L.nextGapTicks : null;
  }
  if (L.zones.length === 0 && L.roundsDone < 2 && L.nextAtTick !== null && state.tick >= L.nextAtTick) {
    const alive = !state.ships[0].dead && !state.ships[1].dead;
    if (alive) {
      const zones: PvpLightningZone[] = [0, 1].map((raw) => {
        const slot = raw as PvpSlot;
        const ship = state.ships[slot];
        return { x: ship.x, z: ship.z, radius: LIGHTNING_RADIUS, timer: LIGHTNING_TELEGRAPH, slot };
      });
      L.zones = zones;
      L.nextAtTick = null;
      events.push({ t: 'lightningWarn', zones: zones.map((z) => ({ ...z })) });
    }
  }
}

function updatePvpShells(state: PvpState, waves: WaveSet, dt: number, events: PvpEvent[]): void {
  const targetable = state.outcome === null;
  const pendingHits: { slot: PvpSlot; targetSlot: PvpSlot; x: number; y: number; z: number; damage: number; rake: boolean }[] = [];
  for (let i = state.shells.length - 1; i >= 0; i--) {
    const sh = state.shells[i];
    const ox = sh.x;
    const oy = sh.y;
    const oz = sh.z;
    sh.vy -= G * dt;
    sh.x += sh.vx * dt;
    sh.y += sh.vy * dt;
    sh.z += sh.vz * dt;
    sh.age += dt;

    const ownerSlot = slotOfSide(sh.owner);
    const targetSlot = (1 - ownerSlot) as PvpSlot;
    let consumed = false;
    if (targetable) {
      const target = state.ships[targetSlot];
      const off = target.dead ? null : shellHitsShip(sh, ox, oy, oz, target);
      if (off !== null) {
        let raw = sh.damage;
        let rake = false;
        if (off !== 0 && isRakingShot(sh.vx, sh.vz, target.yaw)) {
          rake = true;
          raw = Math.round(sh.damage * RAKE_DAMAGE_MULT);
        }
        pendingHits.push({ slot: ownerSlot, targetSlot, x: sh.x, y: sh.y, z: sh.z, damage: raw, rake });
        consumed = true;
      }
    }
    if (!consumed) {
      for (const r of state.reefs) {
        if (Math.min(oy, sh.y) <= r.height && segmentHitsCircleXZ(ox, oz, sh.x, sh.z, r.x, r.z, r.radius)) {
          events.push({ t: 'reefShellHit', slot: ownerSlot, x: sh.x, y: sh.y, z: sh.z });
          consumed = true;
          break;
        }
      }
    }
    if (!consumed) {
      const waveY = pvpSampleWave(waves, sh.x, sh.z, state.tick / 60, PVP_AMP_SCALE).y;
      if (sh.y <= waveY + 0.2) {
        const target = state.ships[targetSlot];
        const near = Math.hypot(sh.x - target.x, sh.z - target.z) < 18;
        events.push({ t: 'splash', slot: ownerSlot, x: sh.x, y: waveY, z: sh.z, near });
        consumed = true;
      }
    }
    if (consumed || sh.age > 8 || Math.hypot(sh.x, sh.z) > ARENA_RADIUS + 500) {
      state.shells.splice(i, 1);
    }
  }
  if (pendingHits.length === 0) return;
  const total: [number, number] = [0, 0];
  for (const hit of pendingHits) total[hit.targetSlot] += hit.damage;
  for (const hit of pendingHits) {
    events.push({ t: 'hit', slot: hit.slot, targetSlot: hit.targetSlot, x: hit.x, y: hit.y, z: hit.z, damage: hit.damage, rake: hit.rake });
  }
  for (let slot = 0 as PvpSlot; slot < 2; slot = (slot + 1) as PvpSlot) {
    const ship = state.ships[slot];
    if (total[slot] <= 0 || ship.dead) continue;
    ship.hull = Math.max(0, ship.hull - total[slot]);
    if (ship.hull <= 0) {
      ship.dead = true;
      ship.sinkT = 0;
    }
  }
}

function checkOutcome(state: PvpState): void {
  if (state.outcome !== null) return;
  const [a, b] = state.ships;
  if (a.dead && b.dead) {
    state.outcome = { winner: null, reason: 'sunk', tick: state.tick };
    state.lightning.zones = [];
    return;
  }
  if (a.dead) {
    state.outcome = { winner: 1, reason: 'sunk', tick: state.tick };
    state.lightning.zones = [];
    return;
  }
  if (b.dead) {
    state.outcome = { winner: 0, reason: 'sunk', tick: state.tick };
    state.lightning.zones = [];
    return;
  }
  const liveSteps = state.tick - PVP_COUNTDOWN_TICKS;
  if (liveSteps >= PVP_MAX_FIGHT_TICKS) {
    const winner: PvpSlot | null = a.hull === b.hull ? null : a.hull > b.hull ? 0 : 1;
    state.outcome = { winner, reason: 'timeout', tick: state.tick };
    state.lightning.zones = [];
  }
}

const PVP_REASONS: readonly PvpOutcomeReason[] = ['sunk', 'timeout', 'surrender', 'disconnect', 'idle'];

/**
 * Host-side terminal helper for forfeits/timeouts. Draw (null) is only legal for sunk/timeout;
 * surrender/disconnect/idle must name the surviving slot. First outcome wins; invalid calls are ignored.
 */
export function endPvp(state: PvpState, winner: PvpSlot | null, reason: PvpOutcomeReason): boolean {
  if (state.outcome !== null || !PVP_REASONS.includes(reason)) return false;
  if (winner !== 0 && winner !== 1 && !(winner === null && (reason === 'sunk' || reason === 'timeout'))) return false;
  state.outcome = { winner, reason, tick: state.tick };
  state.lightning.zones = [];
  return true;
}

export function pvpOutcomeWire(outcome: PvpOutcome | null): { winner: 'host' | 'guest' | 'draw'; reason: PvpOutcomeReason; tick: number } | null {
  if (!outcome) return null;
  return {
    winner: outcome.winner === 0 ? 'host' : outcome.winner === 1 ? 'guest' : 'draw',
    reason: outcome.reason,
    tick: outcome.tick,
  };
}

export function stepPvp(state: PvpState, inputs: [PvpInput, PvpInput], dt = DUEL_FIXED_DT): PvpEvent[] {
  const events: PvpEvent[] = [];
  const safeDt = Number.isFinite(dt) && dt > 0 ? dt : DUEL_FIXED_DT;
  const waves = makeDuelWaveSet(state.seed);
  if (state.outcome !== null) {
    state.tick++;
    for (const s of state.ships) {
      if (s.dead) s.sinkT = Math.min(1, s.sinkT + safeDt / SINK_TIME);
      fitBuoyancy(s, waves, (state.tick - 1) * safeDt, PVP_AMP_SCALE, 1, PVP_SAMPLER);
    }
    updatePvpShells(state, waves, safeDt, events);
    return events;
  }
  const t = state.tick * safeDt;
  state.tick++;
  if (state.tick <= PVP_COUNTDOWN_TICKS) {
    fitBuoyancy(state.ships[0], waves, t, PVP_AMP_SCALE, 1, PVP_SAMPLER);
    fitBuoyancy(state.ships[1], waves, t, PVP_AMP_SCALE, 1, PVP_SAMPLER);
    return events;
  }
  const liveSteps = state.tick - PVP_COUNTDOWN_TICKS;
  state.timeLeftMs = Math.max(0, Math.round(PVP_TIME_LIMIT_MS - (liveSteps * 1000) / 60));
  const hand = STANDARD_PLAYER_HANDLING;
  const [in0, in1] = [normalInput(inputs?.[0]), normalInput(inputs?.[1])];
  const norm: [ReturnType<typeof normalInput>, ReturnType<typeof normalInput>] = [in0, in1];

  for (let slot = 0 as PvpSlot; slot < 2; slot = (slot + 1) as PvpSlot) {
    const ship = state.ships[slot];
    if (ship.dead) continue;
    const input = norm[slot];
    ship.throttle = input.throttle;
    ship.rudder = input.rudder;
    advanceShip(
      ship,
      safeDt,
      waves,
      t,
      PVP_AMP_SCALE,
      SHIP_SPEED_MAX,
      hand.turnRate,
      hand.accel,
      hand.decel,
      hand.authorityMin,
      hand.authoritySpeed,
      PVP_SAMPLER,
    );
  }
  const [a, b] = state.ships;
  if (!a.dead && !b.dead) {
    const cdx = a.x - b.x;
    const cdz = a.z - b.z;
    const cdist = Math.hypot(cdx, cdz);
    if (cdist > 1e-4 && cdist < SHIP_COLLISION_DIST) {
      const push = (SHIP_COLLISION_DIST - cdist) / 2;
      const nx = cdx / cdist;
      const nz = cdz / cdist;
      a.x += nx * push;
      a.z += nz * push;
      b.x -= nx * push;
      b.z -= nz * push;
    }
  }
  for (let slot = 0 as PvpSlot; slot < 2; slot = (slot + 1) as PvpSlot) {
    const ship = state.ships[slot];
    clampToArena(ship, ARENA_RADIUS);
    ship.reloadPort = Math.max(0, ship.reloadPort - safeDt);
    ship.reloadStar = Math.max(0, ship.reloadStar - safeDt);
  }

  updatePvpReefs(state, safeDt, events);
  updatePvpLightning(state, safeDt, events);
  for (let slot = 0 as PvpSlot; slot < 2; slot = (slot + 1) as PvpSlot) {
    const fire = norm[slot].fire;
    if (fire) firePvpBroadside(state, slot, fire === 'double', events);
  }
  updatePvpShells(state, waves, safeDt, events);
  // Resolve death/timeout once after all hazards, fire and shell damage this tick.
  checkOutcome(state);
  if (state.outcome !== null) state.lightning.zones = [];
  return events;
}
