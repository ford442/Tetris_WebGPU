/**
 * Frame-rate independence of per-frame visual constants (src/utils/frameRate.ts).
 *
 * "x *= 0.95 once per rendered frame" decays 2.4x faster at 144 Hz than at 60 Hz. The helpers keep the
 * constant's meaning (per 1/60 s) and raise it to the frames the real dt spans, so the same input over
 * the same wall time must land on the same state at any refresh rate.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { frameDecay, frameLerp, frameScale, REFERENCE_FRAME_RATE } from '../src/utils/frameRate.js';
import { JellyfishParticleSystem } from '../src/webgpu/jellyfishParticles.js';
import { ReactiveVideoBackground } from '../src/webgpu/reactiveVideo.js';

const RATES = [30, 60, 144] as const;

/** Relative difference, so a 2% tolerance means the same thing for a 0.1 and a 100 value. */
const rel = (a: number, b: number) => Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b), 1e-12);

describe('frameRate helpers', () => {
  it('are the identity at the reference rate, so the tuned 60 Hz feel is unchanged', () => {
    const dt = 1 / REFERENCE_FRAME_RATE;
    expect(frameScale(dt)).toBeCloseTo(1, 12);
    expect(frameDecay(0.95, dt)).toBeCloseTo(0.95, 12);
    expect(frameLerp(0.2, dt)).toBeCloseTo(0.2, 12);
  });

  it('give the same decay after one second at any refresh rate', () => {
    for (const hz of RATES) {
      let x = 1;
      for (let i = 0; i < hz; i++) x *= frameDecay(0.95, 1 / hz);
      expect(x).toBeCloseTo(Math.pow(0.95, 60), 10);
    }
  });

  it('give the same lerp progress after 0.5 s at any refresh rate', () => {
    for (const hz of RATES) {
      let x = 0;
      const frames = hz / 2; // whole frames at every rate in RATES
      for (let i = 0; i < frames; i++) x += (1 - x) * frameLerp(0.2, 1 / hz);
      expect(x).toBeCloseTo(1 - Math.pow(0.8, 30), 10);
    }
  });

  it('compose: decaying over a then b equals decaying over a + b', () => {
    expect(frameDecay(0.9, 0.03) * frameDecay(0.9, 0.05)).toBeCloseTo(frameDecay(0.9, 0.08), 12);
  });

  it('treat a bad dt as no time passing, and clamp a bad factor into [0, 1]', () => {
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY * 0]) {
      expect(frameScale(bad)).toBe(0);
      expect(frameDecay(0.5, bad)).toBe(1);
      expect(frameLerp(0.5, bad)).toBe(0);
    }
    expect(frameDecay(1.5, 1 / 60)).toBe(1);
    expect(frameDecay(-1, 1 / 60)).toBe(0);
  });
});

describe('jellyfish particles follow wall time, not the refresh rate', () => {
  beforeEach(() => {
    // Deterministic spawn + scatter jitter (rand - 0.5 === 0).
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
  });
  afterEach(() => vi.restoreAllMocks());

  function run(hz: number, seconds: number) {
    const system = new JellyfishParticleSystem();
    system.spawnJellyfish();
    system.onLineClear(2, 1); // pulse + scatter
    const frames = Math.round(seconds * hz);
    for (let i = 0; i < frames; i++) system.update(1 / hz, (i + 1) / hz);
    const j = system.jellyfish[0]!;
    return {
      pulse: system.pulseIntensity,
      scatter: system.scatterForce,
      vx: j.velocity[0]!,
      vy: j.velocity[1]!,
      x: j.position[0]!,
      y: j.position[1]!,
    };
  }

  it('decays the pulse and scatter identically at 30, 60 and 144 Hz', () => {
    // 0.5 s is a whole number of frames at all three rates (15, 30, 72), so every run spans the same time.
    const at60 = run(60, 0.5);
    expect(at60.pulse).toBeGreaterThan(0.01);
    expect(at60.scatter).toBeGreaterThan(0.1);
    for (const hz of [30, 144]) {
      const other = run(hz, 0.5);
      expect(other.pulse).toBeCloseTo(at60.pulse, 9);
      expect(other.scatter).toBeCloseTo(at60.scatter, 9);
    }
  });

  it('moves a jellyfish to nearly the same place at any rate', () => {
    // Measured after one second against the original per-frame constants, whose horizontal drift was
    // ~70% off in velocity and 24-38% off in position at 30 / 144 Hz. Converted it is within ~9% / ~5%.
    // What remains is explicit-Euler step error (a sine force sampled at different instants), which
    // no per-frame scaling removes; only fixed-step sub-stepping would, and this is background decor.
    const at60 = run(60, 1);
    for (const hz of [30, 144]) {
      const other = run(hz, 1);
      expect(rel(other.vx, at60.vx), `vx at ${hz} Hz`).toBeLessThan(0.12);
      expect(rel(other.vy, at60.vy), `vy at ${hz} Hz`).toBeLessThan(0.12);
      expect(rel(other.x, at60.x), `x at ${hz} Hz`).toBeLessThan(0.12);
      expect(rel(other.y, at60.y), `y at ${hz} Hz`).toBeLessThan(0.12);
    }
  });

  it('keeps the 60 Hz result exactly what per-frame constants gave (decay factors are the originals)', () => {
    const at60 = run(60, 0.3);
    // 18 frames at 60 Hz: the original `*= 0.95` / `*= 0.9` per frame.
    const expectedPulse = Math.min(1, 2 * 0.2 + 1 * 0.1) * Math.pow(0.95, 18);
    expect(at60.pulse).toBeCloseTo(expectedPulse, 9);
  });
});

/** The smallest DOM the video background needs to construct and step, with a captured rAF queue. */
function stubBrowser() {
  const element = () => {
    const el: Record<string, unknown> = { style: {}, playbackRate: 1, currentTime: 0 };
    for (const method of ['appendChild', 'addEventListener', 'setAttribute', 'load', 'pause', 'removeAttribute']) {
      el[method] = () => undefined;
    }
    el.play = () => Promise.resolve();
    return el;
  };
  vi.stubGlobal('document', { createElement: () => element(), getElementById: () => null });
  vi.stubGlobal('requestAnimationFrame', () => 0);
  vi.stubGlobal('fetch', async () => ({ ok: false, status: 404, json: async () => ({}) }));
  return element() as unknown as HTMLElement;
}

interface VideoFx {
  animate(nowMs: number): void;
  isSlowMotion: boolean;
  glitchIntensity: number;
  comboTint: number;
  invert: number;
  sepia: number;
  targetPlaybackRate: number;
  currentPlaybackRate: number;
}

describe('the reactive video background animates in seconds, not frames', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /** Construct, prime one frame, set the effects, then step `seconds` of rAF frames at `hz`. */
  function run(hz: number, seconds: number, setup: (fx: VideoFx) => void = () => {}) {
    const parent = stubBrowser();
    const fx = new ReactiveVideoBackground(parent, 800, 600) as unknown as VideoFx;
    const start = 10_000;
    fx.animate(start); // sets the dt origin; the constructor's own first step used performance.now()
    fx.glitchIntensity = 1;
    fx.comboTint = 1;
    fx.invert = 1;
    fx.sepia = 1;
    fx.targetPlaybackRate = 2.5;
    setup(fx);
    const frames = Math.round(seconds * hz);
    for (let i = 1; i <= frames; i++) fx.animate(start + (i * 1000) / hz);
    return fx;
  }

  it('decays glitch, combo tint, invert and sepia identically at 30, 60 and 144 Hz', () => {
    const at60 = run(60, 0.5);
    expect(at60.glitchIntensity).toBeCloseTo(Math.pow(0.94, 30), 9); // the original per-frame constant at 60 Hz
    expect(at60.comboTint).toBeCloseTo(Math.pow(0.97, 30), 9);
    for (const hz of [30, 144]) {
      const other = run(hz, 0.5);
      expect(other.glitchIntensity, `glitch at ${hz} Hz`).toBeCloseTo(at60.glitchIntensity, 9);
      expect(other.comboTint, `combo tint at ${hz} Hz`).toBeCloseTo(at60.comboTint, 9);
      expect(other.invert, `invert at ${hz} Hz`).toBeCloseTo(at60.invert, 9);
      expect(other.sepia, `sepia at ${hz} Hz`).toBeCloseTo(at60.sepia, 9);
    }
  });

  it('eases the playback rate toward its target at the same pace at any rate', () => {
    const at60 = run(60, 0.5);
    for (const hz of [30, 144]) {
      const other = run(hz, 0.5);
      expect(rel(other.currentPlaybackRate, at60.currentPlaybackRate), `rate at ${hz} Hz`).toBeLessThan(0.03);
    }
  });

  it('ends slow motion after its duration in seconds, however fast the display refreshes', () => {
    // 0.5 s of slow motion: still on at 0.4 s, over by 0.6 s, at 30, 60 and 144 Hz alike
    // (the old `timer -= 0.016` per frame made it last 2.4x too short at 144 Hz).
    for (const hz of RATES) {
      const slow = (seconds: number) => run(hz, seconds, (fx) => {
        (fx as unknown as { triggerSlowMotion(rate: number, duration: number): void }).triggerSlowMotion(0.3, 0.5);
      });
      expect(slow(0.4).isSlowMotion, `still slow at 0.4 s, ${hz} Hz`).toBe(true);
      expect(slow(0.6).isSlowMotion, `done at 0.6 s, ${hz} Hz`).toBe(false);
    }
  });

  it('does not let a long gap (a backgrounded tab) decay an effect to nothing in one step', () => {
    const parent = stubBrowser();
    const fx = new ReactiveVideoBackground(parent, 800, 600) as unknown as VideoFx;
    fx.animate(10_000);
    fx.glitchIntensity = 1;
    fx.animate(10_000 + 5000); // five seconds later: dt is clamped to 100 ms = 6 reference frames
    expect(fx.glitchIntensity).toBeCloseTo(Math.pow(0.94, 6), 9);
  });
});
