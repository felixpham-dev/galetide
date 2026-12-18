// Pure run progression data and helpers for the Ladder run mode (no DOM).
import type { DuelOptions, EnemyKind, PlayerMods } from './duel.ts';

export type RefitId = 'quick_powder' | 'plated_hull' | 'sharp_helm';

export interface RunStage {
  id: string;
  enemyKind: EnemyKind;
  title: string;
  captain: string;
  shipName: string;
  intro: string;
  win: string;
  loss: string;
}

export interface RefitDef {
  id: RefitId;
  name: string;
  desc: string;
}

export const RUN_STAGES: readonly RunStage[] = [
  {
    id: 'cinder',
    enemyKind: 'cinder',
    title: 'FIRESHIP',
    captain: 'Capt. Corvin Ash',
    shipName: 'Redhowl',
    intro: 'Redhowl is packed with powder and will rush to light her fuse. Sink her before she closes.',
    win: 'Redhowl burns down to the waterline. Stage cleared.',
    loss: 'Her fuse catches first, and her blast takes you down with her.',
  },
  {
    id: 'longtom',
    enemyKind: 'longtom',
    title: 'MORTAR KETCH',
    captain: 'Capt. Mirela Vane',
    shipName: 'Long Tom',
    intro: 'Long Tom likes to fight at long range, and her guns cannot reach inside 100m. Close in and make her fight up close.',
    win: 'You slip under her arcs and Long Tom falls silent.',
    loss: 'Her mortars find the range and walk shells across your deck.',
  },
  {
    id: 'barnacle',
    enemyKind: 'barnacle',
    title: 'IRONCLAD',
    captain: 'Capt. Tobias Grieve',
    shipName: 'Barnacle',
    intro: 'Barnacle is slow and heavily armoured, never crosses, and hits hard on a slow reload. Hit her during the reload and rake her decks.',
    win: "Barnacle's iron plates split at last. The run is yours.",
    loss: 'One iron broadside is all Barnacle needs. Your run ends here.',
  },
];

export const REFITS: readonly RefitDef[] = [
  { id: 'quick_powder', name: 'QUICK POWDER', desc: 'Reload −15%' },
  { id: 'plated_hull', name: 'PLATED HULL', desc: 'First hit −50%' },
  { id: 'sharp_helm', name: 'SHARP HELM', desc: 'Turn +25%' },
];

export const REPAIR_AMOUNT = 25;
export const RUN_BEST_KEY = 'galetide.run.best';
export const RUN_STREAK_KEY = 'galetide.run.streak';
export const RUN_LENGTH: number = RUN_STAGES.length;

export function applyRefit(mods: PlayerMods, id: RefitId): PlayerMods {
  switch (id) {
    case 'quick_powder':
      return { ...mods, reloadMul: mods.reloadMul * 0.85 };
    case 'plated_hull':
      return { ...mods, firstHitHalf: true };
    case 'sharp_helm':
      return { ...mods, turnMul: mods.turnMul * 1.25 };
    default:
      return { ...mods };
  }
}

export function applyRepair(hull: number): number {
  const base = Number.isNaN(hull) ? 0 : hull;
  return Math.min(100, Math.max(0, base + REPAIR_AMOUNT));
}

export function stageDuelOptions(stageIndex: number, hull: number, mods: PlayerMods): DuelOptions {
  const i = Number.isFinite(stageIndex) ? Math.max(0, Math.min(RUN_LENGTH - 1, Math.trunc(stageIndex))) : 0;
  const stage = RUN_STAGES[i];
  const reloadMul = Number.isFinite(mods.reloadMul) ? mods.reloadMul : 1;
  const turnMul = Number.isFinite(mods.turnMul) ? mods.turnMul : 1;
  return {
    enemyKind: stage.enemyKind,
    playerHull: Number.isFinite(hull) ? Math.max(1, Math.min(100, hull)) : 100,
    playerMods: { ...mods, reloadMul, turnMul },
    hazards: true,
  };
}

export function stageSeed(seed: number, stageIndex: number): number {
  return (seed + stageIndex * 7919) >>> 0;
}
