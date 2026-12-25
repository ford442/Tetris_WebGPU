/**
 * The persisted slice of GameSettings that owns input: key bindings, handling, gamepad options.
 * Parsed defensively — localStorage is user-editable and older builds wrote none of it.
 */

import type { PlayerIndex } from './actions.js';
import {
  cloneSet,
  defaultBindingSet,
  parseBindingSet,
  type BindingSet,
} from './bindings.js';
import {
  cloneHandling,
  DEFAULT_HANDLING,
  parseHandling,
  type HandlingSettings,
} from './handling.js';
import { DEFAULT_STICK_DEADZONE, STICK_DEADZONE_RANGE } from './gamepadMap.js';

export interface GamepadSettings {
  /** Left-stick deadzone, 0.1–0.9. */
  deadzone: number;
  /** Vibrate on line clears and hard drops (pads with a `vibrationActuator`). */
  rumble: boolean;
  /** Which local player a pad (by its `id` string) prefers, for versus. Unlisted pads take the first free slot. */
  players: Record<string, PlayerIndex>;
}

export interface ControlSettings {
  bindings: BindingSet;
  /** Per local player: P1 also covers single-player. */
  handling: [HandlingSettings, HandlingSettings];
  gamepad: GamepadSettings;
  /** Show held / pressed actions on screen. */
  showInputDisplay: boolean;
}

const MAX_PAD_PREFERENCES = 16;
const MAX_PAD_ID_LENGTH = 200;

export function defaultControlSettings(): ControlSettings {
  return {
    bindings: defaultBindingSet(),
    handling: [cloneHandling(DEFAULT_HANDLING), cloneHandling(DEFAULT_HANDLING)],
    gamepad: { deadzone: DEFAULT_STICK_DEADZONE, rumble: true, players: {} },
    showInputDisplay: false,
  };
}

export function cloneControlSettings(c: ControlSettings): ControlSettings {
  return {
    bindings: cloneSet(c.bindings),
    handling: [cloneHandling(c.handling[0]), cloneHandling(c.handling[1])],
    gamepad: { deadzone: c.gamepad.deadzone, rumble: c.gamepad.rumble, players: { ...c.gamepad.players } },
    showInputDisplay: c.showInputDisplay,
  };
}

function parseGamepad(raw: unknown, fallback: GamepadSettings): GamepadSettings {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const dz = typeof o.deadzone === 'number' && Number.isFinite(o.deadzone)
    ? Math.min(STICK_DEADZONE_RANGE.max, Math.max(STICK_DEADZONE_RANGE.min, o.deadzone))
    : fallback.deadzone;
  const players: Record<string, PlayerIndex> = {};
  const rawPlayers = o.players && typeof o.players === 'object' ? (o.players as Record<string, unknown>) : null;
  if (rawPlayers) {
    for (const [id, p] of Object.entries(rawPlayers)) {
      if (Object.keys(players).length >= MAX_PAD_PREFERENCES) break;
      if ((p === 0 || p === 1) && id.length > 0 && id.length <= MAX_PAD_ID_LENGTH) players[id] = p;
    }
  } else {
    Object.assign(players, fallback.players);
  }
  return {
    deadzone: dz,
    rumble: typeof o.rumble === 'boolean' ? o.rumble : fallback.rumble,
    players,
  };
}

/** Validate stored control settings; anything absent or malformed falls back to `fallback`. */
export function parseControlSettings(
  raw: unknown,
  fallback: ControlSettings = defaultControlSettings(),
): ControlSettings {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const handling = Array.isArray(o.handling) ? o.handling : [];
  return {
    bindings: parseBindingSet(o.bindings, fallback.bindings),
    handling: [
      parseHandling(handling[0], fallback.handling[0]),
      parseHandling(handling[1], fallback.handling[1]),
    ],
    gamepad: parseGamepad(o.gamepad, fallback.gamepad),
    showInputDisplay: typeof o.showInputDisplay === 'boolean' ? o.showInputDisplay : fallback.showInputDisplay,
  };
}
