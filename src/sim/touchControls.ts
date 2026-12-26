export const TOUCH_DOUBLE_HOLD_MS = 450;
export const TOUCH_RESTART_CONFIRM_MS = 1500;

export type TouchScheme = 'standard' | 'casual';
export type TouchControl = 'steer-left' | 'steer-right' | 'throttle' | 'boost' | 'brake' | 'fire';
export type TouchRole = 'steer' | 'throttle' | 'fire' | 'camera' | 'menu';
export type ExternalFireSource = 'key' | 'mouse';
export type TouchFireOwner = ExternalFireSource | 'touch';
export type TouchFireShot = 'none' | 'single' | 'double';

export interface TouchRelease {
  control: TouchControl;
  durationMs: number;
  fireShot: TouchFireShot;
}

export interface TouchSnapshot {
  scheme: TouchScheme;
  steer: -1 | 0 | 1;
  throttle: number | null;
  fireHeld: boolean;
  holdStartedAt: number | null;
  fireOwner: TouchFireOwner | null;
  controls: TouchControl[];
  pointers: number;
  restartArmed: boolean;
  cameraCycle: number;
}

interface PointerEntry {
  control: TouchControl;
  startedAt: number;
}

const CONTROL_ORDER: TouchControl[] = ['steer-left', 'steer-right', 'throttle', 'boost', 'brake', 'fire'];
const CONTROL_SET = new Set<string>(CONTROL_ORDER);

function finiteTime(nowMs: number): number {
  return Number.isFinite(nowMs) ? nowMs : 0;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function fireShot(durationMs: number): TouchFireShot {
  return durationMs >= TOUCH_DOUBLE_HOLD_MS ? 'double' : 'single';
}

export function controlRole(control: TouchControl): TouchRole {
  switch (control) {
    case 'steer-left':
    case 'steer-right':
      return 'steer';
    case 'throttle':
    case 'boost':
    case 'brake':
      return 'throttle';
    case 'fire':
      return 'fire';
    default:
      return 'menu';
  }
}

export class TouchControls {
  private scheme: TouchScheme = 'standard';
  private pointers = new Map<number, PointerEntry>();
  private standardThrottle: number | null = null;
  private externalOwner: ExternalFireSource | null = null;
  private externalStartedAt = 0;
  private restartArmedAt: number | null = null;
  private cameraCycle = 0;

  setScheme(scheme: TouchScheme): void {
    if (scheme !== 'standard' && scheme !== 'casual') return;
    if (this.scheme === scheme) return;
    this.scheme = scheme;
    for (const [id, entry] of this.pointers) {
      if (controlRole(entry.control) === 'throttle') this.pointers.delete(id);
    }
  }

  setThrottle(value: number): number | null {
    if (!Number.isFinite(value)) return this.standardThrottle;
    this.standardThrottle = clamp01(value);
    return this.standardThrottle;
  }

  claim(pointerId: number, control: TouchControl, nowMs: number): boolean {
    if (!Number.isFinite(pointerId) || !CONTROL_SET.has(control)) return false;
    if (this.pointers.has(pointerId)) return false;
    if (this.scheme === 'standard' && (control === 'boost' || control === 'brake')) return false;
    if (this.scheme === 'casual' && control === 'throttle') return false;
    const role = controlRole(control);
    if (role === 'throttle' && this.roleHeld('throttle')) return false;
    if (role === 'fire' && (this.externalOwner !== null || this.roleHeld('fire'))) return false;
    if (role === 'steer' && this.isHeld(control)) return false;
    this.pointers.set(pointerId, { control, startedAt: finiteTime(nowMs) });
    return true;
  }

  controlOf(pointerId: number): TouchControl | null {
    return this.pointers.get(pointerId)?.control ?? null;
  }

  isHeld(control: TouchControl): boolean {
    for (const entry of this.pointers.values()) {
      if (entry.control === control) return true;
    }
    return false;
  }

  release(pointerId: number, nowMs: number): TouchRelease | null {
    const entry = this.pointers.get(pointerId);
    if (!entry) return null;
    this.pointers.delete(pointerId);
    const durationMs = Math.max(0, finiteTime(nowMs) - entry.startedAt);
    return {
      control: entry.control,
      durationMs,
      fireShot: entry.control === 'fire' ? fireShot(durationMs) : 'none',
    };
  }

  cancel(pointerId: number): boolean {
    return this.pointers.delete(pointerId);
  }

  cancelAll(_reason?: string): number {
    const cleared = this.pointers.size + (this.externalOwner !== null ? 1 : 0);
    this.pointers.clear();
    this.externalOwner = null;
    this.externalStartedAt = 0;
    this.restartArmedAt = null;
    return cleared;
  }

  startExternalFire(source: ExternalFireSource, nowMs: number): boolean {
    if (source !== 'key' && source !== 'mouse') return false;
    if (this.externalOwner !== null || this.roleHeld('fire')) return false;
    this.externalOwner = source;
    this.externalStartedAt = finiteTime(nowMs);
    return true;
  }

  releaseExternalFire(source: ExternalFireSource, nowMs: number): TouchRelease | null {
    if (this.externalOwner === null || this.externalOwner !== source) return null;
    const durationMs = Math.max(0, finiteTime(nowMs) - this.externalStartedAt);
    this.externalOwner = null;
    this.externalStartedAt = 0;
    return { control: 'fire', durationMs, fireShot: fireShot(durationMs) };
  }

  cancelExternalFire(source?: ExternalFireSource): boolean {
    if (this.externalOwner === null) return false;
    if (source !== undefined && this.externalOwner !== source) return false;
    this.externalOwner = null;
    this.externalStartedAt = 0;
    return true;
  }

  requestRestart(nowMs: number): boolean {
    const now = finiteTime(nowMs);
    if (
      this.restartArmedAt !== null &&
      now - this.restartArmedAt >= 0 &&
      now - this.restartArmedAt <= TOUCH_RESTART_CONFIRM_MS
    ) {
      this.restartArmedAt = null;
      return true;
    }
    this.restartArmedAt = now;
    return false;
  }

  cancelRestart(): boolean {
    if (this.restartArmedAt === null) return false;
    this.restartArmedAt = null;
    return true;
  }

  pulseCamera(): number {
    this.cameraCycle++;
    return this.cameraCycle;
  }

  reset(): void {
    this.pointers.clear();
    this.externalOwner = null;
    this.externalStartedAt = 0;
    this.restartArmedAt = null;
    this.standardThrottle = null;
  }

  steer(): -1 | 0 | 1 {
    const left = this.isHeld('steer-left');
    const right = this.isHeld('steer-right');
    return left && !right ? 1 : right && !left ? -1 : 0;
  }

  throttle(): number | null {
    if (this.scheme === 'standard') return this.standardThrottle;
    return this.isHeld('boost') ? 1 : this.isHeld('brake') ? 0 : null;
  }

  snapshot(): TouchSnapshot {
    const steer = this.steer();
    const throttle = this.throttle();
    let fireOwner: TouchFireOwner | null = null;
    let holdStartedAt: number | null = null;
    if (this.externalOwner !== null) {
      fireOwner = this.externalOwner;
      holdStartedAt = this.externalStartedAt;
    } else {
      for (const entry of this.pointers.values()) {
        if (entry.control === 'fire') {
          fireOwner = 'touch';
          holdStartedAt = entry.startedAt;
          break;
        }
      }
    }
    return {
      scheme: this.scheme,
      steer,
      throttle,
      fireHeld: fireOwner !== null,
      holdStartedAt,
      fireOwner,
      controls: CONTROL_ORDER.filter((control) => this.isHeld(control)),
      pointers: this.pointers.size,
      restartArmed: this.restartArmedAt !== null,
      cameraCycle: this.cameraCycle,
    };
  }

  private roleHeld(role: TouchRole): boolean {
    for (const entry of this.pointers.values()) {
      if (controlRole(entry.control) === role) return true;
    }
    return false;
  }
}
