import type { Rock } from './course.ts';
import { triggerWipeout, type BoatState } from './boat.ts';
import { mulberry32 } from './rng.ts';

export interface RockEvents {
  /** Index of the rock that wiped the boat out this step. */
  hit?: number;
  /** Indices of rocks passed closely (bonus) for the first time. */
  closeCalls: number[];
}

const HULL_RADIUS = 1.2;
const CLOSE_MARGIN = 3.2;

export function checkRocks(boat: BoatState, rocks: Rock[], cleared: boolean[]): RockEvents {
  const out: RockEvents = { closeCalls: [] };
  if (boat.wipeout > 0) return out;
  for (let i = 0; i < rocks.length; i++) {
    const r = rocks[i];
    const dist = Math.hypot(boat.x - r.x, boat.z - r.z);
    const hitDist = r.radius + HULL_RADIUS;
    if (dist < hitDist && boat.y < r.height) {
      if (boat.invuln <= 0) {
        triggerWipeout(boat);
        out.hit = i;
        return out;
      }
      continue;
    }
    if (!cleared[i] && dist < hitDist + CLOSE_MARGIN) {
      cleared[i] = true;
      out.closeCalls.push(i);
    }
  }
  return out;
}

// --- Broadside Duel hazards: reef clusters and telegraphed lightning strikes ---
export const REEF_COUNT = 4;
export const REEF_MIN_RADIUS = 5;
export const REEF_MAX_RADIUS = 8;
export const REEF_MIN_SEP = 45;
export const REEF_MIN_DIST = 80;
export const REEF_MAX_DIST = 220;
export const REEF_SPAWN_CLEARANCE = 35;
export const REEF_SHIP_RADIUS = 12;
export const REEF_DAMAGE = 15;
export const REEF_SLOW_MULT = 0.5;
export const REEF_HIT_COOLDOWN = 1.2;
export const LIGHTNING_RADIUS = 12;
export const LIGHTNING_TELEGRAPH = 2.8;
export const LIGHTNING_DAMAGE = 20;
export const LIGHTNING_RELOAD_PENALTY = 2.0;
export const LIGHTNING_MAX_STRIKES = 2;
const REEF_LANE_CLEARANCE = 18;
const REEF_SPAWN_Z = 55;

export interface Reef {
  x: number;
  z: number;
  radius: number;
  height: number;
}

export interface LightningZone {
  x: number;
  z: number;
  radius: number;
  timer: number;
  target: 'player' | 'enemy';
}

export interface LightningState {
  nextAt: number;
  zone: LightningZone | null;
  strikesDone: number;
  nextGap: number;
}

export type HazardEvent =
  | { kind: 'lightningWarn'; x: number; z: number; radius: number; duration: number; target: 'player' | 'enemy' }
  | {
      kind: 'lightningStrike';
      x: number;
      y: number;
      z: number;
      radius: number;
      playerHit: boolean;
      enemyHit: boolean;
      playerDamage: number;
      enemyDamage: number;
      reloadPenalty: number;
    }
  | { kind: 'reefShipHit'; target: 'player' | 'enemy'; x: number; y: number; z: number; damage: number }
  | { kind: 'reefShellHit'; x: number; y: number; z: number; owner: 'player' | 'enemy' };

function distToLane(x: number, z: number): number {
  const cz = Math.max(-REEF_SPAWN_Z, Math.min(REEF_SPAWN_Z, z));
  return Math.hypot(x, z - cz);
}

function reefFits(x: number, z: number, radius: number, placed: Reef[]): boolean {
  if (Math.hypot(x, z - -REEF_SPAWN_Z) < REEF_SPAWN_CLEARANCE) return false;
  if (Math.hypot(x, z - REEF_SPAWN_Z) < REEF_SPAWN_CLEARANCE) return false;
  if (distToLane(x, z) < radius + REEF_LANE_CLEARANCE) return false;
  for (const r of placed) {
    if (Math.hypot(x - r.x, z - r.z) < REEF_MIN_SEP) return false;
  }
  return true;
}

/** Deterministic reef layout: 4 clusters kept off both start points and the opening lane. */
export function makeReefs(seed: number): Reef[] {
  const rnd = mulberry32(seed ^ 0x51ed270b);
  const reefs: Reef[] = [];
  const maxAttempts = 512;
  for (let attempt = 0; attempt < maxAttempts && reefs.length < REEF_COUNT; attempt++) {
    const radius = REEF_MIN_RADIUS + rnd() * (REEF_MAX_RADIUS - REEF_MIN_RADIUS);
    const ang = rnd() * Math.PI * 2;
    const dist = REEF_MIN_DIST + rnd() * (REEF_MAX_DIST - REEF_MIN_DIST);
    const x = Math.sin(ang) * dist;
    const z = Math.cos(ang) * dist;
    if (!reefFits(x, z, radius, reefs)) continue;
    reefs.push({ x, z, radius, height: 5 + radius * 0.75 });
  }
  // Deterministic fallback ring if random rejection stalls.
  const fallbackRadius = 6.5;
  for (let k = 0; k < 12 && reefs.length < REEF_COUNT; k++) {
    const ang = (k * Math.PI) / 6;
    const x = Math.sin(ang) * 140;
    const z = Math.cos(ang) * 140;
    if (!reefFits(x, z, fallbackRadius, reefs)) continue;
    reefs.push({ x, z, radius: fallbackRadius, height: 5 + fallbackRadius * 0.75 });
  }
  return reefs;
}
