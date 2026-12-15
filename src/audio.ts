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

  get ready(): boolean {
    return this.ctx !== null;
  }

  start(): void {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return;
    }
    const Ctor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    const ctx = new Ctor();
    this.ctx = ctx;

    const master = ctx.createGain();
    master.gain.value = 0.55;
    master.connect(ctx.destination);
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
    if (!ctx || !this.oceanGain || !this.windGain || !this.rainGain || !this.engineGain) return;
    this.time += dt;
    const t = ctx.currentTime;
    const swell = 0.75 + 0.25 * Math.sin(this.time * 0.7) * Math.sin(this.time * 0.23 + 1.3);
    const ocean = (0.16 + storm * 0.34) * swell;
    this.oceanGain.gain.setTargetAtTime(ocean, t, 0.25);

    const speedN = Math.min(Math.abs(speed) / 26, 1);
    const wind = (0.05 + storm * 0.16 + speedN * 0.22) * (airborne ? 1.3 : 1) * (extreme ? 1.7 : 1);
    this.windGain.gain.setTargetAtTime(wind, t, 0.18);
    if (this.windFilter) {
      this.windFilter.frequency.setTargetAtTime(
        380 + speedN * 900 + storm * 260 + (extreme ? 700 : 0),
        t,
        0.15,
      );
    }
    this.rainGain.gain.setTargetAtTime(Math.max(0, storm - 0.25) * 0.2, t, 0.3);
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

  surge(): void {
    const ctx = this.ctx;
    const master = this.master;
    if (!ctx || !master) return;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(160, t);
    osc.frequency.exponentialRampToValueAtTime(620, t + 0.45);
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 1200;
    gain.gain.setValueAtTime(0.0005, t);
    gain.gain.exponentialRampToValueAtTime(0.18, t + 0.06);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.6);
    osc.connect(filter);
    filter.connect(gain);
    gain.connect(master);
    osc.start(t);
    osc.stop(t + 0.65);
    this.burst(0.5, 'highpass', 900, 0.14, 0.8);
  }

  private burst(
    duration: number,
    filterType: BiquadFilterType,
    freq: number,
    gainPeak: number,
    q = 1,
  ): void {
    const ctx = this.ctx;
    const buf = this.noiseBuffer;
    const master = this.master;
    if (!ctx || !buf || !master) return;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.value = freq;
    filter.Q.value = q;
    const gain = ctx.createGain();
    const t = ctx.currentTime;
    gain.gain.setValueAtTime(gainPeak, t);
    gain.gain.exponentialRampToValueAtTime(0.0008, t + duration);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(master);
    src.start(t, Math.random() * 2, duration + 0.05);
  }

  splash(impact: number): void {
    const power = Math.min(1, impact / 10);
    this.burst(0.35 + power * 0.25, 'bandpass', 800 + power * 500, 0.16 + power * 0.25, 0.9);
  }

  wipeout(): void {
    this.burst(0.9, 'lowpass', 220, 0.4, 0.7);
    if (!this.ctx || !this.master) return;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    const t = this.ctx.currentTime;
    osc.type = 'sine';
    osc.frequency.setValueAtTime(120, t);
    osc.frequency.exponentialRampToValueAtTime(38, t + 0.5);
    gain.gain.setValueAtTime(0.35, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.6);
    osc.connect(gain);
    gain.connect(this.master);
    osc.start(t);
    osc.stop(t + 0.65);
  }

  gate(): void {
    const ctx = this.ctx;
    const master = this.master;
    if (!ctx || !master) return;
    const t = ctx.currentTime;
    for (const [freq, delay] of [
      [880, 0],
      [1320, 0.07],
    ] as const) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0, t + delay);
      gain.gain.linearRampToValueAtTime(0.12, t + delay + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.001, t + delay + 0.32);
      osc.connect(gain);
      gain.connect(master);
      osc.start(t + delay);
      osc.stop(t + delay + 0.35);
    }
  }

  cannon(power = 1): void {
    const ctx = this.ctx;
    const master = this.master;
    if (!ctx || !master) return;
    const t = ctx.currentTime;
    this.burst(0.55, 'lowpass', 260, 0.34 * power, 0.8);
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(110, t);
    osc.frequency.exponentialRampToValueAtTime(42, t + 0.35);
    gain.gain.setValueAtTime(0.3 * power, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.45);
    osc.connect(gain);
    gain.connect(master);
    osc.start(t);
    osc.stop(t + 0.5);
  }

  hitWood(): void {
    this.burst(0.22, 'bandpass', 480, 0.3, 1.4);
    this.burst(0.12, 'highpass', 1800, 0.14, 0.7);
  }

  thunder(delay = 0.25): void {
    const ctx = this.ctx;
    const master = this.master;
    const buf = this.noiseBuffer;
    if (!ctx || !master || !buf) return;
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
    src.start(t, Math.random() * 1.5, 2.5);
  }
}
