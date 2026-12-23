// Pure soft-particle depth math shared by the High-tier pipeline and selfcheck.
// Tiles match the atlas order in fx.ts.
export const SOFT_FX_LAYER = 1;

export const SOFT_DISTANCE_BY_TILE: readonly number[] = [
  0.3, // glow
  0.25, // star
  2.0, // smoke (also foam patches)
  1.8, // splash
  1.2, // ring
  0.2, // spark
  1.1, // flame
  0.2, // splinter
];

export function softDistanceForTile(tile: number): number {
  if (!Number.isFinite(tile)) return 0;
  const i = Math.round(tile);
  if (i < 0 || i >= SOFT_DISTANCE_BY_TILE.length) return 0;
  return SOFT_DISTANCE_BY_TILE[i];
}

export function sanitizeSoftCamera(near: number, far: number): { near: number; far: number } {
  if (Number.isFinite(near) && Number.isFinite(far) && near > 0 && far > near) return { near, far };
  return { near: 0.3, far: 5000 };
}

export function linearizeDepth(raw: number, near: number, far: number): number {
  if (!Number.isFinite(near) || !Number.isFinite(far) || near <= 0 || far <= near) return NaN;
  if (!Number.isFinite(raw)) return NaN;
  const r = Math.min(1, Math.max(0, raw));
  if (r <= 0) return near;
  if (r >= 1) return far;
  const ndc = r * 2 - 1;
  const denom = far + near - ndc * (far - near);
  if (denom <= 1e-6) return far;
  return (2 * near * far) / denom;
}

export function softParticleFade(
  fragDist: number,
  sceneRawDepth: number,
  near: number,
  far: number,
  softDistance: number,
): number {
  if (!Number.isFinite(softDistance) || softDistance <= 0) return 1;
  if (!Number.isFinite(fragDist)) return 1;
  const sceneDist = linearizeDepth(sceneRawDepth, near, far);
  if (!Number.isFinite(sceneDist)) return 1;
  const gap = sceneDist - fragDist;
  if (!Number.isFinite(gap)) return 1;
  if (gap <= 0) return 0;
  if (gap >= softDistance) return 1;
  const x = gap / softDistance;
  return x * x * (3 - 2 * x);
}
