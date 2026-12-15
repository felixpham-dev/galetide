import { mulberry32 } from './rng.ts';

export interface Gate {
  x: number;
  y: number;
  z: number;
  yaw: number;
  radius: number;
  index: number;
}

export interface Course {
  seed: number;
  gates: Gate[];
}

export const GATE_COUNT = 12;
export const GATE_RADIUS = 6.5;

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
    gates.push({
      x,
      y: 7,
      z,
      yaw: heading,
      radius: GATE_RADIUS,
      index: i,
    });
  }
  return { seed, gates };
}

export type GateResult = 'pass' | 'miss' | null;

/** Tests the segment prev -> cur against the gate plane (only the first crossing counts). */
export function gateTest(
  gate: Gate,
  prev: { x: number; z: number },
  cur: { x: number; z: number },
): GateResult {
  const fx = Math.sin(gate.yaw);
  const fz = Math.cos(gate.yaw);
  const s0 = (prev.x - gate.x) * fx + (prev.z - gate.z) * fz;
  const s1 = (cur.x - gate.x) * fx + (cur.z - gate.z) * fz;
  if (!(s0 < 0 && s1 >= 0)) return null;
  const t = s0 / (s0 - s1);
  const ix = prev.x + (cur.x - prev.x) * t;
  const iz = prev.z + (cur.z - prev.z) * t;
  const lateral = Math.hypot(ix - gate.x, iz - gate.z);
  return lateral <= gate.radius + 1.5 ? 'pass' : 'miss';
}
