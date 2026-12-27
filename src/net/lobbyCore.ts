import { DEFAULT_CONFIG, RULESET_HASH, normalizeRegion, type Mode, type NetConfig } from './config.ts';
import type { CloseCode, ErrorCode, LobbyServerMsg, RoomRole } from './protocol.ts';

export interface LobbyEntry {
  connId: string;
  st: 'new' | 'queued' | 'matched';
  region: string;
  rulesetHash: string;
  joinedAt: number;
  relaxAt: number;
  polls: number;
  lastSeen: number;
  bucketTokens: number;
  bucketLast: number;
}

export interface LobbyState {
  entries: Record<string, LobbyEntry>;
}

export type LobbyEvent =
  | { t: 'open'; connId: string; region: string }
  | { t: 'hello'; connId: string; v: number; rulesetHash: string }
  | { t: 'poll'; connId: string }
  | { t: 'bye'; connId: string }
  | { t: 'close'; connId: string }
  | { t: 'invalid'; connId: string; code?: CloseCode; reason?: string };

export type LobbyEffect =
  | { t: 'send'; connId: string; msg: LobbyServerMsg }
  | { t: 'close'; connId: string; code: CloseCode; reason: string };

export interface LobbyMatch {
  hostConnId: string;
  guestConnId: string;
  roomId: string;
  seed: number;
  nonce: string;
  exp: number;
  rulesetHash: string;
  peerRegionHost: string;
  peerRegionGuest: string;
  hostRole: RoomRole;
  guestRole: RoomRole;
}

export interface LobbyIds {
  roomId(): string;
  nonce(): string;
  seed(): number;
}

export interface LobbyCtx {
  now: number;
  config: NetConfig;
  mode: Mode;
  makeIds: LobbyIds;
}

export interface LobbyReduceResult {
  state: LobbyState;
  effects: LobbyEffect[];
  matches: LobbyMatch[];
}

const REGION_RE = /^[A-Z]{2}$/;
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function emptyLobbyState(): LobbyState {
  return { entries: {} };
}

function safeEntry(entries: Record<string, LobbyEntry>, id: string): LobbyEntry | undefined {
  if (DANGEROUS_KEYS.has(id) || !Object.prototype.hasOwnProperty.call(entries, id)) return undefined;
  return entries[id];
}

function errorMsg(code: ErrorCode, msg: string): LobbyServerMsg {
  return { v: 1, t: 'error', code, msg };
}

function chargeLobby(entry: LobbyEntry, now: number, cfg: NetConfig): { ok: boolean; entry: LobbyEntry } {
  const safeNow = Number.isFinite(now) ? now : entry.bucketLast;
  const elapsed = Math.max(0, safeNow - entry.bucketLast) / 1000;
  const tokens = Math.min(cfg.lobbyBucket.capacity, entry.bucketTokens + elapsed * cfg.lobbyBucket.refillPerSec);
  const next = { ...entry, bucketTokens: tokens, bucketLast: Math.max(entry.bucketLast, safeNow) };
  if (next.bucketTokens < 1) return { ok: false, entry: next };
  next.bucketTokens -= 1;
  return { ok: true, entry: next };
}

function queuedMsg(entry: LobbyEntry, cfg: NetConfig): LobbyServerMsg {
  return {
    v: 1,
    t: 'queued',
    region: entry.region,
    relaxAfterMs: cfg.relaxAfterMs,
    maxWaitMs: cfg.clientEndMs,
  };
}

function validCrossRegion(a: string, b: string): boolean {
  return a !== 'XX' && b !== 'XX' && REGION_RE.test(a) && REGION_RE.test(b) && a !== b;
}

export function reduceLobby(state: LobbyState, event: LobbyEvent, ctx: LobbyCtx): LobbyReduceResult {
  const cfg = ctx.config ?? DEFAULT_CONFIG;
  const now = ctx.now;
  const entries: Record<string, LobbyEntry> = { ...state.entries };
  const effects: LobbyEffect[] = [];
  const matches: LobbyMatch[] = [];
  const closed = new Set<string>();

  const doClose = (connId: string, code: CloseCode, reason: string): void => {
    if (!DANGEROUS_KEYS.has(connId)) delete entries[connId];
    closed.add(connId);
    effects.push({ t: 'close', connId, code, reason });
  };
  const doSend = (connId: string, msg: LobbyServerMsg): void => {
    effects.push({ t: 'send', connId, msg });
  };

  // Close/bye delete the target before the stale sweep so a client that left at 50s is not reported stale;
  // the sweep still runs for all other entries (every reduce sweeps).
  const isLeave = event.t === 'close' || event.t === 'bye';
  if (event.t === 'close') {
    delete entries[event.connId];
  } else if (event.t === 'bye') {
    if (safeEntry(entries, event.connId)) {
      delete entries[event.connId];
      effects.push({ t: 'close', connId: event.connId, code: 1000, reason: 'bye' });
    }
  }

  // Sweep stale entries on every reduction; there are no timers.
  for (const [id, entry] of Object.entries(entries)) {
    if (DANGEROUS_KEYS.has(id)) continue;
    let stale = false;
    if (entry.st === 'matched') {
      stale = now - entry.lastSeen >= cfg.matchedTtlMs;
    } else if (entry.st === 'queued') {
      stale = now - entry.lastSeen >= cfg.staleAfterMs || now - entry.joinedAt >= cfg.staleAfterMs;
    } else {
      stale = now - entry.lastSeen >= cfg.staleAfterMs;
    }
    if (stale) doClose(id, 1000, 'stale');
  }

  if (isLeave) return { state: { entries }, effects, matches };

  if (closed.has(event.connId) && event.t !== 'open') {
    return { state: { entries }, effects, matches };
  }

  if (event.t === 'open') {
    if (DANGEROUS_KEYS.has(event.connId)) {
      effects.push({ t: 'close', connId: event.connId, code: 4003, reason: 'protocol' });
      return { state: { entries }, effects, matches };
    }
    if (safeEntry(entries, event.connId)) {
      effects.push({ t: 'close', connId: event.connId, code: 4003, reason: 'state' });
      return { state: { entries }, effects, matches };
    }
    if (Object.keys(entries).length >= cfg.maxLobbyEntries) {
      doSend(event.connId, errorMsg('busy', 'lobby full'));
      effects.push({ t: 'close', connId: event.connId, code: 1013, reason: 'busy' });
      return { state: { entries }, effects, matches };
    }
    entries[event.connId] = {
      connId: event.connId,
      st: 'new',
      region: normalizeRegion(event.region),
      rulesetHash: '',
      joinedAt: now,
      relaxAt: now + cfg.relaxAfterMs,
      polls: 0,
      lastSeen: now,
      bucketTokens: cfg.lobbyBucket.capacity,
      bucketLast: now,
    };
    return { state: { entries }, effects, matches };
  }

  let entry = safeEntry(entries, event.connId);
  if (!entry) {
    effects.push({ t: 'close', connId: event.connId, code: 4003, reason: 'state' });
    return { state: { entries }, effects, matches };
  }
  const charged = chargeLobby(entry, now, cfg);
  if (!charged.ok) {
    doClose(event.connId, 4004, 'rate');
    return { state: { entries }, effects, matches };
  }
  entry = charged.entry;
  entries[event.connId] = entry;

  if (event.t === 'invalid') {
    if (ctx.mode !== 'on') {
      doSend(event.connId, errorMsg('unavailable', 'unavailable'));
      doClose(event.connId, 1012, 'unavailable');
      return { state: { entries }, effects, matches };
    }
    doClose(event.connId, event.code ?? 4003, event.reason ?? 'protocol');
    return { state: { entries }, effects, matches };
  }

  if (event.t === 'hello') {
    if (event.v !== 1 || event.rulesetHash !== RULESET_HASH) {
      doClose(event.connId, 4001, 'version');
      return { state: { entries }, effects, matches };
    }
    if (entry.st === 'matched') {
      doClose(event.connId, 4003, 'state');
      return { state: { entries }, effects, matches };
    }
    if (ctx.mode !== 'on') {
      doSend(event.connId, errorMsg('unavailable', 'unavailable'));
      doClose(event.connId, 1012, 'unavailable');
      return { state: { entries }, effects, matches };
    }
    if (entry.st === 'new') {
      const queuedCount = Object.values(entries).filter((e) => e.st === 'queued').length;
      if (queuedCount >= cfg.queueCap) {
        doSend(event.connId, errorMsg('busy', 'queue full'));
        doClose(event.connId, 1013, 'busy');
        return { state: { entries }, effects, matches };
      }
      const next: LobbyEntry = {
        ...entry,
        st: 'queued',
        rulesetHash: RULESET_HASH,
        joinedAt: now,
        relaxAt: now + cfg.relaxAfterMs,
        polls: 0,
        lastSeen: now,
      };
      entries[event.connId] = next;
      doSend(event.connId, queuedMsg(next, cfg));
    } else {
      const next: LobbyEntry = { ...entry, lastSeen: now };
      entries[event.connId] = next;
      doSend(event.connId, queuedMsg(next, cfg));
    }
  } else if (event.t === 'poll') {
    if (entry.st !== 'queued') {
      doClose(event.connId, 4003, 'state');
      return { state: { entries }, effects, matches };
    }
    if (ctx.mode !== 'on') {
      doSend(event.connId, errorMsg('unavailable', 'unavailable'));
      doClose(event.connId, 1012, 'unavailable');
      return { state: { entries }, effects, matches };
    }
    if (entry.polls + 1 > cfg.maxQueuePolls) {
      doClose(event.connId, 4004, 'rate');
      return { state: { entries }, effects, matches };
    }
    entries[event.connId] = { ...entry, polls: entry.polls + 1, lastSeen: now };
  }

  // Pairing: cross-region first, then relaxed pairing once either side waited long enough.
  const makeMatch = (hostId: string, guestId: string): void => {
    const host = entries[hostId]!;
    const guest = entries[guestId]!;
    const roomId = ctx.makeIds.roomId();
    const nonce = ctx.makeIds.nonce();
    const seed = (ctx.makeIds.seed() >>> 0) & 0x7fffffff;
    matches.push({
      hostConnId: hostId,
      guestConnId: guestId,
      roomId,
      seed,
      nonce,
      exp: Math.floor(now / 1000) + cfg.tokenTtlS,
      rulesetHash: host.rulesetHash,
      peerRegionHost: guest.region,
      peerRegionGuest: host.region,
      hostRole: 'host',
      guestRole: 'guest',
    });
    entries[hostId] = { ...host, st: 'matched', lastSeen: now };
    entries[guestId] = { ...guest, st: 'matched', lastSeen: now };
  };

  const waitingIds = Object.values(entries)
    .filter((e) => e.st === 'queued')
    .sort((a, b) => (a.joinedAt !== b.joinedAt ? a.joinedAt - b.joinedAt : a.connId < b.connId ? -1 : 1))
    .map((e) => e.connId);

  let progressed = true;
  while (progressed) {
    progressed = false;
    let pairIndex: [number, number] | null = null;
    for (let i = 0; i < waitingIds.length && pairIndex === null; i++) {
      const a = entries[waitingIds[i]!]!;
      for (let j = i + 1; j < waitingIds.length; j++) {
        const b = entries[waitingIds[j]!]!;
        if (a.rulesetHash === b.rulesetHash && validCrossRegion(a.region, b.region)) {
          pairIndex = [i, j];
          break;
        }
      }
    }
    if (pairIndex === null) {
      for (let i = 0; i < waitingIds.length && pairIndex === null; i++) {
        const a = entries[waitingIds[i]!]!;
        for (let j = i + 1; j < waitingIds.length; j++) {
          const b = entries[waitingIds[j]!]!;
          if (a.rulesetHash !== b.rulesetHash) continue;
          if (now - a.joinedAt >= cfg.relaxAfterMs || now - b.joinedAt >= cfg.relaxAfterMs) {
            pairIndex = [i, j];
            break;
          }
        }
      }
    }
    if (pairIndex !== null) {
      const [i, j] = pairIndex;
      const hostId = waitingIds[i]!;
      const guestId = waitingIds[j]!;
      makeMatch(hostId, guestId);
      waitingIds.splice(j, 1);
      waitingIds.splice(i, 1);
      progressed = true;
    }
  }

  return { state: { entries }, effects, matches };
}
