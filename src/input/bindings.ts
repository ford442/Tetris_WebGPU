/**
 * Keyboard bindings: `KeyboardEvent.code` (physical key, layout independent) → logical action,
 * per local player. Pure data and pure functions — the rebinding UI, persistence and the keyboard
 * source all share these, and the tests drive them without a DOM.
 */

import { ACTIONS, PLAYER_COUNT, type Action, type PlayerIndex } from './actions.js';

/** Every action's keys. An empty list means the action is deliberately unbound. */
export type Bindings = Record<Action, string[]>;
/** One {@link Bindings} per local player slot. */
export type BindingSet = [Bindings, Bindings];

export const MAX_KEYS_PER_ACTION = 4;
const MAX_CODE_LENGTH = 32;

/** Keys the game itself owns: pause (Esc/Enter), hint (H) and the dev camera (M). */
export const RESERVED_CODES: ReadonlySet<string> = new Set([
  'Escape',
  'Enter',
  'NumpadEnter',
  'KeyH',
  'KeyM',
]);

/** P1: arrows + Space / C / X / Z. P2: WASD + Q / E / K / L + Tab. (Solo play listens to both.) */
export const DEFAULT_BINDINGS: Readonly<[Readonly<Bindings>, Readonly<Bindings>]> = [
  {
    left: ['ArrowLeft'],
    right: ['ArrowRight'],
    down: ['ArrowDown'],
    rotateCW: ['KeyX'],
    rotateCCW: ['KeyZ'],
    hardDrop: ['Space', 'ArrowUp'],
    hold: ['KeyC', 'ShiftLeft', 'ShiftRight'],
  },
  {
    left: ['KeyA'],
    right: ['KeyD'],
    down: ['KeyS'],
    rotateCW: ['KeyE', 'KeyL'],
    rotateCCW: ['KeyQ', 'KeyK'],
    hardDrop: ['KeyW'],
    hold: ['Tab'],
  },
];

export function cloneBindings(b: Readonly<Bindings>): Bindings {
  const out = {} as Bindings;
  for (const a of ACTIONS) out[a] = [...b[a]];
  return out;
}

export function defaultBindingSet(): BindingSet {
  return [cloneBindings(DEFAULT_BINDINGS[0]), cloneBindings(DEFAULT_BINDINGS[1])];
}

export interface BindingOwner {
  player: PlayerIndex;
  action: Action;
}

/** Who has `code` bound (first owner in P1→P2, canonical action order), or null. */
export function findBindingOwner(set: Readonly<BindingSet>, code: string): BindingOwner | null {
  for (let p = 0; p < PLAYER_COUNT; p++) {
    for (const action of ACTIONS) {
      if (set[p]![action].includes(code)) return { player: p as PlayerIndex, action };
    }
  }
  return null;
}

export type BindResult =
  | { ok: true; set: BindingSet; replaced: BindingOwner | null }
  | { ok: false; reason: 'reserved' | 'full' | 'conflict' | 'invalid'; conflict?: BindingOwner };

function withoutCode(b: Bindings, code: string): Bindings {
  const out = {} as Bindings;
  for (const a of ACTIONS) out[a] = b[a].filter((c) => c !== code);
  return out;
}

/**
 * Add `code` to `player`'s `action`. A key can drive only one action on one player, so a key that is
 * already bound elsewhere is a conflict: refused, unless `replace` moves it here (the owner loses it).
 */
export function bindKey(
  set: Readonly<BindingSet>,
  player: PlayerIndex,
  action: Action,
  code: string,
  options: { replace?: boolean } = {},
): BindResult {
  if (!isValidCode(code)) return { ok: false, reason: 'invalid' };
  if (RESERVED_CODES.has(code)) return { ok: false, reason: 'reserved' };

  const owner = findBindingOwner(set, code);
  if (owner && owner.player === player && owner.action === action) {
    return { ok: true, set: cloneSet(set), replaced: null }; // already there
  }
  if (owner && !options.replace) return { ok: false, reason: 'conflict', conflict: owner };
  if (set[player]![action].length >= MAX_KEYS_PER_ACTION) return { ok: false, reason: 'full' };

  const next: BindingSet = [cloneBindings(set[0]), cloneBindings(set[1])];
  if (owner) next[owner.player] = withoutCode(next[owner.player], code);
  next[player][action].push(code);
  return { ok: true, set: next, replaced: owner };
}

export function unbindKey(
  set: Readonly<BindingSet>,
  player: PlayerIndex,
  action: Action,
  code: string,
): BindingSet {
  const next: BindingSet = [cloneBindings(set[0]), cloneBindings(set[1])];
  next[player][action] = next[player][action].filter((c) => c !== code);
  return next;
}

/** Defaults for one player, or both when `player` is omitted. Keys the other player now uses are kept theirs. */
export function resetBindings(set: Readonly<BindingSet>, player?: PlayerIndex): BindingSet {
  const defaults = defaultBindingSet();
  if (player === undefined) return defaults;
  const next: BindingSet = [cloneBindings(set[0]), cloneBindings(set[1])];
  const other = (1 - player) as PlayerIndex;
  const otherKeys = new Set<string>();
  for (const a of ACTIONS) for (const c of next[other][a]) otherKeys.add(c);
  const fresh = defaults[player];
  for (const a of ACTIONS) fresh[a] = fresh[a].filter((c) => !otherKeys.has(c));
  next[player] = fresh;
  return next;
}

export function bindingsAreDefault(set: Readonly<BindingSet>, player?: PlayerIndex): boolean {
  const players = player === undefined ? [0, 1] : [player];
  for (const p of players) {
    for (const a of ACTIONS) {
      const mine = set[p]![a];
      const def = DEFAULT_BINDINGS[p]![a];
      if (mine.length !== def.length || mine.some((c, i) => c !== def[i])) return false;
    }
  }
  return true;
}

export function cloneSet(set: Readonly<BindingSet>): BindingSet {
  return [cloneBindings(set[0]), cloneBindings(set[1])];
}

function isValidCode(code: unknown): code is string {
  return typeof code === 'string' && code.length > 0 && code.length <= MAX_CODE_LENGTH && /^[A-Za-z0-9_+.-]+$/.test(code);
}

/**
 * Validate stored bindings (untrusted JSON). An action missing from the data keeps its default; a
 * present list — even empty — is the player's choice. Reserved, malformed and duplicated keys (a
 * code may drive one action on one player) are dropped, first owner wins.
 */
export function parseBindingSet(raw: unknown, fallback: Readonly<BindingSet> = DEFAULT_BINDINGS): BindingSet {
  const arr: unknown[] = Array.isArray(raw) ? raw : [];
  const seen = new Set<string>();
  const out: BindingSet = [cloneBindings(fallback[0]), cloneBindings(fallback[1])];
  const taken: Bindings[] = [];
  for (let p = 0; p < PLAYER_COUNT; p++) {
    const src = arr[p] && typeof arr[p] === 'object' ? (arr[p] as Record<string, unknown>) : {};
    const mine = {} as Bindings;
    for (const action of ACTIONS) {
      const list = src[action];
      const wanted: unknown[] = Array.isArray(list) ? list : fallback[p as 0 | 1][action];
      const keep: string[] = [];
      for (const code of wanted) {
        if (!isValidCode(code) || RESERVED_CODES.has(code) || seen.has(code)) continue;
        if (keep.length >= MAX_KEYS_PER_ACTION) break;
        seen.add(code);
        keep.push(code);
      }
      mine[action] = keep;
    }
    taken.push(mine);
  }
  out[0] = taken[0]!;
  out[1] = taken[1]!;
  return out;
}

export interface KeyTarget {
  player: PlayerIndex;
  action: Action;
}

/** code → who it drives, for the keyboard source's O(1) lookup. */
export function buildKeyMap(set: Readonly<BindingSet>): Map<string, KeyTarget> {
  const map = new Map<string, KeyTarget>();
  for (let p = 0; p < PLAYER_COUNT; p++) {
    for (const action of ACTIONS) {
      for (const code of set[p]![action]) {
        if (!map.has(code)) map.set(code, { player: p as PlayerIndex, action });
      }
    }
  }
  return map;
}
