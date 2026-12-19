import { mulberry32 } from './rng.ts';

export const G = 9.81;
export const WAVE_COUNT = 6;

export interface WaveSet {
  dx: Float32Array;
  dz: Float32Array;
  amp: Float32Array;
  wl: Float32Array;
  /** Gerstner steepness Q per wave. */
  q: Float32Array;
  phase: Float32Array;
}

export interface WaveSample {
  y: number;
  nx: number;
  ny: number;
  nz: number;
  /** Jacobian determinant of horizontal displacement; < 1 on crests, <= 0 on folds. */
  jacobian: number;
}

// Long, steep-free swell sized for 35 m tall ships (crests longer than the hull).
const DUEL_WL = [120, 80, 48, 30, 20, 13];
const DUEL_AMP = [1.7, 0.8, 0.45, 0.25, 0.14, 0.07];

export function makeDuelWaveSet(seed: number): WaveSet {
  const rnd = mulberry32(seed ^ 0x9e3779b9);
  const wind = (rnd() - 0.5) * 0.6;
  const set: WaveSet = {
    dx: new Float32Array(WAVE_COUNT),
    dz: new Float32Array(WAVE_COUNT),
    amp: new Float32Array(WAVE_COUNT),
    wl: new Float32Array(WAVE_COUNT),
    q: new Float32Array(WAVE_COUNT),
    phase: new Float32Array(WAVE_COUNT),
  };
  for (let i = 0; i < WAVE_COUNT; i++) {
    const spread = 0.25 + i * 0.14;
    const angle = wind + (rnd() - 0.5) * 2 * spread;
    set.dx[i] = Math.sin(angle);
    set.dz[i] = Math.cos(angle);
    set.amp[i] = DUEL_AMP[i] * (0.95 + rnd() * 0.1);
    set.wl[i] = DUEL_WL[i] * (0.95 + rnd() * 0.1);
    set.q[i] = 0.66 + rnd() * 0.08;
    set.phase[i] = rnd() * Math.PI * 2;
  }
  return set;
}

/**
 * Gerstner surface sampled at world (x, z). Horizontal displacement is inverted with
 * fixed-point iterations so the boat floats on the displaced surface, not the base grid.
 * `scale` multiplies wave amplitude (storm intensity) identically in shader and sim.
 */
export function sampleWave(set: WaveSet, x: number, z: number, t: number, scale = 1): WaveSample {
  let u = x;
  let v = z;

  for (let iter = 0; iter < 2; iter++) {
    let ox = 0;
    let oz = 0;
    for (let i = 0; i < WAVE_COUNT; i++) {
      const k = (Math.PI * 2) / set.wl[i];
      const w = Math.sqrt(G * k);
      const phi = k * (set.dx[i] * u + set.dz[i] * v) - w * t + set.phase[i];
      const c = Math.cos(phi);
      const qa = set.q[i] * set.amp[i] * scale;
      ox += qa * set.dx[i] * c;
      oz += qa * set.dz[i] * c;
    }
    u = x - ox;
    v = z - oz;
  }

  let y = 0;
  let dux = 1;
  let duy = 0;
  let duz = 0;
  let dvx = 0;
  let dvy = 0;
  let dvz = 1;
  let jxx = 1;
  let jzz = 1;
  let jxz = 0;

  for (let i = 0; i < WAVE_COUNT; i++) {
    const k = (Math.PI * 2) / set.wl[i];
    const w = Math.sqrt(G * k);
    const phi = k * (set.dx[i] * u + set.dz[i] * v) - w * t + set.phase[i];
    const c = Math.cos(phi);
    const s = Math.sin(phi);
    const amp = set.amp[i] * scale;
    const dx = set.dx[i];
    const dz = set.dz[i];
    const q = set.q[i];

    y += amp * s;
    const qak = q * amp * k * s;
    const yak = amp * k * c;

    jxx -= qak * dx * dx;
    jzz -= qak * dz * dz;
    jxz -= qak * dx * dz;

    dux -= qak * dx * dx;
    duy += yak * dx;
    duz -= qak * dx * dz;

    dvx -= qak * dx * dz;
    dvy += yak * dz;
    dvz -= qak * dz * dz;
  }

  // normal = normalize(dP/dv x dP/du) points up for a flat surface
  const nx = dvy * duz - dvz * duy;
  const ny = dvz * dux - dvx * duz;
  const nz = dvx * duy - dvy * dux;
  const len = Math.hypot(nx, ny, nz) || 1;

  return {
    y,
    nx: nx / len,
    ny: ny / len,
    nz: nz / len,
    jacobian: jxx * jzz - jxz * jxz,
  };
}
