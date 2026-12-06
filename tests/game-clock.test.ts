/**
 * Pause-aware gameplay time (src/game/systems/game-clock.ts).
 *
 * The wall clock keeps running through pause, so anything measured with it is shortened by every
 * pause. These tests pin the other side: the match clock, the subliminal cooldown and the line-clear
 * effect only move while the game does.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { runControllerFrame, type ControllerLoopHost } from '../src/controller/gameLoop.js';
import { LineClearAnimator } from '../src/effects/lineClearAnimation.js';
import { SubliminalReinforcement } from '../src/effects/subliminalReinforcement.js';
import Game from '../src/game.js';
import { GameClock } from '../src/game/systems/game-clock.js';
import { hashGameState } from '../src/replay/boardHash.js';
import { FrameStepper, SIM_TICK_MS } from '../src/replay/frameStepper.js';

describe('GameClock', () => {
  it('starts at zero and only moves when advanced', () => {
    const clock = new GameClock();
    expect(clock.now()).toBe(0);
    clock.advance(16.5);
    clock.advance(16.5);
    expect(clock.now()).toBe(33);
  });

  it('reports elapsed gameplay time since a timestamp', () => {
    const clock = new GameClock();
    clock.advance(1000);
    const stamp = clock.now();
    clock.advance(250);
    expect(clock.elapsedSince(stamp)).toBe(250);
  });

  it('never runs backwards or accepts garbage', () => {
    const clock = new GameClock();
    clock.advance(100);
    for (const bad of [-50, 0, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) clock.advance(bad);
    expect(clock.now()).toBe(100);
  });
});

/** The live loop host, reduced to what runControllerFrame reads (same shape tests/dt-clamp.test.ts uses). */
function makeLoopHost(seed: number) {
  const game = new Game();
  game.view = null;
  game.reset({ seed });
  const stepper = new FrameStepper(game);
  const host = {
    isPlaying: true,
    isPaused: false,
    gameLoopID: null,
    game,
    view: { renderMainScreen: vi.fn(), renderEndScreen: vi.fn() },
    viewWebGPU: { render: vi.fn(), visualEffects: { reducedMotion: true } },
    soundManager: { playLevelUp: vi.fn(), playGameOver: vi.fn(), playLock: vi.fn() },
    stepper,
    subliminal: null,
    lastTime: 0,
    lastLevel: 1,
    clock: new GameClock(),
    simAccumMs: 0,
    hitStopFrames: 0,
    presentationFailures: 0,
    onPresentationFatal: vi.fn(),
    processBufferedAction: vi.fn(),
    handleInput: vi.fn(),
    playScoringAudio: vi.fn(),
    audioPieceType: () => 'T',
    audioColumn: () => 4,
    finishReplayRecording: vi.fn(),
  } as unknown as ControllerLoopHost;
  return { host, game, stepper };
}

const FRAME_MS = 1000 / 60;

/** Run `frames` rAF frames of FRAME_MS starting after `from`; returns the last timestamp. */
function runFrames(host: ControllerLoopHost, from: number, frames: number): number {
  let t = from;
  for (let i = 0; i < frames; i++) {
    t += FRAME_MS;
    runControllerFrame(host, t);
  }
  return t;
}

describe('pausing does not count against match time', () => {
  beforeEach(() => {
    vi.stubGlobal('document', { getElementById: () => null, querySelector: () => null });
  });
  afterEach(() => vi.unstubAllGlobals());

  const SEED = 0x1badcafe;

  it('a 5 s pause mid-run adds nothing: match time, clock and board are exactly what the ticks that ran produce', () => {
    const control = makeLoopHost(SEED);
    runFrames(control.host, 0, 120);

    const paused = makeLoopHost(SEED);
    let t = runFrames(paused.host, 0, 60);
    const before = { elapsed: paused.game.modeElapsedMs, clock: paused.host.clock.now(), frame: paused.stepper.frame };

    // Controller.pause(): isPaused, loop stopped. Five seconds of wall time pass; even if a stray
    // rAF fired, the frame is refused and touches nothing.
    paused.host.isPaused = true;
    for (let i = 0; i < 300; i++) {
      t += FRAME_MS; // 300 steps of 16.67 ms = 5 s
      expect(runControllerFrame(paused.host, t)).toBe(false);
    }
    expect(paused.game.modeElapsedMs).toBe(before.elapsed);
    expect(paused.host.clock.now()).toBe(before.clock);
    expect(paused.stepper.frame).toBe(before.frame);

    // Controller.resume(): not paused, lastTime = now, accumulator cleared.
    paused.host.isPaused = false;
    paused.host.lastTime = t;
    paused.host.simAccumMs = 0;
    runFrames(paused.host, t, 60);

    // The 5 s never reached the match. Resume clears the sub-tick accumulator, so it may cost up to
    // one partial tick versus never pausing (in the player's favour), but never gains any.
    const ticks = paused.stepper.frame;
    expect(ticks).toBeGreaterThanOrEqual(control.stepper.frame - 1);
    expect(ticks).toBeLessThanOrEqual(control.stepper.frame);
    expect(paused.game.modeElapsedMs).toBeCloseTo(ticks * SIM_TICK_MS, 6);
    expect(paused.host.clock.now()).toBeCloseTo(ticks * SIM_TICK_MS, 6);

    // And the match itself is the same match: this many ticks of the same seed, nothing else.
    const reference = makeLoopHost(SEED);
    for (let i = 0; i < ticks; i++) reference.stepper.advance();
    expect(reference.game.modeElapsedMs).toBeCloseTo(paused.game.modeElapsedMs, 6);
    expect(hashGameState(paused.game.playfield, paused.game.score, paused.game.lines)).toBe(
      hashGameState(reference.game.playfield, reference.game.score, reference.game.lines),
    );
  });

  it('the match clock is exactly one rules tick per tick, however frames are paced', () => {
    const { host, game, stepper } = makeLoopHost(SEED);
    // 2 s of wall time at 144 Hz.
    let t = 0;
    for (let i = 0; i < 288; i++) {
      t += 1000 / 144;
      runControllerFrame(host, t);
    }
    expect(stepper.frame).toBeGreaterThan(110);
    expect(game.modeElapsedMs).toBeCloseTo(stepper.frame * SIM_TICK_MS, 6);
    expect(host.clock.now()).toBeCloseTo(stepper.frame * SIM_TICK_MS, 6);
  });

  it('even a resume that forgets to reset lastTime absorbs at most the 100 ms frame clamp, not the pause', () => {
    const { host, game } = makeLoopHost(SEED);
    const t = runFrames(host, 0, 30);
    const before = game.modeElapsedMs;
    host.isPaused = true;
    host.isPaused = false; // resumed 5 s later without refreshing lastTime or the accumulator
    runControllerFrame(host, t + 5000);
    expect(game.modeElapsedMs - before).toBeLessThanOrEqual(100);
  });
});

describe('the subliminal flash cooldown is gameplay time', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('document', {
      getElementById: () => null,
      createElement: () => ({ style: {}, setAttribute: () => {} }),
      body: { appendChild: () => {} },
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function make() {
    const clock = new GameClock();
    const flashes: number[] = [];
    const subliminal = new SubliminalReinforcement({
      enabled: true,
      clock,
      minIntervalMs: 8500,
      onStrongCue: () => flashes.push(clock.now()),
    });
    return { clock, flashes, subliminal };
  }

  it('is not on cooldown for the very first flash, even at gameplay time 0', () => {
    const { subliminal, flashes } = make();
    subliminal.triggerReinforcement('lineClear', 'strong');
    expect(flashes).toHaveLength(1);
  });

  it('blocks a second flash for minIntervalMs of gameplay time, then allows it', () => {
    const { subliminal, clock, flashes } = make();
    subliminal.triggerReinforcement('lineClear', 'strong');
    clock.advance(8499);
    subliminal.triggerReinforcement('lineClear', 'strong');
    expect(flashes).toHaveLength(1);
    clock.advance(1);
    subliminal.triggerReinforcement('lineClear', 'strong');
    expect(flashes).toHaveLength(2);
  });

  it('is not shortened by a pause: an hour of wall time without a tick does not expire it', () => {
    const { subliminal, clock, flashes } = make();
    subliminal.triggerReinforcement('lineClear', 'strong');
    clock.advance(1000);
    vi.setSystemTime(Date.now() + 60 * 60 * 1000); // paused for an hour: the wall clock moves, the game clock does not
    subliminal.triggerReinforcement('lineClear', 'strong');
    expect(flashes).toHaveLength(1);
  });
});

describe('the line-clear effect runs on render time, not the wall clock', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('does not progress while no frames are rendered (a pause), however long the wall clock runs', () => {
    const animator = new LineClearAnimator();
    const onComplete = vi.fn();
    animator.triggerLineClear([18, 19], onComplete);
    animator.update(0.1);
    expect(animator.isAnimating()).toBe(true);

    vi.advanceTimersByTime(60_000); // a minute paused
    expect(animator.isAnimating()).toBe(true);
    expect(onComplete).not.toHaveBeenCalled();
  });

  it('calls onComplete after the same ~500 ms of rendered time at 60 Hz and 144 Hz, exactly once', () => {
    // onComplete is due 2 rows * 100 ms stagger + 300 ms flash = 500 ms after the trigger.
    const completesAtMs = (hz: number) => {
      const animator = new LineClearAnimator();
      let firedAt = -1;
      let frames = 0;
      let calls = 0;
      animator.triggerLineClear([18, 19], () => {
        calls++;
        firedAt = (frames / hz) * 1000;
      });
      while (calls === 0 && frames < 10_000) {
        frames++;
        animator.update(1 / hz);
      }
      for (let i = 0; i < hz; i++) animator.update(1 / hz); // a further second: no repeat call
      expect(calls).toBe(1);
      return firedAt;
    };
    const at60 = completesAtMs(60);
    const at144 = completesAtMs(144);
    expect(at60).toBeGreaterThanOrEqual(490);
    expect(at60).toBeLessThan(520);
    expect(Math.abs(at60 - at144)).toBeLessThan(1000 / 60 + 1000 / 144);
  });

  it('removes each effect once its flash has played, at the same rendered time on any display', () => {
    const doneAtMs = (hz: number) => {
      const animator = new LineClearAnimator();
      animator.triggerLineClear([18, 19]);
      let frames = 0;
      while (animator.isAnimating() && frames < 10_000) {
        frames++;
        animator.update(1 / hz);
      }
      return (frames / hz) * 1000;
    };
    // The second row starts 100 ms late and flashes for 300 ms.
    expect(doneAtMs(60)).toBeGreaterThanOrEqual(390);
    expect(doneAtMs(60)).toBeLessThan(420);
    expect(Math.abs(doneAtMs(60) - doneAtMs(144))).toBeLessThan(1000 / 60 + 1000 / 144);
  });

  it('clear() drops pending completions', () => {
    const animator = new LineClearAnimator();
    const onComplete = vi.fn();
    animator.triggerLineClear([19], onComplete);
    animator.clear();
    for (let i = 0; i < 120; i++) animator.update(1 / 60);
    expect(onComplete).not.toHaveBeenCalled();
  });
});
