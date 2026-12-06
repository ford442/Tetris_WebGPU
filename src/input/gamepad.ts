import type { Action } from '../controller/keyboard.js';
import type { InputSink, InputSource, InputTransition } from './inputSource.js';

export const GAMEPAD_ACTIONS: readonly Action[] = [
  'left', 'right', 'down', 'rotateCW', 'rotateCCW', 'hardDrop', 'hold',
];
export const GAMEPAD_KEY_MAP: Record<string, Action> = Object.fromEntries(
  GAMEPAD_ACTIONS.map((action) => [`Gamepad:${action}`, action]),
);

const DEADZONE = 0.5;
const PAUSE = 1 << 7;
const UP = 1 << 8;
const CONFIRM = 1 << 9;
const BACK = 1 << 10;

export interface GamepadSample {
  held: number;
  pressed: number;
  released: number;
}

/** Translate one already-polled slot into the same transitions used by event-driven sources. */
export class GamepadActionSource implements InputSource {
  private sample: GamepadSample = { held: 0, pressed: 0, released: 0 };
  private readonly transitions = GAMEPAD_ACTIONS.map((action) => {
    const code = `Gamepad:${action}`;
    return {
      release: { action, code, kind: 'release' },
      press: { action, code, kind: 'press' },
      sync: { action, code, kind: 'sync' },
    } satisfies Record<string, InputTransition>;
  });

  setSample(sample: GamepadSample): void {
    this.sample = sample;
  }

  read(sink: InputSink): void {
    for (let i = 0; i < GAMEPAD_ACTIONS.length; i++) {
      const action = GAMEPAD_ACTIONS[i]!;
      const transitions = this.transitions[i]!;
      const bit = 1 << i;
      if ((!(this.sample.held & bit) || (this.sample.released & bit)) &&
          sink(transitions.release) === false) return;
      if (this.sample.pressed & bit) {
        if (sink(transitions.press) === false) return;
      } else if ((this.sample.held & bit) && (action === 'left' || action === 'right' || action === 'down')) {
        if (sink(transitions.sync) === false) return;
      }
    }
  }
}

export function gamepadActionBit(action: Action): number {
  return 1 << GAMEPAD_ACTIONS.indexOf(action);
}

export const GAMEPAD_MENU = { pause: PAUSE, up: UP, confirm: CONFIRM, back: BACK };

function readMask(pad: Gamepad): number {
  const button = (index: number) => !!pad.buttons[index]?.pressed;
  const x = pad.axes[0] ?? 0;
  const y = pad.axes[1] ?? 0;
  let mask = 0;
  if (button(14) || x < -DEADZONE) mask |= gamepadActionBit('left');
  if (button(15) || x > DEADZONE) mask |= gamepadActionBit('right');
  if (button(13) || y > DEADZONE) mask |= gamepadActionBit('down');
  if (button(0)) mask |= gamepadActionBit('rotateCW') | CONFIRM;
  if (button(1)) mask |= gamepadActionBit('rotateCCW') | BACK;
  if (button(12)) mask |= gamepadActionBit('hardDrop') | UP;
  if (button(4) || button(5)) mask |= gamepadActionBit('hold');
  if (button(9)) mask |= PAUSE;
  return mask;
}

/** Stable slot ownership: disconnection frees only that slot, never moves the other player. */
export class GamepadInput {
  private slots: [number | null, number | null] = [null, null];
  private ids: [string | null, string | null] = [null, null];
  private previous: [number, number] = [0, 0];

  poll(): [GamepadSample, GamepadSample] {
    let pads: readonly (Gamepad | null)[] = [];
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.getGamepads === 'function') {
        pads = Array.from(navigator.getGamepads());
      }
    } catch {
      // Some browsers reject Gamepad API access.
    }
    const connected = pads.filter((pad): pad is Gamepad =>
      !!pad && pad.connected && pad.mapping === 'standard');
    const released = [0, 0];
    for (let i = 0; i < 2; i++) {
      const pad = connected.find((candidate) => candidate.index === this.slots[i] && candidate.id === this.ids[i]);
      if (this.slots[i] !== null && !pad) {
        released[i] = this.previous[i]!;
        this.slots[i] = null;
        this.ids[i] = null;
        this.previous[i] = 0;
      }
    }
    for (const pad of connected) {
      if (this.slots.includes(pad.index)) continue;
      const slot = this.slots.indexOf(null);
      if (slot < 0) break;
      this.slots[slot] = pad.index;
      this.ids[slot] = pad.id;
    }
    return ([0, 1] as const).map((i) => {
      const pad = connected.find((candidate) => candidate.index === this.slots[i]);
      const held = pad ? readMask(pad) : 0;
      const previous = this.previous[i];
      this.previous[i] = held;
      return { held, pressed: held & ~previous, released: (previous & ~held) | released[i]! };
    }) as [GamepadSample, GamepadSample];
  }
}

/** Gameplay and the idle/menu loop share edges, preventing held buttons firing on transitions. */
export const gamepadInput = new GamepadInput();
