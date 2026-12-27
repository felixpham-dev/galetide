// Pure host/guest perspective helpers shared by the local PvP harness and O4.
// Never mutates ShipState.side; renderer-facing objects are cloned with presentation labels.
import { makeDuelWaveSet } from '../sim/waves.ts';
import { STANDARD_PLAYER_HANDLING, lowHullActive, type ShipSide, type ShipState } from '../sim/duelShared.ts';
import type { DuelState } from '../sim/duel.ts';
import { PVP_AMP_SCALE, type PvpLightningZone, type PvpOutcome, type PvpSlot, type PvpState } from '../sim/pvp.ts';

export type LocalSlot = PvpSlot;

export interface Perspective {
  localSlot: LocalSlot;
  localSide: ShipSide;
  selfSlot: LocalSlot;
  foeSlot: LocalSlot;
}

export function perspectiveFor(localSlot: LocalSlot): Perspective {
  return {
    localSlot,
    localSide: localSlot === 0 ? 'player' : 'enemy',
    selfSlot: localSlot,
    foeSlot: (1 - localSlot) as LocalSlot,
  };
}

/** Convert an authoritative slot into the renderer's presentation label. */
export function renderSideFor(localSlot: LocalSlot, slot: PvpSlot): ShipSide {
  return slot === localSlot ? 'player' : 'enemy';
}

export interface HudShipView {
  slot: PvpSlot;
  label: 'You' | 'Rival';
  hull: number;
  hullMax: number;
  reloadPort: number;
  reloadStar: number;
  speed: number;
  x: number;
  z: number;
  yaw: number;
  dead: boolean;
  lowHull: boolean;
}

export interface HudModel {
  localSlot: LocalSlot;
  self: HudShipView;
  foe: HudShipView;
  timeLeftMs: number;
  outcome: PvpOutcome | null;
}

function hudShip(ship: ShipState, slot: PvpSlot, label: 'You' | 'Rival'): HudShipView {
  return {
    slot,
    label,
    hull: ship.hull,
    hullMax: ship.hullMax,
    reloadPort: ship.reloadPort,
    reloadStar: ship.reloadStar,
    speed: ship.speed,
    x: ship.x,
    z: ship.z,
    yaw: ship.yaw,
    dead: ship.dead,
    lowHull: lowHullActive(ship),
  };
}

export function hudModel(state: PvpState, localSlot: LocalSlot): HudModel {
  const p = perspectiveFor(localSlot);
  return {
    localSlot,
    self: hudShip(state.ships[p.selfSlot], p.selfSlot, 'You'),
    foe: hudShip(state.ships[p.foeSlot], p.foeSlot, 'Rival'),
    timeLeftMs: state.timeLeftMs,
    outcome: state.outcome,
  };
}

export interface ResultCopy {
  kind: 'running' | 'win' | 'lose' | 'draw';
  title: string;
  detail: string;
}

export function resultCopy(outcome: PvpOutcome | null, localSlot: LocalSlot): ResultCopy {
  if (!outcome) return { kind: 'running', title: '', detail: '' };
  if (outcome.winner === null) {
    return {
      kind: 'draw',
      title: 'DRAW',
      detail: outcome.reason === 'sunk' ? 'BOTH SHIPS SUNK' : outcome.reason === 'timeout' ? 'TIME EXPIRED' : outcome.reason.toUpperCase(),
    };
  }
  const win = outcome.winner === localSlot;
  const detail =
    outcome.reason === 'sunk'
      ? win
        ? 'RIVAL SHIP SUNK'
        : 'YOUR SHIP SANK'
      : outcome.reason === 'timeout'
        ? 'TIME EXPIRED'
        : outcome.reason.toUpperCase();
  return { kind: win ? 'win' : 'lose', title: win ? 'VICTORY' : 'DEFEAT', detail };
}

const DUMMY_PRESET: DuelState['preset'] = {
  kind: 'duel',
  hull: 100,
  speed: 11,
  turn: 0,
  reload: 5,
  damage: 6,
  react: 0.9,
  minRange: 25,
  maxRange: 150,
  supportsDouble: true,
};

function cloneShip(ship: ShipState, side: ShipSide): ShipState {
  return {
    side,
    x: ship.x,
    y: ship.y,
    z: ship.z,
    yaw: ship.yaw,
    speed: ship.speed,
    throttle: ship.throttle,
    rudder: ship.rudder,
    hull: ship.hull,
    hullMax: ship.hullMax,
    reloadPort: ship.reloadPort,
    reloadStar: ship.reloadStar,
    pitch: ship.pitch,
    roll: ship.roll,
    dead: ship.dead,
    sinkT: ship.sinkT,
  };
}

/**
 * Renderer-facing view of a PvP state: self becomes renderer "player", foe becomes "enemy".
 * Sim state is untouched; caller supplies outcomeT (seconds since terminal) for sink fades.
 */
export function toRenderDuel(state: PvpState, localSlot: LocalSlot, outcomeT = 0): DuelState {
  const p = perspectiveFor(localSlot);
  const self = state.ships[p.selfSlot];
  const foe = state.ships[p.foeSlot];
  const primaryZone = primaryRenderZone(state, p.selfSlot);
  const renderZone = primaryZone
    ? {
        x: primaryZone.x,
        z: primaryZone.z,
        radius: primaryZone.radius,
        timer: primaryZone.timer,
        target: primaryZone.slot === p.selfSlot ? ('player' as const) : ('enemy' as const),
      }
    : null;
  // DuelState.outcome only models win/lose/null; the renderer uses any non-null as terminal.
  // Draws stay truthy here and are told apart by resultCopy() for the HUD/result card.
  const outcome = state.outcome
    ? state.outcome.winner === null || state.outcome.winner === p.selfSlot
      ? ('win' as const)
      : ('lose' as const)
    : null;
  return {
    t: state.tick / 60,
    runT: Math.max(0, state.tick - 90) / 60,
    grace: 0,
    waves: makeDuelWaveSet(state.seed),
    ampScale: PVP_AMP_SCALE,
    rnd: () => 0.5,
    player: cloneShip(self, 'player'),
    enemy: cloneShip(foe, 'enemy'),
    shells: state.shells.map((sh) => ({
      ...sh,
      owner: sh.owner === (p.localSlot === 0 ? 'player' : 'enemy') ? 'player' : 'enemy',
    })),
    outcome,
    outcomeT: state.outcome ? outcomeT : 0,
    ai: { state: 'approach', tick: 0, react: 0 },
    preset: DUMMY_PRESET,
    mods: { reloadMul: 1, turnMul: 1, firstHitHalf: false },
    playerCasual: false,
    hand: STANDARD_PLAYER_HANDLING,
    firstHitUsed: false,
    enemyFuse: -1,
    reefs: state.reefs,
    reefCooldown: [state.reefCooldown[p.selfSlot], state.reefCooldown[p.foeSlot]],
    lightning: { nextAt: Infinity, zone: renderZone, strikesDone: state.lightning.roundsDone, nextGap: 0 },
  };
}

/** Self zone first; a lone foe zone becomes primary so it is never drawn twice. */
function primaryRenderZone(state: PvpState, localSlot: LocalSlot): PvpLightningZone | null {
  const zones = state.lightning.zones;
  return zones.find((z) => z.slot === localSlot) ?? zones[0] ?? null;
}

export function extraRenderZones(state: PvpState, localSlot: LocalSlot = 0): PvpLightningZone[] {
  const primary = primaryRenderZone(state, localSlot);
  if (!primary) return [];
  return state.lightning.zones.filter((z) => z !== primary);
}
