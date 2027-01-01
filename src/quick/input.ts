// Single local ship input: keyboard + touch, neutral on blur/pointercancel.
import type { PvpFire, PvpInput } from '../sim/pvp.ts';

type Control = 'left' | 'right' | 'thr' | 'slow' | 'fire' | 'dbl';
type HoldControl = 'left' | 'right' | 'thr' | 'slow';

const NON_TEXT_INPUT_TYPES = new Set(['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit']);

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
}

export class LocalInput {
  private keys = new Set<string>();
  // Hold sources are tracked per input (pointer id / keyboard) so releasing one never clears another.
  private held: Record<HoldControl, Set<string>> = {
    left: new Set(),
    right: new Set(),
    thr: new Set(),
    slow: new Set(),
  };
  private fireQueue: PvpFire[] = [];
  private pointerAt = new WeakMap<HTMLElement, number>();
  private keyAt = new WeakMap<HTMLElement, number>();
  private pointers = new Map<number, { control: Control; button: HTMLElement }>();
  private buttons: HTMLElement[] = [];
  private buttonAbort: AbortController | null = null;
  private hooks: LocalInputHooks;
  fireEdges = 0;
  lastQueuedFire: PvpFire = null;

  constructor(hooks: LocalInputHooks = {}) {
    this.hooks = hooks;
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.clear);
    window.addEventListener('pointerup', this.onPointerUp);
    window.addEventListener('pointercancel', this.onPointerUp);
    document.addEventListener('visibilitychange', this.onVisibility);
  }

  bindButtons(root: ParentNode): void {
    // Rebind aborts the previous listeners so a second bind can never double-fire.
    this.buttonAbort?.abort();
    const controller = new AbortController();
    this.buttonAbort = controller;
    const signal = controller.signal;
    this.buttons = Array.from(root.querySelectorAll<HTMLElement>('[data-qc]'));
    for (const button of this.buttons) {
      const control = button.dataset.qc as Control;
      if (!['left', 'right', 'thr', 'slow', 'fire', 'dbl'].includes(control)) continue;
      const isHold = control === 'left' || control === 'right' || control === 'thr' || control === 'slow';
      button.addEventListener('pointerdown', (e) => {
        const pe = e as PointerEvent;
        pe.preventDefault();
        if (this.pointers.has(pe.pointerId)) return;
        this.pointers.set(pe.pointerId, { control, button });
        if (isHold) {
          this.held[control as HoldControl].add('p' + pe.pointerId);
          this.syncPressed(control as HoldControl);
        } else {
          button.setAttribute('aria-pressed', 'true');
        }
        try {
          button.setPointerCapture(pe.pointerId);
        } catch {
          // best-effort
        }
        if (!isHold) this.pointerAt.set(button, performance.now());
        if (control === 'fire') this.queueFire('tap');
        else if (control === 'dbl') this.queueFire('double');
      }, { signal });
      button.addEventListener('click', (e) => {
        // Keyboard/AT activation produces a detail-0 click; pointer taps already fired on pointerdown.
        const me = e as MouseEvent;
        if (me.detail !== 0 || me.ctrlKey || me.metaKey || me.altKey) return;
        const now = performance.now();
        if (now - (this.pointerAt.get(button) ?? -Infinity) <= 800 || now - (this.keyAt.get(button) ?? -Infinity) <= 800) return;
        if (control === 'fire') this.queueFire('tap');
        else if (control === 'dbl') this.queueFire('double');
      }, { signal });
      if (isHold) {
        button.addEventListener('keydown', (e) => {
          const ke = e as KeyboardEvent;
          if (ke.key !== ' ' && ke.key !== 'Enter') return;
          ke.preventDefault();
          if (ke.repeat) return;
          this.held[control as HoldControl].add('key');
          this.syncPressed(control as HoldControl);
        }, { signal });
        button.addEventListener('keyup', (e) => {
          const ke = e as KeyboardEvent;
          if (ke.key !== ' ' && ke.key !== 'Enter') return;
          ke.preventDefault();
          this.endKeyHold(control as HoldControl);
        }, { signal });
      }
      if (!isHold) {
        button.addEventListener('keydown', (e) => {
          const ke = e as KeyboardEvent;
          if (ke.ctrlKey || ke.metaKey || ke.altKey) {
            ke.preventDefault();
            this.keyAt.set(button, performance.now());
            return;
          }
          if (ke.key !== ' ' && ke.key !== 'Enter') return;
          ke.preventDefault();
          if (ke.repeat) return;
          this.keyAt.set(button, performance.now());
          this.queueFire(control === 'fire' ? 'tap' : 'double');
        }, { signal });
        button.addEventListener('keyup', (e) => {
          const ke = e as KeyboardEvent;
          if (ke.ctrlKey || ke.metaKey || ke.altKey) {
            ke.preventDefault();
            this.keyAt.set(button, performance.now());
            return;
          }
          if (ke.key !== ' ' && ke.key !== 'Enter') return;
          ke.preventDefault();
          this.keyAt.set(button, performance.now());
        }, { signal });
      }
      const release = (e: Event) => this.releasePointer((e as PointerEvent).pointerId);
      button.addEventListener('pointerup', release, { signal });
      button.addEventListener('pointercancel', release, { signal });
      button.addEventListener('lostpointercapture', release, { signal });
    }
    // Long-press anywhere in the touch cluster (including gaps) must not open the context menu.
    document.addEventListener('contextmenu', (e) => {
      const t = e.target as Element | null;
      if (t && typeof t.closest === 'function' && t.closest('#qmTouch')) e.preventDefault();
    }, { signal });
  }

  destroy(): void {
    this.buttonAbort?.abort();
    this.buttonAbort = null;
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.clear);
    window.removeEventListener('pointerup', this.onPointerUp);
    window.removeEventListener('pointercancel', this.onPointerUp);
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.clear();
    this.buttons = [];
  }

  private onVisibility = (): void => {
    if (document.hidden) this.clear();
  };

  private onPointerUp = (e: PointerEvent): void => this.releasePointer(e.pointerId);

  private syncPressed(control: HoldControl): void {
    const pressed = this.held[control].size > 0;
    for (const button of this.buttons) {
      if (button.dataset.qc !== control) continue;
      if (pressed) button.setAttribute('aria-pressed', 'true');
      else button.removeAttribute('aria-pressed');
    }
  }

  private endKeyHold(control: HoldControl): void {
    this.held[control].delete('key');
    this.syncPressed(control);
  }

  private releasePointer(id: number): void {
    const entry = this.pointers.get(id);
    if (!entry) return;
    this.pointers.delete(id);
    if (entry.control === 'left' || entry.control === 'right' || entry.control === 'thr' || entry.control === 'slow') {
      this.held[entry.control].delete('p' + id);
      this.syncPressed(entry.control);
      return;
    }
    this.pointerAt.set(entry.button, performance.now());
    let stillDown = false;
    for (const other of this.pointers.values()) if (other.button === entry.button) stillDown = true;
    if (!stillDown) entry.button.removeAttribute('aria-pressed');
  }

  private queueFire(kind: PvpFire): void {
    if (!kind) return;
    if (this.fireQueue.length < 4) this.fireQueue.push(kind);
    this.lastQueuedFire = kind;
    this.fireEdges++;
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const target = e.target as HTMLElement | null;
    if (isTextEntryTarget(target)) return;
    const activation = e.code === 'Space' || e.code === 'Enter' || e.key === ' ' || e.key === 'Enter';
    if (isControlTarget(target)) {
      if (activation) return;
      // Range/number inputs own arrow keys; every other gameplay key still drives the ship.
      if (e.code.startsWith('Arrow') && typeof target?.closest === 'function' && target.closest('input[type="range"], input[type="number"]')) return;
    }
    if (document.querySelector('.qm-overlay:not([hidden])')) return;
    const move = e.code === 'KeyW' || e.code === 'ArrowUp' || e.code === 'KeyS' || e.code === 'ArrowDown' || e.code === 'KeyA' || e.code === 'ArrowLeft' || e.code === 'KeyD' || e.code === 'ArrowRight';
    const fire = e.code === 'KeyF' || e.code === 'Space' || e.code === 'KeyG';
    if (!move && !fire) return;
    e.preventDefault();
    if (e.repeat) return;
    if (fire) {
      this.queueFire(e.code === 'KeyG' ? 'double' : 'tap');
      return;
    }
    this.keys.add(e.code);
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.code);
    // Release per-button holds at window level too: focus may have moved before keyup.
    if (e.key === ' ' || e.key === 'Enter' || e.code === 'Space' || e.code === 'Enter') {
      for (const control of ['left', 'right', 'thr', 'slow'] as HoldControl[]) this.endKeyHold(control);
    }
  };

  clear = (): void => {
    this.keys.clear();
    for (const control of ['left', 'right', 'thr', 'slow'] as HoldControl[]) this.held[control].clear();
    this.clearFire();
    for (const button of this.buttons) button.removeAttribute('aria-pressed');
    this.pointers.clear();
    this.hooks.onNeutral?.();
  };

  /** Drop queued fire edges without touching held movement keys. */
  clearFire(): void {
    this.fireQueue = [];
    this.lastQueuedFire = null;
  }

  /** Consume pending fire edge for this send/tick. */
  takeFire(): PvpFire {
    return this.fireQueue.shift() ?? null;
  }

  peekFire(): PvpFire {
    return this.fireQueue[0] ?? null;
  }

  debugState(): { throttle: number; rudder: number; slow: boolean; fireEdges: number; lastFire: PvpFire } {
    const axes = this.read(false);
    return { throttle: axes.throttle, rudder: axes.rudder, slow: this.held.slow.size > 0, fireEdges: this.fireEdges, lastFire: this.lastQueuedFire };
  }

  read(consumeFire = true): PvpInput {
    const up = this.held.thr.size > 0 || this.keys.has('KeyW') || this.keys.has('ArrowUp');
    const down = this.held.slow.size > 0 || this.keys.has('KeyS') || this.keys.has('ArrowDown');
    const throttle = up && !down ? 1 : 0;
    let rudder = 0;
    if (this.held.left.size > 0 || this.keys.has('KeyA') || this.keys.has('ArrowLeft')) rudder += 1;
    if (this.held.right.size > 0 || this.keys.has('KeyD') || this.keys.has('ArrowRight')) rudder -= 1;
    return { throttle, rudder: Math.max(-1, Math.min(1, rudder)), fire: consumeFire ? this.takeFire() : null };
  }
}
