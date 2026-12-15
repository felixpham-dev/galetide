import { G, sampleWave, type WaveSet } from './waves.ts';

export const FIXED_DT = 1 / 60;
const DRAFT = 0.45;
const PROBE_LEN = 2.3;
const PROBE_BEAM = 1.15;

export interface BoatInput {
  /** -1 = left, +1 = right */
  steer: number;
  boost: boolean;
}

export interface BoatState {
  x: number;
  y: number;
  z: number;
  yaw: number;
  speed: number;
  vy: number;
  /** Nose-up angle in radians (mesh rotation.x = -pitch). */
  pitch: number;
  /** Rotation around local forward axis; positive raises local +x (port). */
  roll: number;
  steer: number;
  airborne: boolean;
  airTime: number;
  /** Seconds left in wipeout; > 0 locks input. */
  wipeout: number;
  invuln: number;
  boostMeter: number;
  boosting: boolean;
  upset: number;
  time: number;
}

export interface BoatEvents {
  landed?: {
    impact: number;
    airTime: number;
    clean: boolean;
    /** Wave slope along heading at touchdown; > 0 means downhill/descending ahead. */
    slope: number;
    perfect: boolean;
  };
  wipedOut?: boolean;
  recovered?: boolean;
  splashed?: number;
}

export function createBoat(x: number, z: number, y: number, yaw: number): BoatState {
  return {
    x,
    y,
    z,
    yaw,
    speed: 0,
    vy: 0,
    pitch: 0,
    roll: 0,
    steer: 0,
    airborne: false,
    airTime: 0,
    wipeout: 0,
    invuln: 0,
    boostMeter: 60,
    boosting: false,
    upset: 0,
    time: 0,
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function startWipeout(state: BoatState, events: BoatEvents): void {
  state.wipeout = 1.5;
  state.upset = 0;
  state.airborne = false;
  state.airTime = 0;
  state.speed *= 0.35;
  events.wipedOut = true;
}

export function stepBoat(
  state: BoatState,
  input: BoatInput,
  waves: WaveSet,
  waveTime: number,
  ampScale: number,
  dt = FIXED_DT,
): BoatEvents {
  const events: BoatEvents = {};
  state.time += dt;
  state.invuln = Math.max(0, state.invuln - dt);

  if (state.wipeout > 0) {
    state.wipeout -= dt;
    state.steer += (0 - state.steer) * Math.min(1, 8 * dt);
    state.speed *= Math.exp(-2.4 * dt);
    state.boosting = false;
    state.roll += 2.4 * dt;
    state.pitch -= 1.1 * dt;
    if (state.wipeout <= 0) {
      state.wipeout = 0;
      const s = sampleWave(waves, state.x, state.z, waveTime, ampScale);
      state.y = s.y + DRAFT;
      state.vy = 0;
      state.pitch = 0;
      state.roll = 0;
      state.speed = 6;
      state.airborne = false;
      state.airTime = 0;
      state.upset = 0;
      state.invuln = 1.1;
      events.recovered = true;
    }
    return events;
  }

  const targetSteer = clamp(input.steer, -1, 1);
  state.steer += clamp(targetSteer - state.steer, -6 * dt, 6 * dt);
  const steer = state.steer;

  const wantBoost = input.boost && state.boostMeter > 0.5;
  state.boosting = wantBoost;
  if (wantBoost) state.boostMeter = Math.max(0, state.boostMeter - 26 * dt);
  else state.boostMeter = Math.min(100, state.boostMeter + 5 * dt);

  const speedFactor = clamp(Math.abs(state.speed) / 22, 0, 1);
  let yawRate = lerp(1.55, 0.72, speedFactor);
  if (state.airborne) yawRate *= 0.55;
  state.yaw -= steer * yawRate * dt;
  if (state.yaw > Math.PI) state.yaw -= Math.PI * 2;
  else if (state.yaw < -Math.PI) state.yaw += Math.PI * 2;

  const fx = Math.sin(state.yaw);
  const fz = Math.cos(state.yaw);
  const rx = -Math.cos(state.yaw);
  const rz = Math.sin(state.yaw);

  const probe = (f: number, r: number) =>
    sampleWave(waves, state.x + fx * f + rx * r, state.z + fz * f + rz * r, waveTime, ampScale);

  const bow = probe(PROBE_LEN, 0);
  const stern = probe(-PROBE_LEN, 0);
  // Local -x is starboard; local +x (port) sits at -right.
  const starboard = probe(0, PROBE_BEAM);
  const port = probe(0, -PROBE_BEAM);
  const center = probe(0, 0);
  const avgY = (bow.y + stern.y + port.y + starboard.y) / 4;
  const draft = DRAFT - 0.16 * speedFactor;
  const targetY = avgY + draft;

  if (!state.airborne) {
    // Spring-damper buoyancy: hull rides the displaced Gerstner surface.
    const K = 28;
    const C = 4.6;
    state.vy += (-K * (state.y - targetY) - C * state.vy) * dt;
    state.y += state.vy * dt;

    // Wave slope pushes the boat downhill and lets it surf a face.
    state.speed += G * (center.nx * fx + center.nz * fz) * 0.85 * dt;

    if (state.y - targetY > 0.3 && state.vy > 0.1) {
      state.airborne = true;
      state.airTime = 0;
    }

    const pitchTarget = Math.atan2(bow.y - stern.y, PROBE_LEN * 2);
    const rollTarget =
      Math.atan2(port.y - starboard.y, PROBE_BEAM * 2) + steer * 0.2 * speedFactor;
    state.pitch += (pitchTarget - state.pitch) * Math.min(1, 9 * dt);
    state.roll += (rollTarget - state.roll) * Math.min(1, 8 * dt);

    if (Math.abs(state.roll) > 0.95 || Math.abs(state.pitch) > 0.8) state.upset += dt;
    else state.upset = 0;
    if (state.upset > 0.45) {
      startWipeout(state, events);
      return events;
    }

    const throttle = 9.0 + (state.boosting ? 9.5 : 0);
    state.speed +=
      (throttle - 0.021 * state.speed * Math.abs(state.speed) - 0.12 * state.speed) * dt;
  } else {
    state.airTime += dt;
    state.vy -= G * 0.85 * dt;
    state.y += state.vy * dt;

    const pitchTarget = clamp(state.vy * 0.03, -0.35, 0.32) + (state.boosting ? -0.08 : 0);
    const rollTarget = steer * 0.35;
    state.pitch += (pitchTarget - state.pitch) * Math.min(1, 3.5 * dt);
    state.roll += (rollTarget - state.roll) * Math.min(1, 3.5 * dt);

    const waterY = center.y;
    if (state.y - draft <= waterY) {
      const impact = -state.vy;
      const airTime = state.airTime;
      state.y = waterY + draft;
      state.airborne = false;
      state.airTime = 0;
      // Surface height change along the heading (+ = descending ahead).
      const slope = center.nx * fx + center.nz * fz;
      const downhill = slope > 0.04;
      const uphill = slope < -0.05;
      const hard =
        impact > 11.5 || Math.abs(state.pitch) > 0.85 || Math.abs(state.roll) > 0.95;
      if (hard) {
        state.vy = 0;
        events.landed = { impact, airTime, clean: false, slope, perfect: false };
        startWipeout(state, events);
        return events;
      }
      state.vy = Math.max(0, state.vy * 0.15);
      const baseLoss = clamp((impact - 3.5) / 10, 0, 0.45);
      const loss = clamp(baseLoss * (uphill ? 1.6 : downhill ? 0.4 : 1), 0, 0.6);
      state.speed *= 1 - loss;
      const perfect = downhill && impact < 9.5;
      if (perfect) state.speed *= 1.06;
      events.landed = { impact, airTime, clean: true, slope, perfect };
      events.splashed = clamp(impact / 8, 0.3, 1.5);
      if (airTime > 0.35) {
        state.boostMeter = Math.min(100, state.boostMeter + (perfect ? 26 : 16));
      }
    }

    state.speed += ((state.boosting ? 2.0 : 0) - 0.02 * state.speed) * dt;
  }

  state.speed = Math.max(-4, state.speed);
  state.x += fx * state.speed * dt;
  state.z += fz * state.speed * dt;

  return events;
}
