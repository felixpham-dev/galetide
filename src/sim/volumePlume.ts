import type { DuelQualityTier } from './duelSettings.ts';

// Pure gating, envelope and noise-data helpers for the V7 High-only burning-ship volume plume.

export const PLUME_STEPS = 8;
export const PLUME_HULL_MAX = 38;
export const PLUME_RADIUS = 6.8;
export const PLUME_HEIGHT = 24;
export const PLUME_DECK_OFFSET = 2.0;
export const PLUME_SOFT_DISTANCE = 1.5;
export const PLUME_NOISE_SIZE = 32;
export const PLUME_FADE_IN = 0.18;
export const PLUME_FADE_OUT = 0.35;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function finiteOr(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

export function plumeGate(tier: unknown, softEnabled: unknown, available: unknown, failed: unknown): boolean {
  return (
    (tier as DuelQualityTier | unknown) === 'high' &&
    softEnabled === true &&
    available === true &&
    failed !== true
  );
}

export function plumeTargetIntensity(hull: unknown, dead: unknown, reduced: unknown): number {
  if (dead || typeof hull !== 'number' || !Number.isFinite(hull) || hull >= PLUME_HULL_MAX) return 0;
  const ramp = clamp((PLUME_HULL_MAX - hull) / 18, 0, 1);
  const base = 0.5 + 0.5 * ramp;
  return clamp(reduced ? base * 0.55 : base, 0, 1);
}

export function stepPlumeEnvelope(current: unknown, target: unknown, dt: unknown): number {
  const cur = clamp(finiteOr(current, 0), 0, 1);
  const tgt = clamp(finiteOr(target, 0), 0, 1);
  const safeDt = finiteOr(dt, 0);
  if (safeDt <= 0 || cur === tgt) return cur;
  const rate = tgt > cur ? 1 / PLUME_FADE_IN : 1 / PLUME_FADE_OUT;
  const step = Math.min(Math.abs(tgt - cur), rate * safeDt);
  return tgt > cur ? cur + step : cur - step;
}

export function fillPlumeNoise(data: Uint8Array, size: number = PLUME_NOISE_SIZE): void {
  const n = Number.isFinite(size) && size >= 1 ? Math.floor(size) : PLUME_NOISE_SIZE;
  const need = n * n * n * 4;
  if (data.length < need) return;
  // Tileable multi-octave value noise: crisp white noise in a 32^3 texture reads as
  // sand when ray-marched; coherent billows need smooth wrapped octaves.
  const hash = (x: number, y: number, z: number, ch: number): number => {
    let h = (0x9e3779b9 ^ Math.imul(ch + 1, 0x45d9f3b)) >>> 0;
    h = Math.imul(h ^ x, 0x27d4eb2d);
    h = Math.imul(h ^ y, 0x165667b1);
    h = Math.imul(h ^ z, 0x85ebca6b);
    h ^= h >>> 15;
    h = Math.imul(h, 0x2c1b3c6d);
    h ^= h >>> 12;
    h = Math.imul(h, 0x297a2d39);
    h ^= h >>> 15;
    return (h >>> 16) / 65535;
  };
  const wrap = (v: number, p: number): number => ((v % p) + p) % p;
  const lattice = (x: number, y: number, z: number, p: number, ch: number): number =>
    hash(wrap(x, p), wrap(y, p), wrap(z, p), ch);
  const fade = (t: number): number => t * t * (3 - 2 * t);
  const octave = (u: number, v: number, w: number, p: number, ch: number): number => {
    const x = u * p;
    const y = v * p;
    const z = w * p;
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const z0 = Math.floor(z);
    const fx = fade(x - x0);
    const fy = fade(y - y0);
    const fz = fade(z - z0);
    const c00 = lattice(x0, y0, z0, p, ch) * (1 - fx) + lattice(x0 + 1, y0, z0, p, ch) * fx;
    const c10 = lattice(x0, y0 + 1, z0, p, ch) * (1 - fx) + lattice(x0 + 1, y0 + 1, z0, p, ch) * fx;
    const c01 = lattice(x0, y0, z0 + 1, p, ch) * (1 - fx) + lattice(x0 + 1, y0, z0 + 1, p, ch) * fx;
    const c11 = lattice(x0, y0 + 1, z0 + 1, p, ch) * (1 - fx) + lattice(x0 + 1, y0 + 1, z0 + 1, p, ch) * fx;
    const c0 = c00 * (1 - fy) + c10 * fy;
    const c1 = c01 * (1 - fy) + c11 * fy;
    return c0 * (1 - fz) + c1 * fz;
  };
  const channels: readonly (readonly [number, number][])[] = [
    [[4, 0.62], [8, 0.38]],
    [[4, 0.6], [8, 0.4]],
    [[3, 0.6], [6, 0.4]],
    [[2, 0.6], [4, 0.4]],
  ];
  let o = 0;
  for (let z = 0; z < n; z++) {
    const w = (z + 0.5) / n;
    for (let y = 0; y < n; y++) {
      const v = (y + 0.5) / n;
      for (let x = 0; x < n; x++) {
        const u = (x + 0.5) / n;
        for (let ch = 0; ch < 4; ch++) {
          let val = 0;
          for (const [period, weight] of channels[ch]) val += octave(u, v, w, period, ch) * weight;
          const byte = Math.max(0, Math.min(255, Math.round((0.5 + (val - 0.5) * 1.5) * 255)));
          data[o + ch] = byte;
        }
        o += 4;
      }
    }
  }
}
