/**
 * Procedural sound effects on the raw Web Audio API — no audio files.
 * The AudioContext is created/resumed on the first user gesture (unlock()),
 * everything is synthesized from oscillators + filtered noise, short and
 * quiet, with per-sound throttling so rapid UI events cannot spam.
 * Mute state persists in localStorage.
 */
export type SfxName =
  | "click"
  | "hover"
  | "step"
  | "swing"
  | "hit"
  | "castFire"
  | "castFel"
  | "explosion"
  | "heal"
  | "shield"
  | "stun"
  | "taunt"
  | "surfaceFire"
  | "surfaceFel"
  | "surfaceIce"
  | "tick"
  | "death"
  | "victory"
  | "defeat"
  | "rejected";

const STORAGE_KEY = "mobra-muted";
const MIN_INTERVAL_MS: Partial<Record<SfxName, number>> = {
  hover: 90,
  step: 120,
  click: 50,
  tick: 90,
};

interface ToneOpts {
  readonly freq: number;
  readonly freqEnd?: number;
  readonly dur: number;
  readonly type?: OscillatorType;
  readonly vol: number;
  readonly delay?: number;
}

interface NoiseOpts {
  readonly dur: number;
  readonly vol: number;
  readonly freq: number;
  readonly type?: BiquadFilterType;
  readonly delay?: number;
  readonly q?: number;
}

class SfxPlayer {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private readonly lastPlayed = new Map<SfxName, number>();
  muted: boolean;

  constructor() {
    let stored: string | null = null;
    try {
      stored = window.localStorage.getItem(STORAGE_KEY);
    } catch {
      stored = null;
    }
    this.muted = stored === "1";
  }

  get isMuted(): boolean {
    return this.muted;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    try {
      window.localStorage.setItem(STORAGE_KEY, muted ? "1" : "0");
    } catch {
      // storage unavailable (privacy mode) — mute lasts for the session only
    }
    if (this.master && this.ctx) {
      this.master.gain.setTargetAtTime(muted ? 0 : 0.9, this.ctx.currentTime, 0.02);
    }
  }

  /** Create/resume the context. Call from the first user gesture. Idempotent. */
  unlock(): void {
    if (!this.ctx) {
      const AC: typeof AudioContext | undefined =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = this.muted ? 0 : 0.9;
      this.master.connect(this.ctx.destination);
    }
    if (this.ctx.state === "suspended") void this.ctx.resume();
  }

  play(name: SfxName): void {
    if (this.muted || !this.ctx || !this.master || this.ctx.state !== "running") return;
    const now = performance.now();
    const minInterval = MIN_INTERVAL_MS[name] ?? 45;
    if (now - (this.lastPlayed.get(name) ?? -Infinity) < minInterval) return;
    this.lastPlayed.set(name, now);

    switch (name) {
      case "click":
        this.tone({ freq: 880, dur: 0.05, type: "square", vol: 0.1 });
        break;
      case "hover":
        this.tone({ freq: 1320, dur: 0.03, type: "sine", vol: 0.035 });
        break;
      case "step":
        this.noise({ dur: 0.07, vol: 0.12, freq: 480 });
        this.tone({ freq: 150, freqEnd: 90, dur: 0.08, type: "sine", vol: 0.1 });
        break;
      case "swing":
        this.noise({ dur: 0.14, vol: 0.2, freq: 2400, type: "bandpass", q: 1.2 });
        this.tone({ freq: 320, freqEnd: 110, dur: 0.14, type: "triangle", vol: 0.12 });
        break;
      case "hit":
        this.noise({ dur: 0.12, vol: 0.3, freq: 1600, type: "highpass" });
        this.tone({ freq: 210, freqEnd: 80, dur: 0.16, type: "triangle", vol: 0.28 });
        break;
      case "castFire":
        this.tone({ freq: 170, freqEnd: 620, dur: 0.26, type: "sawtooth", vol: 0.1 });
        this.noise({ dur: 0.24, vol: 0.12, freq: 900, type: "bandpass", q: 0.8 });
        break;
      case "castFel":
        this.tone({ freq: 420, freqEnd: 140, dur: 0.28, type: "sawtooth", vol: 0.1 });
        this.tone({ freq: 85, freqEnd: 55, dur: 0.3, type: "square", vol: 0.08, delay: 0.03 });
        break;
      case "explosion":
        this.noise({ dur: 0.38, vol: 0.42, freq: 420 });
        this.tone({ freq: 95, freqEnd: 38, dur: 0.34, type: "sine", vol: 0.38 });
        break;
      case "heal":
        [660, 880, 1320].forEach((freq, i) =>
          this.tone({ freq, dur: 0.16, type: "sine", vol: 0.12, delay: i * 0.07 }),
        );
        break;
      case "shield":
        this.tone({ freq: 520, freqEnd: 780, dur: 0.18, type: "triangle", vol: 0.16 });
        this.tone({ freq: 1560, dur: 0.1, type: "square", vol: 0.05, delay: 0.02 });
        break;
      case "stun":
        this.tone({ freq: 230, freqEnd: 105, dur: 0.22, type: "square", vol: 0.16 });
        this.noise({ dur: 0.15, vol: 0.1, freq: 700 });
        break;
      case "taunt":
        this.tone({ freq: 330, freqEnd: 175, dur: 0.16, type: "sawtooth", vol: 0.12 });
        break;
      case "surfaceFire":
        for (let i = 0; i < 4; i++) {
          this.noise({ dur: 0.06, vol: 0.16, freq: 2600, type: "highpass", delay: i * 0.055 });
        }
        break;
      case "surfaceFel":
        this.tone({ freq: 150, freqEnd: 65, dur: 0.3, type: "sawtooth", vol: 0.14 });
        this.noise({ dur: 0.25, vol: 0.1, freq: 350, delay: 0.03 });
        break;
      case "surfaceIce":
        this.tone({ freq: 1700, freqEnd: 2400, dur: 0.13, type: "sine", vol: 0.09 });
        this.noise({ dur: 0.08, vol: 0.08, freq: 3200, type: "highpass" });
        break;
      case "tick":
        this.tone({ freq: 990, dur: 0.04, type: "sine", vol: 0.07 });
        break;
      case "death":
        this.tone({ freq: 300, freqEnd: 48, dur: 0.5, type: "sawtooth", vol: 0.22 });
        this.noise({ dur: 0.4, vol: 0.18, freq: 500, delay: 0.05 });
        break;
      case "victory":
        [523, 659, 784, 1047].forEach((freq, i) =>
          this.tone({ freq, dur: 0.22, type: "triangle", vol: 0.16, delay: i * 0.11 }),
        );
        break;
      case "defeat":
        [392, 330, 262, 196].forEach((freq, i) =>
          this.tone({ freq, dur: 0.3, type: "triangle", vol: 0.15, delay: i * 0.16 }),
        );
        break;
      case "rejected":
        this.tone({ freq: 165, dur: 0.1, type: "square", vol: 0.1 });
        break;
    }
  }

  private tone(opts: ToneOpts): void {
    if (!this.ctx || !this.master) return;
    const t0 = this.ctx.currentTime + (opts.delay ?? 0);
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = opts.type ?? "sine";
    osc.frequency.setValueAtTime(opts.freq, t0);
    if (opts.freqEnd !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, opts.freqEnd), t0 + opts.dur);
    }
    gain.gain.setValueAtTime(opts.vol, t0);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + opts.dur);
    osc.connect(gain).connect(this.master);
    osc.start(t0);
    osc.stop(t0 + opts.dur + 0.02);
  }

  private noise(opts: NoiseOpts): void {
    if (!this.ctx || !this.master) return;
    if (!this.noiseBuffer) {
      const len = this.ctx.sampleRate;
      this.noiseBuffer = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const data = this.noiseBuffer.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    }
    const t0 = this.ctx.currentTime + (opts.delay ?? 0);
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;
    const filter = this.ctx.createBiquadFilter();
    filter.type = opts.type ?? "lowpass";
    filter.frequency.value = opts.freq;
    filter.Q.value = opts.q ?? 0.7;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(opts.vol, t0);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + opts.dur);
    src.connect(filter).connect(gain).connect(this.master);
    src.start(t0, Math.random() * 0.5);
    src.stop(t0 + opts.dur + 0.02);
  }
}

/** Shared player instance (mute state lives here + localStorage). */
export const sfx = new SfxPlayer();
