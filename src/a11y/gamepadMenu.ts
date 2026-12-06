import { gamepadActionBit, gamepadInput, GAMEPAD_MENU } from '../input/gamepad.js';

const SELECTOR = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';
let frame: number | null = null;
let running = false;

function visible(element: HTMLElement): boolean {
  for (let node: HTMLElement | null = element; node; node = node.parentElement) {
    if (node.hidden || getComputedStyle(node).display === 'none' || getComputedStyle(node).visibility === 'hidden') return false;
  }
  return true;
}

function menuRoot(): HTMLElement | null {
  const drawer = document.querySelector<HTMLElement>('#settings-drawer[open]');
  if (drawer) return drawer;
  const pause = document.getElementById('pause-menu');
  if (pause && visible(pause)) return pause;
  const end = document.getElementById('game-over-overlay');
  if (end && visible(end)) return end;
  return document.body;
}

function adjust(element: HTMLElement, direction: number): boolean {
  if (element instanceof HTMLInputElement && element.type === 'range') {
    if (direction > 0) element.stepUp(); else element.stepDown();
  } else if (element instanceof HTMLSelectElement) {
    element.selectedIndex = Math.max(0, Math.min(element.options.length - 1, element.selectedIndex + direction));
  } else {
    return false;
  }
  element.dispatchEvent(new Event('input', { bubbles: true }));
  element.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
}

export function navigateGamepadMenu(pressed: number): void {
  const root = menuRoot();
  if (!root) return;
  if (pressed & (GAMEPAD_MENU.back | GAMEPAD_MENU.pause)) {
    if (root.id === 'settings-drawer') document.getElementById('settings-close')?.click();
    else if (root.id === 'pause-menu') document.getElementById('resume-button')?.click();
    return;
  }
  const active = document.activeElement;
  const horizontal = (pressed & gamepadActionBit('right') ? 1 : 0) - (pressed & gamepadActionBit('left') ? 1 : 0);
  if (horizontal && active instanceof HTMLElement && root.contains(active) && adjust(active, horizontal)) return;
  const direction = (pressed & gamepadActionBit('down') ? 1 : 0) - (pressed & GAMEPAD_MENU.up ? 1 : 0) + horizontal;
  if (direction) {
    const items = Array.from(root.querySelectorAll<HTMLElement>(SELECTOR)).filter(visible);
    if (items.length) {
      const current = items.indexOf(active as HTMLElement);
      const next = current < 0 ? (direction > 0 ? 0 : items.length - 1) : (current + direction + items.length) % items.length;
      items[next]?.focus();
    }
  } else if (pressed & GAMEPAD_MENU.confirm && active instanceof HTMLElement && root.contains(active)) {
    active.click();
  }
}

/** Only active while no supported gameplay loop is polling. */
export function startGamepadMenu(): void {
  if (running || typeof requestAnimationFrame !== 'function') return;
  running = true;
  const tick = () => {
    frame = null;
    const samples = gamepadInput.poll();
    navigateGamepadMenu(samples[0].pressed | samples[1].pressed);
    if (running && frame === null) frame = requestAnimationFrame(tick);
  };
  frame = requestAnimationFrame(tick);
}

export function stopGamepadMenu(): void {
  running = false;
  if (frame !== null) cancelAnimationFrame(frame);
  frame = null;
}
