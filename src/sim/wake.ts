import type { DuelQualityTier } from './duelSettings.ts';
import { WAVE_COUNT, type WaveSample, type WaveSet } from './waves.ts';

export const WAKE_LOD: Record<
  DuelQualityTier,
  { maxSamples: number; sampleInterval: number; maxAge: number; noiseOctaves: number }
> = {
  high: { maxSamples: 48, sampleInterval: 0.06, maxAge: 2.8, noiseOctaves: 2 },
  medium: { maxSamples: 32, sampleInterval: 0.07, maxAge: 2.1, noiseOctaves: 1 },
  low: { maxSamples: 18, sampleInterval: 0.08, maxAge: 1.35, noiseOctaves: 0 },
};

export const WAKE_SPEED_MIN = 1.5;
export const WAKE_SPEED_FULL = 11;
/** Local +z is the bow, so the stern sits at -15.5 along the heading. */
export const WAKE_STERN_OFFSET = -15.5;
export const WAKE_LIFT = 0.14;

export interface WakeSample {
  x: number;
  z: number;
  t: number;
  strength: number;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(lo: number, hi: number, v: number): number {
  const t = clamp01((v - lo) / (hi - lo));
  return t * t * (3 - 2 * t);
}

function normalizeTier(tier: DuelQualityTier): DuelQualityTier {
  return tier === 'high' || tier === 'medium' || tier === 'low' ? tier : 'low';
}

export function wakeStrength(speed: number): number {
  if (!Number.isFinite(speed) || speed <= WAKE_SPEED_MIN) return 0;
  return clamp01((speed - WAKE_SPEED_MIN) / (WAKE_SPEED_FULL - WAKE_SPEED_MIN));
}

export function wakeHalfWidth(age: number, maxAge: number, strength: number): number {
  const t = Number.isFinite(age) && Number.isFinite(maxAge) && maxAge > 0 ? clamp01(age / maxAge) : 0;
  const s = Number.isFinite(strength) ? clamp01(strength) : 0;
  return 1.8 + t * (4.2 + 1.6 * s);
}

export function wakeAlpha(age: number, maxAge: number, strength: number): number {
  if (!Number.isFinite(age) || !Number.isFinite(maxAge) || maxAge <= 0) return 0;
  const t = clamp01(age / maxAge);
  const s = Number.isFinite(strength) ? clamp01(strength) : 0;
  return clamp01((0.36 + 0.34 * s) * Math.pow(1 - t, 1.35));
}

export function waveChop(waves: WaveSet): number {
  let chop = 0;
  for (let i = 0; i < WAVE_COUNT; i++) {
    const wl = waves.wl[i];
    const q = waves.q[i];
    const amp = waves.amp[i];
    if (!Number.isFinite(wl) || wl <= 0 || !Number.isFinite(q) || !Number.isFinite(amp)) continue;
    chop += q * ((Math.PI * 2) / wl) * amp;
  }
  return Math.max(0.05, Number.isFinite(chop) ? chop : 0);
}

export function crestFactor(sample: Pick<WaveSample, 'jacobian'>, chop: number): number {
  if (!Number.isFinite(sample.jacobian) || !Number.isFinite(chop)) return 0;
  const c = Math.max(0.05, chop);
  return smoothstep(0.32, 0.92, clamp01((1 - sample.jacobian) / c));
}

export function wakeAliveFactor(dead: boolean, sinkT: number): number {
  if (!dead) return 1;
  const t = Number.isFinite(sinkT) ? Math.max(0, sinkT) : 0;
  return clamp01(1 - t / 0.5);
}

export class WakeHistory {
  private _tier: DuelQualityTier;
  // shortcut: capped array with O(n) splice/shift at cap <= 48; switch to a ring buffer only if cap grows large.
  private _points: WakeSample[] = [];

  constructor(tier: DuelQualityTier = 'low') {
    this._tier = normalizeTier(tier);
  }

  get tier(): DuelQualityTier {
    return this._tier;
  }

  get points(): readonly WakeSample[] {
    return this._points;
  }

  get maxSamples(): number {
    return WAKE_LOD[this._tier].maxSamples;
  }

  get maxAge(): number {
    return WAKE_LOD[this._tier].maxAge;
  }

  get interval(): number {
    return WAKE_LOD[this._tier].sampleInterval;
  }

  setTier(tier: DuelQualityTier): void {
    this._tier = normalizeTier(tier);
    const max = this.maxSamples;
    if (this._points.length > max) this._points.splice(0, this._points.length - max);
  }

  reset(): void {
    this._points.length = 0;
  }

  push(x: number, z: number, t: number, strength: number): boolean {
    if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(t)) return false;
    const s = Number.isFinite(strength) ? clamp01(strength) : 0;
    this._points.push({ x, z, t, strength: s });
    const max = this.maxSamples;
    if (this._points.length > max) this._points.splice(0, this._points.length - max);
    return true;
  }

  prune(time: number): number {
    if (!Number.isFinite(time)) return 0;
    const maxAge = this.maxAge;
    let removed = 0;
    while (this._points.length > 0 && time - this._points[0].t > maxAge) {
      this._points.shift();
      removed++;
    }
    return removed;
  }
}
