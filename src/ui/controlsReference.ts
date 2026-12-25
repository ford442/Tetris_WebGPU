import { loadGameSettings } from '../config/gameSettings.js';
import {
  INPUT_ACTIONS, INPUT_PLAYERS, INPUT_SETTINGS_CHANGE_EVENT,
  type InputAction, type InputSettings,
} from '../settings/inputSettings.js';

const ACTION_LABELS: Record<InputAction, string> = {
  left: 'Move left',
  right: 'Move right',
  down: 'Soft drop',
  rotateCW: 'Rotate clockwise',
  rotateCCW: 'Rotate counterclockwise',
  hardDrop: 'Hard drop',
  hold: 'Hold',
};

const SPECIAL_KEYS: Record<string, string> = {
  ArrowLeft: 'Left arrow', ArrowRight: 'Right arrow', ArrowUp: 'Up arrow', ArrowDown: 'Down arrow',
  Space: 'Space', Tab: 'Tab', ShiftLeft: 'Left Shift', ShiftRight: 'Right Shift',
  ControlLeft: 'Left Ctrl', ControlRight: 'Right Ctrl', AltLeft: 'Left Alt', AltRight: 'Right Alt',
  MetaLeft: 'Left Meta', MetaRight: 'Right Meta', Backspace: 'Backspace', Delete: 'Delete',
};

type LayoutMap = { get(code: string): string | undefined };
type KeyboardNavigator = Navigator & { keyboard?: { getLayoutMap?: () => Promise<LayoutMap> } };

export function formatControlKey(code: string, layout?: LayoutMap): string {
  if (SPECIAL_KEYS[code]) return SPECIAL_KEYS[code];
  const mapped = layout?.get(code);
  if (mapped && mapped.trim() && !/[\u0000-\u001f\u007f]/.test(mapped)) return mapped.toLocaleUpperCase();
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^Numpad[0-9]$/.test(code)) return `Numpad ${code.slice(6)}`;
  return code;
}

function render(root: HTMLElement, input: InputSettings, layout?: LayoutMap): void {
  const content = document.createDocumentFragment();
  for (const player of INPUT_PLAYERS) {
    const heading = document.createElement('h4');
    heading.textContent = player === 'player1' ? 'Player 1' : 'Player 2';
    const grid = document.createElement('div');
    grid.className = 'controls-grid';
    for (const action of INPUT_ACTIONS) {
      const row = document.createElement('div');
      row.className = 'control-item';
      const keys = document.createElement('span');
      keys.className = 'key';
      const bindings = input.players[player].bindings[action];
      keys.textContent = bindings.length ? bindings.map((code) => formatControlKey(code, layout)).join(', ') : 'Unbound';
      row.append(keys, document.createTextNode(ACTION_LABELS[action]));
      grid.append(row);
    }
    content.append(heading, grid);
  }
  root.replaceChildren(content);
}

/** Reflect persisted settings on every pause, including edits made while the menu is open. */
export function initControlsReference(menu: HTMLElement, root: HTMLElement): void {
  let generation = 0;
  function refresh(input = loadGameSettings().input): void {
    const current = ++generation;
    render(root, input);
    const keyboard = (navigator as KeyboardNavigator).keyboard;
    if (!keyboard?.getLayoutMap) return;
    try {
      void keyboard.getLayoutMap().then((layout) => {
        if (generation === current) render(root, input, layout);
      }).catch(() => { /* The fallback labels are already displayed. */ });
    } catch { /* The API can throw when unavailable or blocked. */ }
  }

  refresh();
  new MutationObserver(() => {
    if (menu.style.display !== 'none' && menu.style.display !== '') refresh();
  }).observe(menu, { attributes: true, attributeFilter: ['style'] });
  window.addEventListener(INPUT_SETTINGS_CHANGE_EVENT, (event) => {
    refresh((event as CustomEvent<InputSettings>).detail);
  });
/**
 * The pause menu's controls reference, generated from the live bindings (and the standard gamepad
 * map) instead of hand-written HTML — a rebind shows up here with no second edit.
 */

import { ACTION_LABELS, ACTIONS, type Action } from '../input/actions.js';
import type { BindingSet, Bindings } from '../input/bindings.js';
import type { InputProfile } from '../input/inputProfile.js';
import { keyLabel, loadKeyLayoutMap, type KeyLayoutMap } from '../input/keyLabels.js';
import { PAD_ACTIONS, PAD_CONTROL_LABELS, type PadControl } from '../input/gamepadMap.js';
import { listPads, onPadsChanged } from '../input/gamepadDevices.js';

export interface ReferenceRow {
  /** Stable id for tests / styling. */
  id: string;
  label: string;
  keys: string[];
  /** `common` always shows; `versus` only in the versus layout; `gamepad` only with a pad connected. */
  scope: 'common' | 'versus' | 'gamepad';
}

/** "← → ↓" — the movement keys, for the HUD's player line. */
export function summarizeMovement(b: Readonly<Bindings>, layout?: KeyLayoutMap | null): string {
  const first = (a: Action) => (b[a][0] !== undefined ? keyLabel(b[a][0], layout) : '—');
  return `${first('left')} ${first('right')} ${first('down')}`;
}

function unique(list: string[]): string[] {
  return [...new Set(list)];
}

/** Every key that triggers `action` for any player (solo play listens to both schemes). */
function keysFor(set: Readonly<BindingSet>, action: Action, layout?: KeyLayoutMap | null): string[] {
  return unique([...set[0][action], ...set[1][action]].map((c) => keyLabel(c, layout)));
}

export function buildControlsReference(
  set: Readonly<BindingSet>,
  options: { layout?: KeyLayoutMap | null; gamepad?: boolean } = {},
): ReferenceRow[] {
  const { layout, gamepad } = options;
  const rows: ReferenceRow[] = [];

  for (const action of ACTIONS) {
    rows.push({ id: `key-${action}`, label: ACTION_LABELS[action], keys: keysFor(set, action, layout), scope: 'common' });
  }
  rows.push({ id: 'key-pause', label: 'Pause', keys: ['Esc', 'Enter'], scope: 'common' });
  rows.push({ id: 'key-hint', label: "Hint: CPU's best placement (off → 1 → 3; run no longer ranks)", keys: ['H'], scope: 'common' });

  for (const p of [0, 1] as const) {
    const parts = ACTIONS.map((a) => {
      const keys = set[p][a].map((c) => keyLabel(c, layout));
      return `${ACTION_LABELS[a]}: ${keys.length > 0 ? keys.join(' / ') : 'unbound'}`;
    });
    rows.push({ id: `versus-p${p + 1}`, label: parts.join(' · '), keys: [`P${p + 1}`], scope: 'versus' });
  }

  if (gamepad) {
    for (const action of ACTIONS) {
      const controls = (Object.keys(PAD_ACTIONS) as PadControl[]).filter((c) => PAD_ACTIONS[c] === action);
      rows.push({
        id: `pad-${action}`,
        label: ACTION_LABELS[action],
        keys: controls.map((c) => PAD_CONTROL_LABELS[c]),
        scope: 'gamepad',
      });
    }
    rows.push({ id: 'pad-pause', label: 'Pause / resume', keys: [PAD_CONTROL_LABELS.start], scope: 'gamepad' });
  }
  return rows;
}

/** Render rows into `container` (replacing its children). Keys are `<span class="key">`. */
export function renderControlsReference(container: HTMLElement, rows: readonly ReferenceRow[]): void {
  const doc = container.ownerDocument;
  const items = rows.map((row) => {
    const item = doc.createElement('div');
    item.className = 'control-item';
    item.dataset.rowId = row.id;
    if (row.scope === 'versus') item.classList.add('versus-controls-hint');
    if (row.scope === 'gamepad') item.classList.add('gamepad-controls-hint');
    const isLabelRow = row.scope === 'versus';
    for (const key of isLabelRow ? row.keys : unique(row.keys)) {
      const span = doc.createElement('span');
      span.className = 'key';
      span.textContent = key;
      item.append(span, ' ');
    }
    item.append(row.label);
    return item;
  });
  container.replaceChildren(...items);
}

/**
 * Keep `#controls-reference` in step with the profile, the keyboard layout and connected pads.
 * App-lifetime (index.ts boot): no teardown, like the other pause-menu UIs.
 */
export function initControlsReference(profile: InputProfile, container: HTMLElement | null): { refresh(): void } {
  let layout: KeyLayoutMap | null = null;
  const refresh = () => {
    if (!container) return;
    renderControlsReference(container, buildControlsReference(profile.controls.bindings, {
      layout,
      gamepad: listPads().some((p) => p.standard),
    }));
  };
  profile.onChange(refresh);
  onPadsChanged(refresh);
  void loadKeyLayoutMap().then((map) => {
    layout = map;
    refresh();
  });
  refresh();
  return { refresh };
}
