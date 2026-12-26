import { decodeGhost, GHOST_HZ, ghostAt, type Ghost, type GhostSample } from './ghost.ts';

export const DUEL_GHOST_VERSION = 2;
export const DUEL_CHALLENGE_MAX_URL = 4000;
export const DUEL_CHALLENGE_PREFERRED_URL = 2000;
export const DUEL_GHOST_MAX_SAMPLES = 5 * 60 * GHOST_HZ;
export const DUEL_DAILY_KEY = 'galetide.duel.daily';
export const DUEL_DAILY_CASUAL_KEY = 'galetide.duel.daily.casual';

export interface DuelOutcomeMeta {
  outcome: 'win' | 'lose';
  time: number;
  hull: number;
  salvos: number;
  hits: number;
}

export interface DuelDailyState {
  date: number;
  attempts: number;
  firstWin: boolean | null;
  firstTime: number | null;
  firstHull: number | null;
  streak: number;
  lastWinDate: number | null;
}

export interface DailyRecordResult {
  state: DuelDailyState;
  counted: boolean;
}

export interface DecodedDuelChallenge {
  version: number | null;
  versionOk: boolean;
  assisted: boolean;
  result: DuelOutcomeMeta | null;
  ghost: Ghost | null;
  ghostCode: string | null;
  ghostDropped: 'version' | 'invalid' | 'length' | null;
}

function parseSeed(seed: number): { y: number; m: number; d: number } | null {
  if (!Number.isInteger(seed) || seed < 10000101 || seed > 99991231) return null;
  const y = Math.floor(seed / 10000);
  const m = Math.floor(seed / 100) % 100;
  const d = seed % 100;
  if (m < 1 || m > 12 || d < 1) return null;
  const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
  if (d > days) return null;
  return { y, m, d };
}

const pad2 = (n: number): string => String(n).padStart(2, '0');

export function dailyDateLabel(seed: number): string | null {
  const p = parseSeed(seed);
  return p ? `${p.y}-${pad2(p.m)}-${pad2(p.d)}` : null;
}

export function prevUtcDay(seed: number): number {
  const p = parseSeed(seed);
  if (!p) return 0;
  const prev = new Date(Date.UTC(p.y, p.m - 1, p.d - 1));
  return prev.getUTCFullYear() * 10000 + (prev.getUTCMonth() + 1) * 100 + prev.getUTCDate();
}

export function emptyDailyState(): DuelDailyState {
  return {
    date: 0,
    attempts: 0,
    firstWin: null,
    firstTime: null,
    firstHull: null,
    streak: 0,
    lastWinDate: null,
  };
}

function nonNegInt(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0;
}

function finiteOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

export function normalizeDailyState(raw: unknown): DuelDailyState {
  if (typeof raw !== 'object' || raw === null) return emptyDailyState();
  const r = raw as Record<string, unknown>;
  const date = typeof r.date === 'number' && parseSeed(r.date) ? r.date : 0;
  const lastWinDate = typeof r.lastWinDate === 'number' && parseSeed(r.lastWinDate) ? r.lastWinDate : null;
  return {
    date,
    attempts: nonNegInt(r.attempts),
    firstWin: typeof r.firstWin === 'boolean' ? r.firstWin : null,
    firstTime: finiteOrNull(r.firstTime),
    firstHull: finiteOrNull(r.firstHull),
    streak: nonNegInt(r.streak),
    lastWinDate,
  };
}

function safeTime(time: number): number {
  if (!Number.isFinite(time) || time <= 0) return 0;
  return Math.round(time * 10) / 10;
}

function safeHull(hull: number): number {
  if (!Number.isFinite(hull)) return 0;
  return Math.max(0, Math.min(100, Math.round(hull)));
}

export function recordDailyResult(
  state: DuelDailyState,
  daySeed: number,
  outcome: 'win' | 'lose',
  time: number,
  hull: number,
): DailyRecordResult {
  if (!parseSeed(daySeed)) return { state: { ...state }, counted: false };
  if (state.date === daySeed) {
    return { state: { ...state, attempts: state.attempts + 1 }, counted: false };
  }
  const win = outcome === 'win';
  const streak = win ? (state.lastWinDate === prevUtcDay(daySeed) ? state.streak + 1 : 1) : 0;
  return {
    state: {
      date: daySeed,
      attempts: 1,
      firstWin: win,
      firstTime: safeTime(time),
      firstHull: safeHull(hull),
      streak,
      lastWinDate: win ? daySeed : state.lastWinDate,
    },
    counted: true,
  };
}

export function currentDailyStreak(state: DuelDailyState, todaySeed: number): number {
  if (state.date === todaySeed) return state.streak;
  if (state.lastWinDate === prevUtcDay(todaySeed)) return state.streak;
  return 0;
}

export function compareDuelResults(a: DuelOutcomeMeta, b: DuelOutcomeMeta): number {
  const aWin = a.outcome === 'win';
  const bWin = b.outcome === 'win';
  if (aWin !== bWin) return aWin ? 1 : -1;
  const at = Number.isFinite(a.time) ? a.time : 0;
  const bt = Number.isFinite(b.time) ? b.time : 0;
  const ah = Number.isFinite(a.hull) ? a.hull : 0;
  const bh = Number.isFinite(b.hull) ? b.hull : 0;
  if (aWin) {
    if (at !== bt) return at < bt ? 1 : -1;
    if (ah !== bh) return ah > bh ? 1 : -1;
    return 0;
  }
  if (ah !== bh) return ah > bh ? 1 : -1;
  if (at !== bt) return at > bt ? 1 : -1;
  return 0;
}

export function ghostSampleFromShip(ship: {
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  roll: number;
}): GhostSample {
  const n = (v: number): number => (Number.isFinite(v) ? v : 0);
  return {
    x: n(ship.x),
    y: n(ship.y),
    z: n(ship.z),
    yaw: n(ship.yaw),
    pitch: n(ship.pitch),
    roll: n(ship.roll),
  };
}

export function formatResultParam(meta: DuelOutcomeMeta): string {
  const time = Number.isFinite(meta.time) && meta.time > 0 ? meta.time : 0;
  const int = (v: number): number =>
    Number.isFinite(v) && v > 0 ? Math.round(v) : 0;
  return `${meta.outcome === 'win' ? 'w' : 'l'}${time.toFixed(1)}-${int(meta.hull)}-${int(meta.salvos)}-${int(meta.hits)}`;
}

export function parseResultParam(text: string | null): DuelOutcomeMeta | null {
  if (typeof text !== 'string') return null;
  const m = /^([wl])(\d+(?:\.\d+)?)-(\d+)-(\d+)-(\d+)$/.exec(text);
  if (!m) return null;
  const time = Number(m[2]);
  const hull = Number(m[3]);
  const salvos = Number(m[4]);
  const hits = Number(m[5]);
  if (!Number.isFinite(time) || !Number.isFinite(hull) || !Number.isFinite(salvos) || !Number.isFinite(hits)) {
    return null;
  }
  return {
    outcome: m[1] === 'w' ? 'win' : 'lose',
    time: Math.min(3600, Math.max(0, time)),
    hull: Math.min(100, Math.max(0, Math.round(hull))),
    salvos: Math.min(10000, Math.max(0, Math.round(salvos))),
    hits: Math.min(10000, Math.max(0, Math.round(hits))),
  };
}

export function isChallengeHashShape(hash: string): boolean {
  if (typeof hash !== 'string') return false;
  const raw = hash.replace(/^#/, '');
  if (!raw) return false;
  const params = new URLSearchParams(raw);
  const v = params.get('v');
  if (v === null || !/^\d+$/.test(v)) return false;
  return parseResultParam(params.get('r')) !== null;
}

export function buildChallengeUrl(
  baseUrl: string,
  seed: number,
  result: DuelOutcomeMeta,
  ghostCode: string | null,
  opts?: { assisted?: boolean },
): { url: string; ghostIncluded: boolean; length: number } {
  const u = new URL(baseUrl);
  u.hash = '';
  u.searchParams.set('seed', String(seed));
  const assisted = opts?.assisted === true;
  const baseHash = `v=${DUEL_GHOST_VERSION}&r=${formatResultParam(result)}${assisted ? '&a=1' : ''}`;
  const withGhost = ghostCode ? `${baseHash}&g=${ghostCode}` : baseHash;
  u.hash = withGhost;
  let url = u.href;
  let ghostIncluded = Boolean(ghostCode);
  if (url.length > DUEL_CHALLENGE_PREFERRED_URL && ghostCode) {
    u.hash = baseHash;
    url = u.href;
    ghostIncluded = false;
  }
  return { url, ghostIncluded, length: url.length };
}

export async function decodeDuelChallenge(
  hash: string,
  expectedVersion = DUEL_GHOST_VERSION,
): Promise<DecodedDuelChallenge> {
  const raw = typeof hash === 'string' ? hash.replace(/^#/, '') : '';
  const params = new URLSearchParams(raw);
  const vRaw = params.get('v');
  const version = vRaw !== null && /^\d+$/.test(vRaw) ? parseInt(vRaw, 10) : null;
  const versionOk =
    expectedVersion === DUEL_GHOST_VERSION
      ? version === 1 || version === 2
      : version === expectedVersion;
  const assisted = versionOk && version === 2 && params.get('a') === '1';
  const result = parseResultParam(params.get('r'));
  let ghost: Ghost | null = null;
  let ghostCode: string | null = null;
  let ghostDropped: 'version' | 'invalid' | 'length' | null = null;
  const g = params.get('g');
  if (g !== null) {
    if (!versionOk) {
      ghostDropped = 'version';
    } else if (raw.length > DUEL_CHALLENGE_MAX_URL) {
      ghostDropped = 'length';
    } else {
      let decoded: Ghost | null = null;
      try {
        decoded = await decodeGhost(g, DUEL_GHOST_MAX_SAMPLES);
      } catch {
        decoded = null;
      }
      if (
        decoded !== null &&
        decoded.samples.length > 0 &&
        decoded.samples.length <= DUEL_GHOST_MAX_SAMPLES &&
        Number.isFinite(decoded.duration) &&
        decoded.duration >= 0 &&
        ghostAt(decoded, 0) !== null
      ) {
        ghost = decoded;
        ghostCode = g;
      } else {
        ghostDropped = 'invalid';
      }
    }
  }
  return { version, versionOk, assisted, result, ghost, ghostCode, ghostDropped };
}
