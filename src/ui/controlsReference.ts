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
