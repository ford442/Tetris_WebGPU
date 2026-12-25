import {
  applyInputTimingPreset, findBindingConflict, INPUT_ACTIONS, INPUT_TIMING_LIMITS,
  isBindableCode, resetInputSettings,
  type InputAction, type InputPlayer, type InputSettings, type InputTiming, type InputTimingPreset,
} from './inputSettings.js';

const ACTION_LABELS: Record<InputAction, string> = {
  left: 'Move left', right: 'Move right', down: 'Soft drop', rotateCW: 'Rotate clockwise',
  rotateCCW: 'Rotate counterclockwise', hardDrop: 'Hard drop', hold: 'Hold',
};
const TIMING_LABELS: Record<keyof InputTiming, string> = {
  dasMs: 'DAS (ms)', arrMs: 'ARR (ms)', softDropFactor: 'Soft drop factor', dasCutMs: 'DAS cut (ms)',
};

/** Mount into the pause settings; the caller owns persistence and provides current state. */
export function initInputSettingsUI(
  root: HTMLElement, getInput: () => InputSettings, onChange: (input: InputSettings) => void,
): { sync(): void } {
  const section = document.createElement('div');
  section.className = 'settings-group input-settings';
  section.innerHTML = `
    <span class="settings-label">Keyboard and timing</span>
    <label class="settings-toggle">Player
      <select class="settings-select input-player"><option value="player1">Player 1</option><option value="player2">Player 2</option></select>
    </label>
    <label class="settings-toggle">Timing preset
      <select class="settings-select input-preset"><option value="">Custom</option><option value="default">Default</option><option value="beginner">Beginner</option><option value="fast">Fast</option></select>
    </label>
    <div class="input-timing"></div>
    <p class="settings-hint">ARR 0 = instant repeat; DAS cut delays auto-shift after spawn. Escape cancels key capture.</p>
    <div class="input-bindings"></div>
    <p class="settings-hint input-status" role="status" aria-live="polite"></p>
    <button type="button" class="settings-button input-reset">Reset both players</button>`;
  root.append(section);
  const playerSelect = section.querySelector<HTMLSelectElement>('.input-player')!;
  const presetSelect = section.querySelector<HTMLSelectElement>('.input-preset')!;
  const timingRoot = section.querySelector<HTMLElement>('.input-timing')!;
  const bindingsRoot = section.querySelector<HTMLElement>('.input-bindings')!;
  const status = section.querySelector<HTMLElement>('.input-status')!;
  let capture: { player: InputPlayer; action: InputAction; index: number } | null = null;
  let layout: { get(code: string): string | undefined } | undefined;
  const selectedPlayer = (): InputPlayer => playerSelect.value === 'player2' ? 'player2' : 'player1';

  function sync(focusBinding?: { action: InputAction; index: number }): void {
    capture = null;
    const player = selectedPlayer();
    const current = getInput().players[player];
    presetSelect.value = '';
    timingRoot.replaceChildren();
    for (const field of Object.keys(INPUT_TIMING_LIMITS) as (keyof InputTiming)[]) {
      const label = document.createElement('label');
      label.className = 'settings-toggle input-timing-row';
      label.append(`${TIMING_LABELS[field]} `);
      const number = document.createElement('input');
      number.type = 'range';
      number.min = String(INPUT_TIMING_LIMITS[field].min);
      number.max = String(INPUT_TIMING_LIMITS[field].max);
      number.step = '1';
      number.value = String(current.timing[field]);
      number.setAttribute('aria-label', TIMING_LABELS[field]);
      const displayed = document.createElement('output');
      displayed.textContent = number.value;
      number.addEventListener('input', () => {
        const value = number.valueAsNumber;
        if (!number.validity.valid || !Number.isFinite(value)) {
          status.textContent = `Enter a value between ${number.min} and ${number.max}.`;
          number.value = String(getInput().players[player].timing[field]);
          return;
        }
        const input = getInput();
        onChange({ players: { ...input.players, [player]: {
          ...input.players[player], timing: { ...input.players[player].timing, [field]: value },
        } } });
        displayed.textContent = number.value;
        status.textContent = 'Timing saved.';
      });
      label.append(number, displayed);
      timingRoot.append(label);
    }
    bindingsRoot.replaceChildren();
    for (const action of INPUT_ACTIONS) {
      const row = document.createElement('div');
      row.className = 'input-binding-row';
      const title = document.createElement('span');
      title.textContent = ACTION_LABELS[action];
      row.append(title);
      current.bindings[action].forEach((code, index) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'settings-button';
        const label = layout?.get(code) || code;
        button.textContent = label;
        button.setAttribute('aria-label', `${ACTION_LABELS[action]}: change ${code}`);
        if (focusBinding?.action === action && focusBinding.index === index) {
          requestAnimationFrame(() => button.focus());
        }
        button.addEventListener('click', () => {
          capture = { player, action, index };
          status.textContent = `Press a key for ${ACTION_LABELS[action]}, or Escape to cancel.`;
        });
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'settings-button';
        remove.textContent = '×';
        remove.setAttribute('aria-label', `${ACTION_LABELS[action]}: remove ${code}`);
        remove.addEventListener('click', () => {
          const input = getInput();
          const bindings = { ...input.players[player].bindings,
            [action]: input.players[player].bindings[action].filter((_, i) => i !== index) };
          onChange({ players: { ...input.players, [player]: { ...input.players[player], bindings } } });
          status.textContent = `${code} removed.`;
          sync();
        });
        row.append(button, remove);
      });
      if (current.bindings[action].length < 8) {
        const add = document.createElement('button');
        add.type = 'button';
        add.className = 'settings-button';
        add.textContent = '+';
        add.setAttribute('aria-label', `${ACTION_LABELS[action]}: add key`);
        add.addEventListener('click', () => {
          capture = { player, action, index: current.bindings[action].length };
          status.textContent = `Press a key for ${ACTION_LABELS[action]}, or Escape to cancel.`;
        });
        row.append(add);
      }
      bindingsRoot.append(row);
    }
  }

  window.addEventListener('keydown', (event) => {
    if (!capture) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.repeat) return;
    if (event.code === 'Escape') {
      capture = null;
      status.textContent = 'Key capture cancelled.';
      return;
    }
    if (!isBindableCode(event.code) || event.ctrlKey || event.altKey || event.metaKey) {
      status.textContent = 'This key is reserved or unavailable. Choose another key.';
      return;
    }
    const input = getInput();
    const conflict = findBindingConflict(input, event.code, capture);
    if (conflict) {
      status.textContent = `${event.code} is already assigned to ${conflict.player === 'player1' ? 'Player 1' : 'Player 2'} ${ACTION_LABELS[conflict.action]}.`;
      return;
    }
    const { player, action, index } = capture;
    const keys = [...input.players[player].bindings[action]];
    keys[index] = event.code;
    const bindings = { ...input.players[player].bindings, [action]: keys };
    capture = null;
    onChange({ players: { ...input.players, [player]: { ...input.players[player], bindings } } });
    status.textContent = `${ACTION_LABELS[action]} assigned to ${event.code}.`;
    sync({ action, index });
  }, { capture: true });

  playerSelect.addEventListener('change', () => { status.textContent = ''; sync(); });
  presetSelect.addEventListener('change', () => {
    const preset = presetSelect.value;
    if (preset === 'default' || preset === 'beginner' || preset === 'fast') {
      onChange(applyInputTimingPreset(getInput(), selectedPlayer(), preset as InputTimingPreset));
      status.textContent = 'Timing preset saved.';
      sync();
      presetSelect.value = preset;
    }
  });
  section.querySelector<HTMLButtonElement>('.input-reset')!.addEventListener('click', () => {
    onChange(resetInputSettings());
    status.textContent = 'Both players reset to defaults.';
    sync();
  });
  sync();
  const keyboard = (navigator as Navigator & {
    keyboard?: { getLayoutMap?: () => Promise<{ get(code: string): string | undefined }> };
  }).keyboard;
  if (keyboard?.getLayoutMap) {
    void keyboard.getLayoutMap().then((map) => {
      layout = map;
      if (!capture) sync();
    }).catch(() => { /* physical codes are a usable fallback */ });
  }
  return { sync };
}
