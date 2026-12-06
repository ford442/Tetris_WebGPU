/**
 * Persisted input configuration. Codes are KeyboardEvent.code, not KeyboardEvent.key.
 * `inputKeyMap` builds each player's code -> action lookup. Solo can merge both player maps
 * to preserve existing secondary keys. Initialize from loadGameSettings().input and listen
 * for INPUT_SETTINGS_CHANGE_EVENT on window (CustomEvent<InputSettings>) after UI edits.
 * Clear held keys and repeat timers when updating a map. Soft-drop interval is the current
 * gravity interval divided by softDropFactor. Presets affect one player's timing; reset
 * restores both players' bindings and timings.
 */
export const INPUT_ACTIONS = ['left', 'right', 'down', 'rotateCW', 'rotateCCW', 'hardDrop', 'hold'] as const;
export type InputAction = typeof INPUT_ACTIONS[number];
export type InputPlayer = 'player1' | 'player2';
/** Window CustomEvent<InputSettings>, emitted after an input UI edit is persisted. */
export const INPUT_SETTINGS_CHANGE_EVENT = 'tetris-input-settings-changed';
export type InputBindings = Record<InputAction, string[]>;
export interface InputTiming {
  /** Initial horizontal auto-shift delay, in milliseconds. */
  dasMs: number;
  /** Horizontal repeat interval in milliseconds; 0 means instant repeat. */
  arrMs: number;
  /** Gravity interval divisor for soft drop (1–1000). */
  softDropFactor: number;
  /** Extra delay in milliseconds before auto-shift resumes after a piece spawns. */
  dasCutMs: number;
}
export interface PlayerInputSettings {
  bindings: InputBindings;
  timing: InputTiming;
}
export interface InputSettings {
  players: Record<InputPlayer, PlayerInputSettings>;
}
export type InputTimingPreset = 'default' | 'beginner' | 'fast';
export const INPUT_TIMING_PRESETS: Record<InputTimingPreset, Readonly<InputTiming>> = {
  default: { dasMs: 100, arrMs: 0, softDropFactor: 1000, dasCutMs: 0 },
  beginner: { dasMs: 170, arrMs: 50, softDropFactor: 20, dasCutMs: 0 },
  fast: { dasMs: 80, arrMs: 0, softDropFactor: 1000, dasCutMs: 0 },
};
export const INPUT_TIMING_LIMITS = {
  dasMs: { min: 0, max: 1000 },
  arrMs: { min: 0, max: 1000 },
  softDropFactor: { min: 1, max: 1000 },
  dasCutMs: { min: 0, max: 1000 },
} as const;
export const INPUT_PLAYERS: readonly InputPlayer[] = ['player1', 'player2'];
const RESERVED_CODES = new Set(['Escape', 'Enter', 'NumpadEnter', 'KeyH', 'KeyM']);
const MAX_BINDINGS = 8;

export function isBindableCode(code: string): boolean {
  return /^[A-Za-z][A-Za-z0-9]{0,31}$/.test(code) &&
    code !== 'Unidentified' && !RESERVED_CODES.has(code);
}

/** Fresh independent defaults, matching the existing local-versus keyboard maps. */
export function createDefaultInputSettings(): InputSettings {
  return {
    players: {
      player1: {
        bindings: {
          left: ['ArrowLeft'], right: ['ArrowRight'], down: ['ArrowDown'],
          rotateCW: ['KeyX'], rotateCCW: ['KeyZ'], hardDrop: ['ArrowUp', 'Space'],
          hold: ['KeyC', 'ShiftLeft', 'ShiftRight'],
        },
        timing: { ...INPUT_TIMING_PRESETS.default },
      },
      player2: {
        bindings: {
          left: ['KeyA'], right: ['KeyD'], down: ['KeyS'],
          rotateCW: ['KeyE', 'KeyL'], rotateCCW: ['KeyQ', 'KeyK'], hardDrop: ['KeyW'],
          hold: ['Tab'],
        },
        timing: { ...INPUT_TIMING_PRESETS.default },
      },
    },
  };
}

export interface BindingConflict {
  code: string;
  player: InputPlayer;
  action: InputAction;
}

/** Find a binding already using a code, including the other player. */
export function findBindingConflict(
  input: InputSettings, code: string, except?: { player: InputPlayer; action: InputAction; index: number },
): BindingConflict | undefined {
  for (const player of INPUT_PLAYERS) {
    for (const action of INPUT_ACTIONS) {
      const keys = input.players[player].bindings[action];
      for (let index = 0; index < keys.length; index++) {
        if (keys[index] === code && !(except?.player === player && except.action === action && except.index === index)) {
          return { code, player, action };
        }
      }
    }
  }
  return undefined;
}

/** Convert one player's bindings to the lookup shape used by keyboard controllers. */
export function inputKeyMap(player: PlayerInputSettings): Record<string, InputAction> {
  const map: Record<string, InputAction> = {};
  for (const action of INPUT_ACTIONS) {
    for (const code of player.bindings[action]) map[code] = action;
  }
  return map;
}

export function resetInputSettings(): InputSettings {
  return createDefaultInputSettings();
}

export function applyInputTimingPreset(input: InputSettings, player: InputPlayer, preset: InputTimingPreset): InputSettings {
  return {
    players: {
      ...input.players,
      [player]: { ...input.players[player], timing: { ...INPUT_TIMING_PRESETS[preset] } },
    },
  };
}

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

/** Parse older or malformed persisted values without sharing mutable defaults. */
export function parseInputSettings(raw: unknown): InputSettings {
  const defaults = createDefaultInputSettings();
  const input = createDefaultInputSettings();
  const players = object(object(raw).players);
  let validBindings = true;
  const seen = new Set<string>();
  for (const player of INPUT_PLAYERS) {
    const stored = object(players[player]);
    const bindings = object(stored.bindings);
    for (const action of INPUT_ACTIONS) {
      const keys = bindings[action] === undefined ? defaults.players[player].bindings[action] : bindings[action];
      if (!Array.isArray(keys) || keys.length > MAX_BINDINGS ||
          keys.some((key: unknown) => typeof key !== 'string' || !isBindableCode(key))) {
        validBindings = false;
        continue;
      }
      for (const key of keys as string[]) {
        if (seen.has(key)) validBindings = false;
        seen.add(key);
      }
      input.players[player].bindings[action] = [...keys] as string[];
    }
    const timing = object(stored.timing);
    for (const field of Object.keys(INPUT_TIMING_LIMITS) as (keyof InputTiming)[]) {
      const value = timing[field];
      const { min, max } = INPUT_TIMING_LIMITS[field];
      if (typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max) {
        input.players[player].timing[field] = value;
      }
    }
  }
  if (!validBindings) {
    for (const player of INPUT_PLAYERS) input.players[player].bindings = defaults.players[player].bindings;
  }
  return input;
}
