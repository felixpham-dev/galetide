export const PROTOCOL_VERSION = 1;
export const RULESET_HASH = 'quick-v1';

export type Mode = 'on' | 'drain' | 'stop';

export interface BucketConfig {
  readonly capacity: number;
  readonly refillPerSec: number;
}

export interface NetConfig {
  tickHz: number;
  countdownTicks: number;
  matchCapTicks: number;
  guestInputStaleTicks: number;
  maxLobbyBytes: number;
  maxFrameBytes: number;
  maxInputBytes: number;
  snapshotTargetBytes: number;
  maxEventsPerFrame: number;
  maxShells: number;
  maxErrorMsgChars: number;
  relaxAfterMs: number;
  ghostOfferMs: number;
  clientEndMs: number;
  staleAfterMs: number;
  matchedTtlMs: number;
  roomConnectTimeoutMs: number;
  snapshotWatchdogMs: number;
  peerLostMs: number;
  idleWarnMs: number;
  idleConcedeMs: number;
  requeueCooldownMs: number;
  countdownMs: number;
  tokenTtlS: number;
  queueCap: number;
  maxLobbyEntries: number;
  maxQueuePolls: number;
  lobbyBucket: BucketConfig;
  roomBucket: BucketConfig;
}

export const TICK_HZ = 60;
export const COUNTDOWN_TICKS = 90;
export const MATCH_CAP_TICKS = 6000;
export const GUEST_INPUT_STALE_TICKS = 30;
export const MAX_LOBBY_BYTES = 1024;
export const MAX_FRAME_BYTES = 8192;
export const MAX_INPUT_BYTES = 512;
export const SNAPSHOT_TARGET_BYTES = 4096;
export const MAX_EVENTS_PER_FRAME = 64;
export const MAX_SHELLS = 64;
export const MAX_ERROR_MSG_CHARS = 128;
export const RELAX_AFTER_MS = 15000;
export const GHOST_OFFER_MS = 30000;
export const CLIENT_END_MS = 45000;
export const STALE_AFTER_MS = 50000;
export const MATCHED_TTL_MS = 120000;
export const ROOM_CONNECT_TIMEOUT_MS = 8000;
export const SNAPSHOT_WATCHDOG_MS = 3000;
export const PEER_LOST_MS = 15000;
export const IDLE_WARN_MS = 15000;
export const IDLE_CONCEDE_MS = 45000;
export const REQUEUE_COOLDOWN_MS = 5000;
export const COUNTDOWN_MS = 1500;
export const TOKEN_TTL_S = 60;
export const QUEUE_CAP = 200;
export const MAX_LOBBY_ENTRIES = 256;
export const MAX_QUEUE_POLLS = 2;
export const LOBBY_BUCKET: BucketConfig = Object.freeze({ capacity: 5, refillPerSec: 1 });
export const ROOM_BUCKET: BucketConfig = Object.freeze({ capacity: 10, refillPerSec: 25 });

export const DEFAULT_CONFIG: Readonly<NetConfig> = Object.freeze({
  tickHz: TICK_HZ,
  countdownTicks: COUNTDOWN_TICKS,
  matchCapTicks: MATCH_CAP_TICKS,
  guestInputStaleTicks: GUEST_INPUT_STALE_TICKS,
  maxLobbyBytes: MAX_LOBBY_BYTES,
  maxFrameBytes: MAX_FRAME_BYTES,
  maxInputBytes: MAX_INPUT_BYTES,
  snapshotTargetBytes: SNAPSHOT_TARGET_BYTES,
  maxEventsPerFrame: MAX_EVENTS_PER_FRAME,
  maxShells: MAX_SHELLS,
  maxErrorMsgChars: MAX_ERROR_MSG_CHARS,
  relaxAfterMs: RELAX_AFTER_MS,
  ghostOfferMs: GHOST_OFFER_MS,
  clientEndMs: CLIENT_END_MS,
  staleAfterMs: STALE_AFTER_MS,
  matchedTtlMs: MATCHED_TTL_MS,
  roomConnectTimeoutMs: ROOM_CONNECT_TIMEOUT_MS,
  snapshotWatchdogMs: SNAPSHOT_WATCHDOG_MS,
  peerLostMs: PEER_LOST_MS,
  idleWarnMs: IDLE_WARN_MS,
  idleConcedeMs: IDLE_CONCEDE_MS,
  requeueCooldownMs: REQUEUE_COOLDOWN_MS,
  countdownMs: COUNTDOWN_MS,
  tokenTtlS: TOKEN_TTL_S,
  queueCap: QUEUE_CAP,
  maxLobbyEntries: MAX_LOBBY_ENTRIES,
  maxQueuePolls: MAX_QUEUE_POLLS,
  lobbyBucket: LOBBY_BUCKET,
  roomBucket: ROOM_BUCKET,
});

export function parseMode(raw: unknown): Mode {
  const v = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return v === 'on' || v === 'drain' ? v : 'stop';
}

export function normalizeRegion(raw: unknown): string {
  if (typeof raw !== 'string') return 'XX';
  const v = raw.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(v) ? v : 'XX';
}

// Fail-closed config validation for Worker/DO startup and tests; no wire impact.
export function validateConfig(cfg: NetConfig): { ok: true } | { ok: false; reason: string } {
  const bad = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });
  if (!cfg || typeof cfg !== 'object') return bad('config');
  const positiveNums: (keyof NetConfig)[] = [
    'tickHz', 'countdownTicks', 'matchCapTicks', 'guestInputStaleTicks', 'maxLobbyBytes', 'maxFrameBytes',
    'maxInputBytes', 'snapshotTargetBytes', 'maxEventsPerFrame', 'maxShells', 'maxErrorMsgChars', 'relaxAfterMs',
    'ghostOfferMs', 'clientEndMs', 'staleAfterMs', 'matchedTtlMs', 'roomConnectTimeoutMs', 'snapshotWatchdogMs',
    'peerLostMs', 'idleWarnMs', 'idleConcedeMs', 'requeueCooldownMs', 'countdownMs', 'tokenTtlS', 'queueCap',
    'maxLobbyEntries', 'maxQueuePolls',
  ];
  for (const k of positiveNums) {
    const v = cfg[k];
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return bad(k);
  }
  for (const k of ['tickHz', 'countdownTicks', 'matchCapTicks', 'guestInputStaleTicks', 'maxLobbyBytes', 'maxFrameBytes',
    'maxInputBytes', 'snapshotTargetBytes', 'maxEventsPerFrame', 'maxShells', 'maxErrorMsgChars', 'tokenTtlS', 'queueCap',
    'maxLobbyEntries', 'maxQueuePolls'] as const) {
    if (!Number.isInteger(cfg[k])) return bad(k);
  }
  for (const bk of ['lobbyBucket', 'roomBucket'] as const) {
    const b = cfg[bk];
    if (!b || typeof b !== 'object') return bad(bk);
    if (typeof b.capacity !== 'number' || !Number.isFinite(b.capacity) || b.capacity <= 0) return bad(bk + '.capacity');
    if (typeof b.refillPerSec !== 'number' || !Number.isFinite(b.refillPerSec) || b.refillPerSec <= 0) return bad(bk + '.refillPerSec');
  }
  if (cfg.relaxAfterMs >= cfg.clientEndMs) return bad('relaxAfterMs>=clientEndMs');
  if (cfg.clientEndMs >= cfg.staleAfterMs) return bad('clientEndMs>=staleAfterMs');
  if (cfg.ghostOfferMs >= cfg.clientEndMs) return bad('ghostOfferMs>=clientEndMs');
  if (cfg.maxInputBytes > cfg.maxFrameBytes) return bad('maxInputBytes>maxFrameBytes');
  if (cfg.snapshotTargetBytes > cfg.maxFrameBytes) return bad('snapshotTargetBytes>maxFrameBytes');
  if (cfg.maxLobbyBytes > cfg.maxFrameBytes) return bad('maxLobbyBytes>maxFrameBytes');
  if (cfg.snapshotWatchdogMs >= cfg.peerLostMs) return bad('snapshotWatchdogMs>=peerLostMs');
  if (cfg.idleWarnMs >= cfg.idleConcedeMs) return bad('idleWarnMs>=idleConcedeMs');
  if (cfg.queueCap > cfg.maxLobbyEntries) return bad('queueCap>maxLobbyEntries');
  if (cfg.roomConnectTimeoutMs >= cfg.matchedTtlMs) return bad('roomConnectTimeoutMs>=matchedTtlMs');
  return { ok: true };
}
