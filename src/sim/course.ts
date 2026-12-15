import { mulberry32 } from './rng.ts';

export type GateKind = 'standard' | 'narrow' | 'crest';

export interface Gate {
  x: number;
  y: number;
  z: number;
  yaw: number;
  radius: number;
  index: number;
  kind: GateKind;
}

export interface Rock {
  x: number;
  z: number;
  radius: number;
  /** Top height above mean sea level; jumping above this clears the rock. */
  height: number;
}

export interface Course {
  seed: number;
  gates: Gate[];
  rocks: Rock[];
}

export const GATE_COUNT = 12;
export const GATE_RADIUS = 6.5;
const NARROW_RADIUS = 4.2;
const CREST_RADIUS = 5.4;
const CREST_Y = 7.6;
const CREST_GATES = new Set([3, 7, 10]);
const NARROW_GATES = new Set([1, 5, 9]);

export function makeCourse(seed: number, count = GATE_COUNT): Course {
  const rnd = mulberry32(seed ^ 0x9e3779b9);
  const gates: Gate[] = [];
  let x = 0;
  let z = 0;
  let heading = Math.PI;

  for (let i = 0; i < count; i++) {
    // Gentle turns keep the course drivable with a chase camera.
    heading += (rnd() - 0.5) * 0.55;
    const dist = 78 + rnd() * 24;
    x += Math.sin(heading) * dist;
    z += Math.cos(heading) * dist;
    const kind: GateKind = CREST_GATES.has(i)
      ? 'crest'
      : NARROW_GATES.has(i)
        ? 'narrow'
        : 'standard';
    gates.push({
      x,
      y: kind === 'crest' ? CREST_Y : 7,
      z,
      yaw: heading,
      radius: kind === 'crest' ? CREST_RADIUS : kind === 'narrow' ? NARROW_RADIUS : GATE_RADIUS,
      index: i,
      kind,
    });
  }
  const rocks: Rock[] = [];
  let prev = { x: 0, z: 0 };
  for (let i = 0; i < gates.length; i++) {
    const g = gates[i];
    const segX = g.x - prev.x;
    const segZ = g.z - prev.z;
    const segLen = Math.hypot(segX, segZ) || 1;
    const nx = -segZ / segLen;
    const nz = segX / segLen;
    const tries = rnd() < 0.35 ? 2 : 1;
    for (let k = 0; k < tries; k++) {
      const t = k === 0 ? 0.36 + rnd() * 0.26 : 0.68 + rnd() * 0.16;
      const centerLane = k === 0 && rnd() < 0.55;
      const lateral = centerLane
        ? (rnd() - 0.5) * 4.6
        : (rnd() < 0.5 ? -1 : 1) * (GATE_RADIUS + 5 + rnd() * 5);
      const radius = 2.1 + rnd() * 1.2;
      const height = 3.4 + rnd() * 2.6;
      const x = prev.x + segX * t + nx * lateral;
      const z = prev.z + segZ * t + nz * lateral;
      let ok = Math.hypot(x, z) > 28;
      if (ok) {
        for (const r of rocks) {
          if (Math.hypot(x - r.x, z - r.z) < radius + r.radius + 4) {
            ok = false;
            break;
          }
        }
      }
      if (ok) {
        for (const gate of gates) {
          if (Math.hypot(x - gate.x, z - gate.z) < gate.radius + radius + 4) {
            ok = false;
            break;
          }
        }
      }
      if (ok) rocks.push({ x, z, radius, height });
    }
    prev = { x: g.x, z: g.z };
  }

  return { seed, gates, rocks };
}

/** Storm progress target 0..1 with scripted beats at gates 3, 6 and 9. */
export function stormTargetFor(gateIndex: number, total: number): number {
  if (gateIndex <= 0) return 0;
  let target = Math.min(1, gateIndex / Math.max(1, total - 1));
  if (gateIndex >= 3) target = Math.max(target, 0.5);
  if (gateIndex >= 6) target = Math.max(target, 0.8);
  if (gateIndex >= 9) target = Math.max(target, 1);
  return target;
}

export type GateResult = 'pass' | 'miss' | null;

export interface GateCrossing {
  result: 'pass' | 'miss';
  /** Distance from gate center to the crossing point in the gate plane. */
  lateral: number;
}

/** Lowest hull height that counts as flying through a crest gate's hoop. */
export function crestThreshold(gate: Gate): number {
  return gate.y - gate.radius + 0.5;
}

/** Tests the segment prev -> cur against the gate plane and reports lateral offset. */
export function gateCrossing(
  gate: Gate,
  prev: { x: number; z: number },
  cur: { x: number; z: number },
  boatY = Infinity,
): GateCrossing | null {
  const fx = Math.sin(gate.yaw);
  const fz = Math.cos(gate.yaw);
  const s0 = (prev.x - gate.x) * fx + (prev.z - gate.z) * fz;
  const s1 = (cur.x - gate.x) * fx + (cur.z - gate.z) * fz;
  if (!(s0 < 0 && s1 >= 0)) return null;
  const t = s0 / (s0 - s1);
  const ix = prev.x + (cur.x - prev.x) * t;
  const iz = prev.z + (cur.z - prev.z) * t;
  const lateral = Math.hypot(ix - gate.x, iz - gate.z);
  if (lateral > gate.radius + 1.5) return { result: 'miss', lateral };
  if (gate.kind === 'crest' && boatY < crestThreshold(gate)) return { result: 'miss', lateral };
  return { result: 'pass', lateral };
}

/** Tests the segment prev -> cur against the gate plane (only the first crossing counts). */
export function gateTest(
  gate: Gate,
  prev: { x: number; z: number },
  cur: { x: number; z: number },
  boatY = Infinity,
): GateResult {
  return gateCrossing(gate, prev, cur, boatY)?.result ?? null;
}
