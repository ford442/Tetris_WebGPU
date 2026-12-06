/**
 * One presentation per frame, in seconds, isolated from the rules.
 *
 * Regressions pinned here (the P0 "board never advances"):
 *  - `runControllerFrame` rendered TWICE per frame: once with `dt` in MILLISECONDS (the view takes
 *    seconds, so clamped consumers got their 0.1 s maximum and `Math.exp(-dt * 10)` decays hit
 *    zero) and once in seconds. It also doubled the per-frame render work.
 *  - the first render ran before the rules step and an exception ended the whole loop, so a throwing
 *    renderer froze the match silently. Now: the rules keep stepping through a failing renderer, and
 *    a renderer that never recovers stops the match behind a fatal overlay instead.
 */

import { beforeAll, describe, expect, it, vi } from 'vitest';

import Game from '../src/game.js';
import { GameClock } from '../src/game/systems/game-clock.js';
import {
  MAX_CONSECUTIVE_PRESENTATION_FAILURES,
  runControllerFrame,
  type ControllerLoopHost,
} from '../src/controller/gameLoop.js';
import { FrameStepper, SIM_TICK_MS } from '../src/replay/frameStepper.js';

beforeAll(() => {
  // hudBridge touches the DOM; the loop itself never needs a real one.
  (globalThis as unknown as { document: unknown }).document = {
    getElementById: vi.fn(() => ({ textContent: '', style: { display: '' } })),
    querySelector: vi.fn(() => ({ textContent: '', style: { display: '' } })),
  };
});

function makeHost(render: (dtSeconds: number) => void) {
  const game = new Game();
  game.view = null;
  const stepper = new FrameStepper(game);
  const viewWebGPU = { render: vi.fn(render), visualEffects: { reducedMotion: false } };
  const onPresentationFatal = vi.fn();
  const host = {
    isPlaying: true,
    isPaused: false,
    gameLoopID: null,
    game,
    view: { renderMainScreen: vi.fn(), renderEndScreen: vi.fn() },
    viewWebGPU,
    soundManager: { playLevelUp: vi.fn(), playGameOver: vi.fn(), playLock: vi.fn() },
    stepper,
    subliminal: null,
    lastTime: 0,
    lastLevel: 1,
    clock: new GameClock(),
    simAccumMs: 0,
    hitStopFrames: 0,
    presentationFailures: 0,
    onPresentationFatal,
    processBufferedAction: vi.fn(),
    handleInput: vi.fn(),
    playScoringAudio: vi.fn(),
    audioPieceType: () => 'T',
    audioColumn: () => 4,
    finishReplayRecording: vi.fn(),
  } as unknown as ControllerLoopHost;
  return { host, stepper, viewWebGPU, onPresentationFatal };
}

describe('one render per frame, in seconds', () => {
  it('draws exactly once per live frame, with dt in seconds', () => {
    const { host, viewWebGPU } = makeHost(() => undefined);
    expect(runControllerFrame(host, 16.7)).toBe(true);
    expect(viewWebGPU.render).toHaveBeenCalledTimes(1);
    const dtSeconds = viewWebGPU.render.mock.calls[0]![0];
    expect(dtSeconds).toBeCloseTo(0.0167, 6);
  });

  it('never passes milliseconds: even a clamped 100 ms frame arrives as 0.1', () => {
    const { host, viewWebGPU } = makeHost(() => undefined);
    runControllerFrame(host, 6000); // tab was blurred; dt clamps to 100 ms
    expect(viewWebGPU.render).toHaveBeenCalledTimes(1);
    expect(viewWebGPU.render.mock.calls[0]![0]).toBeCloseTo(0.1, 9);
  });

  it('a hit-stop frame still draws (once), with the rules frozen', () => {
    const { host, stepper, viewWebGPU } = makeHost(() => undefined);
    host.hitStopFrames = 2;
    runControllerFrame(host, 16);
    expect(viewWebGPU.render).toHaveBeenCalledTimes(1);
    expect(viewWebGPU.render.mock.calls[0]![0]).toBeCloseTo(0.016, 6);
    expect(stepper.frame).toBe(0);
    expect(host.hitStopFrames).toBe(1);
  });

  it('draws after the rules step, so the frame shows this frame\'s state', () => {
    const order: string[] = [];
    const { host, stepper } = makeHost(() => order.push('render'));
    const advance = stepper.advance.bind(stepper);
    stepper.advance = () => {
      order.push('advance');
      return advance();
    };
    runControllerFrame(host, SIM_TICK_MS + 0.1);
    expect(order).toEqual(['advance', 'render']);
  });
});

describe('a throwing renderer does not freeze the match', () => {
  it('keeps stepping the rules through failing frames and does not stop the loop', () => {
    const report = vi.fn();
    vi.stubGlobal('reportError', report);
    const { host, stepper, onPresentationFatal } = makeHost(() => {
      throw new Error('boom');
    });
    let time = 0;
    for (let i = 0; i < MAX_CONSECUTIVE_PRESENTATION_FAILURES - 1; i++) {
      time += SIM_TICK_MS;
      expect(runControllerFrame(host, time), `frame ${i}`).toBe(true);
    }
    expect(stepper.frame).toBe(MAX_CONSECUTIVE_PRESENTATION_FAILURES - 1);
    expect(onPresentationFatal).not.toHaveBeenCalled();
    // Reported once for the streak, not once per frame.
    expect(report).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });

  it('a renderer that never recovers stops the match behind the fatal hook', () => {
    vi.stubGlobal('reportError', vi.fn());
    const { host, onPresentationFatal } = makeHost(() => {
      throw new Error('pipeline is invalid');
    });
    let time = 0;
    let last = true;
    for (let i = 0; i < MAX_CONSECUTIVE_PRESENTATION_FAILURES; i++) {
      time += SIM_TICK_MS;
      last = runControllerFrame(host, time);
    }
    expect(last).toBe(false);
    expect(host.isPlaying).toBe(false);
    expect(onPresentationFatal).toHaveBeenCalledTimes(1);
    expect((onPresentationFatal.mock.calls[0]![0] as Error).message).toBe('pipeline is invalid');
    vi.unstubAllGlobals();
  });

  it('a renderer that recovers resets the streak, so isolated failures are never fatal', () => {
    vi.stubGlobal('reportError', vi.fn());
    let n = 0;
    const { host, onPresentationFatal } = makeHost(() => {
      // Fail 29 frames, succeed once, repeat: never 30 in a row.
      if (++n % MAX_CONSECUTIVE_PRESENTATION_FAILURES !== 0) throw new Error('flaky');
    });
    let time = 0;
    for (let i = 0; i < MAX_CONSECUTIVE_PRESENTATION_FAILURES * 4; i++) {
      time += SIM_TICK_MS;
      expect(runControllerFrame(host, time)).toBe(true);
    }
    expect(onPresentationFatal).not.toHaveBeenCalled();
    expect(host.presentationFailures).toBeLessThan(MAX_CONSECUTIVE_PRESENTATION_FAILURES);
    vi.unstubAllGlobals();
  });
});
