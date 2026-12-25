/**
 * Gamepad navigation for the menus (start screen, pause menu, settings drawer, game-over overlay).
 * D-pad / stick move focus (DOM order), left/right adjust a focused slider / select / radio group,
 * A clicks, B backs out, Start resumes / starts. It only drives real focus and `click()`, so every
 * existing keyboard behaviour (focus trap, S / R shortcuts, Esc / Enter) is untouched — a pad is
 * just one more way to press the same buttons.
 *
 * A rAF loop runs only while a pad is connected, and acts only while no board is being played (in
 * play the controller's own per-tick poll owns the pad).
 */

import { listPads, onPadsChanged } from './gamepadDevices.js';
import { readPadControls, type PadControl, type PadSnapshot } from './gamepadMap.js';
import { MenuIntentTracker, type MenuIntent } from './menuIntents.js';

export interface MenuNavOptions {
  /** True while a board is being played (menu input is ignored; the game's own poll runs). */
  isGameplayActive(): boolean;
  /** Stick deadzone (live). */
  getDeadzone(): number;
}

const FOCUSABLE =
  'button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

function isVisible(node: HTMLElement): boolean {
  return node.getClientRects().length > 0 && getComputedStyle(node).visibility !== 'hidden';
}

/** The region menu input applies to, innermost first. */
export function activeMenuScope(doc: Document): HTMLElement {
  const dialog = doc.querySelector<HTMLElement>('dialog[open]');
  if (dialog) return dialog;
  const pause = doc.getElementById('pause-menu');
  if (pause && pause.style.display !== 'none' && pause.style.display !== '') return pause;
  const over = doc.getElementById('game-over-overlay');
  if (over) return over;
  return doc.body;
}

export function focusablesIn(scope: HTMLElement): HTMLElement[] {
  return Array.from(scope.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(isVisible);
}

function moveFocus(scope: HTMLElement, delta: 1 | -1): void {
  const items = focusablesIn(scope);
  if (items.length === 0) return;
  const at = items.indexOf(scope.ownerDocument.activeElement as HTMLElement);
  const next = at < 0 ? (delta === 1 ? 0 : items.length - 1) : (at + delta + items.length) % items.length;
  items[next]?.focus();
}

function fire(node: HTMLElement, type: 'input' | 'change'): void {
  node.dispatchEvent(new Event(type, { bubbles: true }));
}

/** left/right on the focused control. Returns false if it has no horizontal meaning. */
function adjust(node: HTMLElement, delta: 1 | -1): boolean {
  if (node instanceof HTMLInputElement && node.type === 'range') {
    const step = Number(node.step) || 1;
    const next = Math.min(Number(node.max), Math.max(Number(node.min), Number(node.value) + delta * step));
    if (next === Number(node.value)) return true;
    node.value = String(next);
    fire(node, 'input');
    fire(node, 'change');
    return true;
  }
  if (node instanceof HTMLSelectElement) {
    const next = Math.min(node.options.length - 1, Math.max(0, node.selectedIndex + delta));
    if (next === node.selectedIndex) return true;
    node.selectedIndex = next;
    fire(node, 'input');
    fire(node, 'change');
    return true;
  }
  if (node instanceof HTMLInputElement && node.type === 'radio' && node.name) {
    const group = Array.from(node.ownerDocument.querySelectorAll<HTMLInputElement>(`input[type="radio"][name="${CSS.escape(node.name)}"]`))
      .filter((r) => !r.disabled);
    const at = group.indexOf(node);
    const target = group[(at + delta + group.length) % group.length];
    if (target) {
      target.focus();
      target.click();
    }
    return true;
  }
  return false;
}

export function applyMenuIntent(doc: Document, intent: MenuIntent): void {
  const scope = activeMenuScope(doc);
  const focused = doc.activeElement as HTMLElement | null;
  const inScope = focused && scope.contains(focused) && focused !== doc.body ? focused : null;

  switch (intent) {
    case 'up':
      moveFocus(scope, -1);
      break;
    case 'down':
      moveFocus(scope, 1);
      break;
    case 'left':
    case 'right': {
      const delta = intent === 'right' ? 1 : -1;
      if (!inScope || !adjust(inScope, delta)) moveFocus(scope, delta);
      break;
    }
    case 'confirm':
      if (inScope) {
        if (inScope instanceof HTMLSelectElement) adjust(inScope, 1);
        else inScope.click();
      } else {
        moveFocus(scope, 1);
      }
      break;
    case 'back':
      if (scope.tagName === 'DIALOG') doc.getElementById('settings-close')?.click();
      else if (scope.id === 'pause-menu') doc.getElementById('resume-button')?.click();
      else if (scope.id === 'game-over-overlay') doc.getElementById('game-over-menu')?.click();
      break;
    case 'start':
      if (scope.tagName === 'DIALOG') doc.getElementById('settings-close')?.click();
      else if (scope.id === 'pause-menu') doc.getElementById('resume-button')?.click();
      else if (scope.id === 'game-over-overlay') doc.getElementById('game-over-retry')?.click();
      else doc.getElementById('start-button')?.click();
      break;
  }
}

/** Union of every standard pad's controls this frame. */
export function menuControls(pads: ArrayLike<PadSnapshot | null>, deadzone: number): Set<PadControl> {
  const out = new Set<PadControl>();
  for (let i = 0; i < pads.length; i++) {
    const pad = pads[i];
    if (!pad || !pad.connected || pad.mapping !== 'standard') continue;
    for (const c of readPadControls(pad, deadzone)) out.add(c);
  }
  return out;
}

/** App-lifetime (boot-time) menu navigation. Returns a stop function for tests / teardown. */
export function initGamepadMenuNav(options: MenuNavOptions, doc: Document = document): () => void {
  const tracker = new MenuIntentTracker();
  const abort = new AbortController();
  let raf: number | null = null;
  /** Gameplay state last frame: a press the game consumed this very frame (Start → pause) is not a menu press. */
  let wasGameplayActive = true;

  const frame = (now: number) => {
    raf = null;
    if (typeof navigator.getGamepads !== 'function') return;
    const controls = menuControls(navigator.getGamepads() as ArrayLike<PadSnapshot | null>, options.getDeadzone());
    // Always track edges (even in play) so a button held across a state change is not a fresh press.
    const intents = tracker.update(controls, now);
    const gameplayActive = options.isGameplayActive();
    const menuOwnsPad = !gameplayActive && !wasGameplayActive;
    wasGameplayActive = gameplayActive;
    if (menuOwnsPad && !doc.hidden) {
      for (const intent of intents) {
        doc.body.classList.add('gamepad-nav');
        applyMenuIntent(doc, intent);
      }
    }
    if (listPads().length > 0) raf = requestAnimationFrame(frame);
  };
  const ensureRunning = () => {
    if (raf === null && listPads().length > 0) raf = requestAnimationFrame(frame);
  };

  onPadsChanged(ensureRunning, abort.signal);
  // Mouse / keyboard use hands the focus ring back to the normal heuristics.
  doc.addEventListener('pointerdown', () => doc.body.classList.remove('gamepad-nav'), { signal: abort.signal });
  doc.addEventListener('keydown', () => doc.body.classList.remove('gamepad-nav'), { signal: abort.signal });
  ensureRunning();

  return () => {
    abort.abort();
    if (raf !== null) cancelAnimationFrame(raf);
    raf = null;
  };
}
