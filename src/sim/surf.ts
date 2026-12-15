import { G, sampleWave, type WaveSet } from './waves.ts';
import { mulberry32 } from './rng.ts';

export const SURF_FIXED_DT = 1 / 60;
export const SURF_START_GAP = 24;
export const SURF_WALL_COLLIDE = 2.6;
const DRAFT = 0.45;

export type MarkKind = 'low' | 'high';

export interface SurfMark {
  z: number;
  kind: MarkKind;
  collected: boolean;
}

export interface SurfState {
  t: number;
  x: number;
  y: number;
  z: number;
  vy: number;
  speed: number;
  pitch: number;
  roll: number;
  tuck: number;
  prevHold: boolean;
  charge: number;
  airborne: boolean;
  airTime: number;
  wallZ: number;
  wallSpeed: number;
  gap: number;
  pocketTime: number;
  mult: number;
  score: number;
  buoys: number;
  marks: SurfMark[];
  dead: boolean;
  deadReason: 'closeout' | 'wipeout' | null;
  ampScale: number;
  storm: number;
}

export interface SurfEvents {
  pop?: number;
  landed?: { impact: number; clean: boolean; airTime: number };
  buoy?: MarkKind;
  swallowed?: boolean;
  wiped?: boolean;
  chargeFull?: boolean;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function makeMarks(seed: number): SurfMark[] {
  const rnd = mulberry32(seed ^ 0x51ed270b);
  const marks: SurfMark[] = [];
  let z = 38 + rnd() * 8;
  for (let i = 0; i < 48; i++) {
    const kind: MarkKind = i % 3 === 1 ? 'high' : 'low';
    marks.push({ z, kind, collected: false });
    z += 40 + rnd() * 28;
  }
  return marks;
}

export function makeSurf(waves: WaveSet, seed: number): SurfState {
  const ampScale = 0.9;
  const y0 = sampleWave(waves, 0, 0, 0, ampScale).y + DRAFT;
  return {
    t: 0,
    x: 0,
    y: y0,
    z: 0,
    vy: 0,
    speed: 12,
    pitch: 0,
    roll: 0,
    tuck: 0,
    prevHold: false,
    charge: 0,
    airborne: false,
    airTime: 0,
    wallZ: -SURF_START_GAP,
    wallSpeed: 8.8,
    gap: SURF_START_GAP,
    pocketTime: 0,
    mult: 1,
    score: 0,
    buoys: 0,
    marks: makeMarks(seed),
    dead: false,
    deadReason: null,
    ampScale,
    storm: 0.35,
  };
}

export function stepSurf(
  s: SurfState,
  hold: boolean,
  waves: WaveSet,
  dt = SURF_FIXED_DT,
): SurfEvents {
  const events: SurfEvents = {};
  if (s.dead) return events;

  s.t += dt;
  const ramp = Math.min(1, s.t / 55);
  s.storm = 0.35 + 0.5 * ramp;
  s.ampScale = 0.9 + 0.3 * ramp;

  const center = sampleWave(waves, s.x, s.z, s.t, s.ampScale);
  // Surface height gradient along the heading (+z). < 0 means descending ahead.
  const dhdz = -center.nz / Math.max(center.ny, 0.25);
  const downhill = -dhdz;

  // Tuck smoothing.
  const targetTuck = hold ? 1 : 0;
  s.tuck += clamp(targetTuck - s.tuck, -5.5 * dt, 5.5 * dt);

  const draft = DRAFT - 0.18 * s.tuck;
  const targetY = center.y + draft;

  // Gravity along the wave face always accelerates downhill / brakes uphill.
  if (!s.airborne) {
    s.speed += G * downhill * 0.6 * dt;

    // Hold into the face: charge + accelerate on the face, bog down uphill.
    if (s.tuck > 0.05) {
      if (downhill > -0.03) {
        s.speed += (2.0 + 3.6 * Math.max(0, downhill)) * s.tuck * dt;
        s.charge = Math.min(1, s.charge + (1.35 + 1.1 * Math.max(0, downhill)) * s.tuck * dt);
      } else {
        s.speed -= 3.2 * s.tuck * dt;
      }
    }
    // Release edge: pop off the surface using stored tuck charge.
    if (s.prevHold && !hold) {
      if (s.charge > 0.2) {
        const q = s.charge;
        s.airborne = true;
        s.airTime = 0;
        s.vy += 3.2 + 4.4 * q;
        s.speed += 1.5 + 2.8 * q;
        s.charge = 0;
        events.pop = q;
      } else {
        s.charge = 0;
      }
    }
  }

  // Glide thrust + quadratic drag (coast ~12 m/s, hard pumping ~20+).
  const tuckThrust =
    !s.airborne && s.tuck > 0.05 && downhill > -0.03
      ? (4.5 + 4.0 * Math.max(0, downhill)) * s.tuck
      : 0;
  if (!s.airborne) {
    s.speed += (2.2 + tuckThrust - 0.016 * s.speed * Math.abs(s.speed)) * dt;
  } else {
    s.speed += (0.4 - 0.014 * s.speed * Math.abs(s.speed)) * dt;
  }
  s.speed = clamp(s.speed, 0, 45);

  // Vertical ride / air.
  if (!s.airborne) {
    const K = 30 + 40 * s.tuck;
    const C = 5.5 + 4.5 * s.tuck;
    s.vy += (-K * (s.y - targetY) - C * s.vy) * dt;
    s.y += s.vy * dt;

    const pitchTarget = Math.atan2(dhdz, 1) * 0.95 - 0.1 * s.tuck;
    s.pitch += (pitchTarget - s.pitch) * Math.min(1, 8 * dt);
    s.roll += (0 - s.roll) * Math.min(1, 6 * dt);

    if (s.y - targetY > 0.3 && s.vy > 0.2) {
      s.airborne = true;
      s.airTime = 0;
    }
  } else {
    s.airTime += dt;
    s.vy -= G * 0.85 * dt;
    s.y += s.vy * dt;
    const pitchTarget = clamp(s.vy * 0.035, -0.35, 0.3) - 0.08 * s.tuck;
    s.pitch += (pitchTarget - s.pitch) * Math.min(1, 3.5 * dt);
    s.roll += (0 - s.roll) * Math.min(1, 3 * dt);

    if (s.y - draft <= center.y) {
      const impact = -s.vy;
      const airTime = s.airTime;
      s.y = center.y + draft;
      s.airborne = false;
      s.airTime = 0;
      if (impact > 10.5 || Math.abs(s.pitch) > 0.8) {
        s.vy = 0;
        s.dead = true;
        s.deadReason = 'wipeout';
        events.landed = { impact, clean: false, airTime };
        events.wiped = true;
        s.prevHold = hold;
        return events;
      }
      s.vy = Math.max(0, s.vy * 0.15);
      s.speed *= 1 - clamp((impact - 4) / 12, 0, 0.32);
      if (airTime > 0.3) s.score += Math.round(airTime * 120 * s.mult);
      events.landed = { impact, clean: true, airTime };
    }
  }
  s.prevHold = hold;

  // Forward progress.
  s.z += s.speed * dt;

  // Pocket multiplier: riding the face tucked at speed builds it.
  const pocketRiding = !s.airborne && s.tuck > 0.25 && downhill > -0.05 && s.speed > 8;
  if (pocketRiding) {
    s.pocketTime += dt;
    s.mult = Math.min(5, s.mult + 0.5 * dt);
  } else {
    s.mult = Math.max(1, s.mult - 0.12 * dt);
  }
  s.score += s.speed * 0.8 * s.mult * (s.tuck > 0.25 ? 1.2 : 1) * dt;

  // Buoys / rings ahead.
  const waveHere = center.y;
  for (const mark of s.marks) {
    if (mark.collected) continue;
    const dz = mark.z - s.z;
    if (dz > 5 || dz < -5) continue;
    if (mark.kind === 'low') {
      if (!s.airborne && s.y <= waveHere + 2.8) {
        mark.collected = true;
        s.buoys++;
        s.score += Math.round(150 * s.mult);
        s.wallZ -= 4;
        events.buoy = 'low';
      }
    } else if (s.y >= 2.8) {
      mark.collected = true;
      s.buoys++;
      s.score += Math.round(150 * s.mult);
      s.wallZ -= 4;
      events.buoy = 'high';
    }
  }

  // Closeout wall chasing from behind.
  s.wallSpeed = 8.8 + s.t * 0.4;
  if (s.z - s.wallZ > 55) s.wallSpeed += 3;
  s.wallZ += s.wallSpeed * dt;
  s.gap = s.z - s.wallZ;
  if (s.gap <= SURF_WALL_COLLIDE) {
    s.dead = true;
    s.deadReason = 'closeout';
    s.gap = 0;
    events.swallowed = true;
  }

  return events;
}
