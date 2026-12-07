import { useStore } from '../store';
import { SFX_COOLDOWN_MS } from '@shared/constants';

/**
 * Request #13: the single shared 1 s white-noise buffer — generated ONCE when the AudioContext is created
 * (from the start-button gesture, see Sfx.ensure). Every noise burst plays a random slice of it through an
 * AudioBufferSourceNode, so fire() / rocketBlast() / boom() never run a sample loop on the main thread.
 */
function makeNoiseBuffer(ctx: AudioContext): AudioBuffer {
  const n = Math.max(1, Math.floor(ctx.sampleRate));
  const buf = ctx.createBuffer(1, n, ctx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
  return buf;
}

/** Tiny WebAudio synth — no external audio assets needed. */
class Sfx {
  private ctx: AudioContext | null = null;
  /** Request #12: per-sound last-played stamp (performance.now()) — the 80 ms cooldown key */
  private last = new Map<string, number>();
  /** Request #13: the pre-generated noise buffer (see makeNoiseBuffer) */
  private noiseBuf: AudioBuffer | null = null;

  /**
   * Request #12 — per-sound cooldown (SFX_COOLDOWN_MS = 80 ms): the same sound triggered twice within
   * 80 ms (a mine + a rocket exploding in the same tick, two bumps in one frame…) plays ONCE, so a burst
   * of simultaneous events never stacks dozens of oscillators / noise buffers on the audio thread.
   * `volume` variants of warp() share one key on purpose.
   */
  private gate(key: string): boolean {
    const now = performance.now();
    const prev = this.last.get(key);
    if (prev !== undefined && now - prev < SFX_COOLDOWN_MS) return false;
    this.last.set(key, now);
    return true;
  }

  private ensure(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return null;
      try {
        this.ctx = new Ctor();
        this.noiseBuf = makeNoiseBuffer(this.ctx); // Request #13: the only sample loop in the file, run once
      } catch {
        return null;
      }
    }
    if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => undefined);
    return this.ctx;
  }

  /** Call from a user gesture so mobile browsers allow audio later */
  unlock() {
    this.ensure();
  }

  private tone(freq: number, dur: number, type: OscillatorType = 'sine', gain = 0.2, delay = 0, slideTo?: number) {
    if (useStore.getState().muted) return;
    const ctx = this.ensure();
    if (!ctx) return;
    const t0 = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(gain, t0 + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g).connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.03);
    // Request #13: every node disconnects itself as soon as it has finished (the audio graph never grows)
    osc.onended = () => {
      osc.disconnect();
      g.disconnect();
    };
  }

  /**
   * Filtered white-noise burst (no audio assets): `hp` / `lp` shape it — low-pass = watery splash /
   * rumble, band-pass = whoosh / crackle. Attack and decay are exponential so it never clicks.
   * Request #13: plays a random slice of the shared pre-generated noise buffer (looped source, stopped
   * after `dur`) — nothing is synthesised here.
   */
  private noise(dur: number, gain = 0.2, hp = 200, lp = 6000, delay = 0, lpSlideTo?: number) {
    if (useStore.getState().muted) return;
    const ctx = this.ensure();
    if (!ctx) return;
    const buf = this.noiseBuf ?? (this.noiseBuf = makeNoiseBuffer(ctx));
    const t0 = ctx.currentTime + delay;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    const offset = Math.random() * Math.max(0, buf.duration - dur); // a different slice every time
    const hpf = ctx.createBiquadFilter();
    hpf.type = 'highpass';
    hpf.frequency.value = hp;
    const lpf = ctx.createBiquadFilter();
    lpf.type = 'lowpass';
    lpf.frequency.setValueAtTime(lp, t0);
    if (lpSlideTo) lpf.frequency.exponentialRampToValueAtTime(Math.max(40, lpSlideTo), t0 + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(gain, t0 + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(hpf).connect(lpf).connect(g).connect(ctx.destination);
    src.start(t0, offset, dur);
    src.stop(t0 + dur + 0.03);
    src.onended = () => {
      // Request #13: disconnect the whole chain once the burst is over
      src.disconnect();
      hpf.disconnect();
      lpf.disconnect();
      g.disconnect();
    };
  }

  /** Deep sub-bass boom: sine that dives from `freq` to `freq/3` with a long body */
  private sub(freq: number, dur: number, gain = 0.3, delay = 0) {
    this.tone(freq, dur, 'sine', gain, delay, Math.max(18, freq / 3));
  }

  // ---- UI / quiz ----
  correct() {
    if (!this.gate('correct')) return;
    this.tone(660, 0.12, 'triangle', 0.22);
    this.tone(990, 0.22, 'triangle', 0.22, 0.1);
  }
  wrong() {
    if (!this.gate('wrong')) return;
    this.tone(220, 0.22, 'sawtooth', 0.14);
    this.tone(150, 0.3, 'sawtooth', 0.14, 0.12);
  }
  question() {
    if (!this.gate('question')) return;
    this.tone(880, 0.09, 'sine', 0.16);
    this.tone(1175, 0.14, 'sine', 0.16, 0.11);
  }
  countdown() {
    if (!this.gate('countdown')) return;
    this.tone(523, 0.14, 'sine', 0.2);
  }
  go() {
    if (!this.gate('go')) return;
    this.tone(784, 0.4, 'sine', 0.24);
    this.tone(1046, 0.5, 'sine', 0.18, 0.05);
  }
  turbo() {
    if (!this.gate('turbo')) return;
    this.tone(280, 0.4, 'sine', 0.16, 0, 950);
  }
  shield() {
    if (!this.gate('shield')) return;
    this.tone(520, 0.3, 'triangle', 0.14, 0, 780);
  }
  finish() {
    if (!this.gate('finish')) return;
    [523, 659, 784, 1046].forEach((f, i) => this.tone(f, 0.28, 'triangle', 0.2, i * 0.12));
    this.tone(1318, 0.6, 'triangle', 0.18, 0.5);
  }
  tick() {
    if (!this.gate('tick')) return;
    this.tone(1300, 0.035, 'square', 0.05);
  }
  // ---- hazards ----
  hit() {
    if (!this.gate('hit')) return;
    this.tone(150, 0.18, 'square', 0.12, 0, 60);
    this.tone(90, 0.28, 'sine', 0.2, 0.02, 40);
  }
  rock() {
    if (!this.gate('rock')) return;
    this.tone(2200, 0.03, 'square', 0.08, 0, 900);
    this.tone(180, 0.12, 'square', 0.14, 0.01, 70);
    this.tone(70, 0.3, 'sine', 0.22, 0.03, 35);
  }
  whirl() {
    if (!this.gate('whirl')) return;
    this.tone(900, 0.5, 'sine', 0.12, 0, 180);
    this.tone(600, 0.42, 'triangle', 0.06, 0.04, 120);
  }
  pad() {
    if (!this.gate('pad')) return;
    this.tone(480, 0.28, 'sine', 0.16, 0, 1150);
    this.tone(720, 0.2, 'triangle', 0.08, 0.05, 1400);
  }
  flip() {
    if (!this.gate('flip')) return;
    this.tone(1200, 0.05, 'triangle', 0.1);
    this.tone(1600, 0.07, 'triangle', 0.1, 0.05);
  }
  wind() {
    if (!this.gate('wind')) return;
    this.tone(900, 0.9, 'sawtooth', 0.035, 0, 300);
    this.tone(420, 1.1, 'triangle', 0.05, 0.1, 700);
  }
  boom() {
    if (!this.gate('boom')) return;
    // mine / meteor explosion: noise-like crack + deep thump
    this.tone(1600, 0.05, 'square', 0.1, 0, 200);
    this.tone(120, 0.35, 'sawtooth', 0.16, 0.01, 40);
    this.tone(55, 0.5, 'sine', 0.24, 0.03, 28);
  }
  jump() {
    if (!this.gate('jump')) return;
    // wave ramp: springy upward sweep
    this.tone(300, 0.3, 'sine', 0.18, 0, 900);
    this.tone(600, 0.25, 'triangle', 0.1, 0.05, 1300);
  }
  ice() {
    if (!this.gate('ice')) return;
    // ice strip: crystalline glide
    this.tone(1500, 0.18, 'triangle', 0.1, 0, 2100);
    this.tone(2200, 0.22, 'sine', 0.07, 0.08, 2600);
  }
  // ---- combat (Request #8, layers boosted in #10, audio budget in #13) ----
  fire() {
    if (!this.gate('fire')) return;
    // Tên Lửa Nước launch (Request #13 budget: ONE slice of the shared noise buffer + TWO oscillators):
    // crisp high-pressure water-jet whoosh + a short thump as it leaves the beak
    this.noise(0.42, 0.16, 500, 7000, 0, 900);
    this.tone(200, 0.38, 'sawtooth', 0.1, 0, 1500);
    this.tone(90, 0.12, 'sine', 0.18, 0, 50);
  }
  rocketBlast() {
    if (!this.gate('rocketBlast')) return;
    // Tên Lửa Nước impact (Request #13 budget: ONE oscillator + three noise slices): sub-bass boom + cracking
    // water burst + splash tail
    this.sub(120, 0.75, 0.34, 0.01);
    this.noise(0.05, 0.1, 1500, 9000, 0, 400); // the crack (was a 1.6 kHz square blip)
    this.noise(0.55, 0.2, 180, 5200, 0, 500);
    this.noise(0.35, 0.08, 2500, 9000, 0.05, 3000);
  }
  bump(heavy: boolean) {
    if (!this.gate('bump')) return;
    // Đẩy Nhau: soft rubbery thud (heavier when rammed by a boosted duck)
    this.tone(heavy ? 140 : 220, heavy ? 0.18 : 0.1, 'sine', heavy ? 0.22 : 0.14, 0, heavy ? 70 : 120);
    this.tone(700, 0.05, 'square', 0.05, 0);
  }
  sonic() {
    if (!this.gate('sonic')) return;
    // Súng Sóng Âm: rising vibrato quack-wave — now with a sub thump and a water whoosh under it
    this.tone(300, 0.5, 'sawtooth', 0.12, 0, 1100);
    this.tone(450, 0.45, 'square', 0.04, 0.05, 1500);
    this.sub(110, 0.45, 0.22, 0.02);
    this.noise(0.5, 0.1, 300, 4200, 0.03, 700);
  }
  egg() {
    if (!this.gate('egg')) return;
    // Thả Trứng Gai: soft plop
    this.tone(500, 0.12, 'sine', 0.12, 0, 200);
    this.tone(180, 0.15, 'triangle', 0.08, 0.06, 90);
  }
  eggBurst() {
    if (!this.gate('eggBurst')) return;
    // Thả Trứng Gai trip: fiery crack + sub thump + shell-shatter crackle
    this.sub(130, 0.5, 0.3, 0.01);
    this.tone(2200, 0.04, 'square', 0.09, 0, 600);
    this.tone(170, 0.3, 'sawtooth', 0.13, 0.01, 45);
    this.noise(0.4, 0.18, 900, 8000, 0.01, 1200);
  }
  warp(volume = 1) {
    if (!this.gate('warp')) return;
    // Cổng Dịch Chuyển: rising shimmer (violet) into a deep whoosh, then a soft arrival chime
    this.tone(220, 0.55, 'sine', 0.14 * volume, 0, 1600);
    this.tone(440, 0.5, 'triangle', 0.08 * volume, 0.04, 2400);
    this.noise(0.6, 0.12 * volume, 120, 9000, 0, 400);
    this.sub(90, 0.5, 0.2 * volume, 0.08);
    this.tone(1320, 0.18, 'sine', 0.06 * volume, 0.45, 1980);
  }
}

export const sfx = new Sfx();
