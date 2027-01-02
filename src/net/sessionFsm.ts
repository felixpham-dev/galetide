import { DEFAULT_CONFIG, RULESET_HASH, type NetConfig } from './config.ts';
import type { OutcomeReason, OutcomeWinner, RoomRole } from './protocol.ts';

export type SessionPhase =
  | 'idle'
  | 'preflight'
  | 'connecting'
  | 'queued'
  | 'matched'
  | 'roomConnecting'
  | 'countdown'
  | 'racing'
  | 'sinking'
  | 'result';

export type QuickErrorCode =
  | 'version_mismatch'
  | 'relay_unavailable'
  | 'queue_timeout'
  | 'room_timeout'
  | 'peer_left'
  | 'peer_idle'
  | 'disconnected'
  | 'surrender'
  | 'oversize'
  | 'rate_limited'
  | 'token_expired'
  | 'network'
  | 'busy'
  | 'cooldown'
  | 'daily_limit'
  | 'interrupted';

export type TimerId =
  | 'connect'
  | 'poll'
  | 'ghostOffer'
  | 'queueEnd'
  | 'countdown'
  | 'snapshotWarn'
  | 'peerLost'
  | 'idleWarn'
  | 'idleConcede'
  | 'requeueCooldown'
  | 'matched';

export interface SessionOutcome {
  result: 'victory' | 'defeat' | 'draw';
  winner: OutcomeWinner;
  reason: OutcomeReason;
  tick: number;
}

export interface SessionState {
  phase: SessionPhase;
  attemptId: number;
  role: RoomRole | null;
  region: string | null;
  error: QuickErrorCode | null;
  outcome: SessionOutcome | null;
  resultAt: number | null;
  timers: Partial<Record<TimerId, number>>;
  queueStartedAt: number | null;
  matchStartedAt: number | null;
  pollsSent: number;
  cooldownUntil?: number | null;
  timerGen?: Partial<Record<TimerId, number>>;
}

export type SessionEffect =
  | { t: 'connectLobby'; attemptId: number }
  | { t: 'closeLobby' }
  | { t: 'sendLobby'; msg: unknown }
  | { t: 'roomCredentials'; payload: unknown }
  | { t: 'connectRoom'; role: RoomRole }
  | { t: 'closeRoom'; bye?: boolean }
  | { t: 'sendRoom'; msg: unknown }
  | { t: 'armTimer'; id: TimerId; delayMs: number; deadlineAt: number; gen?: number }
  | { t: 'cancelTimer'; id: TimerId }
  | { t: 'notify'; code: QuickErrorCode }
  | { t: 'ui'; screen: string };

export type SessionEvent =
  | { t: 'enter' }
  | { t: 'preflightOk' }
  | { t: 'preflightFail'; code?: QuickErrorCode }
  | { t: 'startSearch'; healthOk?: boolean }
  | { t: 'lobbyConnected'; attemptId?: number; region?: string }
  | { t: 'lobbyError'; code?: QuickErrorCode; closeCode?: number; attemptId?: number }
  | { t: 'matched'; role: RoomRole; region?: string; matched?: unknown; attemptId?: number }
  | { t: 'openRoom'; attemptId?: number }
  | { t: 'roomOpened'; attemptId?: number }
  | { t: 'peerJoined'; attemptId?: number }
  | { t: 'guestReady'; startMsg: unknown; attemptId?: number }
  | { t: 'startReceived'; attemptId?: number; countdownMs?: number }
  | { t: 'interrupt'; attemptId?: number }
  | { t: 'timerFired'; id: TimerId; attemptId?: number; gen?: number }
  | { t: 'cancel'; attemptId?: number }
  | { t: 'leave'; attemptId?: number }
  | { t: 'surrender'; attemptId?: number }
  | { t: 'pagehide'; attemptId?: number }
  | { t: 'peerLeft'; attemptId?: number }
  | { t: 'socketClosed'; attemptId?: number; closeCode?: number }
  | { t: 'roomError'; code?: QuickErrorCode; attemptId?: number; closeCode?: number }
  | { t: 'finishReceived'; winner: OutcomeWinner; reason: OutcomeReason; tick: number; attemptId?: number }
  | { t: 'sinkDone'; attemptId?: number }
  | { t: 'snapshotReceived'; attemptId?: number }
  | { t: 'peerInputSeen'; attemptId?: number }
  | { t: 'requeue'; attemptId?: number };

export interface NetDebugMetrics {
  queueMs?: number;
  rttMs?: number;
  tick?: number;
  snapAgeMs?: number;
  inputs?: number;
  drops?: number;
}

export interface NetDebug {
  phase: SessionPhase;
  role: RoomRole | null;
  region: string | null;
  queueMs: number;
  rttMs: number;
  tick: number;
  snapAgeMs: number;
  inputs: number;
  drops: number;
  lastError: QuickErrorCode | null;
}

export function initialSessionState(): SessionState {
  return {
    phase: 'idle',
    attemptId: 0,
    role: null,
    region: null,
    error: null,
    outcome: null,
    resultAt: null,
    timers: {},
    queueStartedAt: null,
    matchStartedAt: null,
    pollsSent: 0,
    cooldownUntil: null,
    timerGen: {},
  };
}

export function mapCloseCode(code: number): QuickErrorCode {
  switch (code) {
    case 4001:
      return 'version_mismatch';
    case 4004:
      return 'rate_limited';
    case 1009:
      return 'oversize';
    case 1013:
    case 4002:
      return 'busy';
    case 4003:
    case 1011:
    case 1000:
      return 'network';
    case 1012:
    case 503:
      return 'relay_unavailable';
    case 409:
      return 'busy';
    case 429:
      return 'rate_limited';
    case 401:
    case 403:
      return 'token_expired';
    default:
      return 'network';
  }
}

export function guestCountdownMsForRtt(rttMs: number, countdownMs: number): number {
  if (!Number.isFinite(countdownMs) || countdownMs <= 0) return 0;
  if (!Number.isFinite(rttMs) || rttMs <= 0) return countdownMs;
  return Math.max(0, Math.min(countdownMs, countdownMs - Math.round(rttMs / 2)));
}

function cloneState(state: SessionState): SessionState {
  return {
    ...state,
    timers: { ...state.timers },
    timerGen: { ...(state.timerGen ?? {}) },
    outcome: state.outcome ? { ...state.outcome } : null,
  };
}

function makeOutcome(role: RoomRole | null, winner: OutcomeWinner, reason: OutcomeReason, tick: number): SessionOutcome {
  const result: SessionOutcome['result'] = winner === 'draw' ? 'draw' : winner === role ? 'victory' : 'defeat';
  return { result, winner, reason, tick };
}

function concedeOutcome(role: RoomRole | null, reason: OutcomeReason): SessionOutcome {
  const winner: OutcomeWinner = role === 'guest' ? 'host' : 'guest';
  return makeOutcome(role, winner, reason, 0);
}

export function reduceSession(
  state: SessionState,
  event: SessionEvent,
  now: number,
  cfg: NetConfig = DEFAULT_CONFIG,
): { state: SessionState; effects: SessionEffect[] } {
  const effects: SessionEffect[] = [];
  const next = cloneState(state);
  const timers = next.timers;

  const evAttempt = (event as { attemptId?: number }).attemptId;
  if (evAttempt !== undefined && evAttempt !== state.attemptId) {
    return { state, effects: [] };
  }

  const arm = (id: TimerId, deadlineAt: number): void => {
    if (timers[id] !== undefined) effects.push({ t: 'cancelTimer', id });
    const gen = (next.timerGen?.[id] ?? 0) + 1;
    if (!next.timerGen) next.timerGen = {};
    next.timerGen[id] = gen;
    timers[id] = deadlineAt;
    effects.push({ t: 'armTimer', id, delayMs: Math.max(0, deadlineAt - now), deadlineAt, gen });
  };
  const cancel = (id: TimerId): void => {
    if (timers[id] !== undefined) {
      delete timers[id];
      effects.push({ t: 'cancelTimer', id });
    }
  };
  const reset = (id: TimerId, deadlineAt: number): void => {
    cancel(id);
    arm(id, deadlineAt);
  };
  const clearAll = (): void => {
    for (const id of Object.keys(timers) as TimerId[]) {
      delete timers[id];
      effects.push({ t: 'cancelTimer', id });
    }
  };
  const toPreflight = (
    error: QuickErrorCode | null,
    opts: { closeLobby?: boolean; closeRoom?: boolean; notify?: QuickErrorCode } = {},
  ): void => {
    next.phase = 'preflight';
    next.attemptId = state.attemptId + 1;
    next.error = error;
    next.outcome = null;
    next.resultAt = null;
    next.role = null;
    next.queueStartedAt = null;
    next.matchStartedAt = null;
    next.pollsSent = 0;
    clearAll();
    if (opts.closeLobby) effects.push({ t: 'closeLobby' });
    if (opts.closeRoom) effects.push({ t: 'closeRoom' });
    if (opts.notify) effects.push({ t: 'notify', code: opts.notify });
  };
  const concede = (reason: OutcomeReason): void => {
    next.outcome = concedeOutcome(next.role, reason);
    next.phase = 'sinking';
    clearAll();
    effects.push({ t: 'ui', screen: 'sinking' });
  };
  const isPreRace = (phase: SessionPhase): boolean =>
    phase === 'connecting' ||
    phase === 'queued' ||
    phase === 'matched' ||
    phase === 'roomConnecting' ||
    phase === 'countdown';
  const cancelPreRace = (notify?: QuickErrorCode): void => {
    const phase = next.phase;
    const closeLobby = phase === 'connecting' || phase === 'queued' || phase === 'matched';
    const closeRoom = phase === 'matched' || phase === 'roomConnecting' || phase === 'countdown';
    toPreflight(notify ?? null, {
      closeLobby,
      closeRoom,
      ...(notify ? { notify } : {}),
    });
  };

  if (event.t === 'timerFired') {
    if (event.gen !== undefined && event.gen !== (next.timerGen?.[event.id] ?? 0)) {
      return { state, effects: [] };
    }
    const deadline = timers[event.id];
    if (deadline === undefined || now < deadline) return { state, effects: [] };
    delete timers[event.id];
    if (event.id === 'connect') {
      if (next.phase === 'connecting') toPreflight('network', { closeLobby: true, notify: 'network' });
      else if (next.phase === 'roomConnecting') toPreflight('room_timeout', { closeRoom: true, notify: 'room_timeout' });
      return { state: next, effects };
    }
    if (event.id === 'matched' && next.phase === 'matched') {
      toPreflight('room_timeout', { closeRoom: true, notify: 'room_timeout' });
      return { state: next, effects };
    }
    if (event.id === 'poll' && next.phase === 'queued') {
      if (next.pollsSent >= cfg.maxQueuePolls) return { state: next, effects };
      next.pollsSent += 1;
      effects.push({ t: 'sendLobby', msg: { v: 1, t: 'poll' } });
      const qs = next.queueStartedAt ?? now;
      if (next.pollsSent < cfg.maxQueuePolls && now < qs + cfg.clientEndMs) {
        const nextPoll = qs + (next.pollsSent + 1) * cfg.relaxAfterMs;
        arm('poll', Math.max(now, nextPoll));
      }
      return { state: next, effects };
    }
    if (event.id === 'ghostOffer' && next.phase === 'queued') {
      effects.push({ t: 'ui', screen: 'ghostOffer' });
      return { state: next, effects };
    }
    if (event.id === 'queueEnd' && next.phase === 'queued') {
      toPreflight('queue_timeout', { closeLobby: true, notify: 'queue_timeout' });
      return { state: next, effects };
    }
    if (event.id === 'countdown' && next.phase === 'countdown') {
      next.phase = 'racing';
      next.matchStartedAt = now;
      if (next.role === 'guest') {
        arm('snapshotWarn', now + cfg.snapshotWatchdogMs);
        arm('peerLost', now + cfg.peerLostMs);
      } else {
        arm('idleWarn', now + cfg.idleWarnMs);
        arm('idleConcede', now + cfg.idleConcedeMs);
      }
      effects.push({ t: 'ui', screen: 'racing' });
      return { state: next, effects };
    }
    if (next.phase === 'racing') {
      if (event.id === 'snapshotWarn' && next.role === 'guest') {
        effects.push({ t: 'notify', code: 'peer_idle' });
        return { state: next, effects };
      }
      if (event.id === 'peerLost' && next.role === 'guest') {
        toPreflight('disconnected', { closeRoom: true, notify: 'disconnected' });
        return { state: next, effects };
      }
      if (event.id === 'idleWarn' && next.role === 'host') {
        effects.push({ t: 'notify', code: 'peer_idle' });
        return { state: next, effects };
      }
      if (event.id === 'idleConcede' && next.role === 'host') {
        next.outcome = makeOutcome(next.role, 'host', 'idle', 0);
        next.phase = 'sinking';
        clearAll();
        effects.push({ t: 'ui', screen: 'sinking' });
        return { state: next, effects };
      }
    }
    return { state: next, effects };
  }

  switch (event.t) {
    case 'enter': {
      if (next.phase === 'idle') next.phase = 'preflight';
      return { state: next, effects };
    }
    case 'preflightOk': {
      if (next.phase === 'preflight') next.error = null;
      return { state: next, effects };
    }
    case 'preflightFail': {
      if (next.phase === 'preflight') {
        next.error = event.code ?? 'network';
        effects.push({ t: 'notify', code: next.error });
      }
      return { state: next, effects };
    }
    case 'startSearch': {
      if (next.phase !== 'preflight') return { state: next, effects };
      if (event.healthOk === false) {
        next.error = 'relay_unavailable';
        effects.push({ t: 'notify', code: 'relay_unavailable' });
        return { state: next, effects };
      }
      if (next.cooldownUntil != null && now < next.cooldownUntil) {
        effects.push({ t: 'notify', code: 'cooldown' });
        return { state: next, effects };
      }
      next.cooldownUntil = null;
      next.phase = 'connecting';
      next.attemptId = state.attemptId + 1;
      next.role = null;
      next.error = null;
      next.outcome = null;
      next.resultAt = null;
      next.queueStartedAt = null;
      next.matchStartedAt = null;
      next.pollsSent = 0;
      clearAll();
      arm('connect', now + cfg.roomConnectTimeoutMs);
      effects.push({ t: 'connectLobby', attemptId: next.attemptId });
      return { state: next, effects };
    }
    case 'lobbyConnected': {
      if (next.phase !== 'connecting') return { state: next, effects };
      next.phase = 'queued';
      next.queueStartedAt = now;
      next.pollsSent = 0;
      if (event.region !== undefined) next.region = event.region;
      cancel('connect');
      arm('poll', now + cfg.relaxAfterMs);
      arm('ghostOffer', now + cfg.ghostOfferMs);
      arm('queueEnd', now + cfg.clientEndMs);
      effects.push({ t: 'sendLobby', msg: { v: 1, t: 'hello', rulesetHash: RULESET_HASH } });
      return { state: next, effects };
    }
    case 'lobbyError': {
      if (next.phase !== 'connecting' && next.phase !== 'queued') return { state: next, effects };
      const code = event.code ?? (event.closeCode !== undefined ? mapCloseCode(event.closeCode) : 'network');
      toPreflight(code, { closeLobby: true, notify: code });
      return { state: next, effects };
    }
    case 'matched': {
      if (next.phase !== 'queued') return { state: next, effects };
      next.phase = 'matched';
      next.role = event.role;
      if (event.region !== undefined) next.region = event.region;
      if (event.matched !== undefined) effects.push({ t: 'roomCredentials', payload: event.matched });
      cancel('poll');
      cancel('ghostOffer');
      cancel('queueEnd');
      arm('matched', now + cfg.roomConnectTimeoutMs);
      return { state: next, effects };
    }
    case 'openRoom': {
      if (next.phase !== 'matched') return { state: next, effects };
      next.phase = 'roomConnecting';
      cancel('matched');
      arm('connect', now + cfg.roomConnectTimeoutMs);
      effects.push({ t: 'connectRoom', role: next.role ?? 'host' });
      return { state: next, effects };
    }
    case 'roomOpened': {
      return { state: next, effects };
    }
    case 'peerJoined': {
      if (next.phase === 'roomConnecting' && next.role === 'guest') {
        effects.push({ t: 'sendRoom', msg: { v: 1, t: 'ctrl', c: 'ready', loaded: true } });
      }
      return { state: next, effects };
    }
    case 'guestReady': {
      if (next.phase === 'roomConnecting' && next.role === 'host') {
        next.phase = 'countdown';
        cancel('connect');
        arm('countdown', now + cfg.countdownMs);
        effects.push({ t: 'sendRoom', msg: event.startMsg });
        effects.push({ t: 'ui', screen: 'countdown' });
      }
      return { state: next, effects };
    }
    case 'startReceived': {
      if (next.phase === 'roomConnecting' && next.role === 'guest') {
        next.phase = 'countdown';
        cancel('connect');
        const rawMs = event.countdownMs;
        const durMs = rawMs === undefined || !Number.isFinite(rawMs) ? cfg.countdownMs : Math.max(0, Math.min(cfg.countdownMs, rawMs));
        arm('countdown', now + durMs);
        effects.push({ t: 'ui', screen: 'countdown' });
      }
      return { state: next, effects };
    }
    case 'interrupt': {
      if (isPreRace(next.phase)) {
        const phase = next.phase;
        toPreflight('interrupted', {
          closeLobby: phase === 'connecting' || phase === 'queued' || phase === 'matched',
          closeRoom: phase === 'matched' || phase === 'roomConnecting' || phase === 'countdown',
          notify: 'interrupted',
        });
      }
      return { state: next, effects };
    }
    case 'surrender': {
      if (next.phase === 'racing') {
        concede('surrender');
      } else if (isPreRace(next.phase)) {
        cancelPreRace();
      }
      return { state: next, effects };
    }
    case 'pagehide': {
      if (next.phase === 'racing') {
        concede('disconnect');
      } else if (isPreRace(next.phase)) {
        cancelPreRace('disconnected');
      }
      return { state: next, effects };
    }
    case 'peerLeft': {
      if (next.phase === 'roomConnecting' || next.phase === 'countdown') {
        toPreflight('peer_left', { closeRoom: true, notify: 'peer_left' });
      } else if (next.phase === 'racing') {
        next.outcome = makeOutcome(next.role, next.role ?? 'host', 'disconnect', 0);
        next.phase = 'sinking';
        clearAll();
        effects.push({ t: 'ui', screen: 'sinking' });
      }
      return { state: next, effects };
    }
    case 'socketClosed': {
      if (next.phase === 'racing') {
        const closeErr = event.closeCode !== undefined ? mapCloseCode(event.closeCode) : 'network';
        // 1012/503 close without a ctrl stop frame is still the operator kill switch; any other
        // local socket loss has no confirmed outcome, so leave neutrally instead of conceding defeat.
        toPreflight(closeErr, { closeRoom: true, notify: closeErr });
      } else if (isPreRace(next.phase)) {
        cancelPreRace(event.closeCode !== undefined ? mapCloseCode(event.closeCode) : 'disconnected');
      }
      return { state: next, effects };
    }
    case 'roomError': {
      const errCode = event.code ?? (event.closeCode !== undefined ? mapCloseCode(event.closeCode) : 'relay_unavailable');
      if (next.phase === 'roomConnecting' || next.phase === 'countdown') {
        toPreflight(errCode, { closeRoom: true, notify: errCode });
      } else if (next.phase === 'racing') {
        // Operator kill switch (ctrl stop / 1012 / unavailable) ends with a terminal error panel;
        // other room errors cannot confirm a winner, so never concede a false defeat.
        toPreflight(errCode, { closeRoom: true, notify: errCode });
      }
      return { state: next, effects };
    }
    case 'finishReceived': {
      if ((next.phase === 'matched' || next.phase === 'roomConnecting' || next.phase === 'countdown') && next.outcome === null) {
        toPreflight('network', { closeRoom: true, notify: 'network' });
      } else if (next.phase === 'racing' && next.outcome === null) {
        next.outcome = makeOutcome(next.role, event.winner, event.reason, event.tick);
        next.phase = 'sinking';
        clearAll();
        effects.push({ t: 'ui', screen: 'sinking' });
      }
      return { state: next, effects };
    }
    case 'sinkDone': {
      if (next.phase === 'sinking') {
        next.phase = 'result';
        next.resultAt = now;
        next.cooldownUntil = now + cfg.requeueCooldownMs;
        clearAll();
        arm('requeueCooldown', now + cfg.requeueCooldownMs);
        effects.push({ t: 'ui', screen: 'result' });
        effects.push({ t: 'closeRoom', bye: true });
      }
      return { state: next, effects };
    }
    case 'snapshotReceived': {
      if (next.phase === 'racing' && next.role === 'guest') {
        reset('snapshotWarn', now + cfg.snapshotWatchdogMs);
        reset('peerLost', now + cfg.peerLostMs);
      }
      return { state: next, effects };
    }
    case 'peerInputSeen': {
      if (next.phase === 'racing' && next.role === 'host') {
        reset('idleWarn', now + cfg.idleWarnMs);
        reset('idleConcede', now + cfg.idleConcedeMs);
      }
      return { state: next, effects };
    }
    case 'requeue': {
      if (next.phase !== 'result') return { state: next, effects };
      if (next.resultAt !== null && now - next.resultAt < cfg.requeueCooldownMs) {
        effects.push({ t: 'notify', code: 'cooldown' });
        return { state: next, effects };
      }
      next.phase = 'connecting';
      next.attemptId = state.attemptId + 1;
      next.role = null;
      next.error = null;
      next.outcome = null;
      next.resultAt = null;
      next.cooldownUntil = null;
      next.queueStartedAt = null;
      next.matchStartedAt = null;
      clearAll();
      arm('connect', now + cfg.roomConnectTimeoutMs);
      effects.push({ t: 'closeRoom' });
      effects.push({ t: 'connectLobby', attemptId: next.attemptId });
      return { state: next, effects };
    }
    case 'cancel':
    case 'leave': {
      switch (next.phase) {
        case 'idle':
        case 'preflight':
          return { state: next, effects };
        case 'connecting':
        case 'queued':
          toPreflight(null, { closeLobby: true });
          return { state: next, effects };
        case 'matched':
          toPreflight(null, { closeLobby: true, closeRoom: true });
          return { state: next, effects };
        case 'roomConnecting':
        case 'countdown':
          toPreflight(null, { closeRoom: true });
          return { state: next, effects };
        case 'racing':
          if (next.role === 'guest') effects.push({ t: 'sendRoom', msg: { v: 1, t: 'ctrl', c: 'surrender' } });
          concede('surrender');
          return { state: next, effects };
        case 'sinking': {
          if (next.outcome === null) {
            if (next.role === 'guest') effects.push({ t: 'sendRoom', msg: { v: 1, t: 'ctrl', c: 'surrender' } });
            next.outcome = concedeOutcome(next.role, 'surrender');
          }
          next.phase = 'result';
          next.resultAt = now;
          next.cooldownUntil = now + cfg.requeueCooldownMs;
          clearAll();
          effects.push({ t: 'closeRoom' });
          arm('requeueCooldown', now + cfg.requeueCooldownMs);
          effects.push({ t: 'ui', screen: 'result' });
          return { state: next, effects };
        }
        case 'result': {
          const until = next.cooldownUntil ?? timers.requeueCooldown ?? null;
          const keepCooldown = until !== null && now < until;
          next.phase = 'preflight';
          next.attemptId = state.attemptId + 1;
          next.error = null;
          next.outcome = null;
          next.resultAt = null;
          next.role = null;
          next.queueStartedAt = null;
          next.matchStartedAt = null;
          next.pollsSent = 0;
          clearAll();
          next.cooldownUntil = keepCooldown ? until : null;
          if (keepCooldown) arm('requeueCooldown', until);
          effects.push({ t: 'closeRoom' });
          effects.push({ t: 'ui', screen: 'preflight' });
          return { state: next, effects };
        }
      }
      return { state: next, effects };
    }
    default:
      return { state: next, effects };
  }
}

export function toNetDebug(state: SessionState, metrics: NetDebugMetrics = {}): NetDebug {
  return {
    phase: state.phase,
    role: state.role,
    region: state.region,
    queueMs: metrics.queueMs ?? 0,
    rttMs: metrics.rttMs ?? 0,
    tick: metrics.tick ?? 0,
    snapAgeMs: metrics.snapAgeMs ?? 0,
    inputs: metrics.inputs ?? 0,
    drops: metrics.drops ?? 0,
    lastError: state.error,
  };
}
