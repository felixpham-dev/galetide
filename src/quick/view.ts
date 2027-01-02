// Browser view adapter: GameView + perspective + FX for host and guest render frames.
import { GameView, type DuelCameraMode } from '../render/scene.ts';
import type { CountryFlagAtlas } from '../render/textures.ts';
import {
  extraRenderZones,
  hudModel,
  resultCopy,
  toRenderDuel,
  type HudModel,
  type LocalSlot,
  type ResultCopy,
} from '../render/perspective.ts';
import {
  PVP_AMP_SCALE,
  type PvpLightningZone,
  type PvpOutcome,
  type PvpOutcomeReason,
  type PvpSlot,
  type PvpState,
} from '../sim/pvp.ts';
import { makeDuelWaveSet, sampleWave, type WaveSet } from '../sim/waves.ts';
import { encodeEvent, type GuestSample, type WireEvent } from '../net/client.ts';
import type { SnapOutcome, SnapShip } from '../net/protocol.ts';
import type { ShipState } from '../sim/duelShared.ts';
import { ARENA_RADIUS } from '../sim/duelShared.ts';
import {
  DUEL_MOTION_KEY,
  DUEL_MUTE_KEY,
  DUEL_QUALITY_KEY,
  DUEL_SOUND_KEY,
  bootQuality,
  effectiveReduceMotion,
  parseMotionPref,
  parseMuted,
  parseQualityPref,
  parseSoundVolume,
  qualityPostfx,
  type DuelQualityTier,
} from '../sim/duelSettings.ts';

export const QUICK_MAX_DUEL_ASPECT = 1.84;

export interface QuickAudioSink {
  cannon(power?: number, dist?: number, double?: boolean): void;
  splash(impact?: number, dist?: number): void;
  hitWood(power?: number, dist?: number, rake?: boolean): void;
  reefHit(power?: number, dist?: number): void;
  lightningWarn(duration?: number): void;
  lightningStrike(dist?: number): void;
}

function readSoloPref(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Read-only solo sound/mute preferences for Quick audio; never written by /quick. */
export function readQuickAudioPrefs(): { volume: number; muted: boolean } {
  return {
    volume: parseSoundVolume(readSoloPref(DUEL_SOUND_KEY)),
    muted: parseMuted(readSoloPref(DUEL_MUTE_KEY)),
  };
}

const OUTCOME_REASONS: PvpOutcomeReason[] = ['sunk', 'timeout', 'surrender', 'disconnect', 'idle'];

function toOutcome(wire: SnapOutcome | null): PvpOutcome | null {
  if (!wire) return null;
  const winner: PvpSlot | null = wire.winner === 'host' ? 0 : wire.winner === 'guest' ? 1 : null;
  const reason = OUTCOME_REASONS.includes(wire.reason as PvpOutcomeReason) ? (wire.reason as PvpOutcomeReason) : 'timeout';
  return { winner, reason, tick: wire.tick };
}

function snapShipToShip(s: SnapShip, slot: PvpSlot): ShipState {
  return {
    side: slot === 0 ? 'player' : 'enemy',
    x: s.x,
    y: s.y,
    z: s.z,
    yaw: s.yaw,
    speed: s.speed,
    throttle: s.throttle,
    rudder: s.rudder,
    hull: s.hull,
    hullMax: 100,
    reloadPort: s.reloadPort,
    reloadStar: s.reloadStar,
    pitch: 0,
    roll: 0,
    dead: s.dead,
    sinkT: s.sinkT,
  };
}

export class QuickView {
  readonly view: GameView;
  readonly seed: number;
  readonly waves: WaveSet;
  localSlot: LocalSlot = 0;
  outcomeT = 0;
  private firedApplied = 0;
  private muzzleCues = 0;
  private doubleReloadPort = false;
  private doubleReloadStar = false;
  private doubleReloadPortArmed = false;
  private doubleReloadStarArmed = false;
  private lastFrame: PvpState | null = null;
  private zones: PvpLightningZone[] = [];
  private audio: QuickAudioSink | null = null;
  private flagAtlas: CountryFlagAtlas | null = null;
  private ownFlag: string | null = null;
  private rivalFlag: string | null = null;
  private ownCallsign = '';
  private rivalCallsign = '';
  private readonly mq: MediaQueryList;
  readonly qualityTier: DuelQualityTier;
  reducedMotion = false;

  constructor(canvas: HTMLCanvasElement, seed: number) {
    this.seed = seed;
    this.waves = makeDuelWaveSet(seed);
    this.view = new GameView(canvas, this.waves, seed, { maxDuelAspect: QUICK_MAX_DUEL_ASPECT });
    // Read solo quality preference read-only; never write solo keys from /quick.
    const coarse = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
    const lowCores = typeof navigator.hardwareConcurrency === 'number' && navigator.hardwareConcurrency > 0 && navigator.hardwareConcurrency <= 4;
    const tier = bootQuality(parseQualityPref(readSoloPref(DUEL_QUALITY_KEY)), {
      coarse,
      lowCores,
      canHigh: this.view.supportsHighPostfx(),
    });
    this.qualityTier = tier;
    this.view.enableDuel({ low: tier === 'low', postfx: qualityPostfx(tier) });
    this.view.setDuelQuality(tier);
    this.view.setDuelEnemyKind('duel');
    this.view.setDuelGhost(null);
    this.mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    this.applyComfort();
    try {
      this.mq.addEventListener('change', this.applyComfort);
    } catch {
      // older engines: no dynamic subscribe
    }
  }

  setAudio(sink: QuickAudioSink | null): void {
    this.audio = sink;
  }

  setIdentity(ownCallsign: string, rivalCallsign: string, ownFlag: string | null, rivalFlag: string | null): void {
    this.ownCallsign = ownCallsign;
    this.rivalCallsign = rivalCallsign;
    this.ownFlag = ownFlag;
    this.rivalFlag = rivalFlag;
    this.view.setDuelCountryFlags({ player: this.ownFlag, enemy: this.rivalFlag });
  }

  setFlagAtlas(atlas: CountryFlagAtlas | null): void {
    this.flagAtlas = atlas;
    this.view.setDuelFlagAtlas(atlas);
  }

  debugFx(queuedFx = 0): { firedApplied: number; muzzleCues: number; shells: number; queuedFx: number } {
    return Object.freeze({
      firedApplied: this.firedApplied,
      muzzleCues: this.muzzleCues,
      shells: this.lastFrame?.shells.length ?? 0,
      queuedFx,
    });
  }

  doubleReloadForSelf(): { port: boolean; star: boolean } {
    const frame = this.lastFrame;
    if (!frame) return { port: false, star: false };
    const self = frame.ships[this.localSlot === 0 ? 0 : 1];
    // Guest fired events can arrive a frame before the snapshot reload value; only clear after reload was seen >0.
    if (self.dead) {
      this.doubleReloadPort = this.doubleReloadStar = false;
      this.doubleReloadPortArmed = this.doubleReloadStarArmed = false;
      return { port: false, star: false };
    }
    if (self.reloadPort > 0) this.doubleReloadPortArmed = this.doubleReloadPortArmed || this.doubleReloadPort;
    else if (this.doubleReloadPortArmed) {
      this.doubleReloadPort = false;
      this.doubleReloadPortArmed = false;
    }
    if (self.reloadStar > 0) this.doubleReloadStarArmed = this.doubleReloadStarArmed || this.doubleReloadStar;
    else if (this.doubleReloadStarArmed) {
      this.doubleReloadStar = false;
      this.doubleReloadStarArmed = false;
    }
    return { port: this.doubleReloadPort, star: this.doubleReloadStar };
  }

  projectFoePoint(yOffset = 13): { x: number; y: number; visible: boolean; infront: boolean; distance: number; dead: boolean } | null {
    const frame = this.lastFrame;
    if (!frame) return null;
    const foe = frame.ships[this.localSlot === 0 ? 1 : 0];
    if (!foe) return null;
    const p = this.view.projectPoint(foe.x, foe.y + yOffset, foe.z);
    return { ...p, dead: foe.dead };
  }

  cameraBearingTo(x: number, z: number): number {
    return this.view.cameraBearingTo(x, z);
  }

  setCamera(mode: DuelCameraMode, lookYaw: number, zoom: number): void {
    this.view.setDuelCamera(mode, lookYaw, zoom);
  }

  debugIdentityFlags(): { player: string | null; enemy: string | null; atlas: boolean; ownCallsign: string; rivalCallsign: string } {
    return {
      player: this.ownFlag,
      enemy: this.rivalFlag,
      atlas: this.flagAtlas !== null,
      ownCallsign: this.ownCallsign,
      rivalCallsign: this.rivalCallsign,
    };
  }

  applyComfort = (): void => {
    const pref = parseMotionPref(readSoloPref(DUEL_MOTION_KEY));
    const reduced = effectiveReduceMotion(pref, this.mq.matches);
    this.reducedMotion = reduced;
    this.view.setDuelComfort(reduced, reduced ? 0 : 1);
  };

  reset(_seed: number, localSlot: LocalSlot, state: PvpState): void {
    this.localSlot = localSlot;
    this.outcomeT = 0;
    this.firedApplied = 0;
    this.muzzleCues = 0;
    this.doubleReloadPort = false;
    this.doubleReloadStar = false;
    this.doubleReloadPortArmed = false;
    this.doubleReloadStarArmed = false;
    this.lastFrame = state;
    this.zones = state.lightning.zones;
    this.view.resetCameraDuel(toRenderDuel(state, localSlot, 0));
    this.view.setDuelEnemyKind('duel');
    this.view.setDuelGhost(null);
  }

  private frameFromGuest(sample: GuestSample): PvpState {
    const ships: [ShipState, ShipState] = [snapShipToShip(sample.ships[0], 0), snapShipToShip(sample.ships[1], 1)];
    const self = sample.predictedSelf;
    if (self && !ships[1].dead && sample.offset.ttlMs > 0) {
      ships[1].x = self.x + sample.offset.x;
      ships[1].z = self.z + sample.offset.z;
      ships[1].yaw = self.yaw + sample.offset.yaw;
      ships[1].speed = self.speed;
    } else if (self && !ships[1].dead) {
      ships[1].x = self.x;
      ships[1].z = self.z;
      ships[1].yaw = self.yaw;
      ships[1].speed = self.speed;
    }
    for (const slot of [0, 1] as const) {
      const ship = ships[slot];
      ship.x = Math.max(-ARENA_RADIUS, Math.min(ARENA_RADIUS, ship.x));
      ship.z = Math.max(-ARENA_RADIUS, Math.min(ARENA_RADIUS, ship.z));
      ship.hull = Math.max(0, Math.min(100, ship.hull));
      ship.reloadPort = Math.max(0, Math.min(60, ship.reloadPort));
      ship.reloadStar = Math.max(0, Math.min(60, ship.reloadStar));
      ship.sinkT = Math.max(0, Math.min(10, ship.sinkT));
    }
    // cosmetic buoyancy always from the single world presentation tick
    const t = sample.tick / 60;
    for (const slot of [0, 1] as const) {
      const ship = ships[slot];
      if (!ship.dead) ship.y = sampleWave(this.waves, ship.x, ship.z, t, PVP_AMP_SCALE).y;
    }
    const shells = sample.shells.map((sh) => ({
      x: sh.x,
      y: sh.y,
      z: sh.z,
      vx: sh.vx,
      vy: sh.vy,
      vz: sh.vz,
      owner: sh.owner === 0 ? ('player' as const) : ('enemy' as const),
      damage: sh.damage,
      age: sh.age,
    }));
    return {
      seed: sample.seed,
      tick: sample.tick,
      rngState: { ship: [0, 0], hazards: 0, lightning: 0 },
      ships,
      shells,
      reefs: sample.reefs,
      lightning: { nextAtTick: null, nextGapTicks: 0, zones: sample.zones, roundsDone: 0 },
      outcome: toOutcome(sample.outcome),
      timeLeftMs: sample.timeLeftMs,
      reefCooldown: [0, 0],
    };
  }

  renderHost(state: PvpState, dtSeconds: number): void {
    this.updateSlot(this.localSlot);
    this.lastFrame = state;
    this.zones = state.lightning.zones;
    const rd = toRenderDuel(state, this.localSlot, this.outcomeT);
    const extra = extraRenderZones(state, this.localSlot)[0] ?? null;
    this.view.updateDuel(dtSeconds, rd, state.tick / 60, 0.85, PVP_AMP_SCALE, 0, false, extra);
  }

  renderGuest(sample: GuestSample, dtSeconds: number): void {
    this.updateSlot(this.localSlot);
    const frame = this.frameFromGuest(sample);
    this.lastFrame = frame;
    this.zones = frame.lightning.zones;
    const rd = toRenderDuel(frame, this.localSlot, this.outcomeT);
    const extra = extraRenderZones(frame, this.localSlot)[0] ?? null;
    this.view.updateDuel(dtSeconds, rd, sample.tick / 60, 0.85, PVP_AMP_SCALE, 0, false, extra);
  }

  setLocalSlot(slot: LocalSlot): void {
    if (slot === this.localSlot) return;
    this.localSlot = slot;
    if (this.lastFrame) this.view.resetCameraDuel(toRenderDuel(this.lastFrame, slot, this.outcomeT));
  }

  private updateSlot(slot: LocalSlot): void {
    if (slot !== this.localSlot) this.setLocalSlot(slot);
  }

  hud(frame: PvpState | null): HudModel | null {
    if (!frame) return null;
    return hudModel(frame, this.localSlot);
  }

  result(frame: PvpState | null): ResultCopy {
    return resultCopy(frame ? frame.outcome : null, this.localSlot);
  }

  applyHostEvents(events: { t: string }[], tick: number): number {
    const wire: WireEvent[] = [];
    for (const e of events) {
      try {
        wire.push(encodeEvent(e as never, tick));
      } catch {
        // ignore unknown host event shapes
      }
    }
    return this.applyWireEvents(wire, tick);
  }

  /** Apply wire events once; returns number of accepted events. */
  applyWireEvents(events: WireEvent[], renderTick: number): number {
    if (!this.lastFrame) return 0;
    const rd = toRenderDuel(this.lastFrame, this.localSlot, this.outcomeT);
    let applied = 0;
    let lightningShakenRound = -1;
    for (const e of events) {
      switch (e.k) {
        case 'fired': {
          const ship = e.slot === this.localSlot ? rd.player : rd.enemy;
          if (e.slot === this.localSlot && e.double) {
            if (e.side === 1) this.doubleReloadPort = true;
            else this.doubleReloadStar = true;
          }
          this.view.broadsideFx(ship, e.side, e.double);
          this.view.addShake(e.slot === this.localSlot ? 0.18 : 0.1);
          this.audio?.cannon(e.double ? 1 : 0.7, 0, e.double);
          this.firedApplied++;
          this.muzzleCues++;
          applied++;
          break;
        }
        case 'hit': {
          const target = e.targetSlot === this.localSlot ? rd.player : rd.enemy;
          this.view.woodHitFx(target, e.x, e.y, e.z, e.rake);
          this.audio?.hitWood(1, 0, e.rake);
          applied++;
          break;
        }
        case 'splash': {
          const selfShip = this.lastFrame.ships[this.localSlot];
          const near = Math.hypot(e.x - selfShip.x, e.z - selfShip.z) < 60;
          this.view.splashFx(e.x, e.y, e.z, near ? 1 : 0.8);
          this.audio?.splash(near ? 1 : 0.8, 0);
          applied++;
          break;
        }
        case 'reef': {
          const ship = e.slot === this.localSlot ? rd.player : rd.enemy;
          this.view.reefShipFx(ship, e.x, e.y, e.z);
          this.view.addShake(e.slot === this.localSlot ? 0.35 : 0.18);
          this.audio?.reefHit(1, 0);
          applied++;
          break;
        }
        case 'reefShellHit':
          this.view.reefShellFx(e.x, e.y, e.z);
          this.audio?.splash(0.5, 0);
          applied++;
          break;
        case 'lightningStrike': {
          const time = renderTick / 60;
          for (const zone of e.zones) {
            const y = sampleWave(this.waves, zone.x, zone.z, time, PVP_AMP_SCALE).y;
            this.view.lightningStrikeFx(zone.x, y, zone.z, zone.radius);
          }
          this.audio?.lightningStrike(0);
          if (lightningShakenRound !== e.round) {
            lightningShakenRound = e.round;
            this.view.addShake(e.hitSlots[this.localSlot] ? 0.7 : 0.35);
          }
          applied++;
          break;
        }
        case 'lightningWarn':
          this.audio?.lightningWarn();
          applied++;
          break;
      }
    }
    return applied;
  }

  getFrame(): PvpState | null {
    return this.lastFrame;
  }

  getZoneCount(): number {
    return this.zones.length;
  }

  getLayout(): ReturnType<GameView['getLayoutInfo']> {
    return this.view.getLayoutInfo();
  }

  projectRivalMast(): {
    x: number;
    y: number;
    visible: boolean;
    infront: boolean;
    distance: number;
    dead: boolean;
    sinkT: number;
  } | null {
    const frame = this.lastFrame;
    if (!frame) return null;
    const rival = frame.ships[this.localSlot === 0 ? 1 : 0];
    if (!rival) return null;
    const sink = rival.sinkT;
    const p = this.view.projectPoint(rival.x, rival.y + 30.4 - sink * sink * 24, rival.z);
    return {
      x: p.x,
      y: p.y,
      visible: p.visible,
      infront: p.infront,
      distance: p.distance,
      dead: rival.dead,
      sinkT: sink,
    };
  }

  debugFraming(): {
    aspect: number;
    fov: number;
    maxDuelAspect: number | null;
    horizontalSpanFactor: number;
    verticalSpanFactor: number;
    resizeCount: number;
    layout: ReturnType<GameView['getLayoutInfo']>;
    ships: { x: number; y: number; visible: boolean; infront: boolean }[];
    rivalMast: ReturnType<QuickView['projectRivalMast']>;
  } {
    const info = this.view.getDuelFramingInfo();
    const frame = this.lastFrame;
    const ships = frame
      ? frame.ships.map((s) => {
          const p = this.view.projectPoint(s.x, s.y, s.z);
          return { x: p.x, y: p.y, visible: p.visible, infront: p.infront };
        })
      : [];
    return { ...info, layout: this.view.getLayoutInfo(), ships, rivalMast: this.projectRivalMast() };
  }

  dispose(): void {
    try {
      this.mq.removeEventListener('change', this.applyComfort);
    } catch {
      // older engines: no listener API
    }
    this.audio = null;
    try {
      this.view.dispose();
    } catch {
      // ignore
    }
  }
}
