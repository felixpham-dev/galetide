import type { DuelQualityTier } from './duelSettings.ts';

// Pure sizing, LOD and envelope math for the V6 splash crown / shockwave mesh.
// No Three/DOM imports so scripts/selfcheck.ts can test it directly.

export type ImpactKind = 'strike' | 'explosion';

export interface ImpactLod {
  segments: number;
  crownRows: number;
}

export const IMPACT_LOD: Record<DuelQualityTier, ImpactLod> = {
  high: { segments: 32, crownRows: 4 },
  medium: { segments: 20, crownRows: 3 },
  low: { segments: 12, crownRows: 2 },
};

export const IMPACT_CROWN_POOL = 2;
export const IMPACT_RING_POOL = 2;
export const IMPACT_RING_RADIAL_ROWS = 2;

export interface ImpactParams {
  kind: ImpactKind;
  radius: number;
  baseRadius: number;
  height: number;
  ringStart: number;
  ringEnd: number;
  ringWidth: number;
  crownLife: number;
  ringLife: number;
  lobes: number;
  crownAlpha: number;
  ringAlpha: number;
  tint: readonly [number, number, number];
}

export interface CrownEnvelope {
  rise: number;
  radiusScale: number;
  alpha: number;
}

export interface RingEnvelope {
  expand: number;
  alpha: number;
}

export interface RecycleCandidate {
  active: boolean;
  order: number;
}

/** First inactive slot, else the active slot with the oldest spawn order; -1 when empty. */
export function pickRecycleSlot(candidates: readonly RecycleCandidate[]): number {
  if (candidates.length === 0) return -1;
  let oldest = 0;
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    if (!c.active) return i;
    if (c.order < candidates[oldest].order) oldest = i;
  }
  return oldest;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function finiteOr(v: number, fallback: number): number {
  return Number.isFinite(v) ? v : fallback;
}

function clampProgress(progress: unknown): number {
  return typeof progress === 'number' && Number.isFinite(progress) ? clamp(progress, 0, 1) : 0;
}

function smoothstep(lo: number, hi: number, x: number): number {
  const t = clamp((x - lo) / (hi - lo), 0, 1);
  return t * t * (3 - 2 * t);
}

export function impactLod(tier: unknown): ImpactLod {
  return tier === 'high' || tier === 'medium' || tier === 'low' ? IMPACT_LOD[tier] : IMPACT_LOD.low;
}

export function impactParams(kind: unknown, radius: unknown): ImpactParams {
  const k: ImpactKind = kind === 'explosion' ? 'explosion' : 'strike';
  const raw = typeof radius === 'number' && Number.isFinite(radius) ? radius : k === 'explosion' ? 35 : 12;
  const r = clamp(raw, 4, 120);
  if (k === 'explosion') {
    const ringEnd = clamp(0.95 * r, 7, 45);
    return {
      kind: k,
      radius: r,
      baseRadius: clamp(0.26 * r, 4.5, 18),
      height: clamp(0.42 * r, 8, 30),
      ringStart: Math.min(2.5, ringEnd * 0.25),
      ringEnd,
      ringWidth: clamp(1.0 + 0.05 * r, 1.2, 3.5),
      crownLife: 1.05,
      ringLife: 1.35,
      lobes: 9,
      crownAlpha: 0.62,
      ringAlpha: 0.7,
      tint: [1.22, 1.05, 0.86],
    };
  }
  const ringEnd = clamp(1.15 * r, 8, 30);
  return {
    kind: 'strike',
    radius: r,
    baseRadius: clamp(0.4 * r, 3.5, 12),
    height: clamp(0.9 * r, 7, 24),
    ringStart: Math.min(2.5, ringEnd * 0.25),
    ringEnd,
    ringWidth: clamp(1.0 + 0.05 * r, 1.2, 3.5),
    crownLife: 0.85,
    ringLife: 1.1,
    lobes: 7,
    crownAlpha: 0.72,
    ringAlpha: 0.78,
    tint: [0.95, 1.18, 1.32],
  };
}

export function crownEnvelope(progress: unknown): CrownEnvelope {
  const p = clampProgress(progress);
  const s = Math.sin(Math.PI * p);
  const rise = Math.pow(s > 0 ? s : 0, 0.65);
  return {
    rise: finiteOr(rise, 0),
    radiusScale: 0.78 + 0.42 * p,
    alpha: smoothstep(0, 0.07, p) * (1 - smoothstep(0.68, 1, p)),
  };
}

export function ringEnvelope(progress: unknown): RingEnvelope {
  const p = clampProgress(progress);
  return {
    expand: 1 - Math.pow(1 - p, 2.2),
    alpha: smoothstep(0, 0.06, p) * (1 - smoothstep(0.45, 1, p)),
  };
}

export function reducedImpact(reduced: unknown): { height: number; alpha: number } {
  return reduced ? { height: 0.55, alpha: 0.5 } : { height: 1, alpha: 1 };
}
