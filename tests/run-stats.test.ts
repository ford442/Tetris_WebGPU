import { describe, expect, it } from 'vitest';
import { RunStats } from '../src/game/runStats.js';

describe('run statistics', () => {
  it('counts input presses per locked piece and resets between runs', () => {
    const stats = new RunStats();
    expect(stats.snapshot().keysPerPiece).toBe(0);
    stats.recordInput();
    stats.recordInput();
    stats.recordInput();
    stats.onPieceLocked();
    stats.onPieceLocked();
    stats.tick(1000);
    expect(stats.snapshot()).toMatchObject({ inputs: 3, keysPerPiece: 1.5, pps: 2 });
    stats.reset();
    expect(stats.snapshot()).toMatchObject({ inputs: 0, keysPerPiece: 0, pps: 0 });
  });
});
