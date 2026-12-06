/**
 * Gamepad → menu intents, as a pure edge/auto-repeat tracker (time injected, no DOM). The DOM side
 * (`menuNav.ts`) turns intents into focus moves and clicks.
 */

import type { PadControl } from './gamepadMap.js';

export type MenuIntent = 'up' | 'down' | 'left' | 'right' | 'confirm' | 'back' | 'start';

const DIRECTION_CONTROLS: Readonly<Record<MenuIntent, readonly PadControl[]>> = {
  up: ['dpadUp', 'stickUp'],
  down: ['dpadDown', 'stickDown'],
  left: ['dpadLeft', 'stickLeft'],
  right: ['dpadRight', 'stickRight'],
  confirm: ['a'],
  back: ['b'],
  start: ['start'],
};

const REPEATING: ReadonlySet<MenuIntent> = new Set(['up', 'down', 'left', 'right']);
const INTENTS = Object.keys(DIRECTION_CONTROLS) as MenuIntent[];

export const MENU_REPEAT_DELAY_MS = 400;
export const MENU_REPEAT_INTERVAL_MS = 110;

export class MenuIntentTracker {
  /** When each held intent fires next (ms). Absent = not held. */
  private readonly nextFire = new Map<MenuIntent, number>();

  /** Feed the union of every pad's controls once per frame; returns intents to act on now. */
  update(controls: ReadonlySet<PadControl>, nowMs: number): MenuIntent[] {
    const fired: MenuIntent[] = [];
    for (const intent of INTENTS) {
      const down = DIRECTION_CONTROLS[intent].some((c) => controls.has(c));
      const due = this.nextFire.get(intent);
      if (!down) {
        this.nextFire.delete(intent);
      } else if (due === undefined) {
        fired.push(intent);
        this.nextFire.set(intent, nowMs + MENU_REPEAT_DELAY_MS);
      } else if (REPEATING.has(intent) && nowMs >= due) {
        fired.push(intent);
        this.nextFire.set(intent, nowMs + MENU_REPEAT_INTERVAL_MS);
      }
    }
    return fired;
  }

  reset(): void {
    this.nextFire.clear();
  }
}
