// Anonymous structured ops logs (Workers Logs). Allowlist only: callers must never pass
// Request/headers/URL/Error/payload/region strings; unknown keys are dropped here.
export type ObsEvt = 'queue' | 'match' | 'finish' | 'error';

export interface ObsRecord {
  evt: ObsEvt;
  matchId?: string;
  role?: 'host' | 'guest';
  outcome?: 'victory' | 'defeat' | 'draw';
  reason?: string;
  queueMs?: number;
  durationMs?: number;
  msgIn?: number;
  crossRegion?: boolean;
}

const EVENTS = new Set<string>(['queue', 'match', 'finish', 'error']);
const ROLES = new Set<string>(['host', 'guest']);
const OUTCOMES = new Set<string>(['victory', 'defeat', 'draw']);
const REASONS = new Set<string>([
  'sunk', 'timeout', 'surrender', 'disconnect', 'idle',
  'rate', 'protocol', 'version', 'unavailable', 'internal', 'network', 'token', 'oversize', 'too_big',
  'bad_json', 'field', 'type', 'state', 'busy', 'finished',
]);
const MATCH_ID_RE = /^[A-Za-z0-9_-]{6,32}$/;

function isCount(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= 1_000_000_000;
}

export function makeLog(evt: string, fields: Record<string, unknown> = {}): ObsRecord | null {
  if (!EVENTS.has(evt)) return null;
  const out: ObsRecord = { evt: evt as ObsEvt };
  if (typeof fields.matchId === 'string' && MATCH_ID_RE.test(fields.matchId)) out.matchId = fields.matchId;
  if (typeof fields.role === 'string' && ROLES.has(fields.role)) out.role = fields.role as 'host' | 'guest';
  if (typeof fields.outcome === 'string' && OUTCOMES.has(fields.outcome)) out.outcome = fields.outcome as ObsRecord['outcome'];
  if (typeof fields.reason === 'string' && REASONS.has(fields.reason)) out.reason = fields.reason;
  if (isCount(fields.queueMs)) out.queueMs = fields.queueMs;
  if (isCount(fields.durationMs)) out.durationMs = fields.durationMs;
  if (isCount(fields.msgIn)) out.msgIn = fields.msgIn;
  if (typeof fields.crossRegion === 'boolean') out.crossRegion = fields.crossRegion;
  return out;
}

export function logEvent(evt: ObsEvt, fields: Record<string, unknown> = {}): void {
  const rec = makeLog(evt, fields);
  if (rec) console.log(JSON.stringify(rec));
}
