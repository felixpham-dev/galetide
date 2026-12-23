import type { WaveSet } from './waves.ts';

// Pure presentation weather shared by rain, FX drift, ocean scroll and cloth.
export interface StormField {
  dirX: number;
  dirZ: number;
  gust: number;
  speed: number;
  tempestMul: number;
  windX: number;
  windZ: number;
}

// Base scales reproduce the pre-storm-field rain (~6.8) and FX (~2.6) drift at storm 0.85.
export const STORM_RAIN_WIND_BASE = 6.5;
export const STORM_FX_WIND_BASE = 2.5;

export function sampleStormField(
  waves: Readonly<WaveSet>,
  time: number,
  storm: number,
  tempest: boolean,
): StormField {
  let sx = 0;
  let sz = 0;
  for (let i = 0; i < waves.dx.length; i++) {
    sx += waves.amp[i] * waves.dx[i];
    sz += waves.amp[i] * waves.dz[i];
  }
  const len = Math.hypot(sx, sz);
  const dirX = len > 1e-6 ? sx / len : 0;
  const dirZ = len > 1e-6 ? sz / len : 1;

  const rawPhase = waves.phase[0] ?? 0;
  const phase = Number.isFinite(rawPhase) ? rawPhase : 0;
  const rawT = Number.isFinite(time) ? time : 0;
  const t = Math.max(-1e6, Math.min(1e6, rawT));
  const gust = 1 + 0.14 * Math.sin(t * 0.77 + phase) + 0.06 * Math.sin(t * 1.93 + phase * 1.7);
  const s = Math.max(0, Math.min(1, Number.isFinite(storm) ? storm : 0));
  const tempestMul = tempest ? 1.3 : 1;
  const speed = (0.75 + 0.35 * s) * tempestMul * gust;

  return {
    dirX,
    dirZ,
    gust,
    speed,
    tempestMul,
    windX: dirX * speed,
    windZ: dirZ * speed,
  };
}
