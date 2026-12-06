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
}

export function isActionPressed(
  action: string,
  keys: Record<string, boolean>,
  keyMap: Record<string, string>,
): boolean {
  for (const key in keys) {
    if (keys[key] && keyMap[key] === action) {
      return true;
    }
  }
  return false;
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

  if (moveLeft && moveRight) {
    if (deps.lastDirection === 'left') {
      moveRight = false;
    } else {
      moveLeft = false;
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
      }
    }
  } else {
    deps.actionTimers.down = 0;
  }
}
