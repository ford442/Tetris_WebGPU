import { describe, expect, it } from 'vitest';
import { DasArr, type DasArrMoves } from '../src/input/dasArr.js';
import { HeldActions } from '../src/input/heldActions.js';
import { DEFAULT_HANDLING, SOFT_DROP_INSTANT, type HandlingSettings } from '../src/input/handling.js';

const h = (over: Partial<HandlingSettings> = {}): HandlingSettings => ({ ...DEFAULT_HANDLING, ...over });

/** A board `room` cells wide on each side: a move succeeds until the room is used up. */
function rig(room = 100) {
  const calls = { left: 0, right: 0, down: 0 };
  const moved = { left: 0, right: 0, down: 0 };
  const left = { room, down: room };
  const moves: DasArrMoves = {
    left: () => { calls.left++; if (left.room <= 0) return false; left.room--; moved.left++; return true; },
    right: () => { calls.right++; moved.right++; return true; },
    down: () => { calls.down++; if (left.down <= 0) return false; left.down--; moved.down++; return true; },
  };
  return { calls, moved, moves };
}

describe('DasArr', () => {
  it('does not repeat before DAS, then shifts once at DAS', () => {
    const held = new HeldActions();
    const das = new DasArr();
    const { moved, moves } = rig();
    held.hold('k', 'left');
    das.press('left');
    for (let i = 0; i < 9; i++) das.update(10, held, h({ das: 100, arr: 50 }), moves, 1000);
    expect(moved.left).toBe(0);
    das.update(10, held, h({ das: 100, arr: 50 }), moves, 1000);
    expect(moved.left).toBe(1);
  });

  it('repeats every ARR ms after DAS', () => {
    const held = new HeldActions();
    const das = new DasArr();
    const { moved, moves } = rig();
    held.hold('k', 'left');
    das.press('left');
    for (let i = 0; i < 30; i++) das.update(10, held, h({ das: 100, arr: 50 }), moves, 1000); // 300 ms
    expect(moved.left).toBe(1 + 4); // at 100, then 150, 200, 250, 300
  });

  it('ARR 0 slides to the wall in the tick DAS completes', () => {
    const held = new HeldActions();
    const das = new DasArr();
    const { moved, moves } = rig(4);
    held.hold('k', 'left');
    das.press('left');
    for (let i = 0; i < 10; i++) das.update(10, held, h({ das: 100, arr: 0 }), moves, 1000);
    expect(moved.left).toBe(4);
  });

  it('maxMovesPerTick caps a slide (online lockstep sends one mask per frame)', () => {
    const held = new HeldActions();
    const das = new DasArr();
    const { calls, moves } = rig();
    held.hold('k', 'right');
    das.press('right');
    for (let i = 0; i < 12; i++) das.update(10, held, h({ das: 100, arr: 0 }), moves, 1000, { maxMovesPerTick: 1 });
    expect(calls.right).toBe(3); // ticks 10, 11, 12: one each
  });

  it('a faster ARR than the tick moves several cells in one tick', () => {
    const held = new HeldActions();
    const das = new DasArr();
    const { moved, moves } = rig();
    held.hold('k', 'left');
    das.press('left');
    das.update(100, held, h({ das: 100, arr: 10 }), moves, 1000);
    const before = moved.left;
    das.update(50, held, h({ das: 100, arr: 10 }), moves, 1000);
    expect(moved.left - before).toBe(5);
  });

  it('last input wins when both directions are held, and the other restarts its DAS when handed back', () => {
    const held = new HeldActions();
    const das = new DasArr();
    const { moved, moves } = rig();
    held.hold('l', 'left');
    das.press('left');
    held.hold('r', 'right');
    das.press('right');
    for (let i = 0; i < 12; i++) das.update(10, held, h({ das: 100, arr: 50 }), moves, 1000);
    expect(moved.left).toBe(0);
    expect(moved.right).toBeGreaterThan(0);

    held.release('r');
    das.release('right', held);
    expect(das.lastDirection).toBe('left');
    const rightBefore = moved.right;
    for (let i = 0; i < 9; i++) das.update(10, held, h({ das: 100, arr: 50 }), moves, 1000);
    expect(moved.left).toBe(0); // charging again from zero
    das.update(10, held, h({ das: 100, arr: 50 }), moves, 1000);
    expect(moved.left).toBe(1);
    expect(moved.right).toBe(rightBefore);
  });

  it('DAS cut delay holds a charged direction back after a lock, then resumes', () => {
    const held = new HeldActions();
    const das = new DasArr();
    const { moved, moves } = rig();
    held.hold('k', 'left');
    das.press('left');
    for (let i = 0; i < 12; i++) das.update(10, held, h({ das: 100, arr: 50 }), moves, 1000);
    const charged = moved.left;
    das.cut(60);
    for (let i = 0; i < 6; i++) das.update(10, held, h({ das: 100, arr: 50 }), moves, 1000);
    expect(moved.left).toBe(charged); // nothing moved the new piece
    for (let i = 0; i < 6; i++) das.update(10, held, h({ das: 100, arr: 50 }), moves, 1000);
    expect(moved.left).toBeGreaterThan(charged);
  });

  it('an uncharged direction keeps charging through the cut and fires when it ends', () => {
    const held = new HeldActions();
    const das = new DasArr();
    const { moved, moves } = rig();
    held.hold('k', 'left');
    das.press('left');
    das.cut(200);
    for (let i = 0; i < 20; i++) das.update(10, held, h({ das: 100, arr: 50 }), moves, 1000);
    expect(moved.left).toBe(0);
    das.update(10, held, h({ das: 100, arr: 50 }), moves, 1000);
    expect(moved.left).toBe(1);
  });

  it('instant soft drop falls to the floor in one tick', () => {
    const held = new HeldActions();
    const das = new DasArr();
    const { moved, moves } = rig(12);
    held.hold('k', 'down');
    das.update(16, held, h({ softDropFactor: SOFT_DROP_INSTANT }), moves, 1000);
    expect(moved.down).toBe(12);
  });

  it('a soft-drop factor drops at gravity × factor', () => {
    const held = new HeldActions();
    const das = new DasArr();
    const { moved, moves } = rig();
    held.hold('k', 'down');
    // gravity 1000 ms/row, factor 10 → a row per 100 ms
    for (let i = 0; i < 10; i++) das.update(50, held, h({ softDropFactor: 10 }), moves, 1000);
    expect(moved.down).toBe(5);
  });

  it('releasing clears the charge', () => {
    const held = new HeldActions();
    const das = new DasArr();
    const { moved, moves } = rig();
    held.hold('k', 'left');
    das.press('left');
    for (let i = 0; i < 8; i++) das.update(10, held, h({ das: 100, arr: 50 }), moves, 1000);
    held.release('k');
    das.release('left', held);
    das.update(10, held, h({ das: 100, arr: 50 }), moves, 1000);
    held.hold('k', 'left');
    das.press('left');
    for (let i = 0; i < 9; i++) das.update(10, held, h({ das: 100, arr: 50 }), moves, 1000);
    expect(moved.left).toBe(0);
  });
});

describe('HeldActions', () => {
  it('stays held while any control bound to the action is down', () => {
    const held = new HeldActions();
    held.hold('kb:KeyA', 'left');
    held.hold('gp0:dpadLeft', 'left');
    expect(held.release('kb:KeyA')).toBe('left');
    expect(held.isHeld('left')).toBe(true);
    held.release('gp0:dpadLeft');
    expect(held.isHeld('left')).toBe(false);
  });

  it('ignores a control that is already held (key auto-repeat) and unknown releases', () => {
    const held = new HeldActions();
    expect(held.hold('k', 'down')).toBe(true);
    expect(held.hold('k', 'down')).toBe(false);
    expect(held.release('nope')).toBeUndefined();
    expect(held.list()).toEqual(['down']);
  });

  it('releasePrefix drops one device (a pad unplugged) and clear drops everything', () => {
    const held = new HeldActions();
    held.hold('gp1:a', 'rotateCW');
    held.hold('gp1:dpadLeft', 'left');
    held.hold('kb:KeyX', 'rotateCW');
    expect(held.releasePrefix('gp1:').sort()).toEqual(['left', 'rotateCW']);
    expect(held.isHeld('rotateCW')).toBe(true);
    held.clear();
    expect(held.size).toBe(0);
  });
});
