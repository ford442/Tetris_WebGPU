/**
 * Pause-menu "INPUT" section: rebinding with conflict detection, handling sliders and presets,
 * gamepad options. Built from the live {@link InputProfile}; every change goes through
 * `profile.set()`, which the app persists into GameSettings (index.ts) and every controller reads on
 * its next event / tick. All controls are native (buttons, range inputs, selects), so the existing
 * keyboard navigation and focus trap keep working.
 */

import { ACTIONS, ACTION_LABELS, type Action, type PlayerIndex } from '../input/actions.js';
import {
  bindKey,
  bindingsAreDefault,
  MAX_KEYS_PER_ACTION,
  resetBindings,
  unbindKey,
  type BindingOwner,
} from '../input/bindings.js';
import { cloneControlSettings, type ControlSettings } from '../input/controlSettings.js';
import { listPads, onPadsChanged, shortPadName } from '../input/gamepadDevices.js';
import { STICK_DEADZONE_RANGE } from '../input/gamepadMap.js';
import {
  ARR_RANGE,
  DAS_RANGE,
  DCD_RANGE,
  formatSoftDropFactor,
  HANDLING_PRESETS,
  matchHandlingPreset,
  parseHandling,
  SDF_RANGE,
  type HandlingSettings,
} from '../input/handling.js';
import type { InputProfile } from '../input/inputProfile.js';
import { keyLabel, loadKeyLayoutMap, type KeyLayoutMap } from '../input/keyLabels.js';

type Attrs = Record<string, string | number | boolean | undefined>;

function el<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  attrs: Attrs = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue;
    if (k === 'class') node.className = String(v);
    else if (k === 'text') node.textContent = String(v);
    else node.setAttribute(k, v === true ? '' : String(v));
  }
  node.append(...children);
  return node;
}

interface SliderSpec {
  key: keyof HandlingSettings;
  label: string;
  range: { min: number; max: number; step: number };
  format(v: number): string;
}

const SLIDERS: readonly SliderSpec[] = [
  { key: 'das', label: 'DAS (delay)', range: DAS_RANGE, format: (v) => `${v} ms` },
  { key: 'arr', label: 'ARR (repeat)', range: ARR_RANGE, format: (v) => (v === 0 ? '0 ms (instant)' : `${v} ms`) },
  { key: 'softDropFactor', label: 'Soft drop', range: SDF_RANGE, format: formatSoftDropFactor },
  { key: 'dasCutDelay', label: 'DAS cut delay', range: DCD_RANGE, format: (v) => `${v} ms` },
];

const CUSTOM_PRESET = 'custom';

export interface ControlsUIHandle {
  /** Re-render from the profile (after an external change). */
  render(): void;
}

/**
 * Mount into `root` (the pause menu's `#controls-settings`). App-lifetime, like the other
 * pause-menu UIs: its listeners live as long as the page.
 */
export function initControlsUI(profile: InputProfile, root: HTMLElement | null): ControlsUIHandle {
  if (!root) return { render() {} };
  const doc = root.ownerDocument;
  let player: PlayerIndex = 0;
  let layout: KeyLayoutMap | null = null;
  /** The action whose "Add key" is waiting for a key press. */
  let capturing: Action | null = null;
  /** A key that conflicts and waits for Replace / Cancel. */
  let pendingConflict: { action: Action; code: string; owner: BindingOwner } | null = null;
  let message = '';
  let stopCapture: (() => void) | null = null;

  /** Our own edits re-render explicitly where needed; only outside changes (reset, import) rebuild here. */
  let selfEditing = false;
  const edit = (fn: (c: ControlSettings) => void) => {
    const next = cloneControlSettings(profile.controls as ControlSettings);
    fn(next);
    selfEditing = true;
    try {
      profile.set(next);
    } finally {
      selfEditing = false;
    }
  };

  const label = (code: string) => keyLabel(code, layout);
  const playerName = (p: PlayerIndex) => `Player ${p + 1}`;

  function endCapture(): void {
    stopCapture?.();
    stopCapture = null;
    capturing = null;
  }

  function startCapture(action: Action): void {
    endCapture();
    pendingConflict = null;
    capturing = action;
    message = `Press a key for “${ACTION_LABELS[action]}” (${playerName(player)}). Esc cancels.`;
    const onKey = (e: KeyboardEvent) => {
      // Ours alone: the game and the pause shortcuts must not see this key.
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.repeat) return;
      if (e.code === 'Escape') {
        message = 'Rebind cancelled.';
        endCapture();
        render();
        return;
      }
      applyKey(action, e.code);
    };
    doc.addEventListener('keydown', onKey, { capture: true });
    // Swallow the matching keyup too, so Enter/Space on the "Add key" button cannot re-fire it.
    const onUp = (e: KeyboardEvent) => { e.stopImmediatePropagation(); };
    doc.addEventListener('keyup', onUp, { capture: true });
    stopCapture = () => {
      doc.removeEventListener('keydown', onKey, { capture: true });
      doc.removeEventListener('keyup', onUp, { capture: true });
    };
    render();
  }

  function applyKey(action: Action, code: string, replace = false): void {
    const result = bindKey(profile.controls.bindings, player, action, code, { replace });
    if (result.ok) {
      edit((c) => { c.bindings = result.set; });
      message = result.replaced
        ? `${label(code)} moved here from ${playerName(result.replaced.player)} · ${ACTION_LABELS[result.replaced.action]}.`
        : `${label(code)} bound to ${ACTION_LABELS[action]}.`;
      pendingConflict = null;
      endCapture();
    } else if (result.reason === 'conflict' && result.conflict) {
      pendingConflict = { action, code, owner: result.conflict };
      message = `${label(code)} is already ${playerName(result.conflict.player)} · ${ACTION_LABELS[result.conflict.action]}.`;
      endCapture();
    } else if (result.reason === 'reserved') {
      message = `${label(code)} is reserved (Esc / Enter pause, H hint, M debug). Press another key.`;
    } else if (result.reason === 'full') {
      message = `${ACTION_LABELS[action]} already has ${MAX_KEYS_PER_ACTION} keys. Remove one first.`;
      endCapture();
    } else {
      message = 'That key cannot be bound. Press another key.';
    }
    render();
  }

  function renderHandling(): HTMLElement {
    const handling = profile.controls.handling[player];
    const preset = matchHandlingPreset(handling) ?? CUSTOM_PRESET;

    const select = el(doc, 'select', { id: 'input-handling-preset', class: 'settings-select', 'aria-label': 'Handling preset' });
    for (const p of HANDLING_PRESETS) select.append(el(doc, 'option', { value: p.id, text: p.label }));
    select.append(el(doc, 'option', { value: CUSTOM_PRESET, text: 'Custom' }));
    select.value = preset;
    select.addEventListener('change', () => {
      const chosen = HANDLING_PRESETS.find((p) => p.id === select.value);
      if (chosen) setHandling({ ...chosen.values });
    });

    const rows = SLIDERS.map((spec) => {
      const id = `input-handling-${spec.key}`;
      const value = handling[spec.key];
      const out = el(doc, 'output', { for: id, class: 'input-slider-value', text: spec.format(value) });
      const input = el(doc, 'input', {
        id, type: 'range', min: spec.range.min, max: spec.range.max, step: spec.range.step, value,
        'aria-valuetext': spec.format(value),
      });
      input.addEventListener('input', () => {
        const v = Number(input.value);
        out.textContent = spec.format(v);
        input.setAttribute('aria-valuetext', spec.format(v));
        setHandling({ ...profile.controls.handling[player], [spec.key]: v }, false);
        select.value = matchHandlingPreset(profile.controls.handling[player]) ?? CUSTOM_PRESET;
      });
      return el(doc, 'div', { class: 'input-slider-row' }, el(doc, 'label', { for: id, text: spec.label }), input, out);
    });

    const hint = el(doc, 'p', {
      class: 'settings-hint',
      text: 'Handling changes when held keys repeat, never what a press does: recorded replays play back the same under any of it.',
    });
    return el(doc, 'div', { class: 'input-handling' },
      el(doc, 'div', { class: 'settings-group' }, el(doc, 'label', { class: 'settings-label', for: 'input-handling-preset', text: 'Handling preset' }), select),
      ...rows, hint);
  }

  /** `rerender` false while dragging a slider: rebuilding the input would drop focus mid-drag. */
  function setHandling(next: HandlingSettings, rerender = true): void {
    edit((c) => { c.handling[player] = parseHandling(next, c.handling[player]); });
    if (rerender) render();
  }

  function renderBindings(): HTMLElement {
    const bindings = profile.controls.bindings[player];
    const table = el(doc, 'div', { class: 'input-bindings', role: 'group', 'aria-label': `${playerName(player)} key bindings` });
    for (const action of ACTIONS) {
      const chips = bindings[action].map((code) => {
        const remove = el(doc, 'button', {
          type: 'button', class: 'input-key-chip',
          'aria-label': `Remove ${label(code)} from ${ACTION_LABELS[action]}`,
        }, label(code), el(doc, 'span', { 'aria-hidden': 'true', text: ' ×' }));
        remove.addEventListener('click', () => {
          edit((c) => { c.bindings = unbindKey(c.bindings, player, action, code); });
          message = `${label(code)} removed from ${ACTION_LABELS[action]}.`;
          render();
        });
        return remove;
      });
      const add = el(doc, 'button', {
        type: 'button', class: 'input-key-add settings-button',
        'aria-label': `Add a key to ${ACTION_LABELS[action]}`,
        'aria-pressed': capturing === action,
        disabled: bindings[action].length >= MAX_KEYS_PER_ACTION,
      }, capturing === action ? 'Press a key…' : '+ key');
      add.addEventListener('click', () => startCapture(action));
      table.append(el(doc, 'div', { class: 'input-binding-row' },
        el(doc, 'span', { class: 'input-binding-label', text: ACTION_LABELS[action] }),
        el(doc, 'span', { class: 'input-binding-keys' }, ...chips, add)));
    }

    const status = el(doc, 'p', { class: 'settings-hint input-status', role: 'status', 'aria-live': 'polite', text: message });
    const parts: HTMLElement[] = [table, status];
    if (pendingConflict) {
      const { action, code } = pendingConflict;
      const replace = el(doc, 'button', { type: 'button', class: 'settings-button', text: 'Replace' });
      replace.addEventListener('click', () => applyKey(action, code, true));
      const cancel = el(doc, 'button', { type: 'button', class: 'settings-button', text: 'Keep existing' });
      cancel.addEventListener('click', () => { pendingConflict = null; message = 'Rebind cancelled.'; render(); });
      parts.push(el(doc, 'div', { class: 'input-conflict', role: 'alert' }, replace, ' ', cancel));
    }

    const resetPlayer = el(doc, 'button', {
      type: 'button', class: 'settings-button', text: `Reset ${playerName(player)} keys`,
      disabled: bindingsAreDefault(profile.controls.bindings, player),
    });
    resetPlayer.addEventListener('click', () => {
      endCapture(); pendingConflict = null;
      edit((c) => { c.bindings = resetBindings(c.bindings, player); });
      message = `${playerName(player)} keys reset to defaults.`;
      render();
    });
    const resetAll = el(doc, 'button', { type: 'button', class: 'settings-button', text: 'Reset all controls' });
    resetAll.addEventListener('click', () => {
      endCapture(); pendingConflict = null;
      edit((c) => {
        c.bindings = resetBindings(c.bindings);
        c.handling = [parseHandling(HANDLING_PRESETS[0]!.values), parseHandling(HANDLING_PRESETS[0]!.values)];
      });
      message = 'All keys and handling reset to defaults.';
      render();
    });
    parts.push(el(doc, 'div', { class: 'input-actions' }, resetPlayer, ' ', resetAll));
    return el(doc, 'div', { class: 'input-bindings-wrap' }, ...parts);
  }

  function renderGamepad(): HTMLElement {
    const pads = listPads();
    const gp = profile.controls.gamepad;
    const wrap = el(doc, 'div', { class: 'input-gamepad' }, el(doc, 'span', { class: 'settings-label', text: 'Gamepads' }));

    if (pads.length === 0) {
      wrap.append(el(doc, 'p', { class: 'settings-hint', text: 'No gamepad detected. Connect one and press a button.' }));
    }
    for (const pad of pads) {
      const select = el(doc, 'select', { class: 'settings-select', 'aria-label': `Player for ${shortPadName(pad.id)}` },
        el(doc, 'option', { value: '', text: 'First free player' }),
        el(doc, 'option', { value: '0', text: 'Player 1' }),
        el(doc, 'option', { value: '1', text: 'Player 2' }));
      const pref = gp.players[pad.id];
      select.value = pref === undefined ? '' : String(pref);
      select.addEventListener('change', () => {
        edit((c) => {
          if (select.value === '') delete c.gamepad.players[pad.id];
          else c.gamepad.players[pad.id] = select.value === '1' ? 1 : 0;
        });
      });
      wrap.append(el(doc, 'div', { class: 'input-pad-row' },
        el(doc, 'span', { text: `${shortPadName(pad.id)}${pad.standard ? '' : ' (unsupported mapping)'}` }), ' ', select));
    }

    const dz = el(doc, 'input', {
      id: 'input-stick-deadzone', type: 'range', min: STICK_DEADZONE_RANGE.min, max: STICK_DEADZONE_RANGE.max,
      step: STICK_DEADZONE_RANGE.step, value: gp.deadzone,
    });
    const dzOut = el(doc, 'output', { for: 'input-stick-deadzone', class: 'input-slider-value', text: `${Math.round(gp.deadzone * 100)}%` });
    dz.addEventListener('input', () => {
      dzOut.textContent = `${Math.round(Number(dz.value) * 100)}%`;
      edit((c) => { c.gamepad.deadzone = Number(dz.value); });
    });
    const rumble = el(doc, 'input', { id: 'input-rumble', type: 'checkbox', checked: gp.rumble });
    rumble.checked = gp.rumble;
    rumble.addEventListener('change', () => edit((c) => { c.gamepad.rumble = rumble.checked; }));
    const display = el(doc, 'input', { id: 'input-display-toggle', type: 'checkbox' });
    display.checked = profile.controls.showInputDisplay;
    display.addEventListener('change', () => edit((c) => { c.showInputDisplay = display.checked; }));

    wrap.append(
      el(doc, 'div', { class: 'input-slider-row' }, el(doc, 'label', { for: 'input-stick-deadzone', text: 'Stick deadzone' }), dz, dzOut),
      el(doc, 'label', { class: 'settings-toggle' }, rumble, ' Rumble on line clear / hard drop'),
      el(doc, 'label', { class: 'settings-toggle' }, display, ' Show input display'),
      el(doc, 'p', { class: 'settings-hint', text: 'In Local 2P a pad joins a player on its first button press. Standard-mapping pads only.' }),
    );
    return wrap;
  }

  function renderTabs(): HTMLElement {
    const group = el(doc, 'div', { class: 'settings-quality-row', role: 'radiogroup', 'aria-label': 'Player to configure' });
    for (const p of [0, 1] as const) {
      const input = el(doc, 'input', { type: 'radio', name: 'input-player', value: p, checked: player === p });
      input.checked = player === p;
      input.addEventListener('change', () => {
        if (!input.checked) return;
        endCapture(); pendingConflict = null; message = '';
        player = p;
        render();
      });
      group.append(el(doc, 'label', { class: 'settings-pill' }, input, ` ${playerName(p)}`));
    }
    return el(doc, 'div', { class: 'settings-group' },
      el(doc, 'span', { class: 'settings-label', text: 'Configure' }), group,
      el(doc, 'p', { class: 'settings-hint', text: 'Single-player listens to both players\' keys; Player 1\'s handling applies.' }));
  }

  function render(): void {
    // Keep keyboard focus where it was across a rebuild (a rebind must not throw focus to the page).
    const active = doc.activeElement as HTMLElement | null;
    const focusId = active && root!.contains(active) ? (active.id || active.getAttribute('aria-label')) : null;
    root!.replaceChildren(renderTabs(), renderHandling(), renderBindings(), renderGamepad());
    if (focusId) {
      const next = Array.from(root!.querySelectorAll<HTMLElement>('[id], [aria-label]'))
        .find((n) => n.id === focusId || n.getAttribute('aria-label') === focusId);
      next?.focus();
    }
  }

  profile.onChange(() => {
    if (!selfEditing && !capturing) render();
  });
  onPadsChanged(render);
  void loadKeyLayoutMap().then((map) => { layout = map; render(); });
  render();
  return { render };
}
