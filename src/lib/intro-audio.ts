/**
 * Calm, smooth procedural Web Audio soundtrack for the 4-stage futuristic blue RIVET intro.
 * Synchronized to src/lib/intro-timeline.ts without harsh pulses, footsteps, or lingering loop music:
 * 1. Retail Network (ambient harmonic bed) -> 2. Feedback Signals (soft crystalline chimes)
 * -> 3. Connect Clues (luminous rising triad) -> 4. RIVET Reveal (warm cobalt shimmer -> silence).
 */
import { FEEDBACK_SNIPPETS, INTRO_DURATION, LIGHT_SWEEP, LOGO_IMPACT_TIME } from './intro-timeline';

export const AUDIO_MUTED_KEY = 'rivet.audio.muted';
export const AUDIO_VOL_KEY = 'rivet.audio.volume';

export type IntroAudioStatus = 'idle' | 'playing' | 'blocked' | 'muted' | 'unsupported';

export interface IntroAudioPreferences {
  muted: boolean;
  volume: number;
}

export function loadAudioPreferences(): IntroAudioPreferences {
  try {
    const muted = localStorage.getItem(AUDIO_MUTED_KEY) === '1';
    const rawVol = Number(localStorage.getItem(AUDIO_VOL_KEY));
    const volume = Number.isFinite(rawVol) ? Math.min(1, Math.max(0, rawVol)) : 1;
    return { muted, volume };
  } catch {
    return { muted: false, volume: 1 };
  }
}

export function saveAudioPreferences(prefs: Partial<IntroAudioPreferences>) {
  try {
    if (typeof prefs.muted === 'boolean') {
      localStorage.setItem(AUDIO_MUTED_KEY, prefs.muted ? '1' : '0');
    }
    if (typeof prefs.volume === 'number' && Number.isFinite(prefs.volume)) {
      localStorage.setItem(AUDIO_VOL_KEY, String(Math.min(1, Math.max(0, prefs.volume))));
    }
  } catch {
    /* storage unavailable */
  }
}

type AudioCtor = typeof AudioContext;

function getAudioContextCtor(): AudioCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { AudioContext?: AudioCtor; webkitAudioContext?: AudioCtor };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

export class RivetIntroSoundtrack {
  private ctx: AudioContext | null = null;
  private bus: GainNode | null = null;
  private fade: GainNode | null = null;
  private master: GainNode | null = null;
  private activeNodes = new Set<AudioScheduledSourceNode>();
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private scheduled = false;
  private disposed = false;
  private muted: boolean;
  private volume: number;
  private onStatus?: (status: IntroAudioStatus) => void;
  private getElapsed: () => number;

  constructor(prefs: IntroAudioPreferences, onStatus?: (status: IntroAudioStatus) => void, getElapsed: () => number = () => 0) {
    this.muted = prefs.muted;
    this.volume = prefs.volume;
    this.onStatus = onStatus;
    this.getElapsed = getElapsed;
  }

  private emit(s: IntroAudioStatus) {
    if (!this.disposed) this.onStatus?.(s);
  }

  private effectiveGain() {
    return this.muted ? 0 : Math.max(0, Math.min(1, this.volume)) * 0.55;
  }

  private ensureContext(): AudioContext | null {
    if (this.disposed) return null;
    if (this.ctx) return this.ctx;
    const Ctor = getAudioContextCtor();
    if (!Ctor) {
      this.emit('unsupported');
      return null;
    }
    try {
      const ctx = new Ctor();
      const bus = ctx.createGain();
      bus.gain.value = 1;
      const fade = ctx.createGain();
      fade.gain.value = 1;
      const master = ctx.createGain();
      master.gain.value = 0.0001;
      bus.connect(fade);
      fade.connect(master);
      if (typeof ctx.createDynamicsCompressor === 'function') {
        const comp = ctx.createDynamicsCompressor();
        master.connect(comp);
        comp.connect(ctx.destination);
      } else {
        master.connect(ctx.destination);
      }
      this.ctx = ctx;
      this.bus = bus;
      this.fade = fade;
      this.master = master;
      return ctx;
    } catch {
      this.emit('unsupported');
      return null;
    }
  }

  async start(_initialScene = 0): Promise<IntroAudioStatus> {
    if (this.disposed) return 'unsupported';
    const ctx = this.ensureContext();
    if (!ctx || !this.master) return 'unsupported';
    if (this.muted) {
      this.emit('muted');
      return 'muted';
    }
    try {
      if (ctx.state === 'suspended') await ctx.resume();
    } catch {
      this.emit('blocked');
      return 'blocked';
    }
    if ((ctx.state as string) !== 'running') {
      this.emit('blocked');
      return 'blocked';
    }
    const now = ctx.currentTime;
    this.master.gain.cancelScheduledValues(now);
    this.master.gain.setTargetAtTime(Math.max(0.0001, this.effectiveGain()), now, 0.18);
    if (!this.scheduled) {
      this.scheduled = true;
      try {
        this.scheduleTimeline(Math.max(0, this.getElapsed()));
      } catch {
        /* Web Audio fallback-safe */
      }
    }
    this.emit('playing');
    return 'playing';
  }

  private track(node: AudioScheduledSourceNode, extra: AudioNode[]) {
    this.activeNodes.add(node);
    node.onended = () => {
      this.activeNodes.delete(node);
      try {
        node.disconnect();
        extra.forEach((n) => n.disconnect());
      } catch {
        /* already disconnected */
      }
    };
  }

  private tone(at: number, o: { f: number; to?: number; dur: number; peak: number; type?: OscillatorType; attack?: number; lp?: number }) {
    const ctx = this.ctx;
    if (!ctx || !this.bus) return;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = o.type ?? 'sine';
    osc.frequency.setValueAtTime(o.f, at);
    if (o.to) osc.frequency.exponentialRampToValueAtTime(Math.max(20, o.to), at + o.dur);
    const attack = Math.min(Math.max(o.attack ?? 0.04, 0.025), o.dur / 2);
    g.gain.setValueAtTime(0.0001, at);
    g.gain.linearRampToValueAtTime(o.peak, at + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, at + o.dur);
    const extra: AudioNode[] = [g];
    let tail: AudioNode = g;
    if (o.lp && typeof ctx.createBiquadFilter === 'function') {
      const f = ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = o.lp;
      g.connect(f);
      tail = f;
      extra.push(f);
    }
    osc.connect(g);
    tail.connect(this.bus);
    osc.start(at);
    osc.stop(at + o.dur + 0.05);
    this.track(osc, extra);
  }

  private scheduleTimeline(elapsed: number) {
    const ctx = this.ctx!;
    const base = ctx.currentTime - elapsed;
    const when = (t: number) => base + t;
    const upcoming = (t: number) => t >= elapsed - 0.02;
    const ev = (t: number, fn: (at: number) => void) => {
      if (upcoming(t)) fn(Math.max(ctx.currentTime, when(t)));
    };

    // Stage 1 — Retail Network: warm atmospheric sine pad
    if (elapsed < 7.4) {
      const from = Math.max(0, elapsed);
      const dur = 7.6 - from;
      const at = when(from);
      this.tone(at, { f: 110, to: 146.83, dur, peak: 0.16, attack: Math.min(1.6, dur / 2), lp: 420 });
      this.tone(at, { f: 164.81, to: 220, dur, peak: 0.08, attack: Math.min(2.0, dur / 2), lp: 580 });
    }
    [0.6, 1.35].forEach((t, i) => ev(t, (at) => this.tone(at, { f: 440 + i * 110, dur: 0.9, peak: 0.025, attack: 0.08, lp: 1800 })));

    // Stage 2 — Feedback Signals: smooth crystal chimes aligned to streaming cards (no harsh square ticks)
    FEEDBACK_SNIPPETS.forEach((s, i) => {
      const tones = [523.25, 587.33, 659.25, 783.99];
      ev(s.at + 0.05, (at) => {
        this.tone(at, { f: tones[i % tones.length], dur: 0.55, peak: 0.032, type: 'sine', attack: 0.045, lp: 2200 });
      });
    });

    // Stage 3 — Connect Clues: luminous harmonic chord swell
    if (elapsed < 7.5) {
      const t0 = Math.max(5.0, elapsed);
      const dur = 7.8 - t0;
      const at = when(t0);
      this.tone(at, { f: 220, to: 293.66, dur, peak: 0.1, attack: 0.7, lp: 1200 });
      this.tone(at, { f: 329.63, to: 440, dur, peak: 0.045, attack: 0.9, lp: 1600 });
    }

    // Stage 4 — RIVET Reveal: soft electric-cobalt chime sweep + clean resolve to near silence
    ev(7.65, (at) => {
      this.tone(at, { f: 392.0, dur: 1.4, peak: 0.055, attack: 0.08, lp: 2200 });
      this.tone(at + 0.18, { f: 523.25, dur: 1.4, peak: 0.045, attack: 0.08, lp: 2400 });
    });
    ev(LIGHT_SWEEP.start, (at) => {
      this.tone(at, { f: 659.25, to: 783.99, dur: 0.95, peak: 0.04, attack: 0.15, lp: 2600 });
    });
    ev(LOGO_IMPACT_TIME, (at) => {
      this.tone(at, { f: 261.63, dur: 1.6, peak: 0.08, attack: 0.12, lp: 1100 });
      this.tone(at + 0.05, { f: 523.25, dur: 1.5, peak: 0.035, attack: 0.14, lp: 2200 });
    });

    // Smooth fade to silence after Stage 4 reveal & Falcon crest settle (no ongoing background music)
    const fadeStart = when(11.8);
    this.fade!.gain.cancelScheduledValues(ctx.currentTime);
    this.fade!.gain.setValueAtTime(1, Math.max(ctx.currentTime, fadeStart));
    this.fade!.gain.linearRampToValueAtTime(0.0001, Math.max(ctx.currentTime + 0.05, when(INTRO_DURATION + 0.4)));
  }

  triggerScene(_scene: number) {}

  setMuted(nextMuted: boolean) {
    this.muted = nextMuted;
    saveAudioPreferences({ muted: nextMuted });
    if (this.disposed) return;
    if (nextMuted) {
      if (this.ctx && this.master) {
        const now = this.ctx.currentTime;
        this.master.gain.cancelScheduledValues(now);
        this.master.gain.setTargetAtTime(0.0001, now, 0.04);
      }
      this.emit('muted');
    } else {
      void this.start(0);
    }
  }

  setVolume(nextVol: number) {
    const clamped = Math.min(1, Math.max(0, nextVol));
    this.volume = clamped;
    saveAudioPreferences({ volume: clamped });
    if (this.disposed || !this.ctx || !this.master || this.muted) return;
    if (this.ctx.state === 'running') {
      const now = this.ctx.currentTime;
      this.master.gain.cancelScheduledValues(now);
      this.master.gain.setTargetAtTime(Math.max(0.0001, this.effectiveGain()), now, 0.04);
    }
  }

  playEnterConfirmation() {
    if (this.disposed || !this.ctx || !this.bus || this.ctx.state !== 'running' || this.muted) return;
    const now = this.ctx.currentTime;
    this.tone(now, { f: 523.25, dur: 0.18, peak: 0.035, attack: 0.025, lp: 2000 });
    this.tone(now + 0.05, { f: 659.25, dur: 0.18, peak: 0.03, attack: 0.025, lp: 2200 });
  }

  /** Smoothly fades out and releases all Web Audio resources so no sound continues after leaving the intro. */
  fadeOutAndDestroy(fadeMs = 150) {
    if (this.disposed) return;
    if (this.ctx && this.master && this.ctx.state === 'running') {
      const now = this.ctx.currentTime;
      this.master.gain.cancelScheduledValues(now);
      this.master.gain.setTargetAtTime(0.0001, now, Math.max(0.015, fadeMs / 4000));
      const t = setTimeout(() => {
        this.timers.delete(t);
        this.destroy();
      }, fadeMs);
      this.timers.add(t);
    } else {
      this.destroy();
    }
  }

  destroy() {
    if (this.disposed) return;
    this.disposed = true;
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    for (const n of this.activeNodes) {
      try {
        n.stop();
        n.disconnect();
      } catch {
        /* already stopped */
      }
    }
    this.activeNodes.clear();
    if (this.ctx) {
      const ctx = this.ctx;
      this.ctx = null;
      this.bus = null;
      this.fade = null;
      this.master = null;
      if (typeof ctx.close === 'function' && ctx.state !== 'closed') {
        void ctx.close().catch(() => {});
      }
    }
  }
}
