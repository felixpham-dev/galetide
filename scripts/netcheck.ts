import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import {
  CLIENT_END_MS,
  COUNTDOWN_TICKS,
  DEFAULT_CONFIG,
  GUEST_INPUT_STALE_TICKS,
  LOBBY_BUCKET,
  MATCH_CAP_TICKS,
  MAX_INPUT_BYTES,
  PROTOCOL_VERSION,
  QUEUE_CAP,
  RELAX_AFTER_MS,
  ROOM_BUCKET,
  RULESET_HASH,
  SNAPSHOT_TARGET_BYTES,
  TICK_HZ,
  TOKEN_TTL_S,
  normalizeRegion,
  parseMode,
  type NetConfig,
} from '../src/net/config.ts';
import {
  CLOSE_CODES,
  byteLength,
  createInputTracker,
  ingestInput,
  parseIn,
  parseJsonFrame,
  round3,
  takeInputForTick,
  validateEv,
  validateLobbyClientMsg,
  validateLobbyServerMsg,
  validateRoomClientMsg,
  validateRoomServerMsg,
  validateSnap,
  type InMsg,
  type SnapOutcome,
} from '../src/net/protocol.ts';
import {
  decodeBase64Url,
  encodeBase64Url,
  encodeTokenProtocols,
  parseTokenProtocols,
  signToken,
  verifyToken,
} from '../src/net/tokens.ts';
import { emptyLobbyState, reduceLobby, type LobbyCtx, type LobbyEvent, type LobbyState } from '../src/net/lobbyCore.ts';
import { emptyRoomState, reduceRoom, type RoomCtx, type RoomState } from '../src/net/roomCore.ts';
import { guestCountdownMsForRtt, initialSessionState, mapCloseCode, reduceSession, toNetDebug, type SessionEvent, type SessionState } from '../src/net/sessionFsm.ts';
import {
  GuestSession,
  HostSession,
  decodeEvent,
  encodeEvent,
  encodeLightning,
  encodeSnapshot,
  extractZones,
  makeStartMsg,
  mapShip,
  normalizeInput,
  poseError,
  reefsFromSeed,
  replayPrediction,
  type InputRecord,
  type WireEvent,
} from '../src/net/client.ts';
import { computeClock, emptySnapBuffer, pushSnapshot, sampleTimeline, TICK_MS } from '../src/net/timeline.ts';
import { makePvp, stepPvp } from '../src/sim/pvp.ts';
import { ERROR_COPY, PEER_IDLE_TEXT, errorPanelTitle, errorRetryLabel, resultCopyLocal } from '../src/quick/copy.ts';
import { parseGeoBody } from '../src/quick/transport.ts';
import { enqueueFx, takeDueFx } from '../src/quick/fxQueue.ts';
import {
  ACTIVE_TTL_MS,
  DEFAULT_DAILY_MATCH_CAP,
  FASTEST_WIN_MAX_MS,
  MAX_DAILY_MATCH_CAP,
  STATS_CACHE_MS,
  STATS_FRESH_MIN_MS,
  activeCutoff,
  buildStatsSnapshot,
  dayKey,
  formatFastestWin,
  isValidFastestWin,
  nextFastestWin,
  parseDailyCap,
  parseStatsBody,
  remainingToday,
  resolveHttpBase,
  retryAfterSeconds,
  statsPanelCopy,
  type StatsSnapshot,
} from '../src/net/statsCore.ts';


function sampleShellsDeterministic(buf: ReturnType<typeof emptySnapBuffer>): boolean {
  const a = sampleTimeline(buf, 102).shells;
  const b = sampleTimeline(buf, 102).shells;
  return JSON.stringify(a) === JSON.stringify(b);
}

function refsMatch(a: readonly { x: number; z: number; radius: number }[], b: readonly { x: number; z: number; radius: number }[]): boolean {
  return a.length === b.length && a.every((r, i) => r.x === b[i]!.x && r.z === b[i]!.z && r.radius === b[i]!.radius);
}
const RUN_START = performance.now();
let assertions = 0;
function ok(cond: unknown, msg: string): void {
  assertions++;
  assert.ok(cond, msg);
}
function eq<T>(actual: T, expected: T, msg: string): void {
  assertions++;
  assert.deepEqual(actual, expected, msg);
}
function fail(res: { ok: boolean }, msg: string): void {
  assertions++;
  assert.equal(res.ok, false, msg);
}

// ---------- config ----------
{
  ok(PROTOCOL_VERSION === 1, 'config: protocol version');
  ok(RULESET_HASH === 'quick-v1', 'config: ruleset');
  ok(parseMode(undefined) === 'stop', 'config: missing mode fails closed to stop');
  ok(parseMode('bogus') === 'stop', 'config: invalid mode fails closed to stop');
  ok(parseMode(' ON ') === 'on', 'config: mode on parsed');
  ok(parseMode('drain') === 'drain', 'config: mode drain parsed');
  ok(parseMode('stop') === 'stop', 'config: mode stop parsed');
  eq(normalizeRegion(' vn '), 'VN', 'config: region normalized');
  eq(normalizeRegion('XX'), 'XX', 'config: unknown region kept');
  eq(normalizeRegion('T1'), 'XX', 'config: T1 region becomes unknown');
  eq(normalizeRegion(''), 'XX', 'config: empty region unknown');
  eq(normalizeRegion(123), 'XX', 'config: non-string region unknown');
  eq(DEFAULT_CONFIG.queueCap, 200, 'config: queue cap 200');
  eq(DEFAULT_CONFIG.maxQueuePolls, 2, 'config: max queue polls 2');
  eq(TICK_HZ, 60, 'config: named TICK_HZ export');
  eq(COUNTDOWN_TICKS, 90, 'config: named COUNTDOWN_TICKS export');
  eq(MATCH_CAP_TICKS, 6000, 'config: named MATCH_CAP_TICKS export');
  eq(GUEST_INPUT_STALE_TICKS, 30, 'config: named GUEST_INPUT_STALE_TICKS export');
  eq(RELAX_AFTER_MS, 15000, 'config: named RELAX_AFTER_MS export');
  eq(CLIENT_END_MS, 45000, 'config: named CLIENT_END_MS export');
  eq(MAX_INPUT_BYTES, 512, 'config: named MAX_INPUT_BYTES export');
  eq(SNAPSHOT_TARGET_BYTES, 4096, 'config: named SNAPSHOT_TARGET_BYTES export');
  eq(TOKEN_TTL_S, 60, 'config: named TOKEN_TTL_S export');
  eq(QUEUE_CAP, 200, 'config: named QUEUE_CAP export');
  eq(LOBBY_BUCKET.capacity, 5, 'config: lobby bucket capacity');
  eq(ROOM_BUCKET.refillPerSec, 25, 'config: room bucket refill');
  eq(CLOSE_CODES.version, 4001, 'config: close code map version');
  eq(CLOSE_CODES.rate, 4004, 'config: close code map rate');
}

// ---------- protocol: parse & validators ----------
{
  eq(byteLength('€'), 3, 'protocol: utf8 byte length');
  eq(round3(1.23456), 1.235, 'protocol: round3');
  ok(Object.is(round3(-0), 0), 'protocol: round3 -0 becomes 0');
  eq(round3(Number.NaN), 0, 'protocol: round3 NaN safety');

  const good = parseJsonFrame('{"v":1,"t":"poll"}', 1024);
  ok(good.ok, 'protocol: plain JSON object accepted');
  fail(parseJsonFrame('[1,2]', 1024), 'protocol: array rejected');
  fail(parseJsonFrame('{', 1024), 'protocol: invalid JSON rejected');
  fail(parseJsonFrame(new ArrayBuffer(4), 1024), 'protocol: binary frame rejected');
  const big = parseJsonFrame('{"x":"' + 'a'.repeat(1100) + '"}', 1024);
  fail(big, 'protocol: oversize rejected');
  if (!big.ok) {
    eq(big.code, 1009, 'protocol: oversize uses 1009');
    eq(big.reason, 'too_big', 'protocol: oversize reason');
  }
  const multi = parseJsonFrame('{"x":"' + '€'.repeat(400) + '"}', 1024);
  fail(multi, 'protocol: multibyte UTF-8 byte cap');

  const hello = validateLobbyClientMsg({ v: 1, t: 'hello', rulesetHash: 'quick-v1' });
  ok(hello.ok, 'protocol: valid lobby hello');
  ok(validateLobbyClientMsg({ v: 1, t: 'poll' }).ok, 'protocol: valid lobby poll');
  ok(validateLobbyClientMsg({ v: 1, t: 'bye' }).ok, 'protocol: valid lobby bye');
  const badV = validateLobbyClientMsg({ v: 2, t: 'poll' });
  fail(badV, 'protocol: bad version rejected');
  if (!badV.ok) eq(badV.code, 4001, 'protocol: bad version close code');
  const badRs = validateLobbyClientMsg({ v: 1, t: 'hello', rulesetHash: 'old' });
  fail(badRs, 'protocol: bad ruleset rejected');
  if (!badRs.ok) eq(badRs.code, 4001, 'protocol: bad ruleset close code');
  fail(validateLobbyClientMsg({ v: 1, t: 'poll', extra: 1 }), 'protocol: unknown lobby field rejected');
  fail(validateLobbyClientMsg(JSON.parse('{"v":1,"t":"poll","__proto__":{"x":1}}')), 'protocol: __proto__ field rejected');
  fail(validateLobbyClientMsg({ v: 1, t: 'hello' }), 'protocol: missing lobby field rejected');

  const inMsg: InMsg = { v: 1, t: 'in', seq: 1, throttle: 0.5, rudder: -1 };
  ok(validateRoomClientMsg('guest', inMsg).ok, 'protocol: valid guest input');
  fail(validateRoomClientMsg('host', inMsg), 'protocol: host cannot send input');
  fail(validateRoomClientMsg('guest', { ...inMsg, throttle: 1.1 }), 'protocol: throttle above 1 rejected');
  fail(validateRoomClientMsg('guest', { ...inMsg, rudder: -1.1 }), 'protocol: rudder below -1 rejected');
  fail(validateRoomClientMsg('guest', { ...inMsg, throttle: Number.NaN }), 'protocol: NaN rejected');
  fail(validateRoomClientMsg('guest', { ...inMsg, seq: -1 }), 'protocol: negative seq rejected');
  fail(validateRoomClientMsg('guest', { ...inMsg, fire: 'tap' }), 'protocol: fire without fireSeq rejected');
  fail(validateRoomClientMsg('guest', { ...inMsg, fireSeq: 1 }), 'protocol: fireSeq without fire rejected');
  fail(validateRoomClientMsg('guest', { ...inMsg, fire: 'tap', fireSeq: 0 }), 'protocol: nonpositive fireSeq rejected');
  const fireIn = validateRoomClientMsg('guest', { ...inMsg, fire: 'double', fireSeq: 2 });
  ok(fireIn.ok, 'protocol: valid fire edge input');
  fail(validateRoomClientMsg('guest', { ...inMsg, extra: 1 }), 'protocol: extra input field rejected');

  const ship = {
    x: 1, y: 2, z: 3, yaw: 0.5, speed: 4, throttle: 0.5, rudder: 0, hull: 100,
    reloadPort: 0, reloadStar: 0, dead: false, sinkT: 0,
  };
  const snap = {
    v: 1, t: 'snap', tick: 10, ackIn: 3, ships: [ship, { ...ship, x: 9 }], shells: [],
    outcome: null, timeLeftMs: 99000,
  };
  ok(validateRoomClientMsg('host', snap).ok, 'protocol: valid host snapshot');
  fail(validateRoomClientMsg('guest', snap), 'protocol: guest cannot send snapshot');
  fail(validateRoomClientMsg('host', { ...snap, ships: [ship] }), 'protocol: snapshot ships length');
  fail(validateRoomClientMsg('host', { ...snap, tick: -1 }), 'protocol: snapshot negative tick');
  fail(validateRoomClientMsg('host', { ...snap, timeLeftMs: 1.5 }), 'protocol: snapshot non-int time');
  fail(validateRoomClientMsg('host', { ...snap, outcome: { winner: 'nobody', reason: 'sunk', tick: 1 } }), 'protocol: snapshot bad outcome');
  ok(
    validateRoomClientMsg('host', { ...snap, outcome: { winner: 'host', reason: 'sunk', tick: 10 } }).ok,
    'protocol: valid snapshot outcome',
  );
  ok(
    validateRoomClientMsg('host', {
      v: 1, t: 'ev', evSeq: 1, tick: 5, events: [{ type: 'fired', owner: 0, x: 1.5 }],
    }).ok,
    'protocol: valid event batch',
  );
  fail(validateRoomClientMsg('host', { v: 1, t: 'ev', evSeq: 0, tick: 5, events: [{}] }), 'protocol: evSeq positive');
  fail(validateRoomClientMsg('host', { v: 1, t: 'ev', evSeq: 1, tick: 5, events: [] }), 'protocol: empty events rejected');
  fail(validateRoomClientMsg('host', { v: 1, t: 'ev', evSeq: 1, tick: 5, events: [{ x: Infinity }] }), 'protocol: nonfinite event rejected');

  ok(validateRoomClientMsg('guest', { v: 1, t: 'ctrl', c: 'ready', loaded: true }).ok, 'protocol: guest ready');
  fail(validateRoomClientMsg('guest', { v: 1, t: 'ctrl', c: 'ready', loaded: false }), 'protocol: ready requires loaded true');
  fail(validateRoomClientMsg('guest', { v: 1, t: 'ctrl', c: 'start', seed: 1, rulesetHash: 'quick-v1', tick: 0, countdownTicks: 90, hostSlot: 0 }), 'protocol: guest cannot start');
  ok(
    validateRoomClientMsg('host', {
      v: 1, t: 'ctrl', c: 'start', seed: 42, rulesetHash: 'quick-v1', tick: 0, countdownTicks: 90, hostSlot: 0,
    }).ok,
    'protocol: host start',
  );
  const badStart = validateRoomClientMsg('host', {
    v: 1, t: 'ctrl', c: 'start', seed: 42, rulesetHash: 'old', tick: 0, countdownTicks: 90, hostSlot: 0,
  });
  fail(badStart, 'protocol: start bad ruleset');
  if (!badStart.ok) eq(badStart.code, 4001, 'protocol: start bad ruleset code');
  ok(validateRoomClientMsg('guest', { v: 1, t: 'ctrl', c: 'ping', id: 1, ts: 123 }).ok, 'protocol: guest ping');
  ok(validateRoomClientMsg('host', { v: 1, t: 'ctrl', c: 'pong', id: 1, ts: 123 }).ok, 'protocol: host pong');
  fail(validateRoomClientMsg('guest', { v: 1, t: 'ctrl', c: 'hello' }), 'protocol: ctrl hello removed');

  ok(validateLobbyServerMsg({ v: 1, t: 'queued', region: 'VN', relaxAfterMs: 15000, maxWaitMs: 45000 }).ok, 'protocol: queued valid');
  const VALID_TOKEN = 'A'.repeat(20) + '.' + 'B'.repeat(43);
  ok(
    validateLobbyServerMsg({
      v: 1, t: 'matched', roomId: 'A'.repeat(22), role: 'host', token: VALID_TOKEN,
      relayPath: '/ws/room', peerRegion: 'US', seed: 123, rulesetHash: 'quick-v1',
    }).ok,
    'protocol: matched valid',
  );
  fail(
    validateLobbyServerMsg({
      v: 1, t: 'matched', roomId: 'A'.repeat(22), role: 'host', token: 'bad token with spaces',
      relayPath: '/ws/room', peerRegion: 'US', seed: 123, rulesetHash: 'quick-v1',
    }),
    'protocol: matched rejects malformed token string',
  );
  ok(parseIn({ v: 1, t: 'in', seq: 1, throttle: 0.5, rudder: 0 }).ok, 'protocol: parseIn valid');
  fail(parseIn({ v: 1, t: 'snap' }), 'protocol: parseIn rejects other type');
  fail(parseIn({ t: 'in', seq: 1, throttle: 0, rudder: 0 }), 'protocol: parseIn missing v is field error');
  ok(validateSnap(snap).ok, 'protocol: validateSnap export valid');
  ok(validateEv({ v: 1, t: 'ev', evSeq: 1, tick: 1, events: [{ type: 'fired' }] }).ok, 'protocol: validateEv export valid');
  fail(validateSnap({ ...snap, ships: [ship] }), 'protocol: validateSnap export rejects bad snap');
  fail(validateLobbyClientMsg({ v: 1, t: 'poll', constructor: 1 }), 'protocol: constructor key rejected');
  fail(validateLobbyClientMsg({ v: 1, t: 'poll', prototype: 1 }), 'protocol: prototype key rejected');
  fail(validateLobbyClientMsg({ v: 1, t: 'bogus' }), 'protocol: unknown lobby type rejected');
  fail(validateLobbyClientMsg({ t: 'poll' }), 'protocol: missing v is field error');
  const miss = validateLobbyClientMsg({ t: 'poll' });
  if (!miss.ok) eq(miss.code, 4003, 'protocol: missing v code 4003');
  const sleepCap = parseJsonFrame('{"x":"' + 'a'.repeat(1016) + '"}', 1024);
  ok(sleepCap.ok, 'protocol: exact 1024 byte frame accepted');
  fail(parseJsonFrame('{"x":"' + 'a'.repeat(1017) + '"}', 1024), 'protocol: 1025 byte frame rejected');
  fail(parseJsonFrame('null', 1024), 'protocol: null JSON rejected');
  fail(parseJsonFrame('123', 1024), 'protocol: primitive JSON rejected');
  fail(validateRoomClientMsg('guest', { v: 1, t: 'in', seq: 9007199254740992, throttle: 0, rudder: 0 }), 'protocol: unsafe int seq rejected');
  fail(validateRoomClientMsg('guest', { v: 1, t: 'in', seq: 1, throttle: 0, rudder: 0, fire: 'tap', fireSeq: 1.5 }), 'protocol: fractional fireSeq rejected');
  fail(validateRoomClientMsg('host', { v: 1, t: 'ctrl', c: 'start', seed: 1, rulesetHash: 'quick-v1', tick: 1, countdownTicks: 90, hostSlot: 0 }), 'protocol: start tick mismatch');
  fail(validateRoomClientMsg('host', { v: 1, t: 'ctrl', c: 'start', seed: 1, rulesetHash: 'quick-v1', tick: 0, countdownTicks: 89, hostSlot: 0 }), 'protocol: start countdown mismatch');
  fail(validateRoomClientMsg('host', { v: 1, t: 'ctrl', c: 'start', seed: 1, rulesetHash: 'quick-v1', tick: 0, countdownTicks: 90, hostSlot: 1 }), 'protocol: start hostSlot mismatch');
  fail(validateRoomClientMsg('host', { v: 1, t: 'ctrl', c: 'finish', winner: 'host', reason: 'bad', tick: 1 }), 'protocol: finish bad reason');
  fail(validateRoomClientMsg('host', { v: 1, t: 'ctrl', c: 'finish', winner: 'host', reason: 'sunk', tick: -1 }), 'protocol: finish negative tick');
  fail(validateRoomClientMsg('guest', { v: 1, t: 'ctrl', c: 'ping', id: 0, ts: 1 }), 'protocol: ping id zero rejected');
  fail(validateRoomClientMsg('guest', { v: 1, t: 'ctrl', c: 'ping', id: 1, ts: Infinity }), 'protocol: ping infinite ts rejected');
  fail(validateRoomClientMsg('host', { v: 1, t: 'ctrl', c: 'pong', id: 1, ts: 1, extra: true }), 'protocol: pong extra field rejected');
  fail(validateRoomClientMsg('guest', { v: 2, t: 'in', seq: 1, throttle: 0, rudder: 0 }), 'protocol: room version mismatch rejected');
  fail(validateRoomServerMsg({ v: 1, t: 'error', code: 'bogus', msg: 'x' }), 'protocol: server error bad code rejected');
  fail(validateRoomServerMsg({ v: 1, t: 'error', code: 'busy', msg: 'x'.repeat(129) }), 'protocol: server error long msg rejected');
  fail(validateRoomServerMsg({ v: 1, t: 'error', code: 'busy', msg: 'line\nbreak' }), 'protocol: server error nonprintable rejected');
  fail(validateLobbyServerMsg({ v: 1, t: 'queued', region: 'VN', relaxAfterMs: 15001, maxWaitMs: 45000 }), 'protocol: queued relax mismatch rejected');
  fail(validateLobbyServerMsg({ v: 1, t: 'queued', region: 'VN', relaxAfterMs: 15000, maxWaitMs: 45001 }), 'protocol: queued wait mismatch rejected');
  fail(validateSnap({ ...snap, shells: Array.from({ length: 65 }, () => ({ x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, owner: 0, damage: 6, age: 0 })) }), 'protocol: too many shells rejected');
  fail(validateSnap({ ...snap, shells: [{ x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, owner: 2, damage: 6, age: 0 }] }), 'protocol: bad shell owner rejected');
  fail(validateSnap({ ...snap, lightning: Infinity }), 'protocol: nonfinite lightning rejected');
  fail(validateSnap({ ...snap, lightning: 'bad' }), 'protocol: primitive lightning rejected');
  ok(validateSnap({ ...snap, lightning: { phase: 1, strikes: [1, 2] } }).ok, 'protocol: finite lightning accepted');
  fail(validateSnap({ ...snap, extra: 1 }), 'protocol: snapshot extra field rejected');
  fail(validateSnap({ ...snap, outcome: { winner: 'host', reason: 'sunk', tick: -1 } }), 'protocol: outcome negative tick rejected');
  fail(validateSnap({ ...snap, timeLeftMs: -1 }), 'protocol: negative timeLeftMs rejected');
  fail(validateEv({ v: 1, t: 'ev', evSeq: 1, tick: 0, events: Array.from({ length: 65 }, () => ({})) }), 'protocol: too many events rejected');
  fail(validateEv({ v: 1, t: 'ev', evSeq: 1, tick: -1, events: [{}] }), 'protocol: ev negative tick rejected');
  fail(validateEv({ v: 1, t: 'ev', evSeq: 1, tick: 1, events: [JSON.parse('{"__proto__":1}')] }), 'protocol: ev dangerous key rejected');
  ok(validateRoomServerMsg({ v: 1, t: 'peer', joined: true }).ok, 'protocol: peer valid');
  ok(validateRoomServerMsg({ v: 1, t: 'ctrl', c: 'stop' }).ok, 'protocol: server stop valid');
  fail(validateRoomServerMsg({ v: 1, t: 'ctrl', c: 'start' }), 'protocol: server ctrl start invalid');
  fail(validateRoomClientMsg('guest', { v: 1, t: 'ctrl', c: 'stop' }), 'protocol: client ctrl stop invalid');

  let tracker = createInputTracker();
  const base: InMsg = { v: 1, t: 'in', seq: 1, throttle: 0.5, rudder: 0.2 };
  let ing = ingestInput(tracker, base, 10, DEFAULT_CONFIG);
  ok(ing.accepted, 'input: first input accepted');
  tracker = ing.tracker;
  eq(tracker.ackIn, 1, 'input: ackIn tracks seq');
  ing = ingestInput(tracker, { ...base, seq: 1, throttle: 0.9 }, 11, DEFAULT_CONFIG);
  ok(!ing.accepted, 'input: duplicate seq rejected');
  tracker = ing.tracker;
  ing = ingestInput(tracker, { ...base, seq: 2, throttle: 1, fire: 'tap', fireSeq: 1 }, 12, DEFAULT_CONFIG);
  ok(ing.accepted, 'input: fire edge accepted');
  tracker = ing.tracker;
  ing = ingestInput(tracker, { ...base, seq: 3, fire: 'tap', fireSeq: 1 }, 13, DEFAULT_CONFIG);
  tracker = ing.tracker;
  let tick = takeInputForTick(tracker, 14, DEFAULT_CONFIG);
  eq(tick.command, { throttle: 0.5, rudder: 0.2, fire: 'tap' }, 'input: fire edge delivered once');
  tracker = tick.tracker;
  ing = ingestInput(tracker, { ...base, seq: 4, fire: 'double', fireSeq: 2 }, 14, DEFAULT_CONFIG);
  ing = ingestInput(ing.tracker, { ...base, seq: 5, fire: 'tap', fireSeq: 3 }, 14, DEFAULT_CONFIG);
  tracker = ing.tracker;
  tick = takeInputForTick(tracker, 15, DEFAULT_CONFIG);
  eq(tick.command.fire, 'double', 'input: queued fires keep order');
  tracker = tick.tracker;
  tick = takeInputForTick(tracker, 16, DEFAULT_CONFIG);
  eq(tick.command.fire, 'tap', 'input: second queued fire delivered next tick');
  tracker = tick.tracker;
  tick = takeInputForTick(tracker, 14 + 30, DEFAULT_CONFIG);
  eq(tick.command, { throttle: 0.5, rudder: 0.2, fire: null }, 'input: not stale at 30 ticks');
  tick = takeInputForTick(tick.tracker, 14 + 31, DEFAULT_CONFIG);
  eq(tick.command, { throttle: 0, rudder: 0, fire: null }, 'input: stale at 31 ticks neutralizes');
  tracker = tick.tracker;
  eq(takeInputForTick(tracker, 60, DEFAULT_CONFIG).ackIn, 5, 'input: ackIn persists while stale');
}

// ---------- tokens ----------
const TEST_SECRET = 'o1-test-secret-0123456789abcdef';
const TEST_ROOM = 'AAAAAAAAAAAAAAAAAAAAAA';
const TEST_NONCE = 'BBBBBBBBBBBBBBBBBBBBBB';
const TEST_NOW = 1700000000000;
const GOLDEN =
  'eyJ2IjoxLCJyIjoiQUFBQUFBQUFBQUFBQUFBQUFBQUFBQSIsInMiOiJoIiwiaWF0IjoxNzAwMDAwMDAwLCJleHAiOjE3MDAwMDAwNjAsIm4iOiJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCIn0.yr8HGi30QMp4xEg6SdF7cUTkp4pR6yUFkUx8ASCat00';
{
  const b64Bytes = new Uint8Array([0, 1, 2, 250, 255]);
  eq(Array.from(decodeBase64Url(encodeBase64Url(b64Bytes)) ?? []), Array.from(b64Bytes), 'token: base64url round-trip bytes');
  eq(decodeBase64Url('AB'), null, 'token: noncanonical base64url rejected');
  eq(decodeBase64Url('AA=='), null, 'token: padded base64url rejected');
  eq(Array.from(decodeBase64Url('AAEC-v8') ?? []), [0, 1, 2, 250, 255], 'token: base64url decode bytes');
  eq(decodeBase64Url('bad+char'), null, 'token: rejects non-base64url');
  const token = await signToken(TEST_SECRET, { roomId: TEST_ROOM, role: 'h', nowMs: TEST_NOW, nonce: TEST_NONCE });
  eq(token, GOLDEN, 'token: golden vector matches independent HMAC');
  const ver = await verifyToken(TEST_SECRET, token, { nowMs: TEST_NOW, roomId: TEST_ROOM, role: 'h' });
  ok(ver.ok, 'token: valid verify');
  if (ver.ok) {
    eq(ver.payload.v, 1, 'token: payload version');
    eq(ver.payload.iat, 1700000000, 'token: iat');
    eq(ver.payload.exp, 1700000060, 'token: exp');
  }
  const tampered = token.slice(0, -2) + (token.endsWith('AA') ? 'BB' : 'AA');
  const vTamper = await verifyToken(TEST_SECRET, tampered, { nowMs: TEST_NOW, roomId: TEST_ROOM, role: 'h' });
  ok(!vTamper.ok && vTamper.reason === 'bad_signature', 'token: tampered signature rejected');
  const vRoom = await verifyToken(TEST_SECRET, token, { nowMs: TEST_NOW, roomId: 'OTHERROOM0000000000000', role: 'h' });
  ok(!vRoom.ok && vRoom.reason === 'wrong_room', 'token: wrong room rejected');
  const vRole = await verifyToken(TEST_SECRET, token, { nowMs: TEST_NOW, roomId: TEST_ROOM, role: 'g' });
  ok(!vRole.ok && vRole.reason === 'wrong_role', 'token: wrong role rejected');
  const vEarly = await verifyToken(TEST_SECRET, token, { nowMs: (1700000000 - 1) * 1000, roomId: TEST_ROOM, role: 'h' });
  ok(!vEarly.ok && vEarly.reason === 'not_yet_valid', 'token: not yet valid');
  const vExpired = await verifyToken(TEST_SECRET, token, { nowMs: 1700000060 * 1000, roomId: TEST_ROOM, role: 'h' });
  ok(!vExpired.ok && vExpired.reason === 'expired', 'token: expired at exp boundary');
  const vLast = await verifyToken(TEST_SECRET, token, { nowMs: 1700000059 * 1000 + 999, roomId: TEST_ROOM, role: 'h' });
  ok(vLast.ok, 'token: valid just before exp');
  const vBadSecret = await verifyToken('', token, { nowMs: TEST_NOW, roomId: TEST_ROOM, role: 'h' });
  ok(!vBadSecret.ok && vBadSecret.reason === 'bad_secret', 'token: empty secret rejected');
  const vOld = await verifyToken('another-secret-0123456789abcdef', token, { nowMs: TEST_NOW, roomId: TEST_ROOM, role: 'h' });
  ok(!vOld.ok && vOld.reason === 'bad_signature', 'token: wrong secret rejected');
  for (const bad of ['', 'abc', 'a.b.c', token + '.x', token.replace('.', '..')]) {
    const r = await verifyToken(TEST_SECRET, bad, { nowMs: TEST_NOW, roomId: TEST_ROOM, role: 'h' });
    ok(!r.ok && r.reason === 'malformed', `token: malformed rejected (${bad.slice(0, 8)})`);
  }
  const shortTtl = await signToken(TEST_SECRET, { roomId: TEST_ROOM, role: 'g', nowMs: TEST_NOW, nonce: TEST_NONCE, ttlS: 30 });
  const vTtl = await verifyToken(TEST_SECRET, shortTtl, { nowMs: TEST_NOW, roomId: TEST_ROOM, role: 'g', ttlS: 60 });
  ok(!vTtl.ok && vTtl.reason === 'bad_ttl', 'token: ttl mismatch rejected');
  const protocols = encodeTokenProtocols(token);
  eq(protocols, 'galetide-v1, galetide.tok.' + token, 'token: encode subprotocols');
  const parsed = parseTokenProtocols(protocols);
  ok(parsed.ok && parsed.token === token, 'token: parse subprotocols');
  ok(!parseTokenProtocols('galetide.tok.' + token).ok, 'token: base protocol required');
  ok(!parseTokenProtocols('galetide-v1, galetide.tok.a, galetide.tok.b').ok, 'token: duplicate token protocol rejected');
  ok(!parseTokenProtocols('galetide-v1, galetide.tok.' + token + ', extra').ok, 'token: extra protocol rejected');
}

// ---------- lobby core ----------
function lobbyIds(): LobbyCtx['makeIds'] {
  let n = 0;
  return {
    roomId: () => 'R'.repeat(21) + String(n++),
    nonce: () => 'N'.repeat(22),
    seed: () => 0xfffffffe,
  };
}
function lctx(now: number, mode: LobbyCtx['mode'] = 'on', config: NetConfig = DEFAULT_CONFIG): LobbyCtx {
  return { now, config, mode, makeIds: lobbyIds() };
}
function lrun(state: LobbyState, ev: Parameters<typeof reduceLobby>[1], ctx: LobbyCtx) {
  return reduceLobby(state, ev, ctx);
}
{
  // cross-region preference: oldest VN pairs with US, not the younger VN
  let s = emptyLobbyState();
  s = lrun(s, { t: 'open', connId: 'a', region: 'VN' }, lctx(0)).state;
  s = lrun(s, { t: 'hello', connId: 'a', v: 1, rulesetHash: 'quick-v1' }, lctx(0)).state;
  s = lrun(s, { t: 'open', connId: 'b', region: 'VN' }, lctx(1000)).state;
  s = lrun(s, { t: 'hello', connId: 'b', v: 1, rulesetHash: 'quick-v1' }, lctx(1000)).state;
  s = lrun(s, { t: 'open', connId: 'c', region: 'US' }, lctx(2000)).state;
  const r = lrun(s, { t: 'hello', connId: 'c', v: 1, rulesetHash: 'quick-v1' }, lctx(2000));
  eq(r.matches.length, 1, 'lobby: cross-region pair created');
  eq([r.matches[0]?.hostConnId, r.matches[0]?.guestConnId], ['a', 'c'], 'lobby: oldest host pairs cross-region first');
  eq(r.matches[0]?.seed, 0x7ffffffe, 'lobby: seed masked to 31 bits');
  eq(r.matches[0]?.exp, 62, 'lobby: exp = floor(now/1000)+ttl (now 2000ms => 2+60)');
  eq(r.matches[0]?.peerRegionHost, 'US', 'lobby: host sees guest region');
  eq(r.state.entries['a']?.st, 'matched', 'lobby: host marked matched');
  eq(r.state.entries['c']?.st, 'matched', 'lobby: guest marked matched');
  eq(r.state.entries['b']?.st, 'queued', 'lobby: same-region younger stays queued');

  // unknown is not cross-region; relax at exactly 15s
  let u = emptyLobbyState();
  u = lrun(u, { t: 'open', connId: 'a', region: 'XX' }, lctx(0)).state;
  u = lrun(u, { t: 'hello', connId: 'a', v: 1, rulesetHash: 'quick-v1' }, lctx(0)).state;
  u = lrun(u, { t: 'open', connId: 'b', region: 'VN' }, lctx(1000)).state;
  let ur = lrun(u, { t: 'hello', connId: 'b', v: 1, rulesetHash: 'quick-v1' }, lctx(1000));
  eq(ur.matches.length, 0, 'lobby: unknown is not treated as cross-region');
  ur = lrun(ur.state, { t: 'poll', connId: 'a' }, lctx(14999));
  eq(ur.matches.length, 0, 'lobby: no relax at 14999ms');
  ur = lrun(ur.state, { t: 'poll', connId: 'a' }, lctx(15000));
  eq(ur.matches.length, 1, 'lobby: relax at exactly 15000ms');

  // same-region relax only at 15s, host earlier
  let sr = emptyLobbyState();
  sr = lrun(sr, { t: 'open', connId: 'a', region: 'VN' }, lctx(0)).state;
  sr = lrun(sr, { t: 'hello', connId: 'a', v: 1, rulesetHash: 'quick-v1' }, lctx(0)).state;
  sr = lrun(sr, { t: 'open', connId: 'b', region: 'VN' }, lctx(1000)).state;
  sr = lrun(sr, { t: 'hello', connId: 'b', v: 1, rulesetHash: 'quick-v1' }, lctx(1000)).state;
  ok(lrun(sr, { t: 'poll', connId: 'b' }, lctx(14999)).matches.length === 0, 'lobby: same-region not before 15s');
  const sm = lrun(sr, { t: 'poll', connId: 'b' }, lctx(15000));
  eq(sm.matches.length, 1, 'lobby: same-region pairs at 15s via poll');
  eq([sm.matches[0]?.hostConnId, sm.matches[0]?.guestConnId], ['a', 'b'], 'lobby: earlier entry is host');

  // stale at 50s
  let st = emptyLobbyState();
  st = lrun(st, { t: 'open', connId: 'a', region: 'VN' }, lctx(0)).state;
  st = lrun(st, { t: 'hello', connId: 'a', v: 1, rulesetHash: 'quick-v1' }, lctx(0)).state;
  const stale = lrun(st, { t: 'poll', connId: 'a' }, lctx(50000));
  ok(stale.state.entries['a'] === undefined, 'lobby: stale entry removed at 50s');
  ok(stale.effects.some((e) => e.t === 'close' && e.code === 1000 && e.reason === 'stale'), 'lobby: stale close 1000');

  // duplicate hello idempotent, poll limit, queue cap
  let d = emptyLobbyState();
  d = lrun(d, { t: 'open', connId: 'a', region: 'VN' }, lctx(0)).state;
  d = lrun(d, { t: 'hello', connId: 'a', v: 1, rulesetHash: 'quick-v1' }, lctx(0)).state;
  d = lrun(d, { t: 'hello', connId: 'a', v: 1, rulesetHash: 'quick-v1' }, lctx(5000)).state;
  eq(d.entries['a']?.joinedAt, 0, 'lobby: duplicate hello preserves joinedAt');
  let p = lrun(d, { t: 'poll', connId: 'a' }, lctx(15000));
  ok(p.effects.length === 0, 'lobby: poll 1 accepted');
  p = lrun(p.state, { t: 'poll', connId: 'a' }, lctx(30000));
  ok(p.effects.length === 0, 'lobby: poll 2 accepted');
  p = lrun(p.state, { t: 'poll', connId: 'a' }, lctx(31000));
  ok(p.effects.some((e) => e.t === 'close' && e.code === 4004), 'lobby: third poll rejected 4004');

  const capCfg: NetConfig = { ...DEFAULT_CONFIG, queueCap: 2 };
  let q = emptyLobbyState();
  for (const id of ['a', 'b']) {
    q = lrun(q, { t: 'open', connId: id, region: 'VN' }, lctx(0, 'on', capCfg)).state;
    q = lrun(q, { t: 'hello', connId: id, v: 1, rulesetHash: 'quick-v1' }, lctx(0, 'on', capCfg)).state;
  }
  q = lrun(q, { t: 'open', connId: 'c', region: 'VN' }, lctx(0, 'on', capCfg)).state;
  const qc = lrun(q, { t: 'hello', connId: 'c', v: 1, rulesetHash: 'quick-v1' }, lctx(0, 'on', capCfg));
  ok(qc.effects.some((e) => e.t === 'send' && e.msg.t === 'error' && e.msg.code === 'busy'), 'lobby: queue cap sends busy error');
  ok(qc.effects.some((e) => e.t === 'close' && e.code === 1013), 'lobby: queue cap closes 1013');
  ok(qc.state.entries['c'] === undefined, 'lobby: overflow entry removed');

  // matched capacity + matched TTL
  let m = emptyLobbyState();
  m = lrun(m, { t: 'open', connId: 'a', region: 'VN' }, lctx(0)).state;
  m = lrun(m, { t: 'hello', connId: 'a', v: 1, rulesetHash: 'quick-v1' }, lctx(0)).state;
  m = lrun(m, { t: 'open', connId: 'b', region: 'US' }, lctx(1000)).state;
  m = lrun(m, { t: 'hello', connId: 'b', v: 1, rulesetHash: 'quick-v1' }, lctx(1000)).state;
  m = lrun(m, { t: 'open', connId: 'c', region: 'VN' }, lctx(2000)).state;
  const mn = lrun(m, { t: 'hello', connId: 'c', v: 1, rulesetHash: 'quick-v1' }, lctx(2000));
  ok(mn.effects.some((e) => e.t === 'send' && e.msg.t === 'queued'), 'lobby: matched entries do not block new queue');
  const mAlive = lrun(mn.state, { t: 'open', connId: 'd', region: 'VN' }, lctx(1000 + DEFAULT_CONFIG.matchedTtlMs - 1));
  eq(mAlive.state.entries['a']?.st, 'matched', 'lobby: matched entry alive at TTL-1');
  const mttl = lrun(mn.state, { t: 'poll', connId: 'a' }, lctx(1000 + DEFAULT_CONFIG.matchedTtlMs));
  ok(mttl.effects.some((e) => e.t === 'close' && e.connId === 'a' && e.reason === 'stale'), 'lobby: matched TTL sweep');

  // lobby rate bucket: capacity 5, refill 1/s (open is free)
  let lb = emptyLobbyState();
  lb = lrun(lb, { t: 'open', connId: 'a', region: 'VN' }, lctx(0)).state;
  lb = lrun(lb, { t: 'hello', connId: 'a', v: 1, rulesetHash: 'quick-v1' }, lctx(0)).state;
  for (let i = 0; i < 4; i++) {
    const h = lrun(lb, { t: 'hello', connId: 'a', v: 1, rulesetHash: 'quick-v1' }, lctx(0));
    ok(h.effects.some((e) => e.t === 'send' && e.msg.t === 'queued'), 'lobby: bucket has tokens ' + (4 - i));
    lb = h.state;
  }
  const lbOver = lrun(lb, { t: 'poll', connId: 'a' }, lctx(0));
  ok(lbOver.effects.some((e) => e.t === 'close' && e.code === 4004 && e.reason === 'rate'), 'lobby: bucket empty rejects 4004');
  const lbRefill = lrun(lb, { t: 'poll', connId: 'a' }, lctx(1000));
  ok(lbRefill.effects.length === 0 && lbRefill.state.entries['a']?.polls === 1, 'lobby: bucket refills 1 token after 1s');

  // mode drain/stop & invalid version/ruleset
  let md = emptyLobbyState();
  md = lrun(md, { t: 'open', connId: 'a', region: 'VN' }, lctx(0, 'drain')).state;
  const mdH = lrun(md, { t: 'hello', connId: 'a', v: 1, rulesetHash: 'quick-v1' }, lctx(0, 'drain'));
  ok(mdH.effects.some((e) => e.t === 'close' && e.code === 1012), 'lobby: drain rejects queue');
  ok(mdH.effects.some((e) => e.t === 'send' && e.msg.t === 'error' && e.msg.code === 'unavailable'), 'lobby: drain error frame');
  let bv = emptyLobbyState();
  bv = lrun(bv, { t: 'open', connId: 'a', region: 'VN' }, lctx(0)).state;
  const bvr = lrun(bv, { t: 'hello', connId: 'a', v: 2, rulesetHash: 'quick-v1' }, lctx(0));
  ok(bvr.effects.some((e) => e.t === 'close' && e.code === 4001), 'lobby: version mismatch 4001');
  const brr = lrun(bv, { t: 'hello', connId: 'a', v: 1, rulesetHash: 'old' }, lctx(0));
  ok(brr.effects.some((e) => e.t === 'close' && e.code === 4001), 'lobby: ruleset mismatch 4001');

  // bye/close and tile-break host tie
  let bye = emptyLobbyState();
  bye = lrun(bye, { t: 'open', connId: 'a', region: 'VN' }, lctx(0)).state;
  bye = lrun(bye, { t: 'hello', connId: 'a', v: 1, rulesetHash: 'quick-v1' }, lctx(0)).state;
  const by = lrun(bye, { t: 'bye', connId: 'a' }, lctx(1000));
  ok(by.effects.some((e) => e.t === 'close' && e.code === 1000 && e.reason === 'bye'), 'lobby: bye close 1000');
  ok(by.state.entries['a'] === undefined, 'lobby: bye removes entry');
  let tie = emptyLobbyState();
  tie = lrun(tie, { t: 'open', connId: 'b', region: 'US' }, lctx(0)).state;
  tie = lrun(tie, { t: 'hello', connId: 'b', v: 1, rulesetHash: 'quick-v1' }, lctx(0)).state;
  tie = lrun(tie, { t: 'open', connId: 'a', region: 'VN' }, lctx(0)).state;
  const tr = lrun(tie, { t: 'hello', connId: 'a', v: 1, rulesetHash: 'quick-v1' }, lctx(0));
  eq(tr.matches[0]?.hostConnId, 'a', 'lobby: equal joinedAt tie-break by connId');
}

// ---------- room core ----------
function rctx(now: number, mode: RoomCtx['mode'] = 'on', config: NetConfig = DEFAULT_CONFIG): RoomCtx {
  return { now, config, mode };
}
function rmsg(state: RoomState, connId: string, msg: unknown, ctx: RoomCtx, raw?: string | ArrayBuffer) {
  return reduceRoom(state, { t: 'message', connId, raw: raw ?? JSON.stringify(msg) }, ctx);
}
{
  let s = emptyRoomState();
  let r = reduceRoom(s, { t: 'join', connId: 'h', role: 'host' }, rctx(0));
  s = r.state;
  ok(r.effects.some((e) => e.t === 'send' && e.connId === 'h' && (e.msg as { joined?: boolean }).joined === false), 'room: first join peer false');
  r = reduceRoom(s, { t: 'join', connId: 'g', role: 'guest' }, rctx(0));
  s = r.state;
  ok(r.effects.some((e) => e.t === 'send' && e.connId === 'g' && (e.msg as { joined?: boolean }).joined === true), 'room: second join new peer true');
  ok(r.effects.some((e) => e.t === 'send' && e.connId === 'h' && (e.msg as { joined?: boolean }).joined === true), 'room: second join existing peer true');
  const dup = reduceRoom(s, { t: 'join', connId: 'h2', role: 'host' }, rctx(0));
  ok(dup.effects.some((e) => e.t === 'close' && e.code === 4002 && e.reason === 'role_taken'), 'room: duplicate role 4002');
  const wrong = rmsg(s, 'g', { v: 1, t: 'snap' }, rctx(0));
  ok(wrong.effects.some((e) => e.t === 'close' && e.code === 4003 && e.reason === 'type'), 'room: wrong direction type rejected');
  ok(rmsg(s, 'g', { v: 1, t: 'in', seq: 1, throttle: 0.2, rudder: 0 }, rctx(0)).effects.length === 0, 'room: input before start dropped');
  ok(rmsg(s, 'g', { v: 1, t: 'in', seq: 1, throttle: 0.2, rudder: 0, fire: 'tap', fireSeq: 1 }, rctx(0)).effects.length === 0, 'room: fire before start dropped');

  r = rmsg(s, 'g', { v: 1, t: 'ctrl', c: 'ready', loaded: true }, rctx(1));
  ok(r.effects.some((e) => e.t === 'send' && e.connId === 'h' && (e.msg as { t: string }).t === 'ctrl'), 'room: ready forwarded to host');
  s = r.state;
  eq(s.guestReady, true, 'room: guestReady set');
  r = rmsg(s, 'h', { v: 1, t: 'ctrl', c: 'start', seed: 7, rulesetHash: 'quick-v1', tick: 0, countdownTicks: 90, hostSlot: 0 }, rctx(2));
  ok(r.effects.some((e) => e.t === 'send' && e.connId === 'g'), 'room: start forwarded to guest');
  s = r.state;
  eq(s.started, true, 'room: started set');
  const snap = {
    v: 1, t: 'snap', tick: 1, ackIn: 0, ships: [
      { x: 0, y: 0, z: 0, yaw: 0, speed: 0, throttle: 0, rudder: 0, hull: 100, reloadPort: 0, reloadStar: 0, dead: false, sinkT: 0 },
      { x: 1, y: 0, z: 0, yaw: 0, speed: 0, throttle: 0, rudder: 0, hull: 100, reloadPort: 0, reloadStar: 0, dead: false, sinkT: 0 },
    ], shells: [], outcome: null, timeLeftMs: 99000,
  };
  r = rmsg(s, 'h', snap, rctx(3));
  ok(r.effects.some((e) => e.t === 'send' && e.connId === 'g'), 'room: snapshot forwarded to guest');
  r = rmsg(s, 'g', { v: 1, t: 'in', seq: 2, throttle: 0.5, rudder: 0.1 }, rctx(4));
  ok(r.effects.some((e) => e.t === 'send' && e.connId === 'h'), 'room: input forwarded to host');
  r = rmsg(s, 'g', { v: 1, t: 'ctrl', c: 'surrender' }, rctx(5));
  ok(r.effects.some((e) => e.t === 'send' && e.connId === 'h'), 'room: surrender forwarded to host');
  r = rmsg(s, 'h', { v: 1, t: 'ctrl', c: 'finish', winner: 'host', reason: 'sunk', tick: 10 }, rctx(6));
  ok(r.effects.some((e) => e.t === 'send' && e.connId === 'g'), 'room: finish forwarded to guest');
  s = r.state;
  eq(s.finished, true, 'room: finished set');
  eq(s.outcome, { winner: 'host', reason: 'sunk', tick: 10 }, 'room: outcome set');
  ok(rmsg(s, 'h', { v: 1, t: 'ctrl', c: 'finish', winner: 'guest', reason: 'sunk', tick: 11 }, rctx(7)).effects.length === 0, 'room: duplicate finish ignored');
  ok(rmsg(s, 'g', { v: 1, t: 'in', seq: 3, throttle: 0.5, rudder: 0 }, rctx(8)).effects.length === 0, 'room: input after finish dropped');
  const badJson = rmsg(s, 'g', null, rctx(9), '{');
  ok(badJson.effects.some((e) => e.t === 'close' && e.code === 4003 && e.reason === 'bad_json'), 'room: bad JSON 4003');
  const bin = rmsg(s, 'g', null, rctx(10), new ArrayBuffer(4));
  ok(bin.effects.some((e) => e.t === 'close' && e.code === 4003 && e.reason === 'protocol'), 'room: binary 4003');
  const big = rmsg(s, 'h', null, rctx(11), '{"t":"snap","pad":"' + 'a'.repeat(9000) + '"}');
  ok(big.effects.some((e) => e.t === 'close' && e.code === 1009 && e.reason === 'too_big'), 'room: oversize 1009');

  // rate bucket: 10 burst, refill 25/s
  let rs = emptyRoomState();
  rs = reduceRoom(rs, { t: 'join', connId: 'h', role: 'host' }, rctx(0)).state;
  rs = reduceRoom(rs, { t: 'join', connId: 'g', role: 'guest' }, rctx(0)).state;
  let rate;
  for (let i = 0; i < 10; i++) {
    rate = rmsg(rs, 'g', { v: 1, t: 'ctrl', c: 'ping', id: i + 1, ts: 1 }, rctx(100));
    ok(rate.effects.length === 1 && rate.effects[0]?.t === 'send' && rate.effects[0]?.connId === 'h', 'room: burst frame ' + i + ' forwarded');
    rs = rate.state;
  }
  rate = rmsg(rs, 'g', { v: 1, t: 'ctrl', c: 'ping', id: 99, ts: 1 }, rctx(100));
  ok(rate.effects.some((e) => e.t === 'close' && e.code === 4004 && e.reason === 'rate'), 'room: 11th same-instant frame rate limited');
  let rs2 = rs;
  rate = rmsg(rs2, 'g', { v: 1, t: 'ctrl', c: 'ping', id: 100, ts: 1 }, rctx(140));
  ok(rate.effects.length === 1 && rate.effects[0]?.t === 'send' && rate.effects[0]?.connId === 'h', 'room: refilled one token after 40ms');
  rate = rmsg(rs2, 'g', { v: 1, t: 'ctrl', c: 'ping', id: 101, ts: 1 }, rctx(139));
  ok(rate.effects.some((e) => e.t === 'close' && e.code === 4004), 'room: 39ms after burst still rate limited');

  // stop closes all, drain lets existing continue
  let st = emptyRoomState();
  st = reduceRoom(st, { t: 'join', connId: 'h', role: 'host' }, rctx(0)).state;
  st = reduceRoom(st, { t: 'join', connId: 'g', role: 'guest' }, rctx(0)).state;
  const stop = reduceRoom(st, { t: 'message', connId: 'g', raw: '{"v":1,"t":"ctrl","c":"ping","id":1,"ts":1}' }, rctx(1, 'stop'));
  ok(stop.effects.filter((e) => e.t === 'send' && (e.msg as { c?: string }).c === 'stop').length === 2, 'room: stop sends ctrl stop to all');
  ok(stop.effects.filter((e) => e.t === 'close' && e.code === 1012).length === 2, 'room: stop closes all 1012');
  eq(stop.state.members, {}, 'room: stop clears state');
  const drainJoin = reduceRoom(emptyRoomState(), { t: 'join', connId: 'x', role: 'host' }, rctx(0, 'drain'));
  ok(drainJoin.effects.some((e) => e.t === 'close' && e.code === 1012), 'room: drain rejects join');
  const drainMsg = rmsg(st, 'g', { v: 1, t: 'ctrl', c: 'ping', id: 1, ts: 1 }, rctx(2, 'drain'));
  ok(drainMsg.effects.length === 1 && drainMsg.effects[0]?.t === 'send' && drainMsg.effects[0]?.connId === 'h', 'room: drain lets existing room continue');

  // leave & bye notices
  let lv = emptyRoomState();
  lv = reduceRoom(lv, { t: 'join', connId: 'h', role: 'host' }, rctx(0)).state;
  lv = reduceRoom(lv, { t: 'join', connId: 'g', role: 'guest' }, rctx(0)).state;
  const lvr = reduceRoom(lv, { t: 'leave', connId: 'g' }, rctx(1));
  ok(lvr.effects.some((e) => e.t === 'send' && e.connId === 'h' && (e.msg as { t?: string }).t === 'peer' && (e.msg as { joined: boolean }).joined === false), 'room: leave notifies peer');
  eq(lvr.state.members.guest, undefined, 'room: leave removes member');
  const byr = rmsg(lv, 'g', { v: 1, t: 'ctrl', c: 'bye' }, rctx(2));
  ok(byr.effects.some((e) => e.t === 'send' && e.connId === 'h' && (e.msg as { c?: string }).c === 'bye'), 'room: bye forwards to peer');
  ok(byr.effects.some((e) => e.t === 'close' && e.connId === 'g' && e.code === 1000 && e.reason === 'bye'), 'room: bye closes self 1000');
  ok(byr.effects.some((e) => e.t === 'send' && e.connId === 'h' && (e.msg as { t?: string }).t === 'peer'), 'room: bye notifies peer left');
}

// ---------- session FSM ----------
const CFG = DEFAULT_CONFIG;
function hasEffect(effects: { t: string }[], t: string): boolean {
  return effects.some((e) => e.t === t);
}
function arm(effects: { t: string; id?: string; deadlineAt?: number }[], id: string): number | undefined {
  const found = effects.find((e) => e.t === 'armTimer' && e.id === id);
  return found?.deadlineAt;
}
{
  let s: SessionState = initialSessionState();
  let out = reduceSession(s, { t: 'enter' }, 0, CFG);
  s = out.state;
  eq(s.phase, 'preflight', 'fsm: enter moves to preflight');
  out = reduceSession(s, { t: 'startSearch' }, 1000, CFG);
  s = out.state;
  eq(s.phase, 'connecting', 'fsm: startSearch moves to connecting');
  eq(s.attemptId, 1, 'fsm: attempt id increments');
  eq(arm(out.effects as { t: string; id?: string; deadlineAt?: number }[], 'connect'), 9000, 'fsm: connect timer 8s');
  out = reduceSession(s, { t: 'lobbyConnected', attemptId: 0 }, 1500, CFG);
  eq(out.state.phase, 'connecting', 'fsm: stale attempt ignored');
  out = reduceSession(s, { t: 'lobbyConnected', attemptId: 1 }, 2000, CFG);
  s = out.state;
  eq(s.phase, 'queued', 'fsm: lobbyConnected moves to queued');
  eq(arm(out.effects as { t: string; id?: string; deadlineAt?: number }[], 'poll'), 17000, 'fsm: poll timer at +15s');
  eq(arm(out.effects as { t: string; id?: string; deadlineAt?: number }[], 'ghostOffer'), 32000, 'fsm: ghost timer at +30s');
  eq(arm(out.effects as { t: string; id?: string; deadlineAt?: number }[], 'queueEnd'), 47000, 'fsm: queue end at +45s');
  ok(out.effects.some((e) => e.t === 'sendLobby'), 'fsm: sends lobby hello on connect');
  out = reduceSession(s, { t: 'timerFired', id: 'poll' }, 17000, CFG);
  s = out.state;
  ok(out.effects.some((e) => e.t === 'sendLobby' && (e.msg as { t: string }).t === 'poll'), 'fsm: poll effect at 15s');
  eq(arm(out.effects as { t: string; id?: string; deadlineAt?: number }[], 'poll'), 32000, 'fsm: second poll at 30s');
  out = reduceSession(s, { t: 'timerFired', id: 'poll' }, 32000, CFG);
  s = out.state;
  ok(out.effects.some((e) => e.t === 'sendLobby' && (e.msg as { t: string }).t === 'poll'), 'fsm: second poll sent');
  ok(arm(out.effects as { t: string; id?: string; deadlineAt?: number }[], 'poll') === undefined, 'fsm: no third poll');
  out = reduceSession(s, { t: 'timerFired', id: 'ghostOffer' }, 32000, CFG);
  ok(out.effects.some((e) => e.t === 'ui' && (e as { screen?: string }).screen === 'ghostOffer'), 'fsm: ghost offer effect at 30s');
  out = reduceSession(s, { t: 'timerFired', id: 'queueEnd' }, 47000, CFG);
  s = out.state;
  eq(s.phase, 'preflight', 'fsm: queue end returns to preflight');
  eq(s.error, 'queue_timeout', 'fsm: queue timeout error');
  ok(out.effects.some((e) => e.t === 'closeLobby'), 'fsm: queue end closes lobby');
  eq(s.timers, {}, 'fsm: queue end clears timers');
  out = reduceSession(s, { t: 'timerFired', id: 'queueEnd' }, 48000, CFG);
  eq(out.state.phase, 'preflight', 'fsm: stale timer after cleanup ignored');

  // matched → roomConnecting → guest path
  out = reduceSession(s, { t: 'startSearch' }, 5000, CFG);
  s = out.state;
  out = reduceSession(s, { t: 'lobbyConnected' }, 6000, CFG);
  s = out.state;
  out = reduceSession(s, { t: 'matched', role: 'guest' }, 7000, CFG);
  s = out.state;
  eq(s.phase, 'matched', 'fsm: matched phase');
  eq(s.role, 'guest', 'fsm: role stored');
  // O5: matched now keeps a room-connect deadline timer until openRoom/cancel.
  eq(s.timers, { matched: 15000 }, 'fsm: matched cancels queue timers and arms matched deadline');
  out = reduceSession(s, { t: 'openRoom' }, 7100, CFG);
  s = out.state;
  eq(s.phase, 'roomConnecting', 'fsm: openRoom moves to roomConnecting');
  eq(arm(out.effects as { t: string; id?: string; deadlineAt?: number }[], 'connect'), 15100, 'fsm: room connect 8s');
  out = reduceSession(s, { t: 'peerJoined' }, 7200, CFG);
  s = out.state;
  ok(out.effects.some((e) => e.t === 'sendRoom' && (e.msg as { c?: string }).c === 'ready'), 'fsm: guest sends ready on peer join');
  out = reduceSession(s, { t: 'startReceived' }, 7300, CFG);
  s = out.state;
  eq(s.phase, 'countdown', 'fsm: guest startReceived moves to countdown');
  eq(arm(out.effects as { t: string; id?: string; deadlineAt?: number }[], 'countdown'), 8800, 'fsm: countdown 1.5s');
  out = reduceSession(s, { t: 'timerFired', id: 'countdown' }, 8800, CFG);
  s = out.state;
  eq(s.phase, 'racing', 'fsm: countdown fires racing');
  eq(arm(out.effects as { t: string; id?: string; deadlineAt?: number }[], 'snapshotWarn'), 11800, 'fsm: guest snapshot watchdog 3s');
  eq(arm(out.effects as { t: string; id?: string; deadlineAt?: number }[], 'peerLost'), 23800, 'fsm: guest peer lost 15s');
  out = reduceSession(s, { t: 'timerFired', id: 'snapshotWarn' }, 11800, CFG);
  ok(out.effects.some((e) => e.t === 'notify' && e.code === 'peer_idle'), 'fsm: snapshot warning notify');
  eq(out.state.phase, 'racing', 'fsm: warning keeps racing');
  out = reduceSession(s, { t: 'snapshotReceived' }, 12000, CFG);
  s = out.state;
  eq(arm(out.effects as { t: string; id?: string; deadlineAt?: number }[], 'snapshotWarn'), 15000, 'fsm: snapshot resets warn timer');
  eq(arm(out.effects as { t: string; id?: string; deadlineAt?: number }[], 'peerLost'), 27000, 'fsm: snapshot resets peerLost timer');
  out = reduceSession(s, { t: 'finishReceived', winner: 'host', reason: 'sunk', tick: 100 }, 13000, CFG);
  s = out.state;
  eq(s.phase, 'sinking', 'fsm: finish moves to sinking');
  eq(s.outcome, { result: 'defeat', winner: 'host', reason: 'sunk', tick: 100 }, 'fsm: guest defeat mapped');
  out = reduceSession(s, { t: 'finishReceived', winner: 'guest', reason: 'sunk', tick: 101 }, 13100, CFG);
  eq(out.state.outcome?.winner, 'host', 'fsm: first outcome wins');
  out = reduceSession(s, { t: 'sinkDone' }, 14000, CFG);
  s = out.state;
  eq(s.phase, 'result', 'fsm: sinkDone moves to result');
  eq(s.resultAt, 14000, 'fsm: result timestamp');
  eq(arm(out.effects as { t: string; id?: string; deadlineAt?: number }[], 'requeueCooldown'), 19000, 'fsm: requeue cooldown 5s');
  out = reduceSession(s, { t: 'requeue' }, 18999, CFG);
  ok(out.state.phase === 'result' && hasEffect(out.effects, 'notify'), 'fsm: requeue before cooldown blocked');
  out = reduceSession(s, { t: 'requeue' }, 19000, CFG);
  eq(out.state.phase, 'connecting', 'fsm: requeue at cooldown enters connecting');
  eq(out.state.attemptId, 4, 'fsm: requeue increments attempt after preflight exit bump');
  eq(arm(out.effects as { t: string; id?: string; deadlineAt?: number }[], 'connect'), 27000, 'fsm: requeue connect 8s');

  // host path + idle watchdogs
  let hs: SessionState = initialSessionState();
  hs = reduceSession(hs, { t: 'enter' }, 0, CFG).state;
  hs = reduceSession(hs, { t: 'startSearch' }, 100, CFG).state;
  hs = reduceSession(hs, { t: 'lobbyConnected' }, 200, CFG).state;
  hs = reduceSession(hs, { t: 'matched', role: 'host' }, 300, CFG).state;
  hs = reduceSession(hs, { t: 'openRoom' }, 400, CFG).state;
  hs = reduceSession(hs, { t: 'peerJoined' }, 500, CFG).state;
  let ho = reduceSession(hs, { t: 'guestReady', startMsg: { v: 1, t: 'ctrl', c: 'start' } }, 600, CFG);
  hs = ho.state;
  eq(hs.phase, 'countdown', 'fsm: host guestReady moves countdown');
  ok(ho.effects.some((e) => e.t === 'sendRoom' && (e.msg as { c?: string }).c === 'start'), 'fsm: host sends start');
  ho = reduceSession(hs, { t: 'timerFired', id: 'countdown' }, 2100, CFG);
  hs = ho.state;
  eq(hs.phase, 'racing', 'fsm: host racing');
  eq(arm(ho.effects as { t: string; id?: string; deadlineAt?: number }[], 'idleWarn'), 17100, 'fsm: host idle warn 15s');
  eq(arm(ho.effects as { t: string; id?: string; deadlineAt?: number }[], 'idleConcede'), 47100, 'fsm: host idle concede 45s');
  ho = reduceSession(hs, { t: 'timerFired', id: 'idleWarn' }, 17100, CFG);
  ok(ho.effects.some((e) => e.t === 'notify' && e.code === 'peer_idle') && ho.state.phase === 'racing', 'fsm: host idle warning keeps racing');
  ho = reduceSession(hs, { t: 'timerFired', id: 'idleConcede' }, 47100, CFG);
  eq(ho.state.phase, 'sinking', 'fsm: host idle concede moves sinking');
  eq(ho.state.outcome, { result: 'victory', winner: 'host', reason: 'idle', tick: 0 }, 'fsm: host idle victory');

  // surrender / leave / peerLeft / socketClosed / cancel
  let rs = reduceSession(hs, { t: 'surrender' }, 1000, CFG);
  eq(rs.state.outcome, { result: 'defeat', winner: 'guest', reason: 'surrender', tick: 0 }, 'fsm: host surrender is defeat');
  let pl = reduceSession(hs, { t: 'peerLeft' }, 1000, CFG);
  eq(pl.state.outcome, { result: 'victory', winner: 'host', reason: 'disconnect', tick: 0 }, 'fsm: peerLeft gives victory');
  let sc = reduceSession(hs, { t: 'socketClosed' }, 1000, CFG);
  ok(sc.state.phase === 'preflight' && sc.state.error === 'network' && sc.state.outcome === null && hasEffect(sc.effects, 'closeRoom'), 'fsm: socketClosed racing exits neutrally without defeat');
  let qc = reduceSession(hs, { t: 'cancel' }, 1000, CFG);
  eq(qc.state.phase, 'sinking', 'fsm: cancel during racing moves sinking');
  eq(qc.state.outcome?.reason, 'surrender', 'fsm: cancel racing concedes surrender');
  const countdownState: SessionState = { ...hs, phase: 'countdown', timers: { countdown: 9999 } };
  let cd = reduceSession(countdownState, { t: 'cancel' }, 500, CFG);
  eq(cd.state.phase, 'preflight', 'fsm: cancel countdown returns preflight without result');
  eq(cd.state.outcome, null, 'fsm: cancel countdown has no outcome');

  const dbg = toNetDebug(qc.state, { tick: 5, rttMs: 42 });
  ok(!Object.prototype.hasOwnProperty.call(dbg, 'token'), 'fsm: debug has no token key');
  eq(dbg.phase, 'sinking', 'fsm: debug phase');
  eq(dbg.tick, 5, 'fsm: debug metrics merged');
  eq(dbg.lastError, qc.state.error, 'fsm: debug lastError');
}

// ---------- extended AC coverage ----------
{
  // Lobby boundaries & state errors
  let st = emptyLobbyState();
  st = lrun(st, { t: 'open', connId: 'a', region: 'VN' }, lctx(0)).state;
  st = lrun(st, { t: 'hello', connId: 'a', v: 1, rulesetHash: 'quick-v1' }, lctx(0)).state;
  ok(lrun(st, { t: 'poll', connId: 'a' }, lctx(49999)).state.entries['a'] !== undefined, 'lobby: entry alive at 49999ms');
  const byeStale = lrun(st, { t: 'bye', connId: 'a' }, lctx(50000));
  ok(byeStale.effects.some((e) => e.t === 'close' && e.reason === 'bye'), 'lobby: bye at stale boundary closes bye');
  ok(!byeStale.effects.some((e) => e.t === 'close' && e.reason === 'stale'), 'lobby: bye at stale boundary has no stale close');
  const closeStale = lrun(st, { t: 'close', connId: 'a' }, lctx(50000));
  eq(closeStale.effects, [], 'lobby: close at stale boundary emits nothing');
  eq(closeStale.state.entries['a'], undefined, 'lobby: close removes entry');

  let sw = emptyLobbyState();
  for (const id of ['a', 'b'] as const) {
    sw = lrun(sw, { t: 'open', connId: id, region: 'VN' }, lctx(0)).state;
    sw = lrun(sw, { t: 'hello', connId: id, v: 1, rulesetHash: 'quick-v1' }, lctx(0)).state;
  }
  const byeOther = lrun(sw, { t: 'bye', connId: 'b' }, lctx(50000));
  ok(byeOther.effects.some((e) => e.t === 'close' && e.connId === 'b' && e.reason === 'bye'), 'lobby: bye emits bye target');
  ok(byeOther.effects.some((e) => e.t === 'close' && e.connId === 'a' && e.reason === 'stale'), 'lobby: bye still sweeps other stale entries');
  eq(Object.keys(byeOther.state.entries).length, 0, 'lobby: bye sweep clears all entries');
  const closeOther = lrun(sw, { t: 'close', connId: 'b' }, lctx(50000));
  ok(closeOther.effects.some((e) => e.t === 'close' && e.connId === 'a' && e.reason === 'stale'), 'lobby: close still sweeps other stale entries');
  ok(!closeOther.effects.some((e) => e.connId === 'b'), 'lobby: close target emits no effect');
  eq(Object.keys(closeOther.state.entries).length, 0, 'lobby: close sweep clears all entries');

  let sbp = emptyLobbyState();
  sbp = lrun(sbp, { t: 'open', connId: 'a', region: 'US' }, lctx(0)).state;
  sbp = lrun(sbp, { t: 'hello', connId: 'a', v: 1, rulesetHash: 'quick-v1' }, lctx(0)).state;
  const sbpOpen = lrun(sbp, { t: 'open', connId: 'b', region: 'VN' }, lctx(50000));
  sbp = sbpOpen.state;
  const sbpr = lrun(sbp, { t: 'hello', connId: 'b', v: 1, rulesetHash: 'quick-v1' }, lctx(50000));
  eq(sbpOpen.matches.length + sbpr.matches.length, 0, 'lobby: stale sweep happens before pairing');
  ok(sbpOpen.effects.some((e) => e.t === 'close' && e.connId === 'a' && e.reason === 'stale'), 'lobby: stale not paired, closed');

  const pollNew = lrun(
    lrun(emptyLobbyState(), { t: 'open', connId: 'a', region: 'VN' }, lctx(0)).state,
    { t: 'poll', connId: 'a' },
    lctx(1),
  );
  ok(pollNew.effects.some((e) => e.t === 'close' && e.code === 4003 && e.reason === 'state'), 'lobby: poll in new state 4003');
  const dupOpen = lrun(
    lrun(emptyLobbyState(), { t: 'open', connId: 'a', region: 'VN' }, lctx(0)).state,
    { t: 'open', connId: 'a', region: 'VN' },
    lctx(1),
  );
  ok(dupOpen.effects.some((e) => e.t === 'close' && e.code === 4003), 'lobby: duplicate open 4003');

  const oneCfg: NetConfig = { ...DEFAULT_CONFIG, maxLobbyEntries: 1 };
  let ml = lrun(emptyLobbyState(), { t: 'open', connId: 'a', region: 'VN' }, lctx(0, 'on', oneCfg)).state;
  const ml2 = lrun(ml, { t: 'open', connId: 'b', region: 'VN' }, lctx(1, 'on', oneCfg));
  ok(ml2.effects.some((e) => e.t === 'close' && e.code === 1013), 'lobby: max entries 1013');
  ml = ml;

  let cap = emptyLobbyState();
  for (let i = 0; i < 200; i++) {
    const id = 'c' + String(i);
    cap = lrun(cap, { t: 'open', connId: id, region: 'VN' }, lctx(0)).state;
    cap = lrun(cap, { t: 'hello', connId: id, v: 1, rulesetHash: 'quick-v1' }, lctx(0)).state;
  }
  eq(Object.values(cap.entries).filter((e) => e.st === 'queued').length, 200, 'lobby: default queue cap holds 200');
  cap = lrun(cap, { t: 'open', connId: 'overflow', region: 'VN' }, lctx(0)).state;
  const over = lrun(cap, { t: 'hello', connId: 'overflow', v: 1, rulesetHash: 'quick-v1' }, lctx(0));
  ok(over.effects.some((e) => e.t === 'close' && e.code === 1013), 'lobby: 201st queued rejected 1013 by default cap');

  let pairS = emptyLobbyState();
  pairS = lrun(pairS, { t: 'open', connId: 'a', region: 'VN' }, lctx(0)).state;
  pairS = lrun(pairS, { t: 'hello', connId: 'a', v: 1, rulesetHash: 'quick-v1' }, lctx(0)).state;
  pairS = lrun(pairS, { t: 'open', connId: 'b', region: 'US' }, lctx(0)).state;
  pairS = lrun(pairS, { t: 'hello', connId: 'b', v: 1, rulesetHash: 'quick-v1' }, lctx(0)).state;
  const matchedHello = lrun(pairS, { t: 'hello', connId: 'a', v: 1, rulesetHash: 'quick-v1' }, lctx(100));
  ok(matchedHello.effects.some((e) => e.t === 'close' && e.code === 4003 && e.reason === 'state'), 'lobby: hello on matched is 4003 state');
  const pollMatched = lrun(pairS, { t: 'poll', connId: 'a' }, lctx(100));
  ok(pollMatched.effects.some((e) => e.t === 'close' && e.code === 4003), 'lobby: poll on matched is 4003');
  let stopQ = emptyLobbyState();
  stopQ = lrun(stopQ, { t: 'open', connId: 'a', region: 'VN' }, lctx(0)).state;
  stopQ = lrun(stopQ, { t: 'hello', connId: 'a', v: 1, rulesetHash: 'quick-v1' }, lctx(0)).state;
  const stopPoll = lrun(stopQ, { t: 'poll', connId: 'a' }, lctx(15000, 'stop'));
  ok(stopPoll.effects.some((e) => e.t === 'close' && e.code === 1012), 'lobby: stop mode poll closes 1012');
  ok(stopPoll.effects.some((e) => e.t === 'send' && e.msg.t === 'error' && e.msg.code === 'unavailable'), 'lobby: stop mode poll error');
  let two = emptyLobbyState();
  for (const [id, region] of [['a', 'VN'], ['b', 'US'], ['c', 'VN'], ['d', 'US']] as const) {
    two = lrun(two, { t: 'open', connId: id, region }, lctx(0)).state;
    two = lrun(two, { t: 'hello', connId: id, v: 1, rulesetHash: 'quick-v1' }, lctx(0)).state;
  }
  ok(two.entries['a']?.st === 'matched' && two.entries['b']?.st === 'matched' && two.entries['c']?.st === 'matched' && two.entries['d']?.st === 'matched', 'lobby: four entries form two matched pairs');
  ok(two.entries['a']?.rulesetHash === 'quick-v1', 'lobby: matched ruleset stored');

  // Room extended
  let room = emptyRoomState();
  room = reduceRoom(room, { t: 'join', connId: 'h', role: 'host' }, rctx(0)).state;
  room = reduceRoom(room, { t: 'join', connId: 'g', role: 'guest' }, rctx(0)).state;
  const dupConn = reduceRoom(room, { t: 'join', connId: 'h', role: 'guest' }, rctx(1));
  ok(dupConn.effects.some((e) => e.t === 'close' && e.code === 4002 && e.reason === 'role_taken'), 'room: duplicate connId rejected');
  const startEarly = rmsg(room, 'h', { v: 1, t: 'ctrl', c: 'start', seed: 1, rulesetHash: 'quick-v1', tick: 0, countdownTicks: 90, hostSlot: 0 }, rctx(1));
  ok(startEarly.effects.some((e) => e.t === 'close' && e.code === 4003 && e.reason === 'state'), 'room: start before ready 4003 state');
  const finishEarly = rmsg(room, 'h', { v: 1, t: 'ctrl', c: 'finish', winner: 'host', reason: 'sunk', tick: 1 }, rctx(1));
  ok(finishEarly.effects.some((e) => e.t === 'close' && e.code === 4003 && e.reason === 'state'), 'room: finish before start 4003 state');
  const surrendEarly = rmsg(room, 'g', { v: 1, t: 'ctrl', c: 'surrender' }, rctx(1));
  eq(surrendEarly.effects, [], 'room: surrender before start dropped');
  const ready1 = rmsg(room, 'g', { v: 1, t: 'ctrl', c: 'ready', loaded: true }, rctx(1));
  const ready2 = rmsg(ready1.state, 'g', { v: 1, t: 'ctrl', c: 'ready', loaded: true }, rctx(2));
  eq(ready2.effects, [], 'room: duplicate ready ignored');
  const guestLeft = reduceRoom(ready1.state, { t: 'leave', connId: 'g' }, rctx(3));
  eq(guestLeft.state.guestReady, false, 'room: guest leaving before start resets guestReady');
  const guestBye = rmsg(ready1.state, 'g', { v: 1, t: 'ctrl', c: 'bye' }, rctx(3));
  eq(guestBye.state.guestReady, false, 'room: guest bye before start resets guestReady');
  ok(guestBye.effects.some((e) => e.t === 'close' && e.connId === 'g' && e.reason === 'bye'), 'room: guest bye closes self');
  const startAfterBye = rmsg(guestBye.state, 'h', { v: 1, t: 'ctrl', c: 'start', seed: 1, rulesetHash: 'quick-v1', tick: 0, countdownTicks: 90, hostSlot: 0 }, rctx(4));
  ok(startAfterBye.effects.some((e) => e.t === 'close' && e.code === 4003 && e.reason === 'state'), 'room: start blocked after guest bye');
  const nonMember = rmsg(room, 'x', { v: 1, t: 'ctrl', c: 'ping', id: 1, ts: 1 }, rctx(1));
  ok(nonMember.effects.some((e) => e.t === 'close' && e.code === 4002 && e.reason === 'not_member'), 'room: non-member message closes 4002');

  let started = rmsg(room, 'g', { v: 1, t: 'ctrl', c: 'ready', loaded: true }, rctx(1));
  started = rmsg(started.state, 'h', { v: 1, t: 'ctrl', c: 'start', seed: 1, rulesetHash: 'quick-v1', tick: 0, countdownTicks: 90, hostSlot: 0 }, rctx(2));
  const evMsg = { v: 1, t: 'ev', evSeq: 1, tick: 1, events: [{ type: 'fired' }] };
  const evOk = rmsg(started.state, 'h', evMsg, rctx(3));
  ok(evOk.effects.length === 1 && evOk.effects[0]?.t === 'send' && evOk.effects[0]?.connId === 'g', 'room: ev forwarded in racing');
  const pongOk = rmsg(started.state, 'h', { v: 1, t: 'ctrl', c: 'pong', id: 1, ts: 5 }, rctx(4));
  ok(pongOk.effects.length === 1 && pongOk.effects[0]?.t === 'send' && pongOk.effects[0]?.connId === 'g', 'room: pong forwarded');
  const paddedIn = ' '.repeat(600) + JSON.stringify({ v: 1, t: 'in', seq: 1, throttle: 0.2, rudder: 0 });
  const padded = rmsg(started.state, 'g', null, rctx(5), paddedIn);
  ok(padded.effects.some((e) => e.t === 'close' && e.code === 1009 && e.reason === 'too_big'), 'room: whitespace-padded in >512B rejected 1009');
  const exactIn = JSON.stringify({ v: 1, t: 'in', seq: 2, throttle: 0.2, rudder: 0 });
  const exactPadded = exactIn + ' '.repeat(512 - byteLength(exactIn));
  const exactOk = rmsg(started.state, 'g', null, rctx(6), exactPadded);
  ok(exactOk.effects.length === 1 && exactOk.effects[0]?.t === 'send', 'room: exact 512B in accepted');
  const overIn = exactIn + ' '.repeat(513 - byteLength(exactIn));
  ok(rmsg(started.state, 'g', null, rctx(7), overIn).effects.some((e) => e.t === 'close' && e.code === 1009), 'room: 513B in rejected');

  let stopJoin = emptyRoomState();
  stopJoin = reduceRoom(stopJoin, { t: 'join', connId: 'h', role: 'host' }, rctx(0)).state;
  stopJoin = reduceRoom(stopJoin, { t: 'join', connId: 'g', role: 'guest' }, rctx(0)).state;
  const sj = reduceRoom(stopJoin, { t: 'join', connId: 'x', role: 'guest' }, rctx(1, 'stop'));
  ok(sj.effects.filter((e) => e.t === 'close' && e.code === 1012).length === 3, 'room: stop join closes existing and joiner');
  const sl = reduceRoom(stopJoin, { t: 'leave', connId: 'g' }, rctx(1, 'stop'));
  ok(sl.effects.filter((e) => e.t === 'close' && e.code === 1012).length === 2, 'room: stop leave closes both members');
  let both = emptyRoomState();
  both = reduceRoom(both, { t: 'join', connId: 'h', role: 'host' }, rctx(0)).state;
  both = reduceRoom(both, { t: 'join', connId: 'g', role: 'guest' }, rctx(0)).state;
  both = reduceRoom(both, { t: 'leave', connId: 'g' }, rctx(1)).state;
  const lastLeave = reduceRoom(both, { t: 'leave', connId: 'h' }, rctx(2));
  eq(lastLeave.state, emptyRoomState(), 'room: both leaving resets state');
  const hostBye = rmsg(both, 'h', { v: 1, t: 'ctrl', c: 'bye' }, rctx(3));
  ok(hostBye.effects.some((e) => e.t === 'close' && e.connId === 'h' && e.reason === 'bye'), 'room: bye without peer closes self');

  // Rate charge before parse + clock rollback
  let rb = emptyRoomState();
  rb = reduceRoom(rb, { t: 'join', connId: 'h', role: 'host' }, rctx(0)).state;
  rb = reduceRoom(rb, { t: 'join', connId: 'g', role: 'guest' }, rctx(0)).state;
  for (let i = 0; i < 10; i++) rb = rmsg(rb, 'g', { v: 1, t: 'ctrl', c: 'ping', id: i + 1, ts: 1 }, rctx(100)).state;
  const malformedAtLimit = rmsg(rb, 'g', null, rctx(100), '{');
  ok(malformedAtLimit.effects.some((e) => e.t === 'close' && e.code === 4004), 'room: malformed frame charged before parse (rate first)');
  const rollback = rmsg(rb, 'g', { v: 1, t: 'ctrl', c: 'ping', id: 99, ts: 1 }, rctx(50));
  ok(rollback.effects.some((e) => e.t === 'close' && e.code === 4004), 'room: clock rollback does not refill');
  const afterBack = rmsg(rollback.state, 'g', { v: 1, t: 'ctrl', c: 'ping', id: 100, ts: 1 }, rctx(140));
  ok(afterBack.effects.length === 1 && afterBack.effects[0]?.t === 'send', 'room: one token after clock catches up 40ms');

  // Input tracker extended
  let tr = createInputTracker();
  eq(takeInputForTick(tr, 5, DEFAULT_CONFIG).command, { throttle: 0, rudder: 0, fire: null }, 'input: empty tracker neutral');
  eq(takeInputForTick(tr, 5, DEFAULT_CONFIG).ackIn, -1, 'input: empty tracker ack -1');
  const snapshotTr = JSON.stringify(tr);
  const i1 = ingestInput(tr, { v: 1, t: 'in', seq: 1, throttle: 0.7, rudder: 0.4, fire: 'tap', fireSeq: 1 }, 10, DEFAULT_CONFIG);
  eq(JSON.stringify(tr), snapshotTr, 'input: ingest does not mutate tracker');
  tr = i1.tracker;
  const stale = takeInputForTick(tr, 41, DEFAULT_CONFIG);
  eq(stale.command, { throttle: 0, rudder: 0, fire: null }, 'input: stale clears queued fire');
  eq(stale.tracker.queuedFire, [], 'input: stale empties queued fire');
  const neutral = ingestInput(stale.tracker, { v: 1, t: 'in', seq: 2, throttle: 0.5, rudder: -0.5 }, 42, DEFAULT_CONFIG);
  eq(takeInputForTick(neutral.tracker, 43, DEFAULT_CONFIG).command.fire, null, 'input: no delayed fire after stale');
  eq(ingestInput(neutral.tracker, { v: 1, t: 'in', seq: 1, throttle: 0, rudder: 0 }, 44, DEFAULT_CONFIG).accepted, false, 'input: lower seq rejected');
  let many = createInputTracker();
  for (let i = 1; i <= 5; i++) {
    many = ingestInput(many, { v: 1, t: 'in', seq: i, throttle: 0.5, rudder: 0, fire: 'tap', fireSeq: i }, 10, DEFAULT_CONFIG).tracker;
  }
  eq(many.queuedFire.length, 4, 'input: queued fire capped at 4');
  for (let i = 0; i < 4; i++) {
    const t = takeInputForTick(many, 10 + i, DEFAULT_CONFIG);
    eq(t.command.fire, 'tap', 'input: queued fire released ' + i);
    many = t.tracker;
  }
  eq(takeInputForTick(many, 15, DEFAULT_CONFIG).command.fire, null, 'input: no fifth fire');

  // Snapshot/round3 extended
  const sampleSnap = {
    v: 1, t: 'snap', tick: 120, ackIn: 15,
    ships: [
      { x: 1.23456, y: 0, z: -3.4567, yaw: 0.1234, speed: 4.2, throttle: 0.8, rudder: -0.2, hull: 84, reloadPort: 0.5, reloadStar: 1.2, dead: false, sinkT: 0 },
      { x: 9.87654, y: 0, z: 3.4567, yaw: 2.1234, speed: 3.1, throttle: 0.4, rudder: 0.6, hull: 100, reloadPort: 2, reloadStar: 0, dead: false, sinkT: 0 },
    ],
    shells: Array.from({ length: 8 }, (_, i) => ({ x: i, y: 1, z: i * 0.1, vx: 3, vy: 0.1, vz: -2, owner: (i % 2) as 0 | 1, damage: 6, age: 0.5 })),
    outcome: null, timeLeftMs: 95000,
  };
  const sampleText = JSON.stringify(sampleSnap);
  ok(byteLength(sampleText) <= SNAPSHOT_TARGET_BYTES, 'snapshot: sample fits 4096B target');
  const roundTrip = parseJsonFrame(sampleText, 8192);
  ok(roundTrip.ok && validateSnap(roundTrip.value).ok, 'snapshot: sample round-trip validates');
  const bigLightning: Record<string, unknown> = {};
  for (let i = 0; i < 300; i++) bigLightning['k' + i] = i;
  bigLightning.arr = Array.from({ length: 1100 }, () => 0);
  let nested: unknown = 0;
  for (let i = 0; i < 20; i++) nested = [nested];
  bigLightning.deep = nested;
  const bigText = JSON.stringify({ ...sampleSnap, lightning: bigLightning });
  ok(byteLength(bigText) <= 8192, 'snapshot: extended lightning frame within cap');
  const bigParsed = parseJsonFrame(bigText, 8192);
  // O5 deliberately bounds lightning/event JSON graphs (depth <=8, keys <=32, array <=64).
  ok(bigParsed.ok && !validateSnap(bigParsed.value).ok, 'snapshot: O5 bounds reject oversized lightning graph');
  const wideEv: Record<string, unknown> = {};
  for (let i = 0; i < 300; i++) wideEv['k' + i] = i;
  ok(!validateEv({ v: 1, t: 'ev', evSeq: 1, tick: 1, events: [wideEv] }).ok, 'ev: O5 bounds reject >32-key event payload');
  ok(Number.isFinite(round3(1e308)), 'protocol: round3 large finite stays finite');
  eq(round3(-0.0001), 0, 'protocol: round3 negative tiny becomes zero');
  eq(round3(-1.2346), -1.235, 'protocol: round3 negative rounding');

  // Token extended
  const craft = (payload: unknown): string => {
    const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sig = createHmac('sha256', TEST_SECRET).update('galetide-room-token-v1.' + body).digest('base64url');
    return body + '.' + sig;
  };
  const basePayload = { v: 1, r: TEST_ROOM, s: 'h', iat: 1700000000, exp: 1700000060, n: TEST_NONCE };
  ok((await verifyToken(TEST_SECRET, craft(basePayload), { nowMs: TEST_NOW, roomId: TEST_ROOM, role: 'h' })).ok, 'token: crafted valid payload verifies');
  for (const [name, p] of [
    ['missing nonce', { v: 1, r: TEST_ROOM, s: 'h', iat: 1700000000, exp: 1700000060 }],
    ['extra key', { ...basePayload, x: 1 }],
    ['bad version', { ...basePayload, v: 2 }],
    ['bad role', { ...basePayload, s: 'x' }],
    ['string iat', { ...basePayload, iat: '1700000000' }],
    ['short nonce', { ...basePayload, n: 'short' }],
    ['negative iat', { ...basePayload, iat: -1, exp: 59 }],
    ['bad room', { ...basePayload, r: 'bad' }],
  ] as const) {
    const r = await verifyToken(TEST_SECRET, craft(p), { nowMs: TEST_NOW, roomId: TEST_ROOM, role: 'h' });
    ok(!r.ok && r.reason === 'bad_payload', `token: ${name} rejected bad_payload`);
  }
  const bodyTampered = GOLDEN.slice(0, 10) + (GOLDEN[10] === 'A' ? 'B' : 'A') + GOLDEN.slice(11);
  const vb = await verifyToken(TEST_SECRET, bodyTampered, { nowMs: TEST_NOW, roomId: TEST_ROOM, role: 'h' });
  ok(!vb.ok && vb.reason === 'bad_signature', 'token: body tamper rejected bad_signature');
  const vNoncanonBody = await verifyToken(TEST_SECRET, 'AB.' + 'A'.repeat(43), { nowMs: TEST_NOW, roomId: TEST_ROOM, role: 'h' });
  ok(!vNoncanonBody.ok && vNoncanonBody.reason === 'malformed', 'token: noncanonical body rejected malformed before sig check');
  const expiredTtl = craft({ ...basePayload, exp: basePayload.iat + 120 });
  const vExpiredTtl = await verifyToken(TEST_SECRET, expiredTtl, { nowMs: (basePayload.iat + 120) * 1000, roomId: TEST_ROOM, role: 'h' });
  ok(!vExpiredTtl.ok && vExpiredTtl.reason === 'expired', 'token: expired precedence over bad_ttl');
  const nonCanonical = GOLDEN.slice(0, -1) + (GOLDEN.endsWith('0') ? '1' : '0');
  const vn = await verifyToken(TEST_SECRET, nonCanonical, { nowMs: TEST_NOW, roomId: TEST_ROOM, role: 'h' });
  ok(!vn.ok && vn.reason === 'malformed', 'token: noncanonical signature rejected malformed');
  const vLong = await verifyToken(TEST_SECRET, 'a'.repeat(1025), { nowMs: TEST_NOW, roomId: TEST_ROOM, role: 'h' });
  ok(!vLong.ok && vLong.reason === 'malformed', 'token: overlong rejected malformed');
  const vNaN = await verifyToken(TEST_SECRET, GOLDEN, { nowMs: Number.NaN, roomId: TEST_ROOM, role: 'h' });
  ok(!vNaN.ok && vNaN.reason === 'malformed', 'token: NaN nowMs rejected malformed');
  let emptySignError = false;
  try {
    await signToken('', { roomId: TEST_ROOM, role: 'h', nowMs: TEST_NOW, nonce: TEST_NONCE });
  } catch {
    emptySignError = true;
  }
  ok(emptySignError, 'token: empty secret sign throws');
  let negativeSignError = false;
  try {
    await signToken(TEST_SECRET, { roomId: TEST_ROOM, role: 'h', nowMs: -1, nonce: TEST_NONCE });
  } catch {
    negativeSignError = true;
  }
  ok(negativeSignError, 'token: negative nowMs sign throws');
  ok(!parseTokenProtocols('galetide-v1, galetide-v1').ok, 'token: duplicate base protocol rejected');
  ok(!parseTokenProtocols('galetide-v1').ok, 'token: missing token protocol rejected');
  ok(!parseTokenProtocols('').ok, 'token: empty protocol header rejected');
  ok(parseTokenProtocols('galetide.tok.' + GOLDEN + ', galetide-v1').ok, 'token: reversed order accepted');

  // FSM extended
  let fs: SessionState = initialSessionState();
  let fo = reduceSession(fs, { t: 'preflightFail', code: 'network' }, 0, CFG);
  eq(fo.state.phase, 'idle', 'fsm: preflightFail ignored in idle');
  fs = reduceSession(fs, { t: 'enter' }, 0, CFG).state;
  fo = reduceSession(fs, { t: 'preflightFail', code: 'relay_unavailable' }, 1, CFG);
  ok(fo.state.error === 'relay_unavailable' && fo.effects.some((e) => e.t === 'notify'), 'fsm: preflightFail sets error');
  fo = reduceSession(fs, { t: 'preflightOk' }, 1, CFG);
  eq(fo.state.error, null, 'fsm: preflightOk clears error');
  fo = reduceSession(fs, { t: 'startSearch', healthOk: false }, 2, CFG);
  ok(fo.state.phase === 'preflight' && fo.state.error === 'relay_unavailable', 'fsm: unhealthy startSearch stays preflight');
  fo = reduceSession(fs, { t: 'startSearch' }, 1000, CFG);
  fs = fo.state;
  const early = reduceSession(fs, { t: 'timerFired', id: 'connect' }, 8999, CFG);
  eq(early.state.phase, 'connecting', 'fsm: connect timer at deadline-1 ignored');
  const late = reduceSession(fs, { t: 'timerFired', id: 'connect' }, 9000, CFG);
  ok(late.state.phase === 'preflight' && late.state.error === 'network', 'fsm: connect timeout at deadline');
  fo = reduceSession(fs, { t: 'lobbyError', closeCode: 4001 }, 2000, CFG);
  ok(fo.state.error === 'version_mismatch', 'fsm: closeCode 4001 maps version_mismatch');
  fo = reduceSession(fs, { t: 'lobbyError', closeCode: 4004 }, 2000, CFG);
  ok(fo.state.error === 'rate_limited', 'fsm: closeCode 4004 maps rate_limited');
  fo = reduceSession(fs, { t: 'lobbyError', closeCode: 1013 }, 2000, CFG);
  ok(fo.state.error === 'busy', 'fsm: closeCode 1013 maps busy');
  eq(mapCloseCode(1009), 'oversize', 'fsm: mapCloseCode 1009');
  eq(mapCloseCode(1012), 'relay_unavailable', 'fsm: mapCloseCode 1012');
  eq(mapCloseCode(401), 'token_expired', 'fsm: mapCloseCode 401');
  eq(mapCloseCode(9999), 'network', 'fsm: mapCloseCode unknown');

  let q: SessionState = initialSessionState();
  q = reduceSession(q, { t: 'enter' }, 0, CFG).state;
  q = reduceSession(q, { t: 'startSearch' }, 100, CFG).state;
  q = reduceSession(q, { t: 'lobbyConnected', attemptId: 1, region: 'VN' }, 200, CFG).state;
  const latePoll = reduceSession(q, { t: 'timerFired', id: 'poll' }, 30100 + 30000, CFG);
  q = latePoll.state;
  const delayedFirst = reduceSession(q, { t: 'timerFired', id: 'poll' }, 0, CFG);
  eq(delayedFirst.state.phase, 'queued', 'fsm: stale timer fire from earlier time ignored');
  const q2: SessionState = { ...q, pollsSent: 0, queueStartedAt: 0, timers: { poll: 15000 } };
  const firstLate = reduceSession(q2, { t: 'timerFired', id: 'poll' }, 30001, CFG);
  ok(firstLate.effects.some((e) => e.t === 'sendLobby'), 'fsm: late first poll sends');
  eq(arm(firstLate.effects as { t: string; id?: string; deadlineAt?: number }[], 'poll'), 30001, 'fsm: late first poll still arms second immediately');
  const secondLate = reduceSession(firstLate.state, { t: 'timerFired', id: 'poll' }, 30001, CFG);
  ok(secondLate.effects.some((e) => e.t === 'sendLobby'), 'fsm: second poll sent');
  eq(arm(secondLate.effects as { t: string; id?: string; deadlineAt?: number }[], 'poll'), undefined, 'fsm: no third poll after late first');
  const staleAttemptTimer = reduceSession(q, { t: 'timerFired', id: 'poll', attemptId: 0, }, 17000, CFG);
  eq(staleAttemptTimer.state.timers.poll, q.timers.poll, 'fsm: timer with old attempt ignored');

  let mq: SessionState = initialSessionState();
  mq = reduceSession(mq, { t: 'enter' }, 0, CFG).state;
  mq = reduceSession(mq, { t: 'startSearch' }, 0, CFG).state;
  mq = reduceSession(mq, { t: 'lobbyConnected' }, 0, CFG).state;
  const cred = { roomId: 'R'.repeat(22), token: 'secret-token-value', relayPath: '/ws/room', peerRegion: 'US', seed: 7, rulesetHash: 'quick-v1' };
  const mm = reduceSession(mq, { t: 'matched', role: 'guest', region: 'VN', matched: cred }, 100, CFG);
  ok(mm.effects.some((e) => e.t === 'roomCredentials' && (e as { payload?: unknown }).payload === cred), 'fsm: matched emits roomCredentials via effect');
  ok(!JSON.stringify(mm.state).includes('secret-token-value'), 'fsm: state does not store token');
  eq(mm.state.region, 'VN', 'fsm: matched stores region');
  mq = mm.state;
  const mc = reduceSession(mq, { t: 'cancel' }, 200, CFG);
  eq(mc.state.phase, 'preflight', 'fsm: cancel matched returns preflight');
  ok(mc.effects.some((e) => e.t === 'closeLobby') && mc.effects.some((e) => e.t === 'closeRoom'), 'fsm: cancel matched closes both sockets');

  let rr: SessionState = initialSessionState();
  rr = reduceSession(rr, { t: 'enter' }, 0, CFG).state;
  rr = reduceSession(rr, { t: 'startSearch' }, 0, CFG).state;
  rr = reduceSession(rr, { t: 'lobbyConnected' }, 0, CFG).state;
  rr = reduceSession(rr, { t: 'matched', role: 'host' }, 100, CFG).state;
  rr = reduceSession(rr, { t: 'openRoom' }, 200, CFG).state;
  const rcTimeout = reduceSession(rr, { t: 'timerFired', id: 'connect' }, 8200, CFG);
  ok(rcTimeout.state.phase === 'preflight' && rcTimeout.state.error === 'room_timeout', 'fsm: room connect timeout');
  const rcErr = reduceSession(rr, { t: 'roomError' }, 300, CFG);
  ok(rcErr.state.phase === 'preflight' && rcErr.state.error === 'relay_unavailable', 'fsm: roomError returns preflight');
  const rcPeerLeft = reduceSession(rr, { t: 'peerLeft' }, 300, CFG);
  ok(rcPeerLeft.state.phase === 'preflight' && rcPeerLeft.state.error === 'peer_left', 'fsm: peerLeft in roomConnecting');
  const rcCancel = reduceSession(rr, { t: 'cancel' }, 300, CFG);
  eq(rcCancel.state.phase, 'preflight', 'fsm: cancel roomConnecting');
  const cdPeerLeft = reduceSession(rr, { t: 'guestReady', startMsg: {} }, 300, CFG);
  const cdPeer = reduceSession(cdPeerLeft.state, { t: 'peerLeft' }, 400, CFG);
  ok(cdPeer.state.phase === 'preflight' && cdPeer.state.error === 'peer_left', 'fsm: peerLeft in countdown cancels');
  const cdSurrender = reduceSession(cdPeerLeft.state, { t: 'surrender' }, 400, CFG);
  eq(cdSurrender.state.phase, 'preflight', 'fsm: surrender in countdown cancels without result');
  eq(cdSurrender.state.outcome, null, 'fsm: surrender countdown no outcome');
  const cdSocket = reduceSession(cdPeerLeft.state, { t: 'socketClosed' }, 400, CFG);
  ok(cdSocket.state.phase === 'preflight' && cdSocket.state.error === 'disconnected', 'fsm: socketClosed countdown');
  const cdPagehide = reduceSession(cdPeerLeft.state, { t: 'pagehide' }, 400, CFG);
  eq(cdPagehide.state.phase, 'preflight', 'fsm: pagehide countdown cancels');

  // racing variants
  const raceBase = (role: 'host' | 'guest'): SessionState => {
    let s = initialSessionState();
    s = reduceSession(s, { t: 'enter' }, 0, CFG).state;
    s = reduceSession(s, { t: 'startSearch' }, 0, CFG).state;
    s = reduceSession(s, { t: 'lobbyConnected' }, 0, CFG).state;
    s = reduceSession(s, { t: 'matched', role }, 100, CFG).state;
    s = reduceSession(s, { t: 'openRoom' }, 200, CFG).state;
    s = reduceSession(s, { t: 'peerJoined' }, 300, CFG).state;
    if (role === 'host') s = reduceSession(s, { t: 'guestReady', startMsg: {} }, 400, CFG).state;
    else s = reduceSession(s, { t: 'startReceived' }, 400, CFG).state;
    s = reduceSession(s, { t: 'timerFired', id: 'countdown' }, 1900, CFG).state;
    return s;
  };
  const guestRace = raceBase('guest');
  const hostRace = raceBase('host');
  const draw = reduceSession(guestRace, { t: 'finishReceived', winner: 'draw', reason: 'timeout', tick: 6000 }, 5000, CFG);
  eq(draw.state.outcome, { result: 'draw', winner: 'draw', reason: 'timeout', tick: 6000 }, 'fsm: draw outcome mapped');
  const hostWin = reduceSession(guestRace, { t: 'finishReceived', winner: 'guest', reason: 'sunk', tick: 20 }, 5000, CFG);
  eq(hostWin.state.outcome?.result, 'victory', 'fsm: guest sees own victory');
  const hostLose = reduceSession(hostRace, { t: 'finishReceived', winner: 'guest', reason: 'sunk', tick: 20 }, 5000, CFG);
  eq(hostLose.state.outcome?.result, 'defeat', 'fsm: host sees defeat');
  const phRace = reduceSession(guestRace, { t: 'pagehide' }, 5000, CFG);
  eq(phRace.state.outcome, { result: 'defeat', winner: 'host', reason: 'disconnect', tick: 0 }, 'fsm: pagehide racing concedes disconnect');
  const lvRace = reduceSession(guestRace, { t: 'leave' }, 5000, CFG);
  eq(lvRace.state.outcome?.result, 'defeat', 'fsm: leave racing concedes');
  const lvSink = reduceSession(hostWin.state, { t: 'leave' }, 5100, CFG);
  eq(lvSink.state.phase, 'result', 'fsm: leave sinking moves result');
eq(lvSink.state.outcome, hostWin.state.outcome, 'fsm: leave sinking keeps outcome');
  const absorb = reduceSession(resultSnapshot(), { t: 'requeue', }, 0, CFG);
  ok(absorb.state.phase === 'result', 'fsm: requeue before resultAt blocked');
  const sinkRace = reduceSession(hostRace, { t: 'sinkDone' }, 5000, CFG);
  eq(sinkRace.state.phase, 'racing', 'fsm: sinkDone in racing ignored');
  const peerLostEarly = reduceSession(guestRace, { t: 'timerFired', id: 'peerLost' }, 1900 + 15000 - 1, CFG);
  eq(peerLostEarly.state.phase, 'racing', 'fsm: guest peerLost at 15s-1 ignored');
  const peerLostTampered = reduceSession(guestRace, { t: 'timerFired', id: 'peerLost' }, 1900 + 15000, CFG);
  ok(peerLostTampered.state.phase === 'preflight' && peerLostTampered.state.error === 'disconnected' && peerLostTampered.state.outcome === null && hasEffect(peerLostTampered.effects, 'closeRoom'), 'fsm: guest peerLost at 15s exits neutrally disconnected');
  const snapAt14k = reduceSession(guestRace, { t: 'snapshotReceived' }, 1900 + 14000, CFG);
  eq(arm(snapAt14k.effects as { t: string; id?: string; deadlineAt?: number }[], 'snapshotWarn'), 1900 + 14000 + 3000, 'fsm: snapshot resets 3s warn from last snapshot');
  eq(arm(snapAt14k.effects as { t: string; id?: string; deadlineAt?: number }[], 'peerLost'), 1900 + 14000 + 15000, 'fsm: snapshot resets 15s peerLost from last snapshot');
  const idleHost = reduceSession(hostRace, { t: 'peerInputSeen' }, 3000, CFG);
  eq(arm(idleHost.effects as { t: string; id?: string; deadlineAt?: number }[], 'idleWarn'), 18000, 'fsm: peerInputSeen resets idleWarn');
  eq(arm(idleHost.effects as { t: string; id?: string; deadlineAt?: number }[], 'idleConcede'), 48000, 'fsm: peerInputSeen resets idleConcede');
  const idleWarnEarly = reduceSession(hostRace, { t: 'timerFired', id: 'idleWarn' }, 1900 + 15000 - 1, CFG);
  eq(idleWarnEarly.state.phase, 'racing', 'fsm: idleWarn at deadline-1 ignored');
  eq(arm(idleWarnEarly.effects as { t: string; id?: string; deadlineAt?: number }[], 'idleWarn'), undefined, 'fsm: early idleWarn not consumed');
  const idleWarnNow = reduceSession(hostRace, { t: 'timerFired', id: 'idleWarn' }, 1900 + 15000, CFG);
  ok(idleWarnNow.effects.some((e) => e.t === 'notify' && e.code === 'peer_idle'), 'fsm: idleWarn at deadline notifies');
  const ghostEarly = reduceSession(mq, { t: 'cancel' }, 300, CFG);
  ok(ghostEarly.state.phase === 'preflight', 'fsm: cancel after matched works');
  let gq: SessionState = { ...initialSessionState(), phase: 'queued', queueStartedAt: 0, pollsSent: 0, timers: { ghostOffer: 30000, queueEnd: 45000 } };
  const ghostMinus = reduceSession(gq, { t: 'timerFired', id: 'ghostOffer' }, 29999, CFG);
  eq(ghostMinus.state.timers.ghostOffer, 30000, 'fsm: ghostOffer at deadline-1 ignored');
  const ghostAt = reduceSession(gq, { t: 'timerFired', id: 'ghostOffer' }, 30000, CFG);
  ok(ghostAt.effects.some((e) => e.t === 'ui' && (e as { screen?: string }).screen === 'ghostOffer'), 'fsm: ghostOffer at deadline fires');
  const qErr = reduceSession(gq, { t: 'lobbyError', closeCode: 1013 }, 100, CFG);
  ok(qErr.state.phase === 'preflight' && qErr.state.error === 'busy', 'fsm: queued lobbyError maps busy');
  const qCancel = reduceSession(gq, { t: 'cancel' }, 100, CFG);
  ok(qCancel.state.phase === 'preflight' && qCancel.effects.some((e) => e.t === 'closeLobby'), 'fsm: cancel queued');
  let res: SessionState = { ...initialSessionState(), phase: 'result', resultAt: 1000, outcome: { result: 'victory', winner: 'host', reason: 'sunk', tick: 5 }, timers: { requeueCooldown: 6000 }, queueStartedAt: 50, matchStartedAt: 100 };
  const resLeave = reduceSession(res, { t: 'leave' }, 2000, CFG);
  ok(resLeave.state.phase === 'preflight' && resLeave.state.queueStartedAt === null && resLeave.state.matchStartedAt === null, 'fsm: leave result clears timestamps');
  const staleReq = reduceSession(res, { t: 'requeue' }, 5999, CFG);
  ok(staleReq.state.phase === 'result' && staleReq.effects.some((e) => e.t === 'notify' && e.code === 'cooldown'), 'fsm: requeue cooldown exact code');
  const okReq = reduceSession(res, { t: 'requeue' }, 6000, CFG);
  ok(okReq.state.phase === 'connecting' && okReq.state.attemptId === 1, 'fsm: requeue at exact cooldown');
  res = res;
  const dbg2 = toNetDebug(mm.state, { queueMs: 12 });
  eq(Object.keys(dbg2).sort(), ['drops', 'inputs', 'lastError', 'phase', 'queueMs', 'region', 'role', 'rttMs', 'snapAgeMs', 'tick'], 'fsm: debug exact key set');
  ok(!JSON.stringify(dbg2).includes('secret-token-value') && dbg2.region === 'VN', 'fsm: debug has region and no token');
}

function resultSnapshot(): SessionState {
  let s = initialSessionState();
  s = reduceSession(s, { t: 'enter' }, 0, CFG).state;
  s = reduceSession(s, { t: 'startSearch' }, 0, CFG).state;
  s = reduceSession(s, { t: 'lobbyConnected' }, 0, CFG).state;
  s = reduceSession(s, { t: 'matched', role: 'host' }, 1, CFG).state;
  s = reduceSession(s, { t: 'openRoom' }, 2, CFG).state;
  s = reduceSession(s, { t: 'peerJoined' }, 3, CFG).state;
  s = reduceSession(s, { t: 'guestReady', startMsg: {} }, 4, CFG).state;
  s = reduceSession(s, { t: 'timerFired', id: 'countdown' }, 1504, CFG).state;
  s = reduceSession(s, { t: 'finishReceived', winner: 'host', reason: 'sunk', tick: 1 }, 2000, CFG).state;
  s = reduceSession(s, { t: 'sinkDone' }, 2500, CFG).state;
  return s;
}

// ---------- Q6: session lifecycle & match stability ----------
{
  const mkPre = (phase: 'connecting' | 'queued' | 'matched' | 'roomConnecting' | 'countdown'): SessionState => {
    let s = initialSessionState();
    s = reduceSession(s, { t: 'enter' }, 0, CFG).state;
    s = reduceSession(s, { t: 'startSearch' }, 10, CFG).state;
    if (phase === 'connecting') return s;
    s = reduceSession(s, { t: 'lobbyConnected' }, 20, CFG).state;
    if (phase === 'queued') return s;
    s = reduceSession(s, { t: 'matched', role: 'host' }, 30, CFG).state;
    if (phase === 'matched') return s;
    s = reduceSession(s, { t: 'openRoom' }, 40, CFG).state;
    s = reduceSession(s, { t: 'peerJoined' }, 50, CFG).state;
    if (phase === 'roomConnecting') return s;
    return reduceSession(s, { t: 'guestReady', startMsg: {} }, 60, CFG).state;
  };
  const mkGuestRaceQ6 = (): SessionState => {
    let s = initialSessionState();
    s = reduceSession(s, { t: 'enter' }, 0, CFG).state;
    s = reduceSession(s, { t: 'startSearch' }, 0, CFG).state;
    s = reduceSession(s, { t: 'lobbyConnected' }, 0, CFG).state;
    s = reduceSession(s, { t: 'matched', role: 'guest' }, 100, CFG).state;
    s = reduceSession(s, { t: 'openRoom' }, 200, CFG).state;
    s = reduceSession(s, { t: 'peerJoined' }, 300, CFG).state;
    s = reduceSession(s, { t: 'startReceived' }, 400, CFG).state;
    return reduceSession(s, { t: 'timerFired', id: 'countdown' }, 1900, CFG).state;
  };

  // QSB-34: RTT half-one-way countdown compensation + host/guest deadline alignment
  eq(guestCountdownMsForRtt(0, 1500), 1500, 'q6 countdown: zero rtt keeps full countdown');
  eq(guestCountdownMsForRtt(Number.NaN, 1500), 1500, 'q6 countdown: NaN rtt keeps full countdown');
  eq(guestCountdownMsForRtt(-40, 1500), 1500, 'q6 countdown: negative rtt keeps full countdown');
  eq(guestCountdownMsForRtt(200, 1500), 1400, 'q6 countdown: 200ms rtt removes 100ms one-way');
  eq(guestCountdownMsForRtt(400, 1500), 1300, 'q6 countdown: 400ms rtt removes 200ms one-way');
  eq(guestCountdownMsForRtt(5000, 1500), 0, 'q6 countdown: huge rtt clamps to zero');
  eq(guestCountdownMsForRtt(1, 1500), 1499, 'q6 countdown: 1ms rtt rounds half to 1ms');
  let hostCd: SessionState = initialSessionState();
  hostCd = reduceSession(hostCd, { t: 'enter' }, 0, CFG).state;
  hostCd = reduceSession(hostCd, { t: 'startSearch' }, 0, CFG).state;
  hostCd = reduceSession(hostCd, { t: 'lobbyConnected' }, 0, CFG).state;
  hostCd = reduceSession(hostCd, { t: 'matched', role: 'host' }, 0, CFG).state;
  hostCd = reduceSession(hostCd, { t: 'openRoom' }, 0, CFG).state;
  hostCd = reduceSession(hostCd, { t: 'peerJoined' }, 0, CFG).state;
  const hostStart = reduceSession(hostCd, { t: 'guestReady', startMsg: {} }, 1000, CFG);
  const hostDeadline = arm(hostStart.effects as { t: string; id?: string; deadlineAt?: number }[], 'countdown');
  eq(hostDeadline, 2500, 'q6 countdown: host deadline now+1500');
  let guestCd = mkPre('roomConnecting');
  guestCd = { ...guestCd, role: 'guest' };
  guestCd = reduceSession(guestCd, { t: 'peerJoined' }, 1000, CFG).state;
  const guestStart = reduceSession(guestCd, { t: 'startReceived', countdownMs: guestCountdownMsForRtt(200, 1500) }, 1100, CFG);
  const guestDeadline = arm(guestStart.effects as { t: string; id?: string; deadlineAt?: number }[], 'countdown');
  eq(guestDeadline, hostDeadline, 'q6 countdown: guest 100ms later with 200ms rtt aligns to host deadline');
  const guestNoRtt = reduceSession(guestCd, { t: 'startReceived' }, 1100, CFG);
  eq(arm(guestNoRtt.effects as { t: string; id?: string; deadlineAt?: number }[], 'countdown'), 2600, 'q6 countdown: no countdownMs keeps legacy full 1500ms');
  const guestClamp = reduceSession(guestCd, { t: 'startReceived', countdownMs: -500 }, 1100, CFG);
  eq(arm(guestClamp.effects as { t: string; id?: string; deadlineAt?: number }[], 'countdown'), 1100, 'q6 countdown: negative countdownMs clamps to 0');
  const guestClampHi = reduceSession(guestCd, { t: 'startReceived', countdownMs: 99999 }, 1100, CFG);
  eq(arm(guestClampHi.effects as { t: string; id?: string; deadlineAt?: number }[], 'countdown'), 2600, 'q6 countdown: overlong countdownMs clamps to config');

  // QSB-30: guest peerLost exits neutrally instead of conceding defeat
  const gRaceQ6 = mkGuestRaceQ6();
  const lostBefore = reduceSession(gRaceQ6, { t: 'timerFired', id: 'peerLost' }, 1900 + DEFAULT_CONFIG.peerLostMs - 1, CFG);
  ok(lostBefore.state.phase === 'racing' && lostBefore.state.outcome === null, 'q6 peerLost: before deadline ignored');
  const lostAt = reduceSession(gRaceQ6, { t: 'timerFired', id: 'peerLost' }, 1900 + DEFAULT_CONFIG.peerLostMs, CFG);
  ok(lostAt.state.phase === 'preflight' && lostAt.state.error === 'disconnected' && lostAt.state.outcome === null && lostAt.state.resultAt === null, 'q6 peerLost: neutral preflight disconnected, no outcome');
  ok(hasEffect(lostAt.effects, 'closeRoom') && lostAt.effects.some((e) => e.t === 'notify' && e.code === 'disconnected') && !lostAt.effects.some((e) => e.t === 'ui' && (e as { screen?: string }).screen === 'sinking'), 'q6 peerLost: closes room + notifies disconnected, never sinking');
  eq(lostAt.state.attemptId, gRaceQ6.attemptId + 1, 'q6 peerLost: attempt bumped on preflight exit');
  const lostSnap = reduceSession(gRaceQ6, { t: 'snapshotReceived' }, 1900 + 14000, CFG);
  ok(lostSnap.state.phase === 'racing' && arm(lostSnap.effects as { t: string; id?: string; deadlineAt?: number }[], 'peerLost') === 1900 + 14000 + DEFAULT_CONFIG.peerLostMs, 'q6 peerLost: snapshot still resets watchdog');

  // QSB-32/33: close/error policy matrix while racing
  const closeMatrix: Array<[number, string]> = [
    [1006, 'network'], [1001, 'network'], [1011, 'network'], [1000, 'network'], [4003, 'network'],
    [4001, 'version_mismatch'], [4004, 'rate_limited'], [1009, 'oversize'], [1013, 'busy'], [4002, 'busy'],
    [1012, 'relay_unavailable'], [503, 'relay_unavailable'],
  ];
  for (const [code, expected] of closeMatrix) {
    const base = mkGuestRaceQ6();
    const r = reduceSession(base, { t: 'socketClosed', closeCode: code }, 3000, CFG);
    ok(r.state.phase === 'preflight' && r.state.error === expected && r.state.outcome === null && r.state.resultAt === null && hasEffect(r.effects, 'closeRoom') && !r.effects.some((e) => e.t === 'ui' && (e as { screen?: string }).screen === 'sinking'), `q6 close ${code}: neutral preflight error ${expected}, no defeat`);
    eq(r.state.attemptId, base.attemptId + 1, `q6 close ${code}: attempt bumped`);
    const rr = reduceSession(base, { t: 'roomError', closeCode: code }, 3000, CFG);
    ok(rr.state.phase === 'preflight' && rr.state.error === expected && rr.state.outcome === null && hasEffect(rr.effects, 'closeRoom'), `q6 roomError close ${code}: neutral preflight ${expected}`);
  }
  for (const code of ['network', 'busy', 'rate_limited', 'version_mismatch', 'oversize', 'token_expired'] as const) {
    const base = mkGuestRaceQ6();
    const r = reduceSession(base, { t: 'roomError', code }, 3000, CFG);
    ok(r.state.phase === 'preflight' && r.state.error === code && r.state.outcome === null && hasEffect(r.effects, 'closeRoom'), `q6 roomError ${code}: neutral preflight without defeat`);
  }
  const killR = reduceSession(mkGuestRaceQ6(), { t: 'roomError', code: 'relay_unavailable' }, 3000, CFG);
  ok(killR.state.phase === 'preflight' && killR.state.error === 'relay_unavailable' && killR.state.outcome === null && hasEffect(killR.effects, 'closeRoom'), 'q6 kill-switch unavailable: terminal relay_unavailable error');
  const noCodeClose = reduceSession(mkGuestRaceQ6(), { t: 'socketClosed' }, 3000, CFG);
  ok(noCodeClose.state.phase === 'preflight' && noCodeClose.state.error === 'network' && noCodeClose.state.outcome === null, 'q6 socketClosed no code racing: neutral network');
  const staleLost = reduceSession(mkGuestRaceQ6(), { t: 'socketClosed', closeCode: 1006, attemptId: 999 }, 3000, CFG);
  ok(staleLost.state.phase === 'racing' && staleLost.state.outcome === null, 'q6 stale socketClosed ignored');

  // QSB-31/35/37: interrupt + attempt bump + cancel/leave pre-race generation
  for (const phase of ['connecting', 'queued', 'matched', 'roomConnecting', 'countdown'] as const) {
    const base = mkPre(phase);
    const r = reduceSession(base, { t: 'interrupt' }, 1000, CFG);
    const closeLobby = phase === 'connecting' || phase === 'queued' || phase === 'matched';
    const closeRoom = phase === 'matched' || phase === 'roomConnecting' || phase === 'countdown';
    ok(r.state.phase === 'preflight' && r.state.error === 'interrupted' && r.state.outcome === null && r.state.attemptId === base.attemptId + 1 && r.state.timers && Object.keys(r.state.timers).length === 0, `q6 interrupt ${phase}: preflight interrupted attempt+1 timers cleared`);
    eq(hasEffect(r.effects, 'closeLobby'), closeLobby, `q6 interrupt ${phase}: closeLobby policy`);
    eq(hasEffect(r.effects, 'closeRoom'), closeRoom, `q6 interrupt ${phase}: closeRoom policy`);
    ok(r.effects.some((e) => e.t === 'notify' && e.code === 'interrupted'), `q6 interrupt ${phase}: notify interrupted`);
  }
  const intRacing = reduceSession(mkGuestRaceQ6(), { t: 'interrupt' }, 3000, CFG);
  ok(intRacing.state.phase === 'racing' && intRacing.state.attemptId === mkGuestRaceQ6().attemptId, 'q6 interrupt racing: no-op');
  const intPre = reduceSession(initialSessionState(), { t: 'interrupt' }, 0, CFG);
  eq(intPre.state, initialSessionState(), 'q6 interrupt idle: no-op');
  for (const phase of ['connecting', 'queued', 'matched', 'roomConnecting', 'countdown'] as const) {
    const base = mkPre(phase);
    const r = reduceSession(base, { t: phase === 'matched' ? 'leave' : 'cancel' }, 1000, CFG);
    ok(r.state.phase === 'preflight' && r.state.error === null && r.state.attemptId === base.attemptId + 1, `q6 cancel/leave ${phase}: preflight attempt+1`);
    const stale = reduceSession(r.state, { t: 'matched', role: 'host', attemptId: base.attemptId }, 1100, CFG);
    ok(stale.state.phase === 'preflight' && stale.effects.length === 0, `q6 late matched after ${phase} cancel: old attempt ignored`);
  }
  let conBump: SessionState = initialSessionState();
  conBump = reduceSession(conBump, { t: 'enter' }, 0, CFG).state;
  conBump = reduceSession(conBump, { t: 'startSearch' }, 10, CFG).state;
  const conBumpErr = reduceSession(conBump, { t: 'lobbyError', closeCode: 4001 }, 100, CFG);
  ok(conBumpErr.state.phase === 'preflight' && conBumpErr.state.error === 'version_mismatch' && conBumpErr.state.attemptId === conBump.attemptId + 1, 'q6 error pre-race: lobbyError bumps attempt');
  const qQueued = mkPre('queued');
  const qEnd = reduceSession(qQueued, { t: 'timerFired', id: 'queueEnd' }, 46000, CFG);
  ok(qEnd.state.phase === 'preflight' && qEnd.state.error === 'queue_timeout' && qEnd.state.attemptId === qQueued.attemptId + 1, 'q6 error pre-race: queue timeout bumps attempt');
  const lateLobbyErr = reduceSession(mkPre('matched'), { t: 'lobbyError', closeCode: 4001 }, 100, CFG);
  ok(lateLobbyErr.state.phase === 'matched' && lateLobbyErr.effects.length === 0, 'q6 late lobbyError in matched ignored');
  const lateLobbyErrRc = reduceSession(mkPre('roomConnecting'), { t: 'lobbyError', code: 'relay_unavailable' }, 100, CFG);
  ok(lateLobbyErrRc.state.phase === 'roomConnecting' && lateLobbyErrRc.effects.length === 0, 'q6 late lobbyError in roomConnecting ignored');
  const preCancel = mkPre('queued');
  const cancelled = reduceSession(preCancel, { t: 'cancel' }, 100, CFG);
  const reSearch = reduceSession(cancelled.state, { t: 'startSearch' }, 1000, CFG);
  eq(reSearch.state.attemptId, preCancel.attemptId + 2, 'q6 restart after cancel: attempt monotonic incremented');
  let resBase = mkGuestRaceQ6();
  resBase = reduceSession(resBase, { t: 'finishReceived', winner: 'host', reason: 'sunk', tick: 5 }, 3000, CFG).state;
  resBase = reduceSession(resBase, { t: 'sinkDone' }, 3500, CFG).state;
  const resLeaveQ6 = reduceSession(resBase, { t: 'leave' }, 4000, CFG);
  ok(resLeaveQ6.state.phase === 'preflight' && resLeaveQ6.state.attemptId === resBase.attemptId + 1, 'q6 leave result: preflight attempt+1');

  // Authoritative outcomes still hold under the neutral policy.
  const peerWin = reduceSession(mkGuestRaceQ6(), { t: 'peerLeft' }, 3000, CFG);
  ok(peerWin.state.phase === 'sinking' && peerWin.state.outcome?.result === 'victory' && peerWin.state.outcome?.reason === 'disconnect', 'q6 peerLeft racing still awards victory');
  const finishWin = reduceSession(mkGuestRaceQ6(), { t: 'finishReceived', winner: 'guest', reason: 'sunk', tick: 10 }, 3000, CFG);
  ok(finishWin.state.phase === 'sinking' && finishWin.state.outcome?.result === 'victory' && finishWin.state.outcome?.reason === 'sunk', 'q6 finish racing still authoritative');
  const surrenderQ6 = reduceSession(mkGuestRaceQ6(), { t: 'surrender' }, 3000, CFG);
  ok(surrenderQ6.state.phase === 'sinking' && surrenderQ6.state.outcome?.result === 'defeat' && surrenderQ6.state.outcome?.reason === 'surrender', 'q6 local surrender racing still defeat');
  let hostIdle = mkPre('countdown');
  hostIdle = reduceSession(hostIdle, { t: 'timerFired', id: 'countdown' }, 60 + DEFAULT_CONFIG.countdownMs, CFG).state;
  const idleWin = reduceSession(hostIdle, { t: 'timerFired', id: 'idleConcede' }, 60 + DEFAULT_CONFIG.countdownMs + DEFAULT_CONFIG.idleConcedeMs, CFG);
  ok(idleWin.state.phase === 'sinking' && idleWin.state.outcome?.result === 'victory' && idleWin.state.outcome?.reason === 'idle', 'q6 host idleConcede still victory idle');
}

// ---------- Q7: FSM edge coverage ----------
{
  const mkPreQ7 = (phase: 'connecting' | 'queued' | 'matched' | 'roomConnecting' | 'countdown', role: 'host' | 'guest' = 'host'): SessionState => {
    let s = initialSessionState();
    s = reduceSession(s, { t: 'enter' }, 0, CFG).state;
    s = reduceSession(s, { t: 'startSearch' }, 10, CFG).state;
    if (phase === 'connecting') return s;
    s = reduceSession(s, { t: 'lobbyConnected' }, 20, CFG).state;
    if (phase === 'queued') return s;
    s = reduceSession(s, { t: 'matched', role }, 30, CFG).state;
    if (phase === 'matched') return s;
    s = reduceSession(s, { t: 'openRoom' }, 40, CFG).state;
    s = reduceSession(s, { t: 'peerJoined' }, 50, CFG).state;
    if (phase === 'roomConnecting') return s;
    return reduceSession(s, role === 'host' ? { t: 'guestReady', startMsg: {} } : { t: 'startReceived' }, 60, CFG).state;
  };
  const mkRaceQ7 = (role: 'host' | 'guest'): SessionState => {
    let s = mkPreQ7('countdown', role);
    return reduceSession(s, { t: 'timerFired', id: 'countdown' }, 60 + CFG.countdownMs, CFG).state;
  };
  const armDeadline = (effects: { t: string }[], id: string): number | undefined =>
    arm(effects as { t: string; id?: string; deadlineAt?: number }[], id);

  // Host racing uses the same neutral close/error policy as guest.
  const hostRace = mkRaceQ7('host');
  eq(hostRace.phase, 'racing', 'q7 host: race state ready');
  for (const [code, expected] of [[1006, 'network'], [1001, 'network'], [1012, 'relay_unavailable'], [503, 'relay_unavailable']] as const) {
    const r = reduceSession(hostRace, { t: 'socketClosed', closeCode: code }, 3000, CFG);
    ok(r.state.phase === 'preflight' && r.state.error === expected && r.state.outcome === null && r.state.resultAt === null && hasEffect(r.effects, 'closeRoom') && !r.effects.some((e) => e.t === 'ui' && (e as { screen?: string }).screen === 'sinking'), `q7 host socketClosed ${code}: neutral preflight ${expected}`);
    eq(r.state.attemptId, hostRace.attemptId + 1, `q7 host socketClosed ${code}: attempt bumped`);
  }
  for (const code of ['network', 'rate_limited', 'busy', 'relay_unavailable'] as const) {
    const r = reduceSession(hostRace, { t: 'roomError', code }, 3000, CFG);
    const expected = code === 'relay_unavailable' ? 'relay_unavailable' : code;
    ok(r.state.phase === 'preflight' && r.state.error === expected && r.state.outcome === null && hasEffect(r.effects, 'closeRoom') && !r.effects.some((e) => e.t === 'ui' && (e as { screen?: string }).screen === 'sinking'), `q7 host roomError ${code}: neutral preflight ${expected}`);
    eq(r.state.attemptId, hostRace.attemptId + 1, `q7 host roomError ${code}: attempt bumped`);
  }

  // Pre-race kill-switch close codes keep relay_unavailable terminal with phase-correct close flags.
  for (const phase of ['connecting', 'queued', 'matched', 'roomConnecting', 'countdown'] as const) {
    for (const code of [1012, 503]) {
      const base = mkPreQ7(phase);
      const r = reduceSession(base, { t: 'socketClosed', closeCode: code }, 500, CFG);
      const closeLobby = phase === 'connecting' || phase === 'queued' || phase === 'matched';
      const closeRoom = phase === 'matched' || phase === 'roomConnecting' || phase === 'countdown';
      ok(r.state.phase === 'preflight' && r.state.error === 'relay_unavailable' && r.state.outcome === null && r.state.attemptId === base.attemptId + 1, `q7 pre-race ${phase} socketClosed ${code}: terminal relay_unavailable attempt+1`);
      eq(hasEffect(r.effects, 'closeLobby'), closeLobby, `q7 pre-race ${phase} socketClosed ${code}: closeLobby policy`);
      eq(hasEffect(r.effects, 'closeRoom'), closeRoom, `q7 pre-race ${phase} socketClosed ${code}: closeRoom policy`);
      ok(r.effects.some((e) => e.t === 'notify' && e.code === 'relay_unavailable'), `q7 pre-race ${phase} socketClosed ${code}: notify relay_unavailable`);
      ok(r.state.timers && Object.keys(r.state.timers).length === 0, `q7 pre-race ${phase} socketClosed ${code}: timers cleared`);
    }
  }

  // Stale events carrying an old attemptId after an attempt bump are ignored with no effects.
  const guestRaceQ7 = mkRaceQ7('guest');
  const bumpedPre = reduceSession(guestRaceQ7, { t: 'socketClosed', closeCode: 1006 }, 3000, CFG).state;
  const staleEvents: SessionEvent[] = [
    { t: 'finishReceived', winner: 'host', reason: 'sunk', tick: 5, attemptId: guestRaceQ7.attemptId },
    { t: 'peerLeft', attemptId: guestRaceQ7.attemptId },
    { t: 'roomError', code: 'network', attemptId: guestRaceQ7.attemptId },
    { t: 'socketClosed', closeCode: 1006, attemptId: guestRaceQ7.attemptId },
    { t: 'interrupt', attemptId: guestRaceQ7.attemptId },
  ];
  for (const ev of staleEvents) {
    const r = reduceSession(bumpedPre, ev, 3100, CFG);
    eq(r.state, bumpedPre, `q7 stale ${ev.t}: state unchanged`);
    eq(r.effects, [], `q7 stale ${ev.t}: no effects`);
  }

  // Requeue from result bumps attemptId; old-attempt events stay ignored afterwards.
  let resQ7 = mkRaceQ7('guest');
  resQ7 = reduceSession(resQ7, { t: 'finishReceived', winner: 'host', reason: 'sunk', tick: 5 }, 3000, CFG).state;
  resQ7 = reduceSession(resQ7, { t: 'sinkDone' }, 3500, CFG).state;
  const rqQ7 = reduceSession(resQ7, { t: 'requeue' }, 3500 + CFG.requeueCooldownMs, CFG);
  ok(rqQ7.state.phase === 'connecting' && rqQ7.state.attemptId === resQ7.attemptId + 1 && hasEffect(rqQ7.effects, 'closeRoom') && rqQ7.effects.some((e) => e.t === 'connectLobby' && e.attemptId === rqQ7.state.attemptId), 'q7 requeue: connecting + attempt+1 + closeRoom + connectLobby(new attempt)');
  const staleAfterRequeue = reduceSession(rqQ7.state, { t: 'finishReceived', winner: 'host', reason: 'sunk', tick: 5, attemptId: resQ7.attemptId }, 9000, CFG);
  eq(staleAfterRequeue.state, rqQ7.state, 'q7 stale finish after requeue: state unchanged');
  eq(staleAfterRequeue.effects, [], 'q7 stale finish after requeue: no effects');

  // Non-finite countdownMs falls back to full config countdown; stale start is ignored.
  const guestPre = mkPreQ7('roomConnecting', 'guest');
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    const r = reduceSession(guestPre, { t: 'startReceived', countdownMs: bad }, 1000, CFG);
    ok(r.state.phase === 'countdown' && armDeadline(r.effects, 'countdown') === 1000 + CFG.countdownMs, `q7 startReceived non-finite ${String(bad)}: full countdown fallback`);
  }
  const staleStart = reduceSession(guestPre, { t: 'startReceived', attemptId: guestPre.attemptId - 1 }, 1000, CFG);
  ok(staleStart.state.phase === 'roomConnecting' && staleStart.effects.length === 0, 'q7 stale startReceived: ignored');

  // FSM finishReceived backstop stays intact pre-race; duplicate/terminal finishes are no-ops.
  for (const phase of ['matched', 'roomConnecting', 'countdown'] as const) {
    const base = mkPreQ7(phase);
    const r = reduceSession(base, { t: 'finishReceived', winner: 'host', reason: 'sunk', tick: 5 }, 1000, CFG);
    ok(r.state.phase === 'preflight' && r.state.error === 'network' && r.state.outcome === null && r.state.attemptId === base.attemptId + 1 && hasEffect(r.effects, 'closeRoom'), `q7 finishReceived pre-race ${phase}: FSM network backstop`);
  }
  const firstFinish = reduceSession(guestRaceQ7, { t: 'finishReceived', winner: 'host', reason: 'sunk', tick: 5 }, 3000, CFG);
  ok(firstFinish.state.phase === 'sinking' && firstFinish.state.outcome?.result === 'defeat' && firstFinish.state.outcome?.reason === 'sunk', 'q7 finishReceived racing: first outcome authoritative');
  const dupSinking = reduceSession(firstFinish.state, { t: 'finishReceived', winner: 'guest', reason: 'sunk', tick: 6 }, 3010, CFG);
  eq(dupSinking.state, firstFinish.state, 'q7 duplicate finish while sinking: state unchanged');
  eq(dupSinking.effects, [], 'q7 duplicate finish while sinking: no effects');
  const finishedQ7 = reduceSession(firstFinish.state, { t: 'sinkDone' }, 3500, CFG).state;
  const dupResult = reduceSession(finishedQ7, { t: 'finishReceived', winner: 'guest', reason: 'sunk', tick: 6 }, 3600, CFG);
  eq(dupResult.state, finishedQ7, 'q7 duplicate finish in result: state unchanged');
  eq(dupResult.effects, [], 'q7 duplicate finish in result: no effects');

  // Deterministic transcript covering racing -> neutral exit -> reconnect -> interrupt.
  const runQ7FsmTranscript = (): ReturnType<typeof reduceSession>[] => {
    let s = initialSessionState();
    const log: ReturnType<typeof reduceSession>[] = [];
    const steps: [number, SessionEvent][] = [
      [1000, { t: 'enter' }],
      [2000, { t: 'startSearch' }],
      [3000, { t: 'lobbyConnected' }],
      [4000, { t: 'matched', role: 'guest' }],
      [5000, { t: 'openRoom' }],
      [6000, { t: 'peerJoined' }],
      [7000, { t: 'startReceived' }],
      [7000 + CFG.countdownMs, { t: 'timerFired', id: 'countdown' }],
      [9000, { t: 'socketClosed', closeCode: 1006 }],
      [10000, { t: 'startSearch' }],
      [11000, { t: 'lobbyConnected' }],
      [12000, { t: 'interrupt' }],
    ];
    for (const [now, ev] of steps) {
      const r = reduceSession(s, ev, now, CFG);
      s = r.state;
      log.push(r);
    }
    return log;
  };
  const tx1 = runQ7FsmTranscript();
  const tx2 = runQ7FsmTranscript();
  eq(tx1, tx2, 'q7 determinism: fsm racing exit + reconnect + interrupt transcript repeatable');
  eq(tx1[6].state.phase, 'countdown', 'q7 transcript: startReceived enters countdown');
  eq(tx1[7].state.phase, 'racing', 'q7 transcript: countdown deadline enters racing');
  ok(tx1[8].state.phase === 'preflight' && tx1[8].state.error === 'network' && tx1[8].state.outcome === null && hasEffect(tx1[8].effects, 'closeRoom') && tx1[8].effects.some((e) => e.t === 'notify' && e.code === 'network'), 'q7 transcript: racing socketClosed 1006 neutral exit');
  eq(tx1[8].state.attemptId, tx1[7].state.attemptId + 1, 'q7 transcript: neutral exit bumps attempt');
  eq(tx1[9].state.phase, 'connecting', 'q7 transcript: startSearch after neutral exit reconnects');
  eq(tx1[10].state.phase, 'queued', 'q7 transcript: lobbyConnected queues');
  ok(tx1[11].state.phase === 'preflight' && tx1[11].state.error === 'interrupted' && hasEffect(tx1[11].effects, 'closeLobby') && tx1[11].effects.some((e) => e.t === 'notify' && e.code === 'interrupted'), 'q7 transcript: queued interrupt returns preflight interrupted');
}

// ---------- purity, isolation, determinism, fuzz ----------
{
  const netDir = new URL('../src/net/', import.meta.url);
  const files: string[] = [];
  const walkNet = (dir: URL, prefix: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) walkNet(new URL(entry.name + '/', dir), prefix + entry.name + '/');
      else if (entry.name.endsWith('.ts')) files.push(prefix + entry.name);
    }
  };
  walkNet(netDir, '');
  ok(files.length >= 6, 'purity: src/net modules exist');
  const forbidden = [
    /node:/, /\bprocess\b/, /\bBuffer\b/, /\bwindow\b/, /\bdocument\b/, /\bnavigator\b/,
    /\bWebSocket\b/, /\bfetch\s*\(/, /\blocalStorage\b/, /ctx\.storage/, /\bsetTimeout\b/,
    /\bsetInterval\b/, /setAlarm/, /Date\.now/, /\bnew\s+Date\b/, /Math\.random/,
    /\bglobalThis\b/, /\beval\s*\(/, /\bnew\s+Function\b/, /\brequire\s*\(/, /\bperformance\b/,
    /innerHTML/, /\bimport\s*\(/,
  ];
  for (const rel of files) {
    const text = readFileSync(new URL(rel, netDir), 'utf8');
    for (const re of forbidden) ok(!re.test(text), `purity: ${rel} must not match ${re}`);
    if (rel !== 'tokens.ts') ok(!/crypto\./.test(text), `purity: ${rel} must not use crypto`);
    if (rel !== 'tokens.ts' && rel !== 'protocol.ts') {
      ok(!/\bTextEncoder\b|\bTextDecoder\b|\bbtoa\b|\batob\b/.test(text), `purity: ${rel} no web encoding APIs`);
    }
  }
  ok(files.includes('config.ts') && files.includes('protocol.ts') && files.includes('tokens.ts'), 'purity: core files present');
  ok(files.includes('lobbyCore.ts') && files.includes('roomCore.ts') && files.includes('sessionFsm.ts'), 'purity: core files present 2');

  const importsNet = (spec: string): boolean => /(^|\/)net\//.test(spec) || spec.startsWith('./net/') || spec.startsWith('../net/');
  const checkImporters = (dir: URL, prefix: string, skipNet: boolean): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix + entry.name;
      if (entry.isDirectory()) {
        if (skipNet && rel === 'net') continue;
        checkImporters(new URL(entry.name + '/', dir), rel + '/', skipNet);
        continue;
      }
      if (!/\.(ts|tsx|js|mjs|cjs)$/.test(entry.name)) continue;
      if (rel === 'scripts/netcheck.ts') continue;
      const text = readFileSync(new URL(entry.name, dir), 'utf8');
      const specs = [...text.matchAll(/(?:from\s*|import\s*\(|import\s+|require\s*\()\s*['"]([^'"]+)['"]/g)].map((m) => m[1] ?? '');
      // O4 allowlist: only the quick entry/adapter may import src/net; solo and other scripts stay forbidden.
      const quickAllowed = rel === 'quickBoot.ts' || rel === 'quickMain.ts' || rel.startsWith('quick/');
      if (!quickAllowed) {
        for (const spec of specs) {
          if (rel === 'menuMain.ts' && spec === './net/statsCore.ts') {
            assertions++;
            assert.ok(true, 'q3: menu may import pure statsCore only');
            continue;
          }
          ok(!importsNet(spec), `isolation: ${rel} must not import src/net (${spec})`);
        }
      } else {
        assertions++;
        assert.ok(true, 'o4: quick allowlist');
      }
    }
  };
  checkImporters(new URL('../src/', import.meta.url), '', true);
  checkImporters(new URL('../scripts/', import.meta.url), 'scripts/', false);
  const viteCfg = readFileSync(new URL('../vite.config.ts', import.meta.url), 'utf8');
  for (const input of ['index.html', 'mobile.html', 'duel.html', 'run.html']) {
    ok(viteCfg.includes(input), `isolation: vite input ${input} unchanged`);
  }

  // determinism: room, lobby, fsm transcripts are repeatable
  const runRoomTranscript = () => {
    let state = emptyRoomState();
    const log: unknown[] = [];
    const ctx = rctx(0);
    for (const ev of [
      { t: 'join', connId: 'h', role: 'host' },
      { t: 'join', connId: 'g', role: 'guest' },
    ] as const) {
      const r = reduceRoom(state, ev, ctx);
      state = r.state;
      log.push(r.effects, r.state);
    }
    const r = rmsg(state, 'g', { v: 1, t: 'ctrl', c: 'ready', loaded: true }, ctx);
    log.push(r.effects, r.state);
    return log;
  };
  eq(runRoomTranscript(), runRoomTranscript(), 'determinism: room transcript repeatable');
  const runLobbyTranscript = () => {
    const ids = lobbyIds();
    const mk = (now: number): LobbyCtx => ({ now, config: DEFAULT_CONFIG, mode: 'on', makeIds: ids });
    let s = emptyLobbyState();
    const log: unknown[] = [];
    for (const ev of [
      { t: 'open', connId: 'a', region: 'VN' },
      { t: 'hello', connId: 'a', v: 1, rulesetHash: 'quick-v1' },
      { t: 'open', connId: 'b', region: 'US' },
    ] as const) {
      const r = reduceLobby(s, ev, mk(0));
      s = r.state;
      log.push(r.effects, r.matches, r.state);
    }
    const r = reduceLobby(s, { t: 'hello', connId: 'b', v: 1, rulesetHash: 'quick-v1' }, mk(1000));
    log.push(r.effects, r.matches, r.state);
    return log;
  };
  eq(runLobbyTranscript(), runLobbyTranscript(), 'determinism: lobby transcript repeatable');
  const runFsmTranscript = () => {
    let s = initialSessionState();
    const log: unknown[] = [];
    const events: SessionEvent[] = [
      { t: 'enter' }, { t: 'startSearch' }, { t: 'lobbyConnected' }, { t: 'matched', role: 'guest', region: 'VN' },
      { t: 'openRoom' }, { t: 'peerJoined' }, { t: 'startReceived' }, { t: 'timerFired', id: 'countdown' },
    ];
    let now = 0;
    for (const ev of events) {
      now += 1000;
      const r = reduceSession(s, ev, now, CFG);
      s = r.state;
      log.push(r.state, r.effects);
    }
    return log;
  };
  eq(runFsmTranscript(), runFsmTranscript(), 'determinism: fsm transcript repeatable');

  // Bounded seeded fuzz: two identical 300-iteration campaigns over room/lobby/fsm/protocol.
  const assertFiniteDeep = (v: unknown, label: string): void => {
    assert.deepEqual(JSON.parse(JSON.stringify(v)), v, `${label} must be JSON-roundtrippable`);
    const walk = (x: unknown): void => {
      if (typeof x === 'number') assert.ok(Number.isFinite(x), `${label} must not contain non-finite numbers`);
      else if (Array.isArray(x)) for (const item of x) walk(item);
      else if (x && typeof x === 'object') for (const item of Object.values(x)) walk(item);
    };
    walk(v);
  };
  const fuzzCampaign = (seed0: number): unknown[] => {
    let seed = seed0 >>> 0;
    const rand = (): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed;
    };
    const pick = <T>(arr: readonly T[]): T => arr[rand() % arr.length]!;
    const transcript: unknown[] = [];
    let room = emptyRoomState();
    const initRoom = (now: number): void => {
      room = emptyRoomState();
      room = reduceRoom(room, { t: 'join', connId: 'h', role: 'host' }, rctx(now)).state;
      room = reduceRoom(room, { t: 'join', connId: 'g', role: 'guest' }, rctx(now)).state;
    };
    initRoom(0);
    let lobby = emptyLobbyState();
    let lobbyNow = 0;
    let fsm = initialSessionState();
    fsm = reduceSession(fsm, { t: 'enter' }, 0, CFG).state;
    let fsmNow = 0;
    const genRoomFrame = (): string => {
      const k = rand() % 12;
      if (k === 0) return '{';
      if (k === 1) return '[]';
      if (k === 2) return 'null';
      if (k === 3) return '{"v":1,"t":"in","seq":' + (rand() % 1000) + ',"throttle":' + ((rand() % 200) / 100 - 0.5) + ',"rudder":' + ((rand() % 200) / 100 - 1) + '}';
      if (k === 4) return JSON.stringify({ v: 1, t: 'in', seq: rand() % 100, throttle: (rand() % 101) / 100, rudder: ((rand() % 201) - 100) / 100, fire: pick(['tap', 'double', 'bad']), fireSeq: rand() % 10 });
      if (k === 5) return JSON.stringify({ v: 1, t: 'ctrl', c: pick(['ready', 'surrender', 'bye', 'ping', 'pong', 'start', 'finish', 'hello']), loaded: true, id: 1, ts: 2, seed: 1, rulesetHash: 'quick-v1', tick: 0, countdownTicks: 90, hostSlot: 0, winner: pick(['host', 'guest', 'draw']), reason: pick(['sunk', 'timeout', 'surrender', 'disconnect', 'idle']) });
      if (k === 6) return ' '.repeat(rand() % 900) + '{"v":1,"t":"in","seq":1,"throttle":0,"rudder":0}';
      if (k === 7) return JSON.stringify({ v: 1, t: 'snap', tick: rand() % 100, ackIn: rand() % 100, ships: [], shells: [], outcome: null, timeLeftMs: 1000 });
      if (k === 8) return JSON.stringify({ v: 1, t: 'ev', evSeq: 1, tick: 1, events: [{ x: rand() % 100 }] });
      if (k === 9) return JSON.stringify({ v: pick([1, 2]), t: pick(['in', 'snap', 'ev', 'ctrl', 'hello', 'bogus']), pad: 'x'.repeat(rand() % 600) });
      if (k === 10) return '{"v":1,"t":"in","seq":' + (rand() % 10) + ',"throttle":0.5,"rudder":0,"pad":"' + '€'.repeat(rand() % 400) + '"}';
      return 'x'.repeat(8000 + (rand() % 1000));
    };
    const fsmEvents: SessionEvent[] = [
      { t: 'preflightOk' }, { t: 'preflightFail' }, { t: 'startSearch' },
      { t: 'lobbyConnected' }, { t: 'lobbyError', closeCode: 4001 },
      { t: 'matched', role: 'host', region: 'VN' }, { t: 'matched', role: 'guest', region: 'US' },
      { t: 'openRoom' }, { t: 'roomOpened' }, { t: 'peerJoined' }, { t: 'guestReady', startMsg: {} },
      { t: 'startReceived' }, { t: 'cancel' }, { t: 'leave' }, { t: 'surrender' }, { t: 'pagehide' },
      { t: 'peerLeft' }, { t: 'socketClosed' }, { t: 'roomError' }, { t: 'sinkDone' }, { t: 'snapshotReceived' },
      { t: 'peerInputSeen' }, { t: 'requeue' },
      { t: 'finishReceived', winner: 'host', reason: 'sunk', tick: 5 },
      { t: 'finishReceived', winner: 'draw', reason: 'timeout', tick: 6000 },
      { t: 'timerFired', id: 'poll' }, { t: 'timerFired', id: 'connect' }, { t: 'timerFired', id: 'countdown' },
      { t: 'timerFired', id: 'ghostOffer' }, { t: 'timerFired', id: 'queueEnd' }, { t: 'timerFired', id: 'snapshotWarn' },
      { t: 'timerFired', id: 'peerLost' }, { t: 'timerFired', id: 'idleWarn' }, { t: 'timerFired', id: 'idleConcede' },
      { t: 'timerFired', id: 'requeueCooldown' },
    ];
    for (let i = 0; i < 300; i++) {
      const now = rand() % 100000;
      const raw = genRoomFrame();
      const roomRes = reduceRoom(
        room,
        { t: 'message', connId: pick(['h', 'g', 'x']), raw },
        { now, config: DEFAULT_CONFIG, mode: pick(['on', 'on', 'on', 'drain', 'stop']) },
      );
      assertFiniteDeep(roomRes, 'fuzz room result');
      room = roomRes.state;
      transcript.push(roomRes.effects, roomRes.state);
      if (roomRes.effects.some((e) => e.t === 'close')) initRoom(now + 1);
      if (!room.members.host && !room.members.guest) initRoom(now + 1);

      assertFiniteDeep(parseJsonFrame(raw, 8192), 'fuzz parseJsonFrame');
      const parsed = parseJsonFrame(raw, 8192);
      if (parsed.ok) {
        assertFiniteDeep(validateRoomClientMsg(pick(['host', 'guest']), parsed.value), 'fuzz room validator');
        assertFiniteDeep(validateLobbyClientMsg(parsed.value), 'fuzz lobby validator');
        assertFiniteDeep(validateSnap(parsed.value), 'fuzz snap validator');
        assertFiniteDeep(validateEv(parsed.value), 'fuzz ev validator');
        assertFiniteDeep(parseIn(parsed.value), 'fuzz parseIn');
      }

      lobbyNow += rand() % 4000;
      const lconn = pick(['a', 'b', 'c', 'd']);
      const lev: LobbyEvent = pick([
        { t: 'open', connId: lconn, region: pick(['VN', 'US', 'XX', 'gb', 'bad', '']) },
        { t: 'hello', connId: lconn, v: pick([1, 2]), rulesetHash: pick(['quick-v1', 'old']) },
        { t: 'poll', connId: lconn },
        { t: 'bye', connId: lconn },
        { t: 'close', connId: lconn },
      ] as LobbyEvent[]);
      const lr = reduceLobby(lobby, lev, {
        now: lobbyNow,
        config: DEFAULT_CONFIG,
        mode: pick(['on', 'on', 'on', 'drain', 'stop']),
        makeIds: { roomId: () => 'R'.repeat(21) + String(i % 10) + 'a', nonce: () => 'N'.repeat(22), seed: () => rand() },
      });
      assertFiniteDeep(lr, 'fuzz lobby result');
      lobby = lr.state;
      transcript.push(lr.effects, lr.matches, lr.state);

      fsmNow += rand() % 3000;
      const fev = pick(fsmEvents);
      const fr = reduceSession(fsm, fev, fsmNow, CFG);
      assertFiniteDeep(fr, 'fuzz fsm result');
      fsm = fr.state;
      transcript.push(fr.state, fr.effects);
    }
    return transcript;
  };
  eq(fuzzCampaign(0x51f15e), fuzzCampaign(0x51f15e), 'fuzz: two identical 300-iteration campaigns match');
  ok(true, 'fuzz: 2x300 iterations ran without throw and stayed finite');
  ok(performance.now() - RUN_START < 2000, 'runtime: netcheck under 2 seconds');
}

// ---------- O4: client codecs, host authority, guest prediction, timeline ----------
{
  const s0 = makePvp(4242);
  const snap0 = encodeSnapshot(s0, createInputTracker());
  const v0 = validateSnap(snap0);
  ok(v0.ok, 'o4: encoded snapshot validates');
  ok(byteLength(JSON.stringify(snap0)) <= SNAPSHOT_TARGET_BYTES, 'o4: snapshot <= target bytes');
  ok(!('reefs' in (snap0 as unknown as Record<string, unknown>)), 'o4: snapshot omits reefs');
  eq(Object.keys(snap0.ships[0]).length, 12, 'o4: ship has 12 wire fields');
  eq(snap0.ackIn, 0, 'o4: initial ackIn clamps -1 to 0');
  eq(snap0.shells.length, 0, 'o4: empty shells');

  const start = makeStartMsg(snap0.tick === 0 ? 4242 : 0);
  eq(start.countdownTicks, 90, 'o4: start countdown 90');
  eq(start.rulesetHash, RULESET_HASH, 'o4: start ruleset quick-v1');

  const s1 = makePvp(77);
  s1.tick = 50;
  const evs = stepPvp(s1, [{ throttle: 1, rudder: 1, fire: null }, { throttle: 1, rudder: -1, fire: null }], 1 / 60);
  for (const e of evs) {
    const w = encodeEvent(e, s1.tick);
    const parsed = parseJsonFrame(JSON.stringify(w), 8192);
    ok(parsed.ok, 'o4: wire event parses');
    const dec = decodeEvent(parsed.ok ? parsed.value : null);
    ok(dec !== null, 'o4: wire event decodes');
  }
  const badEv = decodeEvent({ k: 'hit', tick: 1, slot: 0, targetSlot: 1, x: 0, y: 0, z: 0, damage: 6, rake: false, extra: 1 });
  eq(badEv, null, 'o4: extra key event rejected');
  const badEv2 = decodeEvent({ k: 'fired', tick: 1, slot: 2, side: 1, x: 0, y: 0, z: 0, double: false });
  eq(badEv2, null, 'o4: bad slot event rejected');
  eq(refsMatch(reefsFromSeed(4242), makePvp(4242).reefs), true, 'o4: reefs reconstruct from seed');

  const host = new HostSession(1234);
  // countdown ticks 90: no snapshots/events
  let raced = false;
  for (let i = 0; i < 90; i++) {
    const r = host.step({ throttle: 0, rudder: 0, fire: null }, raced);
    eq(r.snap, null, 'o4: no snapshots during countdown');
    eq(r.events.length, 0, 'o4: no events during countdown');
  }
  raced = true;
  const inA: InMsg = { v: 1, t: 'in', seq: 1, throttle: 1, rudder: 1, fire: 'tap', fireSeq: 1 };
  ok(host.acceptInput(inA, 91), 'o4: host accepts new guest input');
  ok(!host.acceptInput(inA, 92), 'o4: host ignores duplicate seq');
  ok(!host.acceptInput({ ...inA, seq: 0, fire: undefined, fireSeq: undefined }, 92), 'o4: host ignores old seq');
  let snaps = 0;
  let sawGuestMove = false;
  for (let i = 0; i < 8; i++) {
    const r = host.step({ throttle: 1, rudder: -1, fire: null }, raced);
    if (r.snap) {
      snaps++;
      ok(validateSnap(r.snap).ok, 'o4: host snapshot validates');
      ok(byteLength(JSON.stringify(r.snap)) <= SNAPSHOT_TARGET_BYTES, 'o4: host snapshot fits target');
      ok(r.snap.ackIn >= 1, 'o4: ackIn advances');
      if (Math.abs(r.snap.ships[1].throttle - 1) < 1e-9) sawGuestMove = true;
    }
  }
  ok(snaps >= 2, 'o4: snapshots every 4 ticks');
  ok(sawGuestMove, 'o4: host applied guest throttle');
  const fin = host.forceOutcome(0, 'surrender');
  ok(fin !== null && fin.winner === 'host' && fin.reason === 'surrender', 'o4: host forceOutcome maps wire');
  ok(host.forceOutcome(1, 'surrender') === null, 'o4: second outcome rejected first-wins');
  const after = host.step({ throttle: 1, rudder: 0, fire: 'tap' }, true);
  ok(after.snap === null && after.finish === null && after.events.length === 0, 'o4: no frames after finish');

  // Timeline clock boundaries
  const tb = emptySnapBuffer();
  const mkSnap = (tick: number) => ({ ...snap0, tick });
  let buf = pushSnapshot(tb, mkSnap(100), 0);
  buf = pushSnapshot(buf, mkSnap(104), 0);
  buf = pushSnapshot(buf, mkSnap(108), 0);
  buf = pushSnapshot(buf, mkSnap(112), 0);
  eq(buf.snaps.length, 3, 'o4: buffer keeps 3 snapshots');
  eq(buf.snaps[0]!.tick, 104, 'o4: buffer trims oldest');
  const c0 = computeClock(buf, 0);
  ok(c0.renderTick >= 104 && c0.renderTick <= 106, 'o4: clock delays behind latest');
  const c1 = computeClock(buf, 100);
  ok(c1.renderTick > 106, 'o4: clock advances after delay');
  const c2 = computeClock(buf, 1000);
  ok(c2.extrapTicks <= 5, 'o4: extrapolation capped at 5 ticks');
  ok(c2.mode === 'extrapolate', 'o4: long stall enters extrapolate');
  const sample = sampleTimeline(buf, 104);
  eq(sample.ships.length, 2, 'o4: sample timeline ships');

  // Guest prediction convergence at 150 ms RTT (75 ms one-way) and stress 300 ms RTT
  const runLatency = (oneWayMs: number) => {
    const h = new HostSession(555);
    const g = new GuestSession({ seed: 555 });
    const delayTicks = Math.round((oneWayMs / TICK_MS));
    const inQ: { at: number; msg: InMsg }[] = [];
    const snapQ: { at: number; snap: ReturnType<HostSession['step']>['snap'] }[] = [];
    let seq = 0;
    let fireSeq = 0;
    let gs = 0;
    let maxErr = 0;
    let snapsSeen = 0;
    let blends = 0;
    for (let t = 0; t < 360; t++) {
      const live = t >= 90;
      // guest input every 4 ticks while live
      if (live && t % 4 === 0) {
        seq++;
        const fire = t % 40 === 0 && gs < 3 ? ('tap' as const) : null;
        if (fire) fireSeq++;
        const msg: InMsg = fire
          ? { v: 1, t: 'in', seq, throttle: t % 80 < 40 ? 1 : 0.3, rudder: Math.sin(t / 30), fire: 'tap', fireSeq }
          : { v: 1, t: 'in', seq, throttle: t % 80 < 40 ? 1 : 0.3, rudder: Math.sin(t / 30) };
        g.recordInput(msg);
        inQ.push({ at: t + delayTicks, msg });
      }
      // deliver guest inputs
      while (inQ.length && inQ[0]!.at <= t) h.acceptInput(inQ.shift()!.msg, h.state.tick + 1);
      const r = h.step({ throttle: t % 60 < 30 ? 1 : 0, rudder: t % 60 < 30 ? -1 : 1, fire: null }, live);
      if (r.snap) snapQ.push({ at: t + delayTicks, snap: r.snap });
      while (snapQ.length && snapQ[0]!.at <= t) {
        const snap = snapQ.shift()!.snap!;
        const res = g.onSnapshot(snap, t * TICK_MS);
        if (res.reconcile) {
          snapsSeen++;
          if (res.reconcile.action === 'blend') blends++;
          if (t > 150) maxErr = Math.max(maxErr, res.reconcile.error);
        }
      }
      const smp = g.sample(t * TICK_MS, TICK_MS);
      if (smp) gs++;
    }
    return { maxErr, snapsSeen, hard: g.hardSnaps, blends, g };
  };
  const lat150 = runLatency(75);
  ok(lat150.snapsSeen > 10, 'o4: latency run receives snapshots');
  ok(Number.isFinite(lat150.maxErr) && lat150.maxErr < 0.25, 'o4: 150ms RTT prediction error bounded (<0.25)');
  ok(lat150.hard === 0, 'o4: 150ms RTT no hard snaps');
  ok(lat150.blends <= 1, 'o4: 150ms RTT no repeated blend loop');
  const lat300 = runLatency(150);
  ok(Number.isFinite(lat300.maxErr) && lat300.maxErr < 0.5, 'o4: 300ms RTT stress error bounded (<0.5)');
  ok(lat300.hard === 0, 'o4: 300ms RTT stress no hard snaps');
  ok(lat300.blends <= 2, 'o4: 300ms RTT stress no blend loop');
  // interpolation-only fallback path
  const gFallback = new GuestSession({ seed: 555, predictSelf: false });
  const snapA = encodeSnapshot(makePvp(555), createInputTracker());
  gFallback.onSnapshot(snapA, 0);
  const smpA = gFallback.sample(50, TICK_MS);
  ok(smpA !== null && smpA.predictedSelf === null, 'o4: predictSelf=false returns authoritative sample');
  gFallback.recordInput({ v: 1, t: 'in', seq: 1, throttle: 1, rudder: 1 });
  ok(gFallback.sample(500, TICK_MS)?.predictedSelf === null, 'o4: predictSelf=false never extrapolates local prediction');

  // replay determinism + yaw shortest arc
  const hist: InputRecord[] = [
    { seq: 1, throttle: 1, rudder: 1, fire: null },
    { seq: 2, throttle: 1, rudder: 0, fire: null },
  ];
  const authShip = { x: 0, z: 0, yaw: 0, speed: 0, throttle: 0, rudder: 0 };
  const rp1 = replayPrediction(authShip, hist, 0, 4);
  const rp2 = replayPrediction(authShip, hist, 0, 4);
  eq(rp1, rp2, 'o4: replay deterministic');
  eq(replayPrediction(authShip, hist, 2, 4).replayed, 0, 'o4: acked inputs not replayed');
  eq(normalizeInput({ throttle: 9, rudder: -9, fire: 'tap' }).throttle, 1, 'o4: normalize clamps throttle');
  eq(normalizeInput(null).rudder, 0, 'o4: normalize null neutral');
}

// ---------- O4b: failure matrix, codec edges, fuzz, redaction-adjacent safety ----------
{
  // host: stale guest input neutralizes after GUEST_INPUT_STALE_TICKS
  const hs = new HostSession(900);
  for (let i = 0; i < 90; i++) hs.step(null, false);
  hs.step(null, true);
  ok(hs.acceptInput({ v: 1, t: 'in', seq: 1, throttle: 1, rudder: 0 }, hs.state.tick + 1), 'o4b: host accepts guest input');
  let liveSnap: ReturnType<HostSession['step']>['snap'] = null;
  for (let i = 0; i < 8; i++) {
    const r = hs.step(null, true);
    if (r.snap) liveSnap = r.snap;
  }
  ok(liveSnap !== null && liveSnap.ships[1].throttle === 1, 'o4b: guest throttle applied while fresh');
  for (let i = 0; i < GUEST_INPUT_STALE_TICKS + 10; i++) {
    const r = hs.step(null, true);
    if (r.snap) liveSnap = r.snap;
  }
  ok(liveSnap !== null && liveSnap.ships[1].throttle === 0, 'o4b: stale guest input becomes neutral');
  ok(!hs.acceptInput({ v: 1, t: 'in', seq: 1, throttle: 1, rudder: 0 }, hs.state.tick + 1), 'o4b: host rejects non-increasing seq');
  const hf = new HostSession(902);
  for (let i = 0; i < 90; i++) hf.step(null, false);
  ok(hf.acceptInput({ v: 1, t: 'in', seq: 1, throttle: 0, rudder: 0, fire: 'tap', fireSeq: 1 }, 91), 'o4b: host accepts first fire');
  ok(hf.acceptInput({ v: 1, t: 'in', seq: 2, throttle: 0, rudder: 0, fire: 'tap', fireSeq: 1 }, 92), 'o4b: host accepts next input');
  eq(hf.tracker.queuedFire.length, 1, 'o4b: duplicate fireSeq queues no extra fire');

  // host: evSeq monotonic + batch split by maxEventsPerFrame
  const hb = new HostSession(901, { ...DEFAULT_CONFIG, maxEventsPerFrame: 1 });
  for (let i = 0; i < 90; i++) hb.step(null, false);
  // place ships abeam so both broadsides bear (fires produce >=2 events)
  const hb0 = hb.state.ships[0];
  const hb1 = hb.state.ships[1];
  hb0.x = 0; hb0.z = 0; hb0.yaw = 0; hb0.speed = 0;
  hb1.x = 12; hb1.z = 0; hb1.yaw = 0; hb1.speed = 0;
  hb.acceptInput({ v: 1, t: 'in', seq: 1, throttle: 0, rudder: 0, fire: 'tap', fireSeq: 1 }, hb.state.tick + 1);
  const evMsgs: { evSeq: number; tick: number; events: unknown[] }[] = [];
  for (let i = 0; i < 10; i++) {
    const r = hb.step({ throttle: 0, rudder: 0, fire: i === 0 ? 'tap' : null }, true);
    for (const ev of r.events) evMsgs.push(ev as { evSeq: number; tick: number; events: unknown[] });
  }
  ok(evMsgs.length >= 2, 'o4b: events split across batches');
  ok(evMsgs.every((m, i) => m.evSeq === i + 1), 'o4b: evSeq monotonic from 1');
  ok(evMsgs.every((m) => m.events.length === 1), 'o4b: batch respects maxEventsPerFrame');
  ok(evMsgs.every((m) => validateEv(m as never).ok), 'o4b: split EvMsg validates');

  // guest: stale snapshot rejected, first outcome wins, history bounded
  const g2 = new GuestSession({ seed: 321 });
  const baseState = makePvp(321);
  baseState.tick = 100;
  const snap100 = encodeSnapshot(baseState, createInputTracker());
  ok(g2.onSnapshot(snap100, 0).accepted, 'o4b: guest accepts first snapshot');
  ok(!g2.onSnapshot({ ...snap100, tick: 96 }, 10).accepted, 'o4b: guest rejects older snapshot tick');
  ok(g2.onSnapshot({ ...snap100, tick: 104, outcome: { winner: 'host', reason: 'surrender', tick: 104 } }, 20).accepted, 'o4b: guest accepts outcome snapshot');
  ok(g2.onSnapshot({ ...snap100, tick: 108, outcome: { winner: 'guest', reason: 'sunk', tick: 108 } }, 30).accepted, 'o4b: guest accepts later snapshot');
  eq(g2.outcome, { winner: 'host', reason: 'surrender', tick: 104 }, 'o4b: guest outcome first-wins');
  for (let i = 1; i <= 80; i++) g2.recordInput({ v: 1, t: 'in', seq: i, throttle: 1, rudder: 0 });
  eq(g2.history.length, 64, 'o4b: guest history capped at 64');
  ok(g2.history[0]!.seq === 17 && g2.history[63]!.seq === 80, 'o4b: guest history keeps newest');

  // guest: onEvents dedupe / invalid count / invalid element skipped
  const g3 = new GuestSession({ seed: 7 });
  const firedEv = { k: 'fired', tick: 10, slot: 0, side: 1, x: 0, y: 0, z: 0, double: false };
  const got1 = g3.onEvents({ v: 1, t: 'ev', evSeq: 1, tick: 10, events: [firedEv] }, { ...DEFAULT_CONFIG, maxEventsPerFrame: 2 });
  eq(got1.length, 1, 'o4b: guest decodes valid event');
  eq(g3.onEvents({ v: 1, t: 'ev', evSeq: 1, tick: 10, events: [firedEv] }, DEFAULT_CONFIG).length, 0, 'o4b: duplicate evSeq dropped');
  eq(g3.onEvents({ v: 1, t: 'ev', evSeq: 3, tick: 10, events: [] }, DEFAULT_CONFIG).length, 0, 'o4b: empty batch dropped');
  eq(g3.lastEvSeq, 1, 'o4b: dropped batches do not advance evSeq');
  eq(g3.onEvents({ v: 1, t: 'ev', evSeq: 2, tick: 10, events: [firedEv, firedEv, firedEv] }, { ...DEFAULT_CONFIG, maxEventsPerFrame: 2 }).length, 0, 'o4b: oversized batch dropped');
  const mixed = g3.onEvents({ v: 1, t: 'ev', evSeq: 2, tick: 10, events: [firedEv, { k: 'bogus' }] }, { ...DEFAULT_CONFIG, maxEventsPerFrame: 2 });
  eq(mixed.length, 1, 'o4b: bad event element skipped, valid kept');
  eq(g3.lastEvSeq, 2, 'o4b: valid batch advances evSeq');

  // codec edges: non-finite numbers, lightning omit/filter/cap, shell trim, lightning drop fallback
  const nanShip = mapShip({ x: NaN, y: Infinity, z: -Infinity, yaw: NaN, speed: NaN, throttle: NaN, rudder: NaN, hull: NaN, reloadPort: NaN, reloadStar: NaN, dead: false, sinkT: NaN } as never);
  ok(Object.values(nanShip).every((v) => typeof v !== 'number' || Number.isFinite(v)), 'o4b: mapShip zeroes non-finite');
  eq(encodeLightning([]), undefined, 'o4b: empty lightning omitted');
  const zones = [
    { x: 1, z: 2, radius: 3, timer: 4, slot: 0 as const },
    { x: 5, z: 6, radius: 7, timer: 8, slot: 1 as const },
    { x: 9, z: 10, radius: 11, timer: 12, slot: 0 as const },
  ];
  eq(extractZones({ zones }).length, 2, 'o4b: lightning zones capped at 2');
  eq(extractZones({ zones: [{ x: 1, z: 2, radius: 3, timer: 4, slot: 2 }] }).length, 0, 'o4b: invalid zone slot filtered');
  eq(extractZones(null).length, 0, 'o4b: null lightning tolerated');

  const heavy = makePvp(4321);
  for (let i = 0; i < 100; i++) {
    heavy.shells.push({ x: i * 1.234, y: 2.5, z: -i * 3.21, vx: 1.111, vy: 0.5, vz: -2.222, owner: i % 2 === 0 ? 'player' : 'enemy', damage: 6, age: 0.5 });
  }
  heavy.lightning.zones = zones as never;
  const bigSnap = encodeSnapshot(heavy, createInputTracker());
  ok(byteLength(JSON.stringify(bigSnap)) <= SNAPSHOT_TARGET_BYTES, 'o4b: heavy snapshot trimmed to target bytes');
  ok(bigSnap.shells.length < 64 && bigSnap.shells.length > 0, 'o4b: shell trim keeps newest prefix');
  ok(validateSnap(bigSnap).ok, 'o4b: trimmed heavy snapshot validates');
  const tiny = encodeSnapshot(heavy, createInputTracker(), { ...DEFAULT_CONFIG, snapshotTargetBytes: 1 });
  ok(!('lightning' in (tiny as unknown as Record<string, unknown>)), 'o4b: lightning dropped when over target');

  // fuzz: deterministic LCG, decode paths never throw and never yield NaN
  let seed = 0x1234567;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 0x100000000);
  const junk = (d: number): unknown => {
    const r = rnd();
    if (d <= 0 || r < 0.3) return r < 0.1 ? null : r < 0.2 ? 'x' : (rnd() - 0.5) * 1e6;
    if (r < 0.6) return Array.from({ length: Math.floor(rnd() * 4) }, () => junk(d - 1));
    const o: Record<string, unknown> = {};
    const keys = ['k', 'tick', 'slot', 'side', 'x', 'y', 'z', 'double', 'zones', 'v', 't', 'tick', 'events', 'evSeq', 'shells'];
    for (let i = 0; i < 1 + Math.floor(rnd() * 5); i++) o[keys[Math.floor(rnd() * keys.length)]!] = junk(d - 1);
    return o;
  };
  let fuzzThrows = false;
  let fuzzBad = false;
  for (let i = 0; i < 400; i++) {
    try {
      const v = junk(3);
      if (decodeEvent(v) !== null) fuzzBad = true;
      if (validateSnap(v as never).ok) fuzzBad = true;
      const ev = decodeEvent(v);
      if (ev && Object.values(ev).some((x) => typeof x === 'number' && !Number.isFinite(x))) fuzzBad = true;
      extractZones(v);
      parseJsonFrame(JSON.stringify(v), 8192);
    } catch {
      fuzzThrows = true;
    }
  }
  ok(!fuzzThrows, 'o4b: fuzz decode paths never throw');
  ok(!fuzzBad, 'o4b: fuzz never accepts malformed event/snapshot or yields NaN');
  eq(poseError(0, 0, 0, 0, 0, 0), 0, 'o4b: pose error identical');
  ok(Number.isFinite(poseError(0, 0, Math.PI - 0.01, 0, 0, -Math.PI + 0.01)), 'o4b: pose error wraps yaw');
  eq(normalizeInput({ throttle: NaN, rudder: Infinity, fire: 'tap' }).throttle, 0, 'o4b: normalize non-finite throttle');
  eq(normalizeInput({ throttle: NaN, rudder: Infinity, fire: 'tap' }).rudder, 0, 'o4b: normalize non-finite rudder');
  ok(replayPrediction({ x: 0, z: 0, yaw: 0, speed: 0, throttle: 0, rudder: 0 }, [{ seq: 1, throttle: 1, rudder: 1, fire: null }], 0, -4).replayed === 0, 'o4b: replay negative ticks clamps to 0');
  ok(replayPrediction({ x: 0, z: 0, yaw: 0, speed: 0, throttle: 0, rudder: 0 }, [{ seq: 1, throttle: 1, rudder: 1, fire: null }], 0, 99).replayed <= 6, 'o4b: replay ticks capped at 6');

  // debug transform: exact 10 keys and planted secret/IP redaction
  const plantedMetrics = { queueMs: 1, rttMs: 2, tick: 3, snapAgeMs: 4, inputs: 5, drops: 6, token: 'galetide.tok.SECRET', ip: '203.0.113.7', url: '?token=SECRET' };
  const dbg = toNetDebug(initialSessionState(), plantedMetrics);
  eq(Object.keys(dbg).sort().join(','), 'drops,inputs,lastError,phase,queueMs,region,role,rttMs,snapAgeMs,tick', 'o4b: net debug has exact 10 keys');
  const dbgJson = JSON.stringify(dbg) + JSON.stringify(dbg);
  ok(!dbgJson.includes('SECRET') && !dbgJson.includes('203.0.113.7') && !dbgJson.includes('token') && !dbgJson.includes('Authorization'), 'o4b: debug transform redacts planted token/ip/url');
  ok(dbg.region === null || /^[A-Z]{2}$/.test(dbg.region), 'o4b: debug region is null or 2-letter code only');
}

// ---------- O4c: timeline interpolation/shell matching/outcome clamp, final snapshot, prediction edges ----------
{
  const base = encodeSnapshot(makePvp(555), createInputTracker());
  const shipAt = (tick: number, x: number) => ({ ...base, tick, ships: [{ ...base.ships[0], x }, { ...base.ships[1], x: -x }] as [typeof base.ships[0], typeof base.ships[1]] });
  const shellAt = (tick: number, shells: typeof base.shells) => ({ ...base, tick, shells });
  const shell = (x: number, owner: 0 | 1 = 0, vx = 0) => ({ x, y: 0, z: 0, vx, vy: 0, vz: 0, owner, damage: 6, age: 0 });

  // ship interpolation mid-tick + extrapolation cap + outcome clamp
  let tb = emptySnapBuffer();
  tb = pushSnapshot(tb, shipAt(100, 0), 0);
  tb = pushSnapshot(tb, shipAt(104, 4), 0);
  const mid = sampleTimeline(tb, 102);
  ok(Math.abs(mid.ships[0].x - 2) < 1e-9 && mid.mode === 'interpolate', 'o4c: ship interpolated mid-tick');
  ok(Math.abs(mid.ships[1].x + 2) < 1e-9, 'o4c: second ship interpolated mid-tick');
  const late = sampleTimeline(tb, 200);
  ok(late.extrapTicks === 5 && late.mode === 'extrapolate', 'o4c: sampleTimeline reports capped extrapTicks');
  const outc: SnapOutcome = { winner: 'host', reason: 'surrender', tick: 102 };
  ok(computeClock(tb, 1000, outc).renderTick <= 102, 'o4c: clock clamped to outcome tick');
  let tbAfter = emptySnapBuffer();
  tbAfter = pushSnapshot(tbAfter, shipAt(104, 4), 0);
  tbAfter = pushSnapshot(tbAfter, shipAt(108, 8), 0);
  ok(computeClock(tbAfter, 1000, { winner: 'host', reason: 'surrender', tick: 102 }).renderTick <= 102, 'o4c: clock clamped when oldest snapshot is after outcome');

  // shell interpolation, deterministic matching; Q4 contract: unmatched new shell is back-extrapolated to the sample tick.
  let sb = emptySnapBuffer();
  sb = pushSnapshot(sb, shellAt(100, [shell(0), shell(0, 1)]), 0);
  sb = pushSnapshot(sb, shellAt(104, [shell(4), shell(8, 1), shell(50, 1, 60)]), 0);
  const sMid = sampleTimeline(sb, 102).shells;
  eq(sMid.length, 3, 'o4c: shells include matched + new unmatched');
  ok(sMid.some((sh) => Math.abs(sh.x - 2) < 1e-9 && sh.owner === 0), 'o4c: matched shell interpolated mid-tick');
  ok(sMid.some((sh) => Math.abs(sh.x - 4) < 1e-9 && sh.owner === 1), 'o4c: unmatched old shell interpolated to b position');
  ok(sMid.some((sh) => Math.abs(sh.x - 48) < 1e-9 && sh.vx === 60), 'o4c: brand-new moving shell back-extrapolated to current tick (Q4 contract)');
  eq(sampleTimeline(sb, 102).shells, sampleTimeline(sb, 102).shells, 'o4c: shell sampling deterministic');
  eq(sampleShellsDeterministic(sb), true, 'o4c: repeated shell matching stable');

  // host forced final snapshot with outcome on finish
  const hf = new HostSession(123);
  for (let i = 0; i < 90; i++) hf.step(null, false);
  hf.step(null, true);
  hf.state.ships[1].hull = 0;
  hf.state.ships[1].dead = true;
  const finStep = hf.step(null, true);
  ok(finStep.finish !== null, 'o4c: host finish emitted when hull reaches 0');
  ok(finStep.snap !== null && finStep.snap.tick === hf.state.tick, 'o4c: final snapshot emitted with finish');
  ok(finStep.snap !== null && finStep.snap.outcome !== null && finStep.snap.outcome.winner === 'host', 'o4c: final snapshot carries outcome');
  ok(finStep.snap !== null && finStep.snap.ships[1].dead === true, 'o4c: final snapshot shows dead ship');
  ok(hf.step(null, true).snap === null, 'o4c: no snapshot after final finish');

  // guest: dead/outcome snapshot stops predicted self; blend offset compares same horizon
  const gd = new GuestSession({ seed: 555 });
  const deadSnap = { ...base, tick: 100, ships: [{ ...base.ships[0] }, { ...base.ships[1], dead: true, hull: 0 }] as [typeof base.ships[0], typeof base.ships[1]] };
  gd.recordInput({ v: 1, t: 'in', seq: 1, throttle: 1, rudder: 0 });
  gd.onSnapshot(deadSnap, 0);
  const deadSample = gd.sample(5000, TICK_MS);
  ok(deadSample !== null && deadSample.predictedSelf === null, 'o4c: dead ship predictedSelf not extrapolated');
  const go = new GuestSession({ seed: 555 });
  go.recordInput({ v: 1, t: 'in', seq: 1, throttle: 1, rudder: 0 });
  go.onSnapshot({ ...base, tick: 100 }, 0);
  go.onSnapshot({ ...base, tick: 104, outcome: { winner: 'host', reason: 'sunk', tick: 104 } }, 100);
  ok(go.sample(9000, TICK_MS)?.predictedSelf === null, 'o4c: outcome stops predictedSelf extrapolation');
  const gs = new GuestSession({ seed: 555 });
  gs.recordInput({ v: 1, t: 'in', seq: 1, throttle: 1, rudder: 0 });
  const rA = gs.onSnapshot({ ...base, tick: 100 }, 0);
  const rB = gs.onSnapshot({ ...base, tick: 104 }, 67);
  ok(rA.accepted && rB.accepted && rB.reconcile !== null && rB.reconcile.error < 0.05, 'o4c: steady prediction reconcile error below small threshold');
  eq(rB.reconcile?.action, 'none', 'o4c: steady prediction does not trigger blend');
}

// ---------- Q4: shell sampling order/velocity/back-extrap + guest FX queue ----------
{
  const sampleBase = encodeSnapshot(makePvp(777), createInputTracker());
  const snapTick = (tick: number, shells: typeof sampleBase.shells) => ({ ...sampleBase, tick, shells });
  const sh = (x: number, vx: number, owner: 0 | 1 = 0) => ({ x, y: 0, z: 0, vx, vy: 0, vz: 0, owner, damage: 6, age: 0 });
  const sh3 = (x: number, y: number, z: number, vx: number, vy: number, vz: number, owner: 0 | 1 = 1, age = 2) => ({ x, y, z, vx, vy, vz, owner, damage: 6, age });

  // Crossing shells meet at the same predicted position at b; only velocity separates them.
  let cross = emptySnapBuffer();
  cross = pushSnapshot(cross, snapTick(100, [sh(40, 150), sh(60, -150)]), 0);
  cross = pushSnapshot(cross, snapTick(104, [sh(50, -150), sh(50, 150)]), 0);
  const crossMid = sampleTimeline(cross, 102).shells;
  eq(crossMid.length, 2, 'q4 timeline: crossing shells both matched');
  eq(crossMid.map((s) => s.vx), [150, -150], 'q4 timeline: velocity-aware crossing pairing preserves a order');
  eq(sampleTimeline(cross, 102).shells.map((s) => s.vx), [150, -150], 'q4 timeline: crossing shell matching deterministic');

  // Match output order follows a (not match distance), matched count unchanged.
  let order = emptySnapBuffer();
  order = pushSnapshot(order, snapTick(100, [sh(0, 0), sh(100, 0)]), 0);
  order = pushSnapshot(order, snapTick(104, [sh(10, 0), sh(100, 0)]), 0);
  const orderMid = sampleTimeline(order, 102).shells;
  eq(orderMid.map((s) => s.x), [5, 100], 'q4 timeline: matches returned in a order independent of distance');

  // New unmatched shell at b is back-extrapolated on x/y/z to the current alpha tick, appended after matched shells.
  let fresh = emptySnapBuffer();
  fresh = pushSnapshot(fresh, snapTick(100, [sh(0, 0)]), 0);
  fresh = pushSnapshot(fresh, snapTick(104, [sh(4, 0), sh3(50, 20, 10, 60, -30, 12)]), 0);
  const beforeRaw = JSON.stringify(fresh.snaps);
  const freshMid = sampleTimeline(fresh, 102).shells;
  eq(freshMid.length, 2, 'q4 timeline: matched then unmatched output length');
  eq(freshMid.map((s) => s.owner), [0, 1], 'q4 timeline: unmatched b appended after matched shells');
  ok(Math.abs(freshMid[0]!.x - 2) < 1e-9, 'q4 timeline: matched shell interpolated before unmatched');
  const newShellMid = freshMid[1]!;
  ok(Math.abs(newShellMid.x - 48) < 1e-9 && Math.abs(newShellMid.y - 21) < 1e-9 && Math.abs(newShellMid.z - 9.6) < 1e-9, 'q4 timeline: unmatched b shell back-extrapolated on x/y/z at alpha (x - v*back)');
  ok(newShellMid.vx === 60 && newShellMid.vy === -30 && newShellMid.vz === 12, 'q4 timeline: unmatched shell keeps velocity');
  ok(Math.abs(newShellMid.age - (2 - 1 / 30)) < 1e-9, 'q4 timeline: unmatched shell age back-extrapolated');
  ok(newShellMid.x < 50, 'q4 timeline: new shell appears before its future b position (no future jump)');
  const freshEnd = sampleTimeline(fresh, 104).shells.find((s) => s.owner === 1);
  ok(!!freshEnd && Math.abs(freshEnd.x - 50) < 1e-9 && Math.abs(freshEnd.y - 20) < 1e-9 && Math.abs(freshEnd.z - 10) < 1e-9, 'q4 timeline: latest-tick unmatched shell equals b');
  eq(JSON.stringify(fresh.snaps), beforeRaw, 'q4 timeline: sampling does not mutate snapshots');
  eq(sampleTimeline(fresh, 102).shells, freshMid, 'q4 timeline: back-extrap sampling deterministic');

  // Interior alpha=1 branch (three snapshots, sample on the middle pair's b tick).
  let interior = emptySnapBuffer();
  interior = pushSnapshot(interior, snapTick(100, [sh(0, 0)]), 0);
  interior = pushSnapshot(interior, snapTick(104, [sh(4, 0), sh3(50, 20, 10, 60, -30, 12)]), 0);
  interior = pushSnapshot(interior, snapTick(108, [sh(8, 0)]), 0);
  const atAlphaOne = sampleTimeline(interior, 104).shells;
  const alphaOneNew = atAlphaOne.find((s) => s.owner === 1);
  ok(!!alphaOneNew && alphaOneNew.x === 50 && alphaOneNew.y === 20 && alphaOneNew.z === 10, 'q4 timeline: interior alpha=1 back-extrap equals b exactly');
  eq(atAlphaOne.filter((s) => s.owner === 0).map((s) => s.x), [4], 'q4 timeline: interior alpha=1 matched shell equals b');

  // Active pair span + 3-snapshot eviction.
  let roll = emptySnapBuffer();
  roll = pushSnapshot(roll, snapTick(100, [sh(0, 10)]), 0);
  roll = pushSnapshot(roll, snapTick(104, [sh(4, 10)]), 0);
  roll = pushSnapshot(roll, snapTick(108, [sh(8, 10), sh(80, 20, 1)]), 0);
  const rollMid = sampleTimeline(roll, 106).shells;
  eq(rollMid.length, 2, 'q4 timeline: roll buffer keeps matched + unmatched shells');
  ok(rollMid.some((s) => Math.abs(s.x - 6) < 1e-9) && rollMid.some((s) => Math.abs(s.x - (80 - 20 * 0.5 * (4 / 60))) < 1e-9), 'q4 timeline: back-extrap uses active snapshot pair span');
  const evict = pushSnapshot(roll, snapTick(112, [sh(12, 10)]), 0);
  eq(evict.snaps.length, 3, 'q4 timeline: buffer keeps max 3 snapshots');
  eq(evict.snaps.map((s) => s.tick), [104, 108, 112], 'q4 timeline: buffer evicts oldest snapshot');
  eq(sampleTimeline(evict, 102).shells.map((s) => s.x), [4], 'q4 timeline: sampling before evicted oldest holds oldest remaining snapshot');
}

// ---------- Q4: guest FX queue pure helper ----------
{
  const mkEv = (tick: number): WireEvent => ({ k: 'fired', tick, slot: 1, side: 1, x: 0, y: 30, z: 0, double: false });
  let q = enqueueFx([], mkEv(100), 1000);
  q = enqueueFx(q, mkEv(104), 1010);
  eq(q.map((i) => i.tick), [100, 104], 'q4 fxQueue: enqueue keeps order + tick');
  eq(q.map((i) => i.at), [1000, 1010], 'q4 fxQueue: enqueue stores wall-clock at');
  eq(takeDueFx(q, 99, 1020).due.map((e) => e.tick), [], 'q4 fxQueue: future tick not due before maxWait');
  const tickDue = takeDueFx(q, 100, 1020);
  eq(tickDue.due.map((e) => e.tick), [100], 'q4 fxQueue: tick <= renderTick due released');
  eq(tickDue.rest.map((i) => i.tick), [104], 'q4 fxQueue: future tick kept in rest');
  eq(q.map((i) => i.tick), [100, 104], 'q4 fxQueue: takeDueFx does not mutate input queue');

  const stalled = enqueueFx([], mkEv(10000), 2000);
  eq(takeDueFx(stalled, 50, 2749).due.length, 0, 'q4 fxQueue: wall-clock not due before 750ms');
  const expired = takeDueFx(stalled, 50, 2750);
  eq(expired.due.map((e) => e.tick), [10000], 'q4 fxQueue: wall-clock fallback releases at 750ms');
  eq(expired.rest.length, 0, 'q4 fxQueue: expired entry removed from rest');

  let cap: ReturnType<typeof enqueueFx> = [];
  for (let i = 0; i <= 130; i++) cap = enqueueFx(cap, mkEv(i), i);
  eq(cap.length, 128, 'q4 fxQueue: cap defaults to 128 entries');
  eq([cap[0]!.tick, cap[cap.length - 1]!.tick], [3, 130], 'q4 fxQueue: overflow drops oldest, keeps newest');
  let small: ReturnType<typeof enqueueFx> = [];
  for (let i = 1; i <= 3; i++) small = enqueueFx(small, mkEv(i), 0, 2);
  eq(small.map((i) => i.tick), [2, 3], 'q4 fxQueue: custom maxLen drops oldest');

  const mixed = enqueueFx(enqueueFx(enqueueFx([], mkEv(10), 0), mkEv(100), 500), mkEv(20), 100);
  const mixDue = takeDueFx(mixed, 20, 800);
  eq(mixDue.due.map((e) => e.tick), [10, 20], 'q4 fxQueue: mixed tick + wall-clock due in order');
  eq(mixDue.rest.map((i) => i.tick), [100], 'q4 fxQueue: unexpired future entry stays in rest');

  let nanCap: ReturnType<typeof enqueueFx> = [];
  for (let i = 0; i < 130; i++) nanCap = enqueueFx(nanCap, mkEv(i), 0, NaN);
  eq(nanCap.length, 128, 'q4 fxQueue: NaN maxLen falls back to 128 cap');
  eq([nanCap[0]!.tick, nanCap[nanCap.length - 1]!.tick], [2, 129], 'q4 fxQueue: NaN maxLen keeps newest entries');
  const nanWait = enqueueFx([], mkEv(100), 0);
  eq(takeDueFx(nanWait, 0, 749, NaN).due.length, 0, 'q4 fxQueue: NaN maxWait falls back to 750ms (not due at 749)');
  eq(takeDueFx(nanWait, 0, 750, NaN).due.map((e) => e.tick), [100], 'q4 fxQueue: NaN maxWait expires at 750ms');
}


// ---------- O5: hardening, lifecycle-adjacent pure contracts ----------
{
  // --- O5 FSM hardening ---
  const mkRace = (role: 'host' | 'guest'): SessionState => {
    let s = initialSessionState();
    s = reduceSession(s, { t: 'enter' }, 0, CFG).state;
    s = reduceSession(s, { t: 'startSearch' }, 0, CFG).state;
    s = reduceSession(s, { t: 'lobbyConnected' }, 0, CFG).state;
    s = reduceSession(s, { t: 'matched', role }, 100, CFG).state;
    s = reduceSession(s, { t: 'openRoom' }, 200, CFG).state;
    s = reduceSession(s, { t: 'peerJoined' }, 300, CFG).state;
    if (role === 'host') s = reduceSession(s, { t: 'guestReady', startMsg: {} }, 400, CFG).state;
    else s = reduceSession(s, { t: 'startReceived' }, 400, CFG).state;
    return reduceSession(s, { t: 'timerFired', id: 'countdown' }, 1900, CFG).state;
  };
  const armEv = (effects: readonly { t: string; id?: string; deadlineAt?: number; gen?: number }[], id: string) =>
    effects.find((e) => e.t === 'armTimer' && e.id === id);

  // matched timeout arm / early / fire / cancel by openRoom
  let mt: SessionState = initialSessionState();
  mt = reduceSession(mt, { t: 'enter' }, 0, CFG).state;
  mt = reduceSession(mt, { t: 'startSearch' }, 0, CFG).state;
  mt = reduceSession(mt, { t: 'lobbyConnected' }, 0, CFG).state;
  const mres = reduceSession(mt, { t: 'matched', role: 'host' }, 1000, CFG);
  eq(armEv(mres.effects as { t: string; id?: string; deadlineAt?: number }[], 'matched')?.deadlineAt, 9000, 'o5 fsm: matched arms room connect timeout');
  const mtEarly = reduceSession(mres.state, { t: 'timerFired', id: 'matched' }, 8999, CFG);
  eq(mtEarly.state.phase, 'matched', 'o5 fsm: matched timer before deadline ignored');
  const mtLate = reduceSession(mres.state, { t: 'timerFired', id: 'matched' }, 9000, CFG);
  ok(mtLate.state.phase === 'preflight' && mtLate.state.error === 'room_timeout' && hasEffect(mtLate.effects, 'closeRoom') && hasEffect(mtLate.effects, 'notify'), 'o5 fsm: matched timeout returns preflight room_timeout + closeRoom');
  const mtOpen = reduceSession(mres.state, { t: 'openRoom' }, 2000, CFG);
  ok(mtOpen.effects.some((e) => e.t === 'cancelTimer' && (e as { id?: string }).id === 'matched'), 'o5 fsm: openRoom cancels matched timer');
  eq(armEv(mtOpen.effects as { t: string; id?: string; deadlineAt?: number }[], 'connect')?.deadlineAt, 10000, 'o5 fsm: openRoom arms room connect');

  // pre-race finish -> protocol error; racing first-wins stays
  for (const phase of ['roomConnecting', 'countdown'] as const) {
    const st: SessionState = { ...mkRace('host'), phase, outcome: null, timers: {} };
    const r = reduceSession(st, { t: 'finishReceived', winner: 'host', reason: 'sunk', tick: 1 }, 2000, CFG);
    ok(r.state.phase === 'preflight' && r.state.error === 'network' && r.state.outcome === null && hasEffect(r.effects, 'closeRoom'), `o5 fsm: finishReceived pre-race (${phase}) protocol error`);
  }
  const mfin: SessionState = { ...mt, phase: 'matched', timers: { matched: 9000 } };
  const mfinR = reduceSession(mfin, { t: 'finishReceived', winner: 'host', reason: 'sunk', tick: 1 }, 1500, CFG);
  ok(mfinR.state.phase === 'preflight' && mfinR.state.error === 'network', 'o5 fsm: finishReceived in matched protocol error');
  const racingF = reduceSession(mkRace('guest'), { t: 'finishReceived', winner: 'host', reason: 'sunk', tick: 5 }, 4000, CFG);
  const racingF2 = reduceSession(racingF.state, { t: 'finishReceived', winner: 'guest', reason: 'sunk', tick: 6 }, 4100, CFG);
  ok(racingF.state.phase === 'sinking' && racingF2.state.outcome?.winner === 'host', 'o5 fsm: racing finish first-wins');

  // stale attempt guard for more events + closeCode mapping
  const staleRoomErr = reduceSession(mkRace('host'), { t: 'roomError', attemptId: 99, code: 'busy' }, 3000, CFG);
  ok(staleRoomErr.state.phase === 'racing', 'o5 fsm: stale attempt roomError ignored');
  const stopRace = reduceSession(mkRace('host'), { t: 'roomError', code: 'relay_unavailable' }, 3000, CFG);
  ok(stopRace.state.phase === 'preflight' && stopRace.state.error === 'relay_unavailable' && stopRace.state.outcome === null && hasEffect(stopRace.effects, 'closeRoom'), 'o5 fsm: relay_unavailable roomError mid-race shows terminal error');
  const stopRace1012 = reduceSession(mkRace('guest'), { t: 'roomError', closeCode: 1012 }, 3000, CFG);
  ok(stopRace1012.state.phase === 'preflight' && stopRace1012.state.error === 'relay_unavailable', 'o5 fsm: closeCode 1012 mid-race terminal error');
  const otherRaceErr = reduceSession(mkRace('host'), { t: 'roomError', code: 'network' }, 3000, CFG);
  ok(otherRaceErr.state.phase === 'preflight' && otherRaceErr.state.error === 'network' && otherRaceErr.state.outcome === null && hasEffect(otherRaceErr.effects, 'closeRoom'), 'o5/q6 fsm: non-unavailable racing roomError exits neutrally without defeat');
  const staleSocket = reduceSession(mkRace('host'), { t: 'socketClosed', attemptId: 99 }, 3000, CFG);
  ok(staleSocket.state.phase === 'racing' && staleSocket.state.outcome === null, 'o5 fsm: stale attempt socketClosed ignored');
  const stopSocket1012 = reduceSession(mkRace('guest'), { t: 'socketClosed', closeCode: 1012 }, 3000, CFG);
  ok(stopSocket1012.state.phase === 'preflight' && stopSocket1012.state.error === 'relay_unavailable' && stopSocket1012.state.outcome === null && hasEffect(stopSocket1012.effects, 'closeRoom'), 'o5 fsm: socketClosed closeCode 1012 mid-race shows terminal error');
  const dropSocket1006 = reduceSession(mkRace('guest'), { t: 'socketClosed', closeCode: 1006 }, 3000, CFG);
  ok(dropSocket1006.state.phase === 'preflight' && dropSocket1006.state.error === 'network' && dropSocket1006.state.outcome === null && hasEffect(dropSocket1006.effects, 'closeRoom'), 'o5/q6 fsm: socketClosed 1006 mid-race exits neutrally without defeat');
  const staleFinish = reduceSession(mkRace('host'), { t: 'finishReceived', winner: 'guest', reason: 'sunk', tick: 1, attemptId: 99 }, 3000, CFG);
  ok(staleFinish.state.phase === 'racing' && staleFinish.state.outcome === null, 'o5 fsm: stale attempt finishReceived ignored');
  let pre: SessionState = initialSessionState();
  pre = reduceSession(pre, { t: 'enter' }, 0, CFG).state;
  pre = reduceSession(pre, { t: 'startSearch' }, 0, CFG).state;
  const sc1012 = reduceSession(pre, { t: 'socketClosed', closeCode: 1012 }, 100, CFG);
  ok(sc1012.state.phase === 'preflight' && sc1012.state.error === 'relay_unavailable', 'o5 fsm: socketClosed closeCode 1012 maps relay_unavailable');
  let preRoom: SessionState = { ...pre, phase: 'matched', role: 'host', timers: { matched: 9000 }, timerGen: {} } as SessionState;
  preRoom = reduceSession(preRoom, { t: 'openRoom' }, 200, CFG).state;
  const re4004 = reduceSession(preRoom, { t: 'roomError', closeCode: 4004 }, 300, CFG);
  ok(re4004.state.phase === 'preflight' && re4004.state.error === 'rate_limited', 'o5 fsm: roomError closeCode 4004 maps rate_limited');
  eq(mapCloseCode(409), 'busy', 'o5 fsm: mapCloseCode 409 busy');
  eq(mapCloseCode(429), 'rate_limited', 'o5 fsm: mapCloseCode 429 rate_limited');
  eq(mapCloseCode(503), 'relay_unavailable', 'o5 fsm: mapCloseCode 503 relay_unavailable');

  // cooldown preserved result -> preflight and enforced in startSearch
  let cd: SessionState = initialSessionState();
  cd = reduceSession(cd, { t: 'enter' }, 0, CFG).state;
  cd = reduceSession(cd, { t: 'startSearch' }, 0, CFG).state;
  cd = reduceSession(cd, { t: 'lobbyConnected' }, 0, CFG).state;
  cd = reduceSession(cd, { t: 'matched', role: 'host' }, 1, CFG).state;
  cd = reduceSession(cd, { t: 'openRoom' }, 2, CFG).state;
  cd = reduceSession(cd, { t: 'peerJoined' }, 3, CFG).state;
  cd = reduceSession(cd, { t: 'guestReady', startMsg: {} }, 4, CFG).state;
  cd = reduceSession(cd, { t: 'timerFired', id: 'countdown' }, 1504, CFG).state;
  cd = reduceSession(cd, { t: 'finishReceived', winner: 'host', reason: 'sunk', tick: 1 }, 2000, CFG).state;
  const sinkRes = reduceSession(cd, { t: 'sinkDone' }, 2500, CFG);
  ok(sinkRes.effects.some((e) => e.t === 'closeRoom' && (e as { bye?: boolean }).bye === true), 'o5 fsm: sinkDone emits closeRoom bye');
  const leftResult = reduceSession(sinkRes.state, { t: 'leave' }, 2600, CFG);
  ok(leftResult.state.phase === 'preflight' && hasEffect(leftResult.effects, 'closeRoom'), 'o5 fsm: leave result closes room');
  const earlySearch = reduceSession(leftResult.state, { t: 'startSearch' }, 7000, CFG);
  ok(earlySearch.state.phase === 'preflight' && earlySearch.effects.some((e) => e.t === 'notify' && e.code === 'cooldown'), 'o5 fsm: startSearch cooldown enforced in preflight');
  const lateSearch = reduceSession(leftResult.state, { t: 'startSearch' }, 7500, CFG);
  eq(lateSearch.state.phase, 'connecting', 'o5 fsm: startSearch allowed once cooldown elapsed');

  // guest racing leave sends surrender once; host and disconnect do not
  const guestLeave = reduceSession(mkRace('guest'), { t: 'leave' }, 3000, CFG);
  eq(guestLeave.effects.filter((e) => e.t === 'sendRoom' && (e as { msg?: { c?: string } }).msg?.c === 'surrender').length, 1, 'o5 fsm: guest leave racing sends surrender once');
  const hostLeave = reduceSession(mkRace('host'), { t: 'leave' }, 3000, CFG);
  eq(hostLeave.effects.filter((e) => e.t === 'sendRoom').length, 0, 'o5 fsm: host leave racing sends no surrender');
  const guestSocket = reduceSession(mkRace('guest'), { t: 'socketClosed' }, 3000, CFG);
  eq(guestSocket.effects.filter((e) => e.t === 'sendRoom').length, 0, 'o5 fsm: guest socketClosed sends no surrender');
  const guestCancel = reduceSession(mkRace('guest'), { t: 'cancel' }, 3000, CFG);
  eq(guestCancel.effects.filter((e) => e.t === 'sendRoom').length, 1, 'o5 fsm: guest cancel racing sends surrender');

  // requeue closes room defensively
  const reqState: SessionState = { ...sinkRes.state, resultAt: 0, timers: { requeueCooldown: 5000 }, cooldownUntil: 5000 } as SessionState;
  const reqOut = reduceSession(reqState, { t: 'requeue' }, 5000, CFG);
  ok(hasEffect(reqOut.effects, 'closeRoom') && reqOut.effects.some((e) => e.t === 'connectLobby'), 'o5 fsm: requeue closes room then connects lobby');

  // timer generation: stale gen ignored, matching gen fires, missing gen accepted
  let gs: SessionState = initialSessionState();
  gs = reduceSession(gs, { t: 'enter' }, 0, CFG).state;
  const gStart = reduceSession(gs, { t: 'startSearch' }, 0, CFG);
  const connectArm = armEv(gStart.effects as { t: string; id?: string; deadlineAt?: number; gen?: number }[], 'connect');
  ok(typeof connectArm?.gen === 'number' && connectArm!.gen! >= 1, 'o5 fsm: armTimer carries gen');
  const gs2 = reduceSession(gStart.state, { t: 'lobbyConnected' }, 100, CFG);
  const pollArm = armEv(gs2.effects as { t: string; id?: string; deadlineAt?: number; gen?: number }[], 'poll');
  const staleGen = reduceSession(gs2.state, { t: 'timerFired', id: 'poll', gen: (pollArm?.gen ?? 1) + 7 }, 20000, CFG);
  ok(staleGen.state.timers.poll !== undefined && !staleGen.effects.some((e) => e.t === 'sendLobby'), 'o5 fsm: stale timer gen ignored');
  const goodGen = reduceSession(gs2.state, { t: 'timerFired', id: 'poll', gen: pollArm?.gen }, 20000, CFG);
  ok(goodGen.effects.some((e) => e.t === 'sendLobby'), 'o5 fsm: matching timer gen fires');
  const legacyFire = reduceSession(gs2.state, { t: 'timerFired', id: 'poll' }, 20000, CFG);
  ok(legacyFire.effects.some((e) => e.t === 'sendLobby'), 'o5 fsm: legacy timerFired without gen still fires');

  // --- O5 room abuse ---
  let r: RoomState = emptyRoomState();
  r = reduceRoom(r, { t: 'join', connId: 'h', role: 'host' }, rctx(0)).state;
  r = reduceRoom(r, { t: 'join', connId: 'g', role: 'guest' }, rctx(0)).state;
  r = rmsg(r, 'g', { v: 1, t: 'ctrl', c: 'ready', loaded: true }, rctx(1)).state;
  r = rmsg(r, 'h', { v: 1, t: 'ctrl', c: 'start', seed: 1, rulesetHash: 'quick-v1', tick: 0, countdownTicks: 90, hostSlot: 0 }, rctx(2)).state;
  r = rmsg(r, 'h', { v: 1, t: 'ctrl', c: 'finish', winner: 'host', reason: 'sunk', tick: 10 }, rctx(3)).state;
  const pingPost = rmsg(r, 'g', { v: 1, t: 'ctrl', c: 'ping', id: 1, ts: 1 }, rctx(4));
  eq(pingPost.effects, [], 'o5 room: ping after finish not forwarded');
  const pongPost = rmsg(r, 'h', { v: 1, t: 'ctrl', c: 'pong', id: 1, ts: 1 }, rctx(4));
  eq(pongPost.effects, [], 'o5 room: pong after finish not forwarded');
  const rejoinPost = reduceRoom(r, { t: 'join', connId: 'g2', role: 'guest' }, rctx(5));
  ok(rejoinPost.effects.some((e) => e.t === 'close' && e.code === 4003), 'o5 room: join after finish rejected 4003');
  let startedR: RoomState = emptyRoomState();
  startedR = reduceRoom(startedR, { t: 'join', connId: 'h', role: 'host' }, rctx(0)).state;
  startedR = reduceRoom(startedR, { t: 'join', connId: 'g', role: 'guest' }, rctx(0)).state;
  startedR = rmsg(startedR, 'g', { v: 1, t: 'ctrl', c: 'ready', loaded: true }, rctx(1)).state;
  startedR = rmsg(startedR, 'h', { v: 1, t: 'ctrl', c: 'start', seed: 1, rulesetHash: 'quick-v1', tick: 0, countdownTicks: 90, hostSlot: 0 }, rctx(2)).state;
  const paddedBin = new Uint8Array(600);
  paddedBin.set(new TextEncoder().encode('{"v":1,"t":"in","seq":1,"throttle":0.5,"rudder":0}'));
  const paddedBinMsg = paddedBin.fill(32, 48);
  const binRes = reduceRoom(startedR, { t: 'message', connId: 'g', raw: paddedBinMsg.buffer }, rctx(3));
  ok(binRes.effects.some((e) => e.t === 'close' && e.code === 1009 && e.reason === 'too_big'), 'o5 room: binary padded in >512B closes 1009');
  const snapBig = JSON.stringify({ v: 1, t: 'snap', tick: 1, ackIn: 1, ships: [{ x: 0, y: 0, z: 0, yaw: 0, speed: 0, throttle: 0, rudder: 0, hull: 100, reloadPort: 0, reloadStar: 0, dead: false, sinkT: 0 }, { x: 0, y: 0, z: 0, yaw: 0, speed: 0, throttle: 0, rudder: 0, hull: 100, reloadPort: 0, reloadStar: 0, dead: false, sinkT: 0 }], shells: [], outcome: null, timeLeftMs: 1 }) + ' '.repeat(4200);
  const snapRes = rmsg(startedR, 'h', null, rctx(3), snapBig);
  ok(snapRes.effects.some((e) => e.t === 'close' && e.code === 1009), 'o5 room: snap raw > snapshotTargetBytes rejected 1009');
  let burst = startedR;
  for (let i = 0; i < 150; i++) burst = rmsg(burst, 'g', { v: 1, t: 'ctrl', c: 'ping', id: i + 1, ts: 1 }, rctx(100 + i * 1000 / 15)).state;
  ok(burst.members.guest !== undefined, 'o5 room: 15Hz burst 10s not rate-limited');

  // --- O5 lobby abuse ---
  let lb = emptyLobbyState();
  lb = lrun(lb, { t: 'open', connId: 'a', region: 'VN' }, lctx(0)).state;
  lb = lrun(lb, { t: 'hello', connId: 'a', v: 1, rulesetHash: 'quick-v1' }, lctx(0)).state;
  lb = lrun(lb, { t: 'open', connId: 'b', region: 'US' }, lctx(0)).state;
  lb = lrun(lb, { t: 'hello', connId: 'b', v: 1, rulesetHash: 'quick-v1' }, lctx(1)).state;
  const invBase: LobbyState = { entries: { ...lb.entries, a: { ...lb.entries['a']!, st: 'new', bucketTokens: 2, bucketLast: 0 } } };
  const inv = lrun(invBase, { t: 'invalid', connId: 'a', code: 1009, reason: 'too_big' } as unknown as LobbyEvent, lctx(2));
  ok(inv.effects.some((e) => e.t === 'close' && e.connId === 'a' && e.code === 1009), 'o5 lobby: invalid frame closes with parsed code');
  ok(inv.state.entries['a'] === undefined, 'o5 lobby: invalid frame removes entry');
  eq(inv.matches.length, 0, 'o5 lobby: invalid frame does not pair');
  const emptyBucket: LobbyState = { entries: { a: { ...lb.entries['a']!, bucketTokens: 0, bucketLast: 0 } } };
  const invRate = lrun(emptyBucket, { t: 'invalid', connId: 'a' } as unknown as LobbyEvent, lctx(1));
  ok(invRate.effects.some((e) => e.t === 'close' && e.code === 4004), 'o5 lobby: invalid frame charged rate limit 4004');
  let pl: LobbyState = emptyLobbyState();
  pl = lrun(pl, { t: 'open', connId: 'x', region: 'VN' }, lctx(0)).state;
  pl = lrun(pl, { t: 'hello', connId: 'x', v: 1, rulesetHash: 'quick-v1' }, lctx(0)).state;
  pl = lrun(pl, { t: 'poll', connId: 'x' }, lctx(1000)).state;
  pl = lrun(pl, { t: 'poll', connId: 'x' }, lctx(2000)).state;
  const third = lrun(pl, { t: 'poll', connId: 'x' }, lctx(3000));
  ok(third.effects.some((e) => e.t === 'close' && e.code === 4004 && e.connId === 'x'), 'o5 lobby: third poll closes 4004');
  ok(third.state.entries['x'] === undefined, 'o5 lobby: third poll removes entry');

  // --- O5 protocol bounds & config ---
  const deep = (n: number): unknown => { let v: unknown = 1; for (let i = 0; i < n; i++) v = { a: v }; return v; };
  const snapBase = { v: 1, t: 'snap', tick: 1, ackIn: 1, ships: [{ x: 0, y: 0, z: 0, yaw: 0, speed: 0, throttle: 0, rudder: 0, hull: 100, reloadPort: 0, reloadStar: 0, dead: false, sinkT: 0 }, { x: 0, y: 0, z: 0, yaw: 0, speed: 0, throttle: 0, rudder: 0, hull: 100, reloadPort: 0, reloadStar: 0, dead: false, sinkT: 0 }], shells: [], outcome: null, timeLeftMs: 1 } as const;
  fail(validateSnap({ ...snapBase, lightning: deep(12) }), 'o5 protocol: nested depth >8 rejected');
  const wide: Record<string, number> = {};
  for (let i = 0; i < 40; i++) wide['k' + i] = i;
  fail(validateSnap({ ...snapBase, lightning: wide }), 'o5 protocol: object >32 keys rejected');
  fail(validateEv({ v: 1, t: 'ev', evSeq: 1, tick: 1, events: [{ arr: Array.from({ length: 65 }, (_, i) => i) }] }), 'o5 protocol: array >64 rejected');
  fail(validateEv({ v: 1, t: 'ev', evSeq: 1, tick: 1, events: [{ ...wide }] }), 'o5 protocol: event wide object rejected');
  const longHash = validateLobbyClientMsg({ v: 1, t: 'hello', rulesetHash: 'x'.repeat(80) });
  ok(!longHash.ok && longHash.code === 4003, 'o5 protocol: overlong rulesetHash is field 4003');
  fail(parseIn({ v: 1, t: 'in', seq: 1e6 + 1, throttle: 0, rudder: 0 }), 'o5 protocol: in seq upper bound');
  fail(validateRoomClientMsg('guest', { v: 1, t: 'ctrl', c: 'ping', id: 1e9 + 1, ts: 1 }), 'o5 protocol: ping id upper bound');
  fail(validateRoomClientMsg('guest', { v: 1, t: 'ctrl', c: 'ping', id: 1, ts: 1e15 + 1 }), 'o5 protocol: ping ts upper bound');
  fail(validateRoomClientMsg('guest', { v: 1, t: 'ctrl', c: 'ping', id: 1, ts: -1 }), 'o5 protocol: ping ts negative rejected');
  fail(validateSnap({ ...snapBase, tick: 7000 }), 'o5 protocol: snap tick upper bound');
  fail(validateSnap({ ...snapBase, ackIn: 7000 }), 'o5 protocol: snap ackIn upper bound');
  fail(validateSnap({ ...snapBase, timeLeftMs: 102000 }), 'o5 protocol: snap timeLeftMs upper bound');
  const rawIn = validateRoomClientMsg('guest', { v: 1, t: 'in', seq: 1, throttle: 0, rudder: 0 }, CFG, 600);
  ok(!rawIn.ok && rawIn.code === 1009, 'o5 protocol: raw input byte budget 1009');
  const rawSnap = validateRoomClientMsg('host', snapBase, CFG, SNAPSHOT_TARGET_BYTES + 1);
  ok(!rawSnap.ok && rawSnap.code === 1009, 'o5 protocol: raw snap byte budget 1009');

  const cfgMod = await import(new URL('../src/net/config.ts', import.meta.url).href) as typeof import('../src/net/config.ts');
  ok(typeof cfgMod.validateConfig === 'function' && cfgMod.validateConfig(DEFAULT_CONFIG).ok === true, 'o5 config: validateConfig accepts default config');
  if (typeof cfgMod.validateConfig === 'function') {
    const bads: Array<[string, Partial<NetConfig>]> = [
      ['NaN relax', { relaxAfterMs: Number.NaN }],
      ['relax >= clientEnd', { relaxAfterMs: CLIENT_END_MS }],
      ['idleWarn >= idleConcede', { idleWarnMs: DEFAULT_CONFIG.idleConcedeMs }],
      ['queueCap > maxLobbyEntries', { queueCap: DEFAULT_CONFIG.maxLobbyEntries + 1 }],
      ['maxInput > maxFrame', { maxInputBytes: DEFAULT_CONFIG.maxFrameBytes + 1 }],
      ['bad bucket NaN', { lobbyBucket: { capacity: Number.NaN, refillPerSec: 1 } }],
      ['zero ttl', { matchedTtlMs: 0 }],
      ['watchdog >= peerLost', { snapshotWatchdogMs: DEFAULT_CONFIG.peerLostMs }],
      ['zero token ttl', { tokenTtlS: 0 }],
    ];
    for (const [name, patch] of bads) {
      const bad = { ...DEFAULT_CONFIG, ...patch } as NetConfig;
      ok(cfgMod.validateConfig(bad).ok === false, `o5 config: rejects ${name}`);
    }
  }

  // --- O5 obs allowlist/redaction ---
  type ObsMod = { makeLog: (evt: string, fields?: Record<string, unknown>) => Record<string, unknown> | null };
  let obs: ObsMod | null = null;
  try {
    obs = await import(new URL('../workers/net/src/obs.ts', import.meta.url).href) as ObsMod;
  } catch {
    obs = null;
  }
  ok(obs !== null, 'o5 obs: module exists');
  if (obs) {
    const poison = {
      token: 'galetide.tok.SECRET',
      authorization: 'Bearer SECRET',
      cookie: 'a=b',
      ip: '203.0.113.7',
      ipv6: '2001:db8::1',
      url: 'https://x/?token=SECRET',
      payload: '{"input":1}',
      region: 'VN',
      err: new Error('SECRET'),
      queueMs: 1234,
      role: 'host',
      matchId: 'm_abc123',
      crossRegion: true,
    };
    const q = obs.makeLog('queue', poison);
    ok(q !== null, 'o5 obs: queue record produced');
    const qJson = JSON.stringify(q);
    for (const bad of ['SECRET', '203.0.113.7', '2001:db8', 'token', 'Authorization', 'Cookie', 'payload', 'region', 'VN', 'Error']) {
      ok(!qJson.includes(bad), `o5 obs: queue log redacts ${bad}`);
    }
    ok(q !== null && q.evt === 'queue' && q.queueMs === 1234 && q.role === 'host' && Object.keys(q).every((k) => ['evt', 'matchId', 'role', 'outcome', 'reason', 'queueMs', 'durationMs', 'msgIn', 'crossRegion'].includes(k)), 'o5 obs: queue allowlist keys only');
    const f = obs.makeLog('finish', { ...poison, outcome: 'victory', reason: 'sunk', durationMs: 70000, msgIn: 42, role: 'guest', crossRegion: false });
    ok(f !== null && f.outcome === 'victory' && f.reason === 'sunk' && f.durationMs === 70000 && f.msgIn === 42 && f.crossRegion === false, 'o5 obs: finish fields kept');
    ok(!JSON.stringify(f).includes('SECRET'), 'o5 obs: finish redacted');
    const e = obs.makeLog('error', { ...poison, reason: 'rate', msgIn: -5, durationMs: 'x', role: 'admin', outcome: 'win' });
    ok(e !== null && e.evt === 'error', 'o5 obs: error evt accepted');
    ok(e !== null && !JSON.stringify(e).includes('admin') && !JSON.stringify(e).includes('"win"') && !JSON.stringify(e).includes('msgIn') && !JSON.stringify(e).includes('durationMs'), 'o5 obs: invalid enum/number fields dropped');
    ok(obs.makeLog('bogus' as string, poison) === null, 'o5 obs: unknown evt rejected');
    const mt = obs.makeLog('match', { ...poison, outcome: 'draw', crossRegion: true });
    ok(mt !== null && mt.crossRegion === true, 'o5 obs: match crossRegion bool kept');
    const src = readFileSync(new URL('../workers/net/src/obs.ts', import.meta.url), 'utf8');
    ok(src.includes('console.log') && !src.includes('console.error') && !src.includes('console.warn'), 'o5 obs: single console.log channel');
  }
  // Worker HTTP header logic (P-level; workerd intercepts malformed upgrades before the Worker).
  type HttpMod = {
    isWebSocketUpgrade(r: Request): boolean;
    originAllowed(origin: string | null, env: { ALLOWED_ORIGINS?: string }): boolean;
    corsHeaders(r: Request, env: { ALLOWED_ORIGINS?: string }): Record<string, string>;
  };
  let httpMod: HttpMod | null = null;
  try {
    httpMod = await import(new URL('../workers/net/src/http.ts', import.meta.url).href) as HttpMod;
  } catch {
    httpMod = null;
  }
  ok(httpMod !== null, 'o5 http: module exists');
  if (httpMod) {
    const up = (h: Record<string, string>, method = 'GET'): Request => new Request('http://x/ws/lobby', { method, headers: h });
    const goodH = { Upgrade: 'websocket', Connection: 'keep-alive, Upgrade', 'Sec-WebSocket-Version': '13' };
    ok(httpMod.isWebSocketUpgrade(up(goodH)) === true, 'o5 http: valid websocket upgrade accepted');
    ok(httpMod.isWebSocketUpgrade(up({ ...goodH, Connection: 'keep-alive' })) === false, 'o5 http: missing Connection upgrade rejected');
    ok(httpMod.isWebSocketUpgrade(up({ ...goodH, 'Sec-WebSocket-Version': '8' })) === false, 'o5 http: version != 13 rejected');
    ok(httpMod.isWebSocketUpgrade(up({ ...goodH, Upgrade: '' })) === false, 'o5 http: missing Upgrade rejected');
    ok(httpMod.isWebSocketUpgrade(up(goodH, 'POST')) === false, 'o5 http: non-GET upgrade rejected');
    const envBase = { ALLOWED_ORIGINS: 'http://127.0.0.1:4173, https://ok.example, https://bad.example/path, null, https://trail.example/' };
    ok(httpMod.originAllowed('https://galetide.pages.dev', envBase) === true, 'o5 http: prod origin allowed');
    ok(httpMod.originAllowed('null', envBase) === false, 'o5 http: null origin rejected');
    ok(httpMod.originAllowed('http://127.0.0.1:4173', envBase) === true, 'o5 http: serialized extra origin allowed');
    ok(httpMod.originAllowed('https://ok.example', envBase) === true, 'o5 http: second extra origin allowed');
    ok(httpMod.originAllowed('https://bad.example/path', envBase) === false, 'o5 http: path in ALLOWED_ORIGINS ignored');
    ok(httpMod.originAllowed('https://trail.example/', envBase) === false, 'o5 http: trailing slash origin ignored');
    ok(httpMod.originAllowed('https://sub.galetide.pages.dev', envBase) === true, 'o5 http: preview origin allowed');
    ok(httpMod.originAllowed('http://galetide.pages.dev', envBase) === false, 'o5 http: scheme mismatch rejected');
    const deniedCors = httpMod.corsHeaders(new Request('http://x/api/geo', { headers: { Origin: 'https://evil.example' } }), envBase);
    ok(deniedCors.Vary === 'Origin' && deniedCors['Access-Control-Allow-Origin'] === undefined, 'o5 http: denied CORS still Vary Origin');
    const okCors = httpMod.corsHeaders(new Request('http://x/api/geo', { headers: { Origin: 'https://galetide.pages.dev' } }), envBase);
    ok(okCors.Vary === 'Origin' && okCors['Access-Control-Allow-Origin'] === 'https://galetide.pages.dev', 'o5 http: allowed CORS echoes origin + Vary');
  }

  const workerSrcDir = new URL('../workers/net/src/', import.meta.url);
  for (const entry of readdirSync(workerSrcDir, { withFileTypes: true })) {
    if (!entry.name.endsWith('.ts') || entry.name === 'obs.ts') continue;
    const txt = readFileSync(new URL(entry.name, workerSrcDir), 'utf8');
    ok(!/console\./.test(txt), `o5 obs: ${entry.name} has no direct console`);
  }
}


// ---------- O5: copy helpers + geo body compatibility ----------
{
  for (const code of ['version_mismatch', 'relay_unavailable', 'queue_timeout', 'room_timeout', 'peer_left', 'peer_idle', 'disconnected', 'surrender', 'oversize', 'rate_limited', 'token_expired', 'network', 'busy', 'cooldown', 'daily_limit'] as const) {
    ok(typeof ERROR_COPY[code] === 'string' && ERROR_COPY[code].length > 0, `o5 copy: error copy ${code}`);
    ok(errorPanelTitle(code).length > 0 && errorRetryLabel(code).length > 0, `o5 copy: title/retry ${code}`);
  }
  eq(errorPanelTitle('queue_timeout'), 'NO STRANGER AVAILABLE', 'o5 copy: queue timeout title');
  eq(errorPanelTitle('room_timeout'), 'CONNECTION FAILED', 'o5 copy: room timeout title');
  eq(errorPanelTitle('version_mismatch'), 'UPDATE REQUIRED', 'o5 copy: version title');
  eq(errorRetryLabel('room_timeout'), 'TRY AGAIN', 'o5 copy: room timeout retry');
  eq(errorRetryLabel('version_mismatch'), 'RELOAD', 'o5 copy: version reload');
  eq(errorPanelTitle('daily_limit'), 'DAILY 1V1 LIMIT REACHED', 'q3 copy: daily limit title');
  eq(ERROR_COPY.daily_limit, 'Free daily 1v1 plays are used up. Resets 00:00 UTC.', 'q3 copy: daily limit detail');
  eq(errorRetryLabel('daily_limit'), 'TRY AGAIN', 'q3 copy: daily limit retry');
  eq(PEER_IDLE_TEXT, ERROR_COPY.peer_idle, 'o5 copy: peer_idle toast/announce unified');
  const win = resultCopyLocal({ winner: 0, reason: 'disconnect', tick: 1 }, 0);
  eq([win.title, win.detail], ['VICTORY', 'RIVAL DISCONNECTED'], 'o5 copy: win disconnect');
  const lose = resultCopyLocal({ winner: 0, reason: 'disconnect', tick: 1 }, 1);
  eq([lose.title, lose.detail], ['DEFEAT', 'YOU DISCONNECTED'], 'o5 copy: lose disconnect');
  eq(resultCopyLocal({ winner: 1, reason: 'idle', tick: 1 }, 1).detail, 'RIVAL WENT IDLE', 'o5 copy: win idle');
  eq(resultCopyLocal({ winner: 0, reason: 'idle', tick: 1 }, 1).detail, 'YOU WERE IDLE', 'o5 copy: lose idle');
  eq(resultCopyLocal({ winner: 0, reason: 'surrender', tick: 1 }, 0).detail, 'SURRENDER', 'o5 copy: win surrender');
  eq(resultCopyLocal({ winner: 0, reason: 'surrender', tick: 1 }, 1).detail, 'SURRENDER', 'o5 copy: lose surrender');
  eq(resultCopyLocal({ winner: null, reason: 'sunk', tick: 1 }, 0).detail, 'BOTH SHIPS SUNK', 'o5 copy: draw sunk');
  eq(resultCopyLocal({ winner: null, reason: 'timeout', tick: 1 }, 0).detail, 'TIME EXPIRED', 'o5 copy: draw timeout');
  const unknowns = ['disconnect', 'idle', 'surrender'].every((r) => {
    const d = resultCopyLocal({ winner: null, reason: r as 'disconnect', tick: 1 }, 0).detail;
    return !d.includes('_') && d === d.toUpperCase() && d.length > 0;
  });
  ok(unknowns, 'o5 copy: draw reasons mapped, no raw enum underscores');
  ok(JSON.stringify(resultCopyLocal({ winner: 0, reason: 'idle' as never, tick: 1 }, 0)).length > 0, 'o5 copy: helper is pure/deterministic');

  // geo body compatibility: missing quick accepted (older worker), quick:false rejected
  const absent = parseGeoBody({ v: 1, country: 'vn', mode: 'on' });
  ok(absent.healthy === true && absent.country === 'VN', 'o5 geo: absent quick accepted when mode on');
  const quickTrue = parseGeoBody({ v: 1, country: 'US', mode: 'on', quick: true });
  ok(quickTrue.healthy === true && quickTrue.country === 'US', 'o5 geo: quick true healthy');
  ok(parseGeoBody({ v: 1, country: 'US', mode: 'on', quick: false }).healthy === false, 'o5 geo: quick false unhealthy');
  ok(parseGeoBody({ v: 1, country: 'US', mode: 'drain', quick: false }).healthy === false, 'o5 geo: drain unhealthy');
  ok(parseGeoBody({ v: 2, mode: 'on', quick: true }).healthy === false, 'o5 geo: bad version unhealthy');
  ok(parseGeoBody(null).healthy === false, 'o5 geo: null body unhealthy');
}

// ---------- Q3: live stats + daily cap core ----------
{
  eq(DEFAULT_DAILY_MATCH_CAP, 100, 'q3 core: default daily cap 100');
  eq(MAX_DAILY_MATCH_CAP, 900, 'q3 core: max daily cap 900');
  eq(ACTIVE_TTL_MS, 150000, 'q3 core: active TTL 150s');
  eq(STATS_CACHE_MS, 10000, 'q3 core: stats cache 10s');
  eq(STATS_FRESH_MIN_MS, 5000, 'q3 core: fresh refresh min interval 5s');
  eq(FASTEST_WIN_MAX_MS, 100000, 'q3 core: fastest win max 100s');
  eq(parseDailyCap(undefined), 100, 'q3 cap: undefined -> default');
  eq(parseDailyCap(''), 100, 'q3 cap: empty -> default');
  eq(parseDailyCap('  '), 100, 'q3 cap: blank -> default');
  eq(parseDailyCap('abc'), 100, 'q3 cap: non-numeric -> default');
  eq(parseDailyCap('1.5'), 100, 'q3 cap: decimal -> default');
  eq(parseDailyCap('0'), 100, 'q3 cap: zero -> default');
  eq(parseDailyCap('-5'), 100, 'q3 cap: negative -> default');
  eq(parseDailyCap('901'), 100, 'q3 cap: above max -> default');
  eq(parseDailyCap(' 50 '), 50, 'q3 cap: trimmed integer accepted');
  eq(parseDailyCap('1'), 1, 'q3 cap: min 1');
  eq(parseDailyCap('900'), 900, 'q3 cap: max 900');
  eq(parseDailyCap(250 as unknown), 100, 'q3 cap: non-string rejected');

  eq(dayKey(0), '1970-01-01', 'q3 day: epoch');
  eq(dayKey(Date.UTC(2027, 0, 1, 23, 59, 59, 999)), '2027-01-01', 'q3 day: 23:59:59.999 UTC same day');
  eq(dayKey(Date.UTC(2027, 0, 2, 0, 0, 0, 0)), '2027-01-02', 'q3 day: midnight UTC rollover');
  eq(dayKey(Date.UTC(2028, 1, 29, 12, 0, 0)), '2028-02-29', 'q3 day: leap day');
  eq(dayKey(Date.UTC(2027, 11, 31, 23, 59, 59)), '2027-12-31', 'q3 day: year end');
  eq(dayKey(Date.UTC(2028, 0, 1, 0, 0, 0)), '2028-01-01', 'q3 day: new year');

  eq(remainingToday(100, 0), 100, 'q3 remaining: fresh cap');
  eq(remainingToday(100, 37), 63, 'q3 remaining: mid day');
  eq(remainingToday(100, 100), 0, 'q3 remaining: at cap');
  eq(remainingToday(100, 101), 0, 'q3 remaining: never negative');
  eq(remainingToday(100, -3), 100, 'q3 remaining: negative matches treated as 0');

  eq(retryAfterSeconds(Date.UTC(2027, 0, 1, 23, 59, 59, 0)), 1, 'q3 retry: 23:59:59 -> 1');
  eq(retryAfterSeconds(Date.UTC(2027, 0, 1, 23, 59, 59, 999)), 1, 'q3 retry: sub-second -> min 1');
  eq(retryAfterSeconds(Date.UTC(2027, 0, 1, 23, 59, 58, 1)), 2, 'q3 retry: ceil seconds');
  eq(retryAfterSeconds(Date.UTC(2027, 0, 1, 12, 0, 0)), 43200, 'q3 retry: noon -> 12h');
  eq(retryAfterSeconds(Date.UTC(2027, 0, 1, 0, 0, 0)), 86400, 'q3 retry: midnight -> 24h max');
  eq(retryAfterSeconds(Date.UTC(2027, 0, 1, 0, 0, 0, 500)), 86400, 'q3 retry: capped at 86400');
  eq(retryAfterSeconds(Date.UTC(2027, 0, 1, 23, 30, 0)), 1800, 'q3 retry: half hour');

  ok(isValidFastestWin(1, 'sunk', 'host'), 'q3 fastest: 1ms sunk host valid');
  ok(isValidFastestWin(100000, 'sunk', 'guest'), 'q3 fastest: upper bound valid');
  ok(!isValidFastestWin(0, 'sunk', 'host'), 'q3 fastest: zero invalid');
  ok(!isValidFastestWin(-1, 'sunk', 'host'), 'q3 fastest: negative invalid');
  ok(!isValidFastestWin(100001, 'sunk', 'host'), 'q3 fastest: over max invalid');
  ok(!isValidFastestWin(Number.NaN, 'sunk', 'host'), 'q3 fastest: NaN invalid');
  ok(!isValidFastestWin(Number.POSITIVE_INFINITY, 'sunk', 'host'), 'q3 fastest: infinity invalid');
  ok(!isValidFastestWin(5000, 'sunk', 'draw'), 'q3 fastest: draw invalid');
  ok(!isValidFastestWin(5000, 'timeout', 'host'), 'q3 fastest: timeout invalid');
  ok(!isValidFastestWin(5000, 'surrender', 'host'), 'q3 fastest: surrender invalid');
  ok(!isValidFastestWin(5000, 'disconnect', 'host'), 'q3 fastest: disconnect invalid');
  ok(!isValidFastestWin(5000, 'idle', 'host'), 'q3 fastest: idle invalid');
  ok(!isValidFastestWin(5000, 'sunk', 'nobody'), 'q3 fastest: unknown winner invalid');
  eq(nextFastestWin(null, 14230, 'sunk', 'host'), 14230, 'q3 fastest: first win sets');
  eq(nextFastestWin(null, 5000, 'timeout', 'host'), null, 'q3 fastest: non-sunk keeps null');
  eq(nextFastestWin(14230, 9000, 'sunk', 'guest'), 9000, 'q3 fastest: faster win replaces');
  eq(nextFastestWin(9000, 12000, 'sunk', 'host'), 9000, 'q3 fastest: slower win ignored');
  eq(nextFastestWin(9000, 9000, 'sunk', 'host'), 9000, 'q3 fastest: equal keeps');
  eq(nextFastestWin(9000, 0, 'sunk', 'host'), 9000, 'q3 fastest: invalid keeps current');
  eq(nextFastestWin(null, 100.4, 'sunk', 'host'), 100, 'q3 fastest: rounded integer ms');
  eq(nextFastestWin(null, 0.2, 'sunk', 'host'), 1, 'q3 fastest: positive sub-ms rounds to 1');
  eq(nextFastestWin(0, 8000, 'sunk', 'host'), 8000, 'q3 fastest: invalid current 0 replaced');
  eq(nextFastestWin(Number.NaN, 8000, 'sunk', 'host'), 8000, 'q3 fastest: NaN current replaced');
  eq(nextFastestWin(-5, 8000, 'sunk', 'host'), 8000, 'q3 fastest: negative current replaced');
  eq(nextFastestWin(200000, 8000, 'sunk', 'host'), 8000, 'q3 fastest: over-max current replaced');
  eq(nextFastestWin(0, 5000, 'timeout', 'host'), null, 'q3 fastest: invalid current sanitized even on ignored win');
  eq(remainingToday(100, 99), 1, 'q3 cap boundary: cap-1 leaves 1');
  eq(remainingToday(100, 100), 0, 'q3 cap boundary: cap leaves 0');
  eq(remainingToday(100, 101), 0, 'q3 cap boundary: cap+1 clamps 0');

  eq(activeCutoff(200000), 50000, 'q3 active: cutoff now - TTL');
  eq(activeCutoff(ACTIVE_TTL_MS), 0, 'q3 active: exact boundary cutoff 0');

  const snap = buildStatsSnapshot({ day: '2027-01-01', dailyCap: 100, matchesToday: 37, activeRooms: 2, waitingPlayers: 1, fastestWinMs: 14230 });
  eq(snap, { v: 1, day: '2027-01-01', dailyCap: 100, matchesToday: 37, remainingToday: 63, activePlayers: 4, waitingPlayers: 1, fastestWinMs: 14230 }, 'q3 snapshot: shape');
  const clamped = buildStatsSnapshot({ day: '2027-01-01', dailyCap: 100, matchesToday: 150, activeRooms: -2, waitingPlayers: -1, fastestWinMs: -5 });
  eq(clamped, { v: 1, day: '2027-01-01', dailyCap: 100, matchesToday: 150, remainingToday: 0, activePlayers: 0, waitingPlayers: 0, fastestWinMs: null }, 'q3 snapshot: clamp negatives/remaining/remaining fastest');
  eq(buildStatsSnapshot({ day: '2027-01-01', dailyCap: 5000, matchesToday: 0, activeRooms: 0, waitingPlayers: 0, fastestWinMs: 0 }).dailyCap, 900, 'q3 snapshot: cap clamp upper');
  eq(buildStatsSnapshot({ day: '2027-01-01', dailyCap: 0, matchesToday: 0, activeRooms: 0, waitingPlayers: 0, fastestWinMs: 0 }).dailyCap, 1, 'q3 snapshot: cap clamp lower');
  eq(buildStatsSnapshot({ day: '2027-01-01', dailyCap: 100, matchesToday: 0, activeRooms: 0, waitingPlayers: 0, fastestWinMs: 200000 }).fastestWinMs, null, 'q3 snapshot: invalid fastest dropped');

  const goodBody: StatsSnapshot = { v: 1, day: '2027-01-01', dailyCap: 100, matchesToday: 37, remainingToday: 63, activePlayers: 4, waitingPlayers: 1, fastestWinMs: 14230 };
  eq(parseStatsBody(goodBody), goodBody, 'q3 parse: valid body');
  eq(parseStatsBody({ ...goodBody, fastestWinMs: null })?.fastestWinMs, null, 'q3 parse: null fastest accepted');
  eq(parseStatsBody({ ...goodBody, extra: 'ignored' }), goodBody, 'q3 parse: extra fields dropped');
  eq(parseStatsBody(null), null, 'q3 parse: null rejected');
  eq(parseStatsBody([]), null, 'q3 parse: array rejected');
  eq(parseStatsBody({ ...goodBody, v: 2 }), null, 'q3 parse: bad version rejected');
  eq(parseStatsBody({ ...goodBody, day: '2027-1-1' }), null, 'q3 parse: bad day format rejected');
  eq(parseStatsBody({ ...goodBody, day: '2027-02-30' }), null, 'q3 parse: impossible day rejected');
  eq(parseStatsBody({ ...goodBody, dailyCap: 0 }), null, 'q3 parse: cap 0 rejected');
  eq(parseStatsBody({ ...goodBody, dailyCap: 901 }), null, 'q3 parse: cap >900 rejected');
  eq(parseStatsBody({ ...goodBody, matchesToday: -1 }), null, 'q3 parse: negative matches rejected');
  eq(parseStatsBody({ ...goodBody, remainingToday: 64 }), null, 'q3 parse: inconsistent remaining rejected');
  eq(parseStatsBody({ ...goodBody, remainingToday: 0, matchesToday: 100 }), { ...goodBody, remainingToday: 0, matchesToday: 100 }, 'q3 parse: exhausted remaining 0 valid');
  eq(parseStatsBody({ ...goodBody, activePlayers: -2 }), null, 'q3 parse: negative active rejected');
  eq(parseStatsBody({ ...goodBody, waitingPlayers: 1.5 }), null, 'q3 parse: fractional waiting rejected');
  eq(parseStatsBody({ ...goodBody, fastestWinMs: 0 }), null, 'q3 parse: fastest 0 rejected');
  eq(parseStatsBody({ ...goodBody, fastestWinMs: 100001 }), null, 'q3 parse: fastest over max rejected');
  eq(parseStatsBody({ ...goodBody, fastestWinMs: '14230' }), null, 'q3 parse: fastest string rejected');
  eq(parseStatsBody({ ...goodBody, dailyCap: '100' }), null, 'q3 parse: cap string rejected');

  eq(formatFastestWin(14230), '14.23', 'q3 format: 2 decimals');
  eq(formatFastestWin(30000), '30.00', 'q3 format: whole seconds 2 decimals');
  eq(formatFastestWin(999), '1.00', 'q3 format: rounds to 2 decimals');
  const copyMid = statsPanelCopy(snap);
  eq(copyMid.remainingLine, '63 / 100 1v1 plays left today', 'q3 copy: remaining line');
  eq(copyMid.matchesLine, '37 duels today', 'q3 copy: matches line');
  eq(copyMid.activeLine, '4 sailing now', 'q3 copy: active line');
  eq(copyMid.waitingLine, '1 waiting to match', 'q3 copy: waiting line');
  eq(copyMid.fastestLine, 'Fastest 1v1 win today: 14.23s', 'q3 copy: fastest line');
  eq(copyMid.footnote, 'Resets 00:00 UTC · anonymous totals', 'q3 copy: footnote');
  ok(copyMid.limitReached === false, 'q3 copy: not limit reached');
  const copyLimit = statsPanelCopy({ ...snap, matchesToday: 100, remainingToday: 0, fastestWinMs: null });
  eq(copyLimit.remainingLine, 'Daily 1v1 limit reached · resets 00:00 UTC', 'q3 copy: limit line');
  eq(copyLimit.fastestLine, null, 'q3 copy: no fastest line when null');
  ok(copyLimit.limitReached === true, 'q3 copy: limit reached flag');

  eq(resolveHttpBase(undefined), null, 'q3 base: undefined -> null');
  eq(resolveHttpBase(''), null, 'q3 base: empty -> null');
  eq(resolveHttpBase('  '), null, 'q3 base: blank -> null');
  eq(resolveHttpBase('not a url'), null, 'q3 base: invalid -> null');
  eq(resolveHttpBase('http://example.com'), null, 'q3 base: remote http rejected');
  eq(resolveHttpBase('https://galetide-net.felixpham-ai.workers.dev/'), 'https://galetide-net.felixpham-ai.workers.dev', 'q3 base: https normalized');
  eq(resolveHttpBase('http://127.0.0.1:8787'), 'http://127.0.0.1:8787', 'q3 base: local http allowed');
  eq(resolveHttpBase('http://localhost:8787'), 'http://localhost:8787', 'q3 base: localhost allowed');
  eq(resolveHttpBase('https://user:pass@example.com'), null, 'q3 base: credentials rejected');
}

console.log(`netcheck: ${assertions} assertions passed`);
