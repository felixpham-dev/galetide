import { mulberry32 } from './rng.ts';
import type { DuelQualityTier } from './duelSettings.ts';

export type LightningMode = 'sky' | 'strike';

export interface LightningStrandPlan {
  start: readonly [number, number, number];
  end: readonly [number, number, number];
  seed: number;
  width: number;
  jitter: number;
  parentU: number;
  trunkSeed: number;
  branch: boolean;
}

export interface LightningPlan {
  mode: LightningMode;
  tier: DuelQualityTier;
  seed: number;
  segments: number;
  branches: number;
  flickerHz: number;
  trunkStart: readonly [number, number, number];
  trunkEnd: readonly [number, number, number];
  strands: LightningStrandPlan[];
}

export const LIGHTNING_LOD: Record<
  DuelQualityTier,
  { segments: number; branches: number; flickerHz: number }
> = {
  high: { segments: 16, branches: 3, flickerHz: 16 },
  medium: { segments: 12, branches: 2, flickerHz: 12 },
  low: { segments: 8, branches: 1, flickerHz: 9 },
};

export interface LightningPlanInput {
  mode: LightningMode;
  tier: DuelQualityTier;
  seed: number;
  start: readonly [number, number, number];
  end: readonly [number, number, number];
  spread: number;
  widthScale?: number;
}

const SKY_STYLE = { trunkWidth: 9, branchWidth: 4.5, trunkJitter: 55, branchJitter: 30 };
const STRIKE_STYLE = { trunkWidth: 1.3, branchWidth: 0.65, trunkJitter: 3.0, branchJitter: 1.8 };

function finite(v: number): number {
  return Number.isFinite(v) ? v : 0;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function buildLightningPlan(input: LightningPlanInput): LightningPlan {
  const mode: LightningMode = input.mode === 'sky' ? 'sky' : 'strike';
  const tier: DuelQualityTier =
    input.tier === 'high' || input.tier === 'medium' || input.tier === 'low' ? input.tier : 'low';
  const seed = Number.isFinite(input.seed) ? input.seed >>> 0 : 0;
  const start: readonly [number, number, number] = [finite(input.start[0]), finite(input.start[1]), finite(input.start[2])];
  const end: readonly [number, number, number] = [finite(input.end[0]), finite(input.end[1]), finite(input.end[2])];
  const spread = Number.isFinite(input.spread) ? Math.max(0, input.spread) : 0;
  const wsRaw = input.widthScale ?? 1;
  const ws = Number.isFinite(wsRaw) && wsRaw > 0 ? Math.min(4, wsRaw) : 1;
  const lod = LIGHTNING_LOD[tier];
  const style = mode === 'sky' ? SKY_STYLE : STRIKE_STYLE;
  const rnd = mulberry32((seed ^ (mode === 'sky' ? 0x6a09e667 : 0xbb67ae85)) >>> 0);

  const strands: LightningStrandPlan[] = [
    {
      start,
      end,
      seed,
      width: style.trunkWidth * ws,
      jitter: style.trunkJitter * ws,
      parentU: -1,
      trunkSeed: seed,
      branch: false,
    },
  ];

  const ax = end[0] - start[0];
  const ay = end[1] - start[1];
  const az = end[2] - start[2];
  const len = Math.hypot(ax, ay, az);
  const dirX = len > 1e-4 ? ax / len : 0;
  const dirY = len > 1e-4 ? ay / len : 1;
  const dirZ = len > 1e-4 ? az / len : 0;
  const hLen = Math.hypot(ax, az);
  const latX = hLen > 1e-4 ? -az / hLen : 1;
  const latZ = hLen > 1e-4 ? ax / hLen : 0;
  const minY = Math.min(start[1], end[1]);
  const maxY = Math.max(start[1], end[1]);
  const branchSpread = spread > 0 ? spread : len > 1e-4 ? 0 : 1;

  for (let i = 0; i < lod.branches; i++) {
    const base = 0.22 + ((i + 0.5) / lod.branches) * 0.56;
    const parentU = clamp(base + (rnd() - 0.5) * 0.08, 0.18, 0.82);
    const sx = start[0] + ax * parentU;
    const sy = start[1] + ay * parentU;
    const sz = start[2] + az * parentU;
    const side = (rnd() < 0.5 ? -1 : 1) * (i % 2 === 0 ? 1 : -1);
    const lateral = (0.35 + rnd() * 0.45) * branchSpread * side;
    const along =
      len > 1e-4
        ? len * (0.10 + rnd() * 0.20)
        : spread > 0
          ? Math.min(1, spread * 0.25)
          : 0;
    const tx = sx + latX * lateral + dirX * along;
    const ty = clamp(sy + dirY * along, minY, maxY);
    const tz = sz + latZ * lateral + dirZ * along;
    let branchSeed = ((rnd() * 0x100000000) ^ Math.imul(i + 1, 0x9e3779b9)) >>> 0;
    if (branchSeed === seed) branchSeed = (seed + 1) >>> 0;
    strands.push({
      start: [sx, sy, sz],
      end: [tx, ty, tz],
      seed: branchSeed,
      width: style.branchWidth * ws,
      jitter: style.branchJitter * ws,
      parentU,
      trunkSeed: seed,
      branch: true,
    });
  }

  return {
    mode,
    tier,
    seed,
    segments: lod.segments,
    branches: lod.branches,
    flickerHz: lod.flickerHz,
    trunkStart: start,
    trunkEnd: end,
    strands,
  };
}
