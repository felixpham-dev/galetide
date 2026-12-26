// Pure audio lifecycle state machine: no DOM/WebAudio imports so Node tests can fake the context.
export type AudioState = 'idle' | 'created' | 'running' | 'suspended' | 'interrupted' | 'failed';

export interface AudioContextLike {
  state: string;
  resume(): Promise<void>;
  suspend(): Promise<void>;
  close?(): Promise<void>;
}

export interface AudioLifecycleOptions {
  create: () => AudioContextLike | null;
  setTimeout?: (fn: () => void, ms: number) => number;
  clearTimeout?: (id: number) => void;
  resumeTimeoutMs?: number;
  onStateChange?: (state: AudioState) => void;
}

export function normalizeAudioState(raw: string | null | undefined): AudioState {
  if (raw === 'running') return 'running';
  if (raw === 'suspended') return 'suspended';
  if (raw === 'interrupted') return 'interrupted';
  if (raw === 'closed') return 'failed';
  return 'suspended';
}

export class AudioLifecycle {
  private ctx: AudioContextLike | null = null;
  private currentState: AudioState = 'idle';
  private pending = false;
  private timer: number | null = null;
  private opSeq = 0;
  private hiddenSuspendInFlight = false;
  private hiddenSuspendAgain = false;
  private hiddenSuspended = false;
  private hiddenFlag = false;
  private readonly create: () => AudioContextLike | null;
  private readonly setTimeoutFn: (fn: () => void, ms: number) => number;
  private readonly clearTimeoutFn: (id: number) => void;
  private readonly resumeTimeoutMs: number;
  onStateChange?: (state: AudioState) => void;

  constructor(opts: AudioLifecycleOptions) {
    this.create = opts.create;
    this.setTimeoutFn = opts.setTimeout ?? ((fn, ms) => setTimeout(fn, ms) as unknown as number);
    this.clearTimeoutFn = opts.clearTimeout ?? ((id) => clearTimeout(id));
    this.resumeTimeoutMs = opts.resumeTimeoutMs ?? 500;
    this.onStateChange = opts.onStateChange;
  }

  get state(): AudioState {
    return this.currentState;
  }

  get context(): AudioContextLike | null {
    return this.ctx;
  }

  get ready(): boolean {
    return this.ctx !== null;
  }

  get running(): boolean {
    return this.currentState === 'running';
  }

  get pendingResume(): boolean {
    return this.pending;
  }

  get hidden(): boolean {
    return this.hiddenFlag;
  }

  get needsGesture(): boolean {
    return (
      this.ctx !== null &&
      (this.currentState === 'suspended' || this.currentState === 'interrupted')
    );
  }

  private setState(next: AudioState): void {
    if (next === this.currentState) return;
    this.currentState = next;
    this.onStateChange?.(next);
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      this.clearTimeoutFn(this.timer);
      this.timer = null;
    }
  }

  private requestHiddenSuspend(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    if (this.hiddenSuspendInFlight) {
      this.hiddenSuspendAgain = true;
      return;
    }
    this.hiddenSuspendInFlight = true;
    const seq = ++this.opSeq;
    const done = (): void => {
      if (seq !== this.opSeq) return;
      this.hiddenSuspendInFlight = false;
      if (this.hiddenSuspendAgain) {
        this.hiddenSuspendAgain = false;
        if (this.ctx && normalizeAudioState(this.ctx.state) === 'running') this.requestHiddenSuspend();
        else this.sync();
      }
    };
    try {
      Promise.resolve(ctx.suspend()).then(done, done);
    } catch {
      done();
    }
  }

  sync(): void {
    if (!this.ctx) return;
    const next = normalizeAudioState(this.ctx.state);
    if (this.hiddenFlag && next === 'running') {
      this.clearTimer();
      this.pending = false;
      this.hiddenSuspended = true;
      this.setState('suspended');
      this.requestHiddenSuspend();
      return;
    }
    if (next === 'interrupted' || next === 'failed') {
      if (this.pending) {
        this.opSeq++;
        this.clearTimer();
        this.pending = false;
      }
    }
    if (next === 'running') {
      this.clearTimer();
      this.pending = false;
    }
    this.setState(next);
  }

  start(): void {
    if (this.hiddenFlag) return;
    const hadHiddenSuspend = this.hiddenSuspended || this.hiddenSuspendInFlight;
    this.hiddenSuspended = false;
    this.hiddenSuspendAgain = false;
    if (hadHiddenSuspend) {
      this.hiddenSuspendInFlight = false;
      this.opSeq++;
      this.clearTimer();
      this.pending = false;
    }
    if (!this.ctx) {
      let created: AudioContextLike | null = null;
      try {
        created = this.create();
      } catch {
        created = null;
      }
      if (!created) {
        this.setState('failed');
        return;
      }
      this.ctx = created;
      this.setState(normalizeAudioState(created.state));
    }
    if (!this.ctx) return;
    if (this.ctx.state === 'closed') {
      this.opSeq++;
      this.clearTimer();
      this.pending = false;
      this.setState('failed');
      return;
    }
    if (hadHiddenSuspend) {
      this.attemptResume(true);
      return;
    }
    if (this.ctx.state === 'running') {
      this.sync();
      return;
    }
    this.attemptResume();
  }

  private attemptResume(force = false): void {
    if (!this.ctx || this.pending || this.hiddenFlag) return;
    if (this.ctx.state === 'running' && !force) {
      this.sync();
      return;
    }
    if (this.ctx.state === 'closed') {
      this.setState('failed');
      return;
    }
    this.pending = true;
    const ctx = this.ctx;
    const seq = ++this.opSeq;
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      if (seq !== this.opSeq) return;
      this.clearTimer();
      this.pending = false;
      this.sync();
    };
    this.timer = this.setTimeoutFn(() => {
      if (seq === this.opSeq) finish();
    }, this.resumeTimeoutMs);
    let promise: Promise<void>;
    try {
      promise = ctx.resume();
    } catch {
      finish();
      return;
    }
    Promise.resolve(promise).then(
      () => {
        if (seq !== this.opSeq) return;
        if (settled) this.sync();
        else finish();
      },
      () => {
        if (seq !== this.opSeq) return;
        if (!settled) finish();
      },
    );
  }

  suspend(): void {
    if (!this.ctx) return;
    if (this.hiddenFlag) this.hiddenSuspended = true;
    if (this.ctx.state === 'closed') {
      this.opSeq++;
      this.clearTimer();
      this.pending = false;
      this.setState('failed');
      return;
    }
    if (this.currentState === 'suspended' && this.ctx.state === 'suspended' && !this.pending) {
      this.opSeq++;
      return;
    }
    const seq = ++this.opSeq;
    this.clearTimer();
    this.pending = false;
    this.setState('suspended');
    try {
      const promise = this.ctx.suspend();
      Promise.resolve(promise).then(
        () => {
          if (seq === this.opSeq) this.sync();
        },
        () => {
          if (seq === this.opSeq) this.sync();
        },
      );
    } catch {
      if (seq === this.opSeq) this.sync();
    }
  }

  setHidden(hidden: boolean): void {
    this.hiddenFlag = hidden;
    if (hidden) {
      this.suspend();
      return;
    }
    if (this.hiddenSuspended) {
      if (this.ctx && normalizeAudioState(this.ctx.state) === 'running') {
        // Visible return never auto-resumes; keep the context suspended until the next gesture.
        this.setState('suspended');
        this.requestHiddenSuspend();
        return;
      }
      this.hiddenSuspended = false;
    }
    this.sync();
  }

  dispose(): void {
    this.opSeq++;
    this.clearTimer();
    this.pending = false;
    this.hiddenSuspendInFlight = false;
    this.hiddenSuspendAgain = false;
    this.hiddenSuspended = false;
    const ctx = this.ctx;
    this.ctx = null;
    if (ctx) {
      try {
        const closed = ctx.close?.();
        if (closed && typeof closed.then === 'function') closed.catch(() => {});
      } catch {
        // Ignore close failures during teardown.
      }
    }
    this.setState('failed');
    this.onStateChange = undefined;
  }
}
