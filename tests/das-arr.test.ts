import { describe, expect, it, vi } from 'vitest';
import { processDasArrInput } from '../src/input/dasArr.js';

describe('configurable DAS and ARR', () => {
  it('uses the supplied timing and resolves opposing held directions', () => {
    const deps = {
      keys: { left: true, right: true },
      keyMap: { left: 'left', right: 'right' },
      actionTimers: { left: 0, right: 0, down: 0 },
      lastDirection: 'left' as const,
      timing: { dasMs: 100, arrMs: 25, softDropIntervalMs: 20 },
      moveLeft: vi.fn(),
      moveRight: vi.fn(),
      moveDown: vi.fn(() => true),
    };
    processDasArrInput(deps, 100);
    expect(deps.moveLeft).toHaveBeenCalledTimes(1);
    processDasArrInput(deps, 51);
    expect(deps.moveLeft).toHaveBeenCalledTimes(3);
    expect(deps.moveRight).not.toHaveBeenCalled();
    deps.keys.left = false;
    processDasArrInput(deps, 10);
    expect(deps.actionTimers.left).toBe(0);
  });

  it('caps soft-drop work and stops at a blocked cell', () => {
    const moveDown = vi.fn(() => false);
    processDasArrInput({
      keys: { down: true }, keyMap: { down: 'down' },
      actionTimers: { left: 0, right: 0, down: 0 }, lastDirection: null,
      timing: { dasMs: 0, arrMs: 0, softDropIntervalMs: 1 },
      moveLeft: vi.fn(), moveRight: vi.fn(), moveDown,
    }, 1000);
    expect(moveDown).toHaveBeenCalledTimes(1);
  });

  it('moves to the wall in one tick when ARR is zero', () => {
    let column = 4;
    processDasArrInput({
      keys: { left: true }, keyMap: { left: 'left' },
      actionTimers: { left: 100, right: 0, down: 0 }, lastDirection: 'left',
      timing: { dasMs: 100, arrMs: 0, softDropIntervalMs: 1 },
      moveLeft: () => { if (column === 0) return false; column--; return true; },
      moveRight: vi.fn(), moveDown: vi.fn(() => true),
    }, 17);
    expect(column).toBe(0);
  });

  it('bounds catch-up for very small repeat intervals', () => {
    const moveLeft = vi.fn();
    processDasArrInput({
      keys: { left: true }, keyMap: { left: 'left' },
      actionTimers: { left: 0, right: 0, down: 0 }, lastDirection: 'left',
      timing: { dasMs: 0, arrMs: 1e-300, softDropIntervalMs: 1 },
      moveLeft, moveRight: vi.fn(), moveDown: vi.fn(() => true),
    }, 17);
    expect(moveLeft).toHaveBeenCalledTimes(10);
  });
});
