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
}
