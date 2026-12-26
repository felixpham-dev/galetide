import { AudioLifecycle, type AudioState } from './sim/audioPolicy.ts';

// Procedural storm-ocean audio: no samples, everything from noise buffers + oscillators.
export class GameAudio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private oceanGain: GainNode | null = null;
  private windGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private rainGain: GainNode | null = null;
  private engineGain: GainNode | null = null;
  private engineOsc: OscillatorNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private time = 0;
  private stressTimer = 2;
  private tempestOn = false;
  private tempestCuePlayed = false;
  private volume = 0.55;
  private muted = false;
  private readonly lifecycle: AudioLifecycle;
  onStateChange: ((state: AudioState) => void) | null = null;

  constructor() {
    this.lifecycle = new AudioLifecycle({
      create: () => this.createContext(),
      onStateChange: (state) => this.onStateChange?.(state),
    });
  }

  get ready(): boolean {
    return this.ctx !== null;
  }

  get state(): AudioState {
    return this.lifecycle.state;
  }

  get running(): boolean {
    return this.lifecycle.running;
  }

  get pendingResume(): boolean {
    return this.lifecycle.pendingResume;
  }

  get needsResumePrompt(): boolean {
    return this.lifecycle.needsGesture && !this.muted;
  }

  getVolume(): number {
    return this.volume;
  }

  getMuted(): boolean {
    return this.muted;
  }

  effectiveVolume(): number {
    return this.muted ? 0 : this.volume;
  }

  private applyGain(): void {
    const ctx = this.ctx;
    const master = this.master;
    if (!ctx || !master) return;
    const v = this.effectiveVolume();
    if (typeof master.gain.setTargetAtTime === 'function') {
      master.gain.setTargetAtTime(v, ctx.currentTime, 0.02);
    } else {
      master.gain.value = v;
    }
  }

  setVolume(volume: number): void {
    if (!Number.isFinite(volume)) return;
    this.volume = Math.min(1, Math.max(0, volume));
    this.applyGain();
  }

  setMuted(muted: boolean): void {
    this.muted = !!muted;
    this.applyGain();
  }

  start(): void {
    this.lifecycle.start();
  }

  suspend(): void {
    this.lifecycle.suspend();
  }

  setHidden(hidden: boolean): void {
    this.lifecycle.setHidden(hidden);
  }

  sync(): void {
    this.lifecycle.sync();
  }

  dispose(): void {
    this.lifecycle.dispose();
    this.ctx = null;
    this.master = null;
    this.oceanGain = null;
    this.windGain = null;
    this.windFilter = null;
    this.rainGain = null;
    this.engineGain = null;
    this.engineOsc = null;
    this.engineFilter = null;
    this.noiseBuffer = null;
  }

  private createContext(): AudioContext | null {
    const Ctor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    let ctx: AudioContext;
    try {
      ctx = new Ctor();
    } catch {
      return null;
    }
    this.ctx = ctx;
    try {
    ctx.onstatechange = () => this.lifecycle.sync();

    const master = ctx.createGain();
    master.gain.value = this.effectiveVolume();
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.knee.value = 12;
    comp.ratio.value = 6;
    comp.attack.value = 0.003;
    comp.release.value = 0.25;
    master.connect(comp);
    comp.connect(ctx.destination);
    this.master = master;

    // Shared 3 s noise buffer (white + brown-ish blend).
    const len = Math.floor(ctx.sampleRate * 3);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      last = (last + 0.02 * white) / 1.02;
      data[i] = white * 0.55 + last * 3.2;
    }
    this.noiseBuffer = buf;

    const loopNoise = () => {
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      src.start(0, Math.random() * 2.5);
      return src;
    };

    // Ocean swell.
    const oceanFilter = ctx.createBiquadFilter();
    oceanFilter.type = 'lowpass';
    oceanFilter.frequency.value = 380;
    const oceanGain = ctx.createGain();
    oceanGain.gain.value = 0.26;
    loopNoise().connect(oceanFilter);
    oceanFilter.connect(oceanGain);
    oceanGain.connect(master);
    this.oceanGain = oceanGain;

    // Wind.
    const windSource = loopNoise();
    const windFilter = ctx.createBiquadFilter();
    windFilter.type = 'bandpass';
    windFilter.Q.value = 1.1;
    windFilter.frequency.value = 420;
    const windGain = ctx.createGain();
    windGain.gain.value = 0.08;
    windSource.connect(windFilter);
    windFilter.connect(windGain);
    windGain.connect(master);
    this.windFilter = windFilter;
    this.windGain = windGain;

    // Rain hiss.
    const rainSource = loopNoise();
    const rainFilter = ctx.createBiquadFilter();
    rainFilter.type = 'highpass';
    rainFilter.frequency.value = 1500;
    const rainGain = ctx.createGain();
    rainGain.gain.value = 0;
    rainSource.connect(rainFilter);
    rainFilter.connect(rainGain);
    rainGain.connect(master);
    this.rainGain = rainGain;

    // Engine drone.
    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.value = 48;
    const osc2 = ctx.createOscillator();
    osc2.type = 'square';
    osc2.frequency.value = 72;
    const engineFilter = ctx.createBiquadFilter();
    engineFilter.type = 'lowpass';
    engineFilter.frequency.value = 240;
    engineFilter.Q.value = 4;
    const engineGain = ctx.createGain();
    engineGain.gain.value = 0.05;
    const osc2Gain = ctx.createGain();
    osc2Gain.gain.value = 0.35;
    osc.connect(engineFilter);
    osc2.connect(osc2Gain);
    osc2Gain.connect(engineFilter);
    engineFilter.connect(engineGain);
    engineGain.connect(master);
    osc.start();
    osc2.start();
    this.engineOsc = osc;
    this.engineFilter = engineFilter;
    this.engineGain = engineGain;
    this.playTempestCue();
    return ctx;
    } catch {
      this.ctx = null;
      this.master = null;
      this.oceanGain = null;
      this.windGain = null;
      this.windFilter = null;
      this.rainGain = null;
      this.engineGain = null;
      this.engineOsc = null;
      this.engineFilter = null;
      this.noiseBuffer = null;
      try {
        void ctx.close?.();
      } catch {
        // Ignore close failures while cleaning up a failed graph.
      }
      return null;
    }
  }


  update(
    storm: number,
    speed: number,
    boosting: boolean,
    airborne: boolean,
    extreme: boolean,
    dt: number,
    engine = true,
  ): void {
    const ctx = this.ctx;
    if (!ctx || !this.lifecycle.running || !this.oceanGain || !this.windGain || !this.rainGain || !this.engineGain) return;
    this.playTempestCue();
    this.time += dt;
    const t = ctx.currentTime;
    const swell = 0.75 + 0.25 * Math.sin(this.time * 0.7) * Math.sin(this.time * 0.23 + 1.3);
    const ocean = (0.16 + storm * 0.34) * swell;
    this.oceanGain.gain.setTargetAtTime(ocean, t, 0.25);

    const speedN = Math.min(Math.abs(speed) / 26, 1);
    const tempest = this.tempestOn;
    const wind =
      (0.05 + storm * 0.16 + speedN * 0.22) *
      (airborne ? 1.3 : 1) *
      (extreme ? 1.7 : 1) *
      (tempest ? 1.12 : 1);
    this.windGain.gain.setTargetAtTime(wind, t, 0.18);
    if (this.windFilter) {
      this.windFilter.frequency.setTargetAtTime(
        380 + speedN * 900 + storm * 260 + (extreme ? 700 : 0),
        t,
        0.15,
      );
    }
    this.rainGain.gain.setTargetAtTime(
      Math.max(0, storm - 0.25) * 0.2 * (tempest ? 1.35 : 1) + (tempest ? 0.008 : 0),
      t,
      0.3,
    );
    this.engineGain.gain.setTargetAtTime(
      !engine ? 0 : airborne ? 0.02 : 0.045 + speedN * 0.05 + (boosting ? 0.04 : 0) + (extreme ? 0.06 : 0),
      t,
      0.08,
    );
    if (this.engineOsc) {
      this.engineOsc.frequency.setTargetAtTime(
        42 + speedN * 58 + (boosting ? 18 : 0) + (extreme ? 34 : 0),
        t,
        0.1,
      );
    }
    if (this.engineFilter) {
      this.engineFilter.frequency.setTargetAtTime(
        180 + speedN * 340 + (boosting ? 220 : 0) + (extreme ? 520 : 0),
        t,
        0.1,
      );
    }
  }

  private burst(
    duration: number,
    filterType: BiquadFilterType,
    freq: number,
    gainPeak: number,
    q = 1,
  ): void {
    if (!this.ctx || !this.lifecycle.running) return;
    this.noiseAt(this.ctx.currentTime, duration, filterType, freq, gainPeak, q);
  }

  private noiseAt(
    t: number,
    duration: number,
    filterType: BiquadFilterType,
    freq: number,
    gainPeak: number,
    q = 1,
  ): void {
    const ctx = this.ctx;
    const buf = this.noiseBuffer;
    const master = this.master;
    if (!ctx || !buf || !master || !this.lifecycle.running) return;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.value = freq;
    filter.Q.value = q;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(gainPeak, t);
    gain.gain.exponentialRampToValueAtTime(0.0008, t + duration);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(master);
    src.loop = true;
    src.start(t, Math.random() * 2, duration + 0.05);
  }

  private toneAt(
    t: number,
    type: OscillatorType,
    freqStart: number,
    freqEnd: number,
    duration: number,
    gainPeak: number,
    filterFreq = 0,
  ): void {
    const ctx = this.ctx;
    const master = this.master;
    if (!ctx || !master || !this.lifecycle.running) return;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freqStart, t);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), t + duration);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(gainPeak, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + duration);
    if (filterFreq > 0) {
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = filterFreq;
      osc.connect(filter);
      filter.connect(gain);
    } else {
      osc.connect(gain);
    }
    gain.connect(master);
    osc.start(t);
    osc.stop(t + duration + 0.05);
  }

  splash(impact: number, dist = 0): void {
    const power = Math.min(1, impact / 10);
    const atten = 1 / (1 + dist * 0.02);
    this.burst(0.35 + power * 0.25, 'bandpass', 800 + power * 500, (0.16 + power * 0.25) * atten, 0.9);
    if (impact >= 8 && this.ctx && atten > 0.4) {
      const t = this.ctx.currentTime;
      for (let i = 0; i < 3; i++) {
        const blip = t + 0.06 + i * 0.05 + Math.random() * 0.03;
        this.toneAt(blip, 'sine', 300 + Math.random() * 300, 450 + Math.random() * 300, 0.07, 0.035 * atten);
      }
    }
  }

  /** Four-gun broadside staggered over ~200ms, or 8-gun double-shot broadside when `double`. */
  cannon(power = 1, dist = 0, double = false): void {
    const ctx = this.ctx;
    const master = this.master;
    if (!ctx || !master || !this.lifecycle.running) return;
    const atten = 1 / (1 + dist * 0.02);
    const base = ctx.currentTime;
    if (double) {
      for (let i = 0; i < 8; i++) {
        if (i > 0 && atten < 0.35) break;
        const volley = i < 4 ? 0 : 1;
        const k = i % 4;
        const t = base + volley * 0.18 + k * 0.05 + Math.random() * 0.02;
        const g = power * atten * (1 - k * 0.1) * (volley ? 0.9 : 1);
        // Deeper thump.
        this.toneAt(t, 'sine', 100 + k * 4, 34, 0.48, 0.25 * g);
        // Heavier crack.
        this.noiseAt(t, 0.13, 'bandpass', 220 + 700 * atten, 0.18 * g, 0.8);
        // Longer smoke hiss.
        this.noiseAt(t + 0.02, 0.85, 'highpass', 2200, 0.05 * g, 0.6);
      }
      if (atten >= 0.35) {
        const g = power * atten;
        // Layered sub boom + extra crack for the double-shot punch.
        this.toneAt(base, 'sine', 70, 28, 0.75, 0.18 * g);
        this.noiseAt(base + 0.02, 0.16, 'bandpass', 900 + 600 * atten, 0.12 * g, 0.9);
      }
      return;
    }
    for (let i = 0; i < 4; i++) {
      if (i > 0 && atten < 0.35) break;
      const t = base + i * 0.055 + Math.random() * 0.022;
      const g = power * atten * (1 - i * 0.12);
      // Low thump.
      this.toneAt(t, 'sine', 115 + i * 4, 40, 0.4, 0.22 * g);
      // Crack.
      this.noiseAt(t, 0.11, 'bandpass', 280 + 900 * atten, 0.16 * g, 0.8);
      // Lingering smoke hiss.
      this.noiseAt(t + 0.02, 0.55, 'highpass', 2500, 0.045 * g, 0.6);
    }
  }

  hitWood(power = 1, dist = 0, rake = false): void {
    const atten = 1 / (1 + dist * 0.02);
    const g = power * atten;
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.noiseAt(t, 0.22, 'bandpass', 420, 0.3 * g, 1.6);
    this.noiseAt(t + 0.02, 0.12, 'highpass', 1800, 0.14 * g, 0.7);
    this.toneAt(t, 'sine', 90, 55, 0.16, 0.15 * g);
    if (rake && g > 0.001) {
      // Brighter, sharper crack + short metallic ring to reward rake hits.
      this.noiseAt(t, 0.08, 'bandpass', 1350, 0.18 * g, 1.3);
      this.noiseAt(t, 0.05, 'highpass', 3200, 0.09 * g, 0.8);
      this.toneAt(t + 0.005, 'triangle', 1180, 1120, 0.2, 0.06 * g);
      this.toneAt(t + 0.005, 'sine', 2360, 2240, 0.12, 0.025 * g);
    }
  }

  /** Big Cinder detonation: sub drop, lowpass blast, debris cracks, tail hiss. */
  explosion(power = 1, dist = 0): void {
    const ctx = this.ctx;
    const master = this.master;
    if (!ctx || !master || !this.lifecycle.running) return;
    const atten = 1 / (1 + dist * 0.02);
    const p = Math.min(Math.max(power, 0), 2);
    const g = p * atten;
    if (g <= 0.001) return;
    const t = ctx.currentTime;
    // Deep sub drop + boom.
    this.toneAt(t, 'sine', 120, 24, 0.9, 0.42 * g);
    this.toneAt(t + 0.02, 'sine', 58, 22, 1.2, 0.3 * g);
    // Lowpass noise blast.
    this.noiseAt(t, 0.85, 'lowpass', 260, 0.4 * g, 0.9);
    this.noiseAt(t, 0.35, 'bandpass', 520, 0.2 * g, 0.7);
    // Debris crack.
    for (let i = 0; i < 5; i++) {
      const dt = 0.05 + Math.random() * 0.35;
      this.noiseAt(
        t + dt,
        0.05 + Math.random() * 0.05,
        'bandpass',
        900 + Math.random() * 1800,
        0.1 * g,
        1.4,
      );
    }
    // Tail hiss.
    this.noiseAt(t + 0.08, 1.5, 'highpass', 2400, 0.06 * g, 0.7);
  }

  /** Short sizzling spark cue when a cinder fuse lights. */
  fuseLit(): void {
    const ctx = this.ctx;
    if (!ctx || !this.lifecycle.running) return;
    const t = ctx.currentTime;
    this.noiseAt(t, 0.32, 'highpass', 3000, 0.055, 0.8);
    this.toneAt(t, 'triangle', 320, 880, 0.28, 0.03);
    for (let i = 0; i < 3; i++) {
      this.noiseAt(
        t + 0.04 + Math.random() * 0.26,
        0.035,
        'bandpass',
        2200 + Math.random() * 2000,
        0.035,
        1.5,
      );
    }
  }

  /** Short subtle tick/ping when double-shot hold reaches full charge. */
  chargeReady(): void {
    const ctx = this.ctx;
    const master = this.master;
    if (!ctx || !master || !this.lifecycle.running) return;
    const t = ctx.currentTime;
    for (const [freq, gainPeak] of [
      [1046.5, 0.055],
      [1568, 0.025],
    ] as const) {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.linearRampToValueAtTime(gainPeak, t + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0006, t + 0.16);
      osc.connect(gain);
      gain.connect(master);
      osc.start(t);
      osc.stop(t + 0.18);
    }
  }

  /** Idempotent false→true edge plays a low storm surge / distant thunder stinger. */
  setTempest(active: boolean): void {
    if (active === this.tempestOn) return;
    this.tempestOn = active;
    if (!active) return;
    this.tempestCuePlayed = false;
    this.playTempestCue();
  }

  private playTempestCue(): void {
    if (!this.tempestOn || this.tempestCuePlayed) return;
    const ctx = this.ctx;
    const master = this.master;
    if (!ctx || !master || !this.lifecycle.running) return;
    this.tempestCuePlayed = true;
    const t = ctx.currentTime;
    this.noiseAt(t, 1.8, 'lowpass', 180, 0.22, 0.7);
    this.toneAt(t, 'sine', 48, 28, 1.4, 0.14);
    this.thunder(0.2);
  }

  /** Soft positive two-tone UI confirm. */
  uiConfirm(): void {
    const ctx = this.ctx;
    const master = this.master;
    if (!ctx || !master || !this.lifecycle.running) return;
    const t = ctx.currentTime;
    for (const [freq, delay] of [
      [660, 0],
      [990, 0.09],
    ] as const) {
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.value = freq;
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 2600;
      const gain = ctx.createGain();
      const start = t + delay;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.linearRampToValueAtTime(0.085, start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.22);
      osc.connect(filter);
      filter.connect(gain);
      gain.connect(master);
      osc.start(start);
      osc.stop(start + 0.25);
    }
  }

  /** Low-hull creaking groans. Call every frame with current hull (0-100). */
  hullStress(hull: number, dt: number): void {
    if (hull > 40 || hull <= 0) {
      this.stressTimer = Math.min(this.stressTimer, 1.2);
      return;
    }
    this.stressTimer -= dt;
    if (this.stressTimer > 0) return;
    this.stressTimer = 2.0 + Math.random() * 2.5;
    const ctx = this.ctx;
    const master = this.master;
    if (!ctx || !master || !this.lifecycle.running) return;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    const f = 70 + Math.random() * 40;
    osc.frequency.setValueAtTime(f, t);
    osc.frequency.linearRampToValueAtTime(f * 0.82, t + 0.55);
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 300;
    filter.Q.value = 6;
    const gain = ctx.createGain();
    const peak = (0.05 + ((40 - hull) / 40) * 0.06) * (0.7 + Math.random() * 0.3);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(peak, t + 0.12);
    gain.gain.exponentialRampToValueAtTime(0.0005, t + 0.7);
    osc.connect(filter);
    filter.connect(gain);
    gain.connect(master);
    osc.start(t);
    osc.stop(t + 0.75);
  }

  sinking(duration = 2.2): void {
    const ctx = this.ctx;
    const master = this.master;
    if (!ctx || !master || !this.lifecycle.running) return;
    const t = ctx.currentTime;
    // Water rush sweeping down in pitch.
    const src = ctx.createBufferSource();
    if (this.noiseBuffer) src.buffer = this.noiseBuffer;
    src.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(600, t);
    filter.frequency.exponentialRampToValueAtTime(150, t + duration);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.32, t + duration * 0.35);
    gain.gain.exponentialRampToValueAtTime(0.0008, t + duration);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(master);
    src.start(t, Math.random() * 2, duration + 0.1);
    this.toneAt(t, 'sine', 62, 30, duration, 0.22);
    for (let i = 0; i < 6; i++) {
      const bt = t + 0.15 + Math.random() * duration * 0.8;
      this.toneAt(bt, 'sine', 200 + Math.random() * 300, 320 + Math.random() * 300, 0.09, 0.05);
    }
  }

  stinger(win: boolean): void {
    const ctx = this.ctx;
    const master = this.master;
    if (!ctx || !master || !this.lifecycle.running) return;
    const t = ctx.currentTime;
    if (win) {
      const notes = [220, 277.18, 329.63, 440];
      for (const [i, f] of notes.entries()) {
        const osc = ctx.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.value = f;
        const filter = ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.value = 1800;
        const gain = ctx.createGain();
        const start = t + i * 0.04;
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.linearRampToValueAtTime(0.09, start + 0.35);
        gain.gain.exponentialRampToValueAtTime(0.0008, start + 1.5);
        osc.connect(filter);
        filter.connect(gain);
        gain.connect(master);
        osc.start(start);
        osc.stop(start + 1.6);
      }
    } else {
      for (const f of [110, 104]) {
        const osc = ctx.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.value = f;
        const filter = ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.setValueAtTime(300, t);
        filter.frequency.exponentialRampToValueAtTime(80, t + 1.4);
        const gain = ctx.createGain();
        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.linearRampToValueAtTime(0.12, t + 0.08);
        gain.gain.exponentialRampToValueAtTime(0.0008, t + 1.5);
        osc.connect(filter);
        filter.connect(gain);
        gain.connect(master);
        osc.start(t);
        osc.stop(t + 1.55);
      }
    }
  }

  thunder(delay = 0.25): void {
    const ctx = this.ctx;
    const master = this.master;
    const buf = this.noiseBuffer;
    if (!ctx || !master || !buf || !this.lifecycle.running) return;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 140;
    const gain = ctx.createGain();
    const t = ctx.currentTime + delay;
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.5, t + 0.08);
    gain.gain.exponentialRampToValueAtTime(0.0008, t + 2.4);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(master);
    src.loop = true;
    src.start(t, Math.random() * 1.5, 2.5);
  }

  /** Rising electrical hum/crackle telegraph before a lightning strike. */
  lightningWarn(duration = 2.8): void {
    const ctx = this.ctx;
    const master = this.master;
    if (!ctx || !master || !this.lifecycle.running) return;
    const dur = Number.isFinite(duration) ? Math.max(0.15, duration) : 2.8;
    const t = ctx.currentTime;
    const end = t + dur;
    const peakAt = end - 0.12;

    // Low rising electrical hum, filtered so it telegraphs without blaring.
    const hum = ctx.createOscillator();
    hum.type = 'sawtooth';
    hum.frequency.setValueAtTime(90, t);
    hum.frequency.exponentialRampToValueAtTime(260, end);
    const humFilter = ctx.createBiquadFilter();
    humFilter.type = 'lowpass';
    humFilter.frequency.setValueAtTime(320, t);
    humFilter.frequency.exponentialRampToValueAtTime(900, end);
    humFilter.Q.value = 2.2;
    const humGain = ctx.createGain();
    humGain.gain.setValueAtTime(0.0001, t);
    humGain.gain.linearRampToValueAtTime(0.05, peakAt);
    humGain.gain.exponentialRampToValueAtTime(0.0001, end);
    hum.connect(humFilter);
    humFilter.connect(humGain);
    humGain.connect(master);
    hum.start(t);
    hum.stop(t + dur + 0.1);

    // Filtered noise crackle ramping up toward the strike.
    const buf = this.noiseBuffer;
    if (buf) {
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      const crackleFilter = ctx.createBiquadFilter();
      crackleFilter.type = 'highpass';
      crackleFilter.frequency.setValueAtTime(1300, t);
      crackleFilter.frequency.exponentialRampToValueAtTime(3600, end);
      crackleFilter.Q.value = 0.9;
      const crackleGain = ctx.createGain();
      crackleGain.gain.setValueAtTime(0.0001, t);
      crackleGain.gain.linearRampToValueAtTime(0.06, peakAt);
      crackleGain.gain.exponentialRampToValueAtTime(0.0001, end);
      src.connect(crackleFilter);
      crackleFilter.connect(crackleGain);
      crackleGain.connect(master);
      src.start(t, Math.random() * 2, dur + 0.1);
    }

    // Escalating short crackle pops leading into the strike.
    for (let i = 0; i < 4; i++) {
      const at = Math.min(end - 0.05, t + dur * (0.4 + i * 0.18) + Math.random() * 0.02);
      this.noiseAt(at, 0.035, 'bandpass', 1900 + Math.random() * 1700, 0.025 + i * 0.007, 1.8);
    }
  }

  /** Immediate lightning strike: sharp crack, sub drop, low body, short sizzle. */
  lightningStrike(dist = 0): void {
    const ctx = this.ctx;
    const master = this.master;
    if (!ctx || !master || !this.lifecycle.running) return;
    const atten = 1 / (1 + Math.max(0, dist) * 0.02);
    if (!(atten > 0.001)) return;
    const t = ctx.currentTime;
    // Sharp highpass crack.
    this.noiseAt(t, 0.07, 'highpass', 2400, 0.24 * atten, 0.7);
    this.noiseAt(t, 0.11, 'bandpass', 1500, 0.13 * atten, 1.1);
    // Deep sub boom + sine drop.
    this.toneAt(t, 'sine', 120, 24, 0.85, 0.34 * atten);
    this.toneAt(t + 0.015, 'sine', 52, 20, 1.05, 0.18 * atten);
    // Lowpass noise body.
    this.noiseAt(t + 0.008, 0.65, 'lowpass', 300, 0.29 * atten, 0.85);
    // Short sizzle/hiss tail and stray sparks.
    this.noiseAt(t + 0.06, 0.5, 'highpass', 2900, 0.055 * atten, 0.7);
    for (let i = 0; i < 2; i++) {
      this.noiseAt(
        t + 0.12 + i * 0.075 + Math.random() * 0.03,
        0.05,
        'bandpass',
        2500 + Math.random() * 1800,
        0.04 * atten,
        1.7,
      );
    }
  }

  /** Reef/rock impact: low crunch, gravel splinters, dull thud (distinct from hitWood). */
  reefHit(power = 1, dist = 0): void {
    const ctx = this.ctx;
    const master = this.master;
    if (!ctx || !master || !this.lifecycle.running) return;
    const atten = 1 / (1 + Math.max(0, dist) * 0.02);
    const p = Math.min(Math.max(power, 0), 2);
    const g = p * atten;
    if (!(g > 0.001)) return;
    const t = ctx.currentTime;
    // Low rock crunch + slightly delayed scrape.
    this.noiseAt(t, 0.32, 'bandpass', 150, 0.2 * g, 2);
    this.noiseAt(t + 0.03, 0.25, 'bandpass', 230, 0.12 * g, 3.2);
    // Gravel / splinter chips.
    this.noiseAt(t, 0.11, 'highpass', 2400, 0.09 * g, 0.8);
    for (let i = 0; i < 3; i++) {
      this.noiseAt(
        t + 0.02 + i * 0.04 + Math.random() * 0.03,
        0.035,
        'bandpass',
        1900 + Math.random() * 2200,
        0.035 * g,
        1.8,
      );
    }
    // Dull low thud.
    this.toneAt(t, 'sine', 78, 36, 0.22, 0.16 * g);
  }
}
