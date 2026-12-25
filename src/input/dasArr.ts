import { INPUT_CONFIG } from '../config/gameConfig.js';

export type DasAction = 'left' | 'right' | 'down';

export interface DasArrTiming {
  dasMs: number;
  arrMs: number;
  softDropIntervalMs: number;
}

export interface DasArrDeps {
  keys: Record<string, boolean>;
  keyMap: Record<string, DasAction | string>;
  actionTimers: Record<DasAction, number>;
  lastDirection: 'left' | 'right' | null;
  timing?: DasArrTiming;
  moveLeft(): boolean | void;
  moveRight(): boolean | void;
  moveDown(): boolean;
  onDasMove?(x: number, y: number): void;
/**
 * Auto-repeat engine: turns held directions into moves according to {@link HandlingSettings}.
 * One instance per local board. It is sampled once per fixed sim tick, reads the held set in O(1)
 * and only ever calls `moves.left/right/down` — it never touches the game, so replays (which store
 * the resulting presses, not the handling) are independent of every value here.
 */

import type { Action, RepeatAction } from './actions.js';
import type { HeldActions } from './heldActions.js';
import { softDropIntervalMs, type HandlingSettings } from './handling.js';

/** A move returns true when the piece actually moved (false at a wall / floor). */
export interface DasArrMoves {
  left(): boolean;
  right(): boolean;
  down(): boolean;
}

export interface DasArrOptions {
  /**
   * Most moves per direction per tick. Local boards slide to the wall in one tick (ARR 0); the
   * online lockstep ORs one mask per frame, so it asks for 1.
   */
  maxMovesPerTick?: number;
}

export function processDasArrInput(deps: DasArrDeps, dt: number): void {
  const { dasMs: das, arrMs: arr, softDropIntervalMs: softDrop } = deps.timing ?? {
    dasMs: INPUT_CONFIG.DAS,
    arrMs: INPUT_CONFIG.ARR,
    softDropIntervalMs: INPUT_CONFIG.SOFT_DROP_SPEED,
  };
  let leftHeld = false;
  let rightHeld = false;
  let downHeld = false;
  for (const key in deps.keys) {
    if (!deps.keys[key]) continue;
    switch (deps.keyMap[key]) {
      case 'left': leftHeld = true; break;
      case 'right': rightHeld = true; break;
      case 'down': downHeld = true; break;
    }
  }
  let moveLeft = leftHeld;
  let moveRight = rightHeld;
/** More than the board is wide / tall: a slide always reaches the wall or floor. */
const SLIDE_CAP = 22;

type Horizontal = 'left' | 'right';

export class DasArr {
  /** ms each repeat action has been held (sideways: toward DAS, then between repeats). */
  readonly timers: Record<RepeatAction, number> = { left: 0, right: 0, down: 0 };
  /** Last horizontal direction pressed — wins when both are held (SOCD: last input priority). */
  lastDirection: Horizontal | null = null;
  private readonly charged: Record<Horizontal, boolean> = { left: false, right: false };
  private cutMs = 0;

  /** A fresh press of `action` (not auto-repeat): restart its charge, and take the SOCD lead. */
  press(action: Action): void {
    if (action === 'left' || action === 'right') {
      this.lastDirection = action;
      this.timers[action] = 0;
      this.charged[action] = false;
    } else if (action === 'down') {
      this.timers.down = 0;
    }
  }

  if (moveLeft) {
    deps.actionTimers.left += dt;
    if (deps.actionTimers.left >= das) {
      if (arr === 0) {
        for (let i = 0; i < 10; i++) {
          if (deps.moveLeft() === false) break;
        }
        deps.actionTimers.left = das;
      } else {
        let steps = 0;
        while (deps.actionTimers.left >= das && steps++ < 10) {
          deps.moveLeft();
          deps.actionTimers.left -= arr;
        }
        if (deps.actionTimers.left >= das) deps.actionTimers.left = das - arr;
      }
    }
  } else if (moveRight) {
    deps.actionTimers.right += dt;
    if (deps.actionTimers.right >= das) {
      if (arr === 0) {
        for (let i = 0; i < 10; i++) {
          if (deps.moveRight() === false) break;
        }
        deps.actionTimers.right = das;
      } else {
        let steps = 0;
        while (deps.actionTimers.right >= das && steps++ < 10) {
          deps.moveRight();
          deps.actionTimers.right -= arr;
        }
        if (deps.actionTimers.right >= das) deps.actionTimers.right = das - arr;
      }
    }
  }

  if (!leftHeld) {
    deps.actionTimers.left = 0;
  }
  if (!rightHeld) {
    deps.actionTimers.right = 0;
  }

  if (downHeld) {
    deps.actionTimers.down += dt;
    if (deps.actionTimers.down > softDrop) {
      let steps = Math.floor(deps.actionTimers.down / softDrop);
      deps.actionTimers.down %= softDrop;
      if (steps > 22) steps = 22;

      for (let i = 0; i < steps; i++) {
        if (!deps.moveDown()) {
          break;
        }
  /** `action` was released: hand the lead to the opposite direction if it is still held. */
  release(action: Action, held: HeldActions): void {
    if (action === 'left' && this.lastDirection === 'left') {
      this.lastDirection = held.isHeld('right') ? 'right' : null;
    } else if (action === 'right' && this.lastDirection === 'right') {
      this.lastDirection = held.isHeld('left') ? 'left' : null;
    }
  }

  /** A piece locked: hold held directions back for `ms` (DAS cut delay). */
  cut(ms: number): void {
    this.cutMs = Math.max(this.cutMs, ms);
  }

  reset(): void {
    this.timers.left = this.timers.right = this.timers.down = 0;
    this.charged.left = this.charged.right = false;
    this.lastDirection = null;
    this.cutMs = 0;
  }

  /** Advance `dtMs` of held time and fire the moves due. `gravityMs` is the current ms-per-row. */
  update(
    dtMs: number,
    held: HeldActions,
    handling: HandlingSettings,
    moves: DasArrMoves,
    gravityMs: number,
    options: DasArrOptions = {},
  ): void {
    const maxMoves = options.maxMovesPerTick ?? SLIDE_CAP;
    const cutting = this.cutMs > 0;
    if (cutting) this.cutMs = Math.max(0, this.cutMs - dtMs);

    let active: Horizontal | null = null;
    const l = held.isHeld('left');
    const r = held.isHeld('right');
    if (l && r) active = this.lastDirection === 'left' ? 'left' : 'right';
    else if (l) active = 'left';
    else if (r) active = 'right';

    for (const dir of ['left', 'right'] as const) {
      if (dir !== active) {
        this.timers[dir] = 0;
        this.charged[dir] = false;
      }
    }
    if (active) this.repeatHorizontal(active, dtMs, handling, moves, cutting, maxMoves);

    this.repeatSoftDrop(dtMs, held, handling, moves, gravityMs, maxMoves);
  }

  private repeatHorizontal(
    dir: Horizontal,
    dtMs: number,
    h: HandlingSettings,
    moves: DasArrMoves,
    cutting: boolean,
    maxMoves: number,
  ): void {
    const move = moves[dir];
    let t = this.timers[dir] + dtMs;

    if (cutting) {
      // The charge is kept (a held key is not forgotten) but nothing shifts the new piece yet.
      this.timers[dir] = this.charged[dir] ? 0 : Math.min(t, h.das);
      return;
    }

    let n = 0;
    if (!this.charged[dir]) {
      if (t < h.das) {
        this.timers[dir] = t;
        return;
      }
      this.charged[dir] = true;
      t -= h.das;
      move();
      n = 1;
    }

    if (h.arr === 0) {
      // Slide: keep going until the wall stops the piece (or this tick's cap).
      while (n < maxMoves && move()) n++;
      this.timers[dir] = 0;
      return;
    }
    while (t >= h.arr && n < maxMoves) {
      move();
      n++;
      t -= h.arr;
    }
    // A backlog beyond this tick's cap is dropped, not carried into the next tick.
    this.timers[dir] = t >= h.arr ? t % h.arr : t;
  }

  private repeatSoftDrop(
    dtMs: number,
    held: HeldActions,
    h: HandlingSettings,
    moves: DasArrMoves,
    gravityMs: number,
    maxMoves: number,
  ): void {
    if (!held.isHeld('down')) {
      this.timers.down = 0;
      return;
    }
    const interval = softDropIntervalMs(h, gravityMs);
    if (interval === 0) {
      for (let i = 0; i < maxMoves; i++) if (!moves.down()) break;
      this.timers.down = 0;
      return;
    }
    this.timers.down += dtMs;
    let steps = Math.min(Math.floor(this.timers.down / interval), maxMoves);
    this.timers.down %= interval;
    while (steps-- > 0) if (!moves.down()) break;
  }
}
