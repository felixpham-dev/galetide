// Quick ship input: solo Broadside Duel controls (touch + keyboard + mouse hold-to-fire).
import type { PvpFire, PvpInput } from '../sim/pvp.ts';
import {
  TOUCH_DOUBLE_HOLD_MS,
  TouchControls,
  type TouchControl,
  type TouchScheme,
} from '../sim/touchControls.ts';
import { DUEL_CASUAL_KEY, parseCasualMode } from '../sim/duelSettings.ts';

const NON_TEXT_INPUT_TYPES = new Set(['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit']);
const TOUCH_DOUBLE_TIME = TOUCH_DOUBLE_HOLD_MS / 1000;
const FIRE_KEYS = new Set(['Space', 'KeyF']);
const MOVE_KEYS = new Set(['KeyW', 'KeyS', 'KeyA', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);
const CAMERA_KEYS = new Set(['KeyQ', 'KeyE', 'KeyZ', 'KeyX']);

export function isTextEntryTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.closest !== 'function') return false;
  const input = el.closest('input');
  if (input) {
    const type = (input.getAttribute('type') || 'text').toLowerCase();
    return !NON_TEXT_INPUT_TYPES.has(type);
  }
  if (el.closest('textarea, select')) return true;
  if ((el as HTMLElement).isContentEditable === true) return true;
  const ce = el.closest('[contenteditable]');
  if (ce) {
    const v = (ce.getAttribute('contenteditable') || '').toLowerCase();
    return v === '' || v === 'true' || v === 'plaintext-only';
  }
  return false;
}

export function isControlTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.closest !== 'function') return false;
  return !!el.closest('button, a[href], summary, [role="button"], input, select, textarea');
}

export interface LocalInputHooks {
  onNeutral?: () => void;
  isRacing?: () => boolean;
  onCameraCycle?: () => void;
  onCameraReset?: () => void;
}

function readSoloCasualPref(): boolean {
  try {
    return parseCasualMode(localStorage.getItem(DUEL_CASUAL_KEY));
  } catch {
    return true;
  }
}

function isTouchControl(value: string | undefined): value is TouchControl {
  return (
    value === 'steer-left' ||
    value === 'steer-right' ||
    value === 'throttle' ||
    value === 'boost' ||
    value === 'brake' ||
    value === 'fire'
  );
}

export class LocalInput {
  private keys = new Set<string>();
  private touch = new TouchControls();
  private scheme: TouchScheme = 'casual';
  private throttleTarget = 0.5;
  private fireQueue: PvpFire[] = [];
  private touchAbort: AbortController | null = null;
  private touchRoot: HTMLElement | null = null;
  private hooks: LocalInputHooks;
  private mousePointerId: number | null = null;
  fireEdges = 0;
  lastQueuedFire: PvpFire = null;

  constructor(hooks: LocalInputHooks = {}) {
    this.hooks = hooks;
    this.setScheme(readSoloCasualPref() ? 'casual' : 'standard');
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.clear);
    window.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointerup', this.onPointerUp);
    window.addEventListener('pointercancel', this.onPointerCancel);
    window.addEventListener('lostpointercapture', this.onLostCapture);
    document.addEventListener('visibilitychange', this.onVisibility);
  }

  /** Solo standard/casual control mapping, read-only from `galetide.duel.casual.v1`. */
  setScheme(scheme: TouchScheme): void {
    this.scheme = scheme;
    this.touch.setScheme(scheme);
    try {
      document.body.classList.toggle('casual-mode', scheme === 'casual');
    } catch {
      // best-effort UI hint
    }
    this.syncTouchUi();
  }

  getScheme(): TouchScheme {
    return this.scheme;
  }

  currentThrottle(): number {
    return this.throttleTarget;
  }

  refreshUi(): void {
    this.syncTouchUi();
  }

  bindButtons(root: ParentNode): void {
    // Rebind aborts the previous listeners so a second bind can never double-fire.
    this.touchAbort?.abort();
    const controller = new AbortController();
    this.touchAbort = controller;
    const signal = controller.signal;
    const touchRoot = root.querySelector<HTMLElement>('#touch-controls');
    this.touchRoot = touchRoot;
    const preventCtx = (e: Event): void => e.preventDefault();
    touchRoot?.addEventListener('contextmenu', preventCtx, { signal });
    root.querySelector<HTMLElement>('#quickCanvas')?.addEventListener('contextmenu', preventCtx, { signal });
    if (touchRoot) {
      touchRoot.addEventListener('click', (e) => {
        const target = e.target as HTMLElement | null;
        if (target?.closest('.touch-btn, .touch-throttle-slider')) {
          e.preventDefault();
          e.stopPropagation();
        }
      }, { signal });
      touchRoot.addEventListener('pointerdown', (e) => {
        const pe = e as PointerEvent;
        const target = pe.target as HTMLElement | null;
        if (!target) return;
        if (pe.pointerType === 'mouse' && pe.button !== 0) return;
        if (pe.target instanceof Element && pe.target.closest('.touch-throttle-slider')) {
          pe.preventDefault();
          pe.stopPropagation();
          if (!this.touch.claim(pe.pointerId, 'throttle', performance.now())) return;
          try {
            (pe.target as Element).setPointerCapture?.(pe.pointerId);
          } catch {
            // best-effort
          }
          this.updateTouchThrottleFromX(pe.clientX);
          return;
        }
        const controlEl = pe.target instanceof Element ? pe.target.closest<HTMLElement>('[data-touch-control]') : null;
        const control = controlEl?.dataset.touchControl;
        if (!controlEl || !isTouchControl(control) || control === 'throttle') return;
        pe.preventDefault();
        pe.stopPropagation();
        if (control === 'fire') {
          if (!this.isRacing()) return;
          if (!this.touch.claim(pe.pointerId, 'fire', performance.now())) return;
          try {
            controlEl.setPointerCapture?.(pe.pointerId);
          } catch {
            // best-effort
          }
          this.syncTouchUi();
          return;
        }
        if (!this.touch.claim(pe.pointerId, control, performance.now())) return;
        try {
          controlEl.setPointerCapture?.(pe.pointerId);
        } catch {
          // best-effort
        }
        this.syncTouchUi();
      }, { signal });
      touchRoot.addEventListener('pointermove', (e) => {
        const pe = e as PointerEvent;
        if (this.touch.controlOf(pe.pointerId) !== 'throttle') return;
        pe.preventDefault();
        pe.stopPropagation();
        this.updateTouchThrottleFromX(pe.clientX);
      }, { signal });
      touchRoot.addEventListener('pointerup', (e) => {
        const pe = e as PointerEvent;
        const control = this.touch.controlOf(pe.pointerId);
        if (control === null) return;
        pe.preventDefault();
        pe.stopPropagation();
        const released = this.touch.release(pe.pointerId, performance.now());
        if (released?.control === 'fire') this.queueShot(released.durationMs);
        this.syncTouchUi();
      }, { signal });
      const cancelPointer = (e: PointerEvent): void => {
        const control = this.touch.controlOf(e.pointerId);
        if (control === null) return;
        e.preventDefault();
        e.stopPropagation();
        this.touch.cancel(e.pointerId);
        this.syncTouchUi();
      };
      touchRoot.addEventListener('pointercancel', cancelPointer, { signal });
      touchRoot.addEventListener('lostpointercapture', cancelPointer, { signal });
    }
    this.syncTouchUi();
  }

  destroy(): void {
    this.touchAbort?.abort();
    this.touchAbort = null;
    this.touchRoot = null;
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.clear);
    window.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('pointerup', this.onPointerUp);
    window.removeEventListener('pointercancel', this.onPointerCancel);
    window.removeEventListener('lostpointercapture', this.onLostCapture);
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.clear();
  }

  /** Reset for a fresh match: neutral cruise throttle, default scheme, no holds/queue. */
  resetInputState(): void {
    this.touch.reset();
    this.keys.clear();
    this.throttleTarget = 0.5;
    this.mousePointerId = null;
    this.clearFire();
    this.setScheme(readSoloCasualPref() ? 'casual' : 'standard');
    this.syncTouchUi();
  }

  private isRacing(): boolean {
    return this.hooks.isRacing ? this.hooks.isRacing() : true;
  }

  private updateTouchThrottleFromX(clientX: number): void {
    const slider = document.getElementById('touch-throttle');
    if (!slider) return;
    const rect = slider.getBoundingClientRect();
    if (rect.width <= 0) return;
    const value = this.touch.setThrottle((clientX - rect.left) / rect.width);
    if (value !== null) this.throttleTarget = value;
    this.syncTouchUi();
  }

  private syncTouchUi(): void {
    const root = this.touchRoot;
    if (!root) return;
    const snap = this.touch.snapshot();
    const held = new Set(snap.controls);
    const toggle = (id: string, control: TouchControl): void => {
      const node = document.getElementById(id);
      node?.classList.toggle('active', held.has(control));
    };
    toggle('touch-steer-left', 'steer-left');
    toggle('touch-steer-right', 'steer-right');
    toggle('touch-boost', 'boost');
    toggle('touch-brake', 'brake');
    toggle('touch-fire', 'fire');
    const standard = this.scheme === 'standard';
    const throttle = document.getElementById('touch-throttle');
    const casual = document.getElementById('touch-casual-controls');
    if (throttle) throttle.hidden = !standard;
    if (casual) casual.hidden = standard;
    const pct = Math.round(Math.max(0, Math.min(1, this.throttleTarget)) * 100);
    const fill = document.getElementById('touch-throttle-fill');
    const label = document.getElementById('touch-throttle-label');
    if (fill) fill.style.width = `${pct}%`;
    if (label) label.textContent = `${pct}%`;
  }

  private onVisibility = (): void => {
    if (document.hidden) this.clear();
  };

  private updateThrottle(dtSeconds: number): void {
    const dt = Number.isFinite(dtSeconds) && dtSeconds > 0 ? Math.min(0.05, dtSeconds) : 1 / 60;
    const keyUp = this.keys.has('KeyW') || this.keys.has('ArrowUp');
    const keyDown = this.keys.has('KeyS') || this.keys.has('ArrowDown');
    const touchThrottle = this.touch.throttle();
    if (this.scheme === 'casual') {
      const up = keyUp || touchThrottle === 1;
      const down = keyDown || touchThrottle === 0;
      const goal = down ? 0 : up ? 1 : 0.5;
      const rate = goal > this.throttleTarget ? 4.0 : 5.0;
      const delta = goal - this.throttleTarget;
      const step = rate * dt;
      this.throttleTarget += Math.abs(delta) <= step ? delta : Math.sign(delta) * step;
    } else if (touchThrottle !== null && !keyUp && !keyDown) {
      this.throttleTarget = Math.max(0, Math.min(1, touchThrottle));
    } else {
      if (keyUp) this.throttleTarget = Math.min(1, this.throttleTarget + 1.4 * dt);
      if (keyDown) this.throttleTarget = Math.max(0, this.throttleTarget - 1.8 * dt);
    }
    this.throttleTarget = Math.max(0, Math.min(1, this.throttleTarget));
  }

  private queueShot(durationMs: number): void {
    const kind: PvpFire = durationMs >= TOUCH_DOUBLE_HOLD_MS ? 'double' : 'tap';
    if (this.fireQueue.length < 4) this.fireQueue.push(kind);
    this.lastQueuedFire = kind;
    this.fireEdges++;
  }

  private queueFireShot(shot: 'single' | 'double' | 'none'): void {
    if (shot === 'none') return;
    this.queueShot(shot === 'double' ? TOUCH_DOUBLE_HOLD_MS : 0);
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const target = e.target as HTMLElement | null;
    if (isTextEntryTarget(target)) return;
    const activation = e.code === 'Space' || e.code === 'Enter' || e.key === ' ' || e.key === 'Enter';
    if (isControlTarget(target)) {
      if (activation) return;
      if (e.code.startsWith('Arrow') && typeof target?.closest === 'function' && target.closest('input[type="range"], input[type="number"]')) return;
    }
    if (document.querySelector('.qm-overlay:not([hidden])')) return;
    if (e.code === 'KeyC' || e.code === 'KeyV') {
      if (isControlTarget(target) || !this.isRacing()) return;
      e.preventDefault();
      if (e.repeat) return;
      if (e.code === 'KeyC') this.hooks.onCameraCycle?.();
      else this.hooks.onCameraReset?.();
      return;
    }
    if (FIRE_KEYS.has(e.code) || e.key === ' ' || e.key === 'Space') {
      if (!this.isRacing()) return;
      e.preventDefault();
      if (e.repeat) return;
      this.touch.startExternalFire('key', performance.now());
      return;
    }
    if (!MOVE_KEYS.has(e.code) && !CAMERA_KEYS.has(e.code)) return;
    e.preventDefault();
    if (e.repeat) return;
    this.keys.add(e.code);
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    if (FIRE_KEYS.has(e.code) || e.key === ' ' || e.key === 'Space') {
      const released = this.touch.releaseExternalFire('key', performance.now());
      if (released) {
        e.preventDefault();
        this.queueFireShot(released.fireShot);
      }
    }
    this.keys.delete(e.code);
  };

  private onPointerDown = (e: PointerEvent): void => {
    if (e.button !== 0) return;
    if (e.pointerType !== 'mouse') return;
    const target = e.target as HTMLElement | null;
    if (target && typeof target.closest === 'function' && target.closest('button, a, .overlay, input, select, textarea, label, #touch-controls, #qmOnlineTop')) return;
    if (document.querySelector('.qm-overlay:not([hidden])')) return;
    if (!this.isRacing()) return;
    const now = performance.now();
    if (!this.touch.startExternalFire('mouse', now)) return;
    this.mousePointerId = e.pointerId;
    try {
      (target as Element | null)?.setPointerCapture?.(e.pointerId);
    } catch {
      // best-effort
    }
    e.preventDefault();
  };

  private onPointerUp = (e: PointerEvent): void => {
    if (e.pointerType !== 'mouse') return;
    if (e.button !== 0) return;
    if (this.mousePointerId !== null && e.pointerId !== this.mousePointerId) return;
    this.mousePointerId = null;
    const released = this.touch.releaseExternalFire('mouse', performance.now());
    if (released) this.queueFireShot(released.fireShot);
  };

  private onPointerCancel = (e: PointerEvent): void => {
    if (e.pointerType !== 'mouse') return;
    if (this.mousePointerId !== null && e.pointerId !== this.mousePointerId) return;
    this.mousePointerId = null;
    this.touch.cancelExternalFire('mouse');
  };

  private onLostCapture = (e: PointerEvent): void => {
    if (e.pointerType !== 'mouse') return;
    if (this.mousePointerId !== null && e.pointerId !== this.mousePointerId) return;
    this.mousePointerId = null;
    this.touch.cancelExternalFire('mouse');
  };

  clear = (): void => {
    this.keys.clear();
    this.touch.cancelAll('clear');
    this.mousePointerId = null;
    this.clearFire();
    this.syncTouchUi();
    this.hooks.onNeutral?.();
  };

  /** Drop queued fire edges without touching held movement keys (Q4 pre-fire guard). */
  clearFire(): void {
    this.fireQueue = [];
    this.lastQueuedFire = null;
  }

  takeFire(): PvpFire {
    return this.fireQueue.shift() ?? null;
  }

  peekFire(): PvpFire {
    return this.fireQueue[0] ?? null;
  }

  fireHoldState(): { held: boolean; owner: 'key' | 'mouse' | 'touch' | null; startedAt: number | null } {
    const snap = this.touch.snapshot();
    return { held: snap.fireHeld, owner: snap.fireOwner, startedAt: snap.holdStartedAt };
  }

  cameraAxes(): { look: number; zoom: number } {
    const look = (this.keys.has('KeyQ') ? -1 : 0) + (this.keys.has('KeyE') ? 1 : 0);
    const zoom = (this.keys.has('KeyZ') ? -1 : 0) + (this.keys.has('KeyX') ? 1 : 0);
    return { look, zoom };
  }

  debugState(): {
    scheme: TouchScheme;
    throttle: number;
    rudder: number;
    fireHeld: boolean;
    fireEdges: number;
    lastFire: PvpFire;
  } {
    return {
      scheme: this.scheme,
      throttle: Math.round(this.throttleTarget * 1000) / 1000,
      rudder: this.readRudder(),
      fireHeld: this.touch.snapshot().fireHeld,
      fireEdges: this.fireEdges,
      lastFire: this.lastQueuedFire,
    };
  }

  private readRudder(): number {
    let rudder: number = this.touch.steer();
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) rudder += 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) rudder -= 1;
    return Math.max(-1, Math.min(1, rudder));
  }

  /** Consume axes/fire for one 60 Hz host/guest tick. */
  read(consumeFire = true, active = true, dtSeconds = 1 / 60): PvpInput {
    if (active) this.updateThrottle(dtSeconds);
    return {
      throttle: this.throttleTarget,
      rudder: this.readRudder(),
      fire: consumeFire ? this.takeFire() : null,
    };
  }
}

// keep constant exported for selfcheck/docs parity with solo hold threshold
export const QUICK_DOUBLE_HOLD_SECONDS = TOUCH_DOUBLE_TIME;
