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

export interface Course {
  seed: number;
  gates: Gate[];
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
  return { seed, gates };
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
