// Pure live-stats + daily-cap helpers shared by Worker, Stats DO, Quick client and Main Menu.
export const DEFAULT_DAILY_MATCH_CAP = 100;
export const MAX_DAILY_MATCH_CAP = 900;
export const ACTIVE_TTL_MS = 150000;
export const STATS_CACHE_MS = 10000;
export const STATS_FRESH_MIN_MS = 5000;
export const FASTEST_WIN_MAX_MS = 100000;

export interface StatsSnapshot {
  v: 1;
  day: string;
  dailyCap: number;
  matchesToday: number;
  remainingToday: number;
  activePlayers: number;
  waitingPlayers: number;
  fastestWinMs: number | null;
}

export interface StatsPanelCopy {
  remainingLine: string;
  matchesLine: string;
  activeLine: string;
  waitingLine: string;
  fastestLine: string | null;
  footnote: string;
  limitReached: boolean;
}

export function parseDailyCap(raw: unknown): number {
  if (typeof raw !== 'string') return DEFAULT_DAILY_MATCH_CAP;
  const s = raw.trim();
  if (!/^\d+$/.test(s)) return DEFAULT_DAILY_MATCH_CAP;
  const n = Number(s);
  return Number.isSafeInteger(n) && n >= 1 && n <= MAX_DAILY_MATCH_CAP ? n : DEFAULT_DAILY_MATCH_CAP;
}

const DAY_MS = 86400000;

export function dayKey(nowMs: number): string {
  // Civil date from UTC days since 1970-01-01 (Howard Hinnant's algorithm), no Date allocation.
  const z = Math.floor(nowMs / DAY_MS) + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const y = yoe + era * 400;
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp + (mp < 10 ? 3 : -9);
  const year = y + (month <= 2 ? 1 : 0);
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function remainingToday(cap: number, matches: number): number {
  const m = Number.isFinite(matches) ? Math.max(0, Math.trunc(matches)) : 0;
  return Math.max(0, cap - m);
}

export function retryAfterSeconds(nowMs: number): number {
  const next = (Math.floor(nowMs / DAY_MS) + 1) * DAY_MS;
  const secs = Math.ceil((next - nowMs) / 1000);
  return Math.min(86400, Math.max(1, secs));
}

export function activeCutoff(nowMs: number): number {
  return nowMs - ACTIVE_TTL_MS;
}

export function isValidFastestWin(durationMs: number, reason: string, winner: string): boolean {
  return (
    reason === 'sunk' &&
    (winner === 'host' || winner === 'guest') &&
    Number.isFinite(durationMs) &&
    durationMs > 0 &&
    durationMs <= FASTEST_WIN_MAX_MS
  );
}

export function nextFastestWin(current: number | null, durationMs: number, reason: string, winner: string): number | null {
  const base = current !== null && Number.isFinite(current) && current > 0 && current <= FASTEST_WIN_MAX_MS ? Math.round(current) : null;
  if (!isValidFastestWin(durationMs, reason, winner)) return base;
  const rounded = Math.max(1, Math.round(durationMs));
  if (rounded > FASTEST_WIN_MAX_MS) return base;
  return base === null || rounded < base ? rounded : base;
}

function isInt(v: unknown, min: number, max = Number.MAX_SAFE_INTEGER): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
}

function isDay(s: unknown): s is string {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const t = Date.parse(s + 'T00:00:00.000Z');
  return Number.isFinite(t) && dayKey(t) === s;
}

export function buildStatsSnapshot(input: {
  day: string;
  dailyCap: number;
  matchesToday: number;
  activeRooms: number;
  waitingPlayers: number;
  fastestWinMs: number | null;
}): StatsSnapshot {
  const day = isDay(input.day) ? input.day : '1970-01-01';
  const cap = Number.isFinite(input.dailyCap)
    ? Math.min(MAX_DAILY_MATCH_CAP, Math.max(1, Math.trunc(input.dailyCap)))
    : DEFAULT_DAILY_MATCH_CAP;
  const matchesToday = Number.isFinite(input.matchesToday) ? Math.max(0, Math.trunc(input.matchesToday)) : 0;
  const activeRooms = Number.isFinite(input.activeRooms) ? Math.max(0, Math.trunc(input.activeRooms)) : 0;
  const waitingPlayers = Number.isFinite(input.waitingPlayers) ? Math.max(0, Math.trunc(input.waitingPlayers)) : 0;
  const f = input.fastestWinMs;
  const fastestWinMs = isInt(f, 1, FASTEST_WIN_MAX_MS) ? f : null;
  return {
    v: 1,
    day,
    dailyCap: cap,
    matchesToday,
    remainingToday: remainingToday(cap, matchesToday),
    activePlayers: activeRooms * 2,
    waitingPlayers,
    fastestWinMs,
  };
}

export function parseStatsBody(body: unknown): StatsSnapshot | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  if (b.v !== 1 || !isDay(b.day)) return null;
  if (!isInt(b.dailyCap, 1, MAX_DAILY_MATCH_CAP)) return null;
  if (!isInt(b.matchesToday, 0)) return null;
  if (!isInt(b.remainingToday, 0, b.dailyCap)) return null;
  if (b.remainingToday !== remainingToday(b.dailyCap, b.matchesToday)) return null;
  if (!isInt(b.activePlayers, 0)) return null;
  if (!isInt(b.waitingPlayers, 0)) return null;
  if (b.fastestWinMs !== null && !isInt(b.fastestWinMs, 1, FASTEST_WIN_MAX_MS)) return null;
  return {
    v: 1,
    day: b.day,
    dailyCap: b.dailyCap,
    matchesToday: b.matchesToday,
    remainingToday: b.remainingToday,
    activePlayers: b.activePlayers,
    waitingPlayers: b.waitingPlayers,
    fastestWinMs: b.fastestWinMs,
  };
}

export function formatFastestWin(ms: number): string {
  return (ms / 1000).toFixed(2);
}

export function statsPanelCopy(s: StatsSnapshot): StatsPanelCopy {
  const limitReached = s.remainingToday === 0;
  return {
    remainingLine: limitReached
      ? 'Daily 1v1 limit reached · resets 00:00 UTC'
      : `${s.remainingToday} / ${s.dailyCap} 1v1 plays left today`,
    matchesLine: `${s.matchesToday} duels today`,
    activeLine: `${s.activePlayers} sailing now`,
    waitingLine: `${s.waitingPlayers} waiting to match`,
    fastestLine: s.fastestWinMs === null ? null : `Fastest 1v1 win today: ${formatFastestWin(s.fastestWinMs)}s`,
    footnote: 'Resets 00:00 UTC · anonymous totals',
    limitReached,
  };
}

/** Build-time network base for the Main Menu stats panel: empty/invalid -> null (panel hidden). */
export function resolveHttpBase(raw: string | undefined): string | null {
  if (typeof raw !== 'string' || raw.trim() === '') return null;
  try {
    const u = new URL(raw.trim());
    const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
    if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) return null;
    if (u.username || u.password) return null;
    return u.origin;
  } catch {
    return null;
  }
}
