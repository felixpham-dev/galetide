export interface VfxCues {
  bloomSpike: number;
  exposureBoost: number;
  whiteout: number;
}

export type VfxCueKind = keyof VfxCues;

export const VFX_CUE_CAPS: Record<VfxCueKind, number> = {
  bloomSpike: 0.6,
  exposureBoost: 0.25,
  whiteout: 0.16,
};

export const VFX_CUE_REDUCED_SCALE = 0.35;

export const VFX_CUE_REDUCED_CAPS: Record<VfxCueKind, number> = {
  bloomSpike: 0.21,
  exposureBoost: 0.0875,
  whiteout: 0.04,
};

export const VFX_CUE_DECAY_TAU: Record<VfxCueKind, number> = {
  bloomSpike: 0.16,
  exposureBoost: 0.2,
  whiteout: 0.075,
};

const KINDS: readonly VfxCueKind[] = ['bloomSpike', 'exposureBoost', 'whiteout'];
const ZERO_EPS = 0.001;

export function createVfxCues(): VfxCues {
  return { bloomSpike: 0, exposureBoost: 0, whiteout: 0 };
}

export function addCue(
  cues: VfxCues,
  kind: VfxCueKind,
  amount: number,
  reducedMotion = false,
): void {
  if (kind !== 'bloomSpike' && kind !== 'exposureBoost' && kind !== 'whiteout') return;
  if (!Number.isFinite(amount) || amount <= 0) return;
  const scale = reducedMotion ? VFX_CUE_REDUCED_SCALE : 1;
  const cap = reducedMotion ? VFX_CUE_REDUCED_CAPS[kind] : VFX_CUE_CAPS[kind];
  const current = Number.isFinite(cues[kind]) ? Math.max(0, cues[kind]) : 0;
  cues[kind] = Math.min(cap, current + amount * scale);
}

export function clampCuesReduced(cues: VfxCues): void {
  for (const kind of KINDS) {
    const current = cues[kind];
    cues[kind] = Number.isFinite(current) ? Math.max(0, Math.min(VFX_CUE_REDUCED_CAPS[kind], current)) : 0;
  }
}

export function stepCues(cues: VfxCues, dt: number): void {
  if (!Number.isFinite(dt) || dt <= 0) return;
  for (const kind of KINDS) {
    const current = cues[kind];
    if (!Number.isFinite(current) || current <= 0) {
      cues[kind] = 0;
      continue;
    }
    const next = current * Math.exp(-dt / VFX_CUE_DECAY_TAU[kind]);
    cues[kind] = next < ZERO_EPS ? 0 : next;
  }
}

export function resetCues(cues: VfxCues): void {
  cues.bloomSpike = 0;
  cues.exposureBoost = 0;
  cues.whiteout = 0;
}
