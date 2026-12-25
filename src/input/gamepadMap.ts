/**
 * Standard-mapping gamepad → logical actions, as pure functions over a plain snapshot (so tests
 * need no `navigator.getGamepads`). Layout is the W3C "standard" mapping: indices below.
 */

import type { Action } from './actions.js';

/** The slice of a `Gamepad` we read. A real `Gamepad` satisfies it structurally. */
export interface PadSnapshot {
  index: number;
  id: string;
  connected: boolean;
  mapping: string;
  buttons: ReadonlyArray<{ pressed: boolean; value: number }>;
  axes: ReadonlyArray<number>;
}

/** Digital controls a pad can press. Stick directions are derived from the left stick. */
export type PadControl =
  | 'a' | 'b' | 'x' | 'y'
  | 'lb' | 'rb' | 'lt' | 'rt'
  | 'back' | 'start'
  | 'dpadUp' | 'dpadDown' | 'dpadLeft' | 'dpadRight'
  | 'stickLeft' | 'stickRight' | 'stickUp' | 'stickDown';

/** Standard-mapping `buttons[]` index for each button control. */
export const PAD_BUTTON_INDEX: Readonly<Partial<Record<PadControl, number>>> = {
  a: 0, b: 1, x: 2, y: 3,
  lb: 4, rb: 5, lt: 6, rt: 7,
  back: 8, start: 9,
  dpadUp: 12, dpadDown: 13, dpadLeft: 14, dpadRight: 15,
};

/** What each control does in play. `start` is the pause command, handled separately. */
export const PAD_ACTIONS: Readonly<Partial<Record<PadControl, Action>>> = {
  dpadLeft: 'left',
  dpadRight: 'right',
  dpadDown: 'down',
  dpadUp: 'hardDrop',
  stickLeft: 'left',
  stickRight: 'right',
  stickDown: 'down',
  a: 'rotateCW',
  b: 'rotateCCW',
  x: 'rotateCCW',
  y: 'hold',
  rb: 'rotateCW',
  lb: 'rotateCCW',
  lt: 'hold',
  rt: 'hardDrop',
};

export const PAD_CONTROL_LABELS: Record<PadControl, string> = {
  a: 'A', b: 'B', x: 'X', y: 'Y',
  lb: 'LB', rb: 'RB', lt: 'LT', rt: 'RT',
  back: 'Back', start: 'Start',
  dpadUp: 'D-pad ↑', dpadDown: 'D-pad ↓', dpadLeft: 'D-pad ←', dpadRight: 'D-pad →',
  stickLeft: 'Stick ←', stickRight: 'Stick →', stickUp: 'Stick ↑', stickDown: 'Stick ↓',
};

export const DEFAULT_STICK_DEADZONE = 0.4;
export const STICK_DEADZONE_RANGE = { min: 0.1, max: 0.9, step: 0.05 } as const;
/** A stick must fall to this fraction of the deadzone to release (hysteresis: no flutter at the edge). */
const STICK_RELEASE_RATIO = 0.8;

const BUTTON_CONTROLS = Object.keys(PAD_BUTTON_INDEX) as PadControl[];

/** True for pads whose `buttons[]` / `axes[]` follow the standard layout we map. */
export function isStandardPad(pad: Pick<PadSnapshot, 'mapping' | 'connected'>): boolean {
  return pad.connected && pad.mapping === 'standard';
}

/**
 * Controls pressed on `pad` right now. `previous` (the last result) supplies stick hysteresis.
 * Radial deadzone on the left stick: a direction counts only when the stick is pushed past the
 * deadzone *and* mostly that way, so a diagonal flick does not fire two directions at once.
 */
export function readPadControls(
  pad: PadSnapshot,
  deadzone: number,
  previous: ReadonlySet<PadControl> = new Set(),
): Set<PadControl> {
  const out = new Set<PadControl>();
  for (const control of BUTTON_CONTROLS) {
    const idx = PAD_BUTTON_INDEX[control]!;
    const b = pad.buttons[idx];
    if (b && (b.pressed || b.value > 0.5)) out.add(control);
  }

  const x = finite(pad.axes[0]);
  const y = finite(pad.axes[1]);
  const mag = Math.hypot(x, y);
  const anyStick = previous.has('stickLeft') || previous.has('stickRight') || previous.has('stickUp') || previous.has('stickDown');
  const threshold = anyStick ? deadzone * STICK_RELEASE_RATIO : deadzone;
  if (mag > threshold) {
    // Dominant axis only, so a diagonal flick fires one direction. Stick-up drives menus only: in
    // play it maps to no action (an accidental hard drop is worse than a missing one).
    if (Math.abs(x) >= Math.abs(y)) out.add(x < 0 ? 'stickLeft' : 'stickRight');
    else out.add(y > 0 ? 'stickDown' : 'stickUp');
  }
  return out;
}

function finite(v: number | undefined): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

/** Actions a set of controls holds (a stick and a D-pad direction collapse into one). */
export function actionsOf(controls: ReadonlySet<PadControl>): Set<Action> {
  const out = new Set<Action>();
  for (const c of controls) {
    const a = PAD_ACTIONS[c];
    if (a) out.add(a);
  }
  return out;
}

/** Any button / direction down — a pad "wakes up" (and joins a player slot) on its first press. */
export function isPadActive(controls: ReadonlySet<PadControl>): boolean {
  return controls.size > 0;
}
