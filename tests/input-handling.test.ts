import { describe, expect, it } from 'vitest';
import { applyDasCut, repeatTiming } from '../src/input/handling.js';
import { INPUT_TIMING_PRESETS } from '../src/settings/inputSettings.js';

describe('handling configuration', () => {
  it('scales soft drop with gravity', () => {
    expect(repeatTiming(INPUT_TIMING_PRESETS.default, 1).softDropIntervalMs).toBe(1);
    expect(repeatTiming({ ...INPUT_TIMING_PRESETS.default, softDropFactor: 20 }, 1).softDropIntervalMs).toBe(50);
    expect(repeatTiming({ ...INPUT_TIMING_PRESETS.default, softDropFactor: 20 }, 2).softDropIntervalMs).toBe(42.5);
  });

  it('limits charged DAS after a spawn without increasing an uncharged timer', () => {
    const timers = { left: 100, right: 10, down: 3 };
    applyDasCut(timers, { ...INPUT_TIMING_PRESETS.default, dasCutMs: 30 });
    expect(timers).toEqual({ left: 70, right: 10, down: 3 });
    applyDasCut(timers, { ...INPUT_TIMING_PRESETS.default, dasCutMs: 0 });
    expect(timers.left).toBe(70);
  });
});
