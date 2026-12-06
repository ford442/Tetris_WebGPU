/**
 * On-screen input display: which logical actions are held / just pressed, per player. A small pure
 * model (injectable clock, testable without a DOM) and a thin DOM view over it.
 */

import { ACTIONS, type Action } from './actions.js';
import type { ActionEvent, InputObserver } from './inputSource.js';

export const FLASH_MS = 140;

export class InputDisplayModel {
  private readonly held = new Map<string, Action>();
  private readonly flashUntil = new Map<Action, number>();

  constructor(private readonly now: () => number = () => performance.now()) {}

  apply(event: ActionEvent): void {
    if (event.phase === 'down') {
      this.held.set(event.token, event.action);
      this.flashUntil.set(event.action, this.now() + FLASH_MS);
    } else if (event.phase === 'up') {
      this.held.delete(event.token);
    } else {
      this.flashUntil.set(event.action, this.now() + FLASH_MS);
    }
  }

  clear(): void {
    this.held.clear();
    this.flashUntil.clear();
  }

  /** Held now, or pressed within the last {@link FLASH_MS} (so a tap is visible for a few frames). */
  lit(): Set<Action> {
    const t = this.now();
    const out = new Set<Action>(this.held.values());
    for (const [action, until] of this.flashUntil) {
      if (until > t) out.add(action);
      else this.flashUntil.delete(action);
    }
    return out;
  }

  /** ms until the earliest flash ends (so a view knows when to refresh), or null. */
  nextExpiryIn(): number | null {
    const t = this.now();
    let min: number | null = null;
    for (const until of this.flashUntil.values()) {
      if (until > t && (min === null || until - t < min)) min = until - t;
    }
    return min;
  }
}

const GLYPHS: Record<Action, string> = {
  left: '←',
  right: '→',
  down: '↓',
  rotateCCW: '↺',
  rotateCW: '↻',
  hardDrop: '⤓',
  hold: 'HOLD',
};

const ACTION_NAMES: Record<Action, string> = {
  left: 'Left', right: 'Right', down: 'Soft drop', rotateCCW: 'Rotate CCW',
  rotateCW: 'Rotate CW', hardDrop: 'Hard drop', hold: 'Hold',
};

/** One player's strip of action chips. Decorative: screen readers get the game announcer, not this. */
export class InputDisplay implements InputObserver {
  readonly element: HTMLElement;
  private readonly model: InputDisplayModel;
  private readonly chips = new Map<Action, HTMLElement>();
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(doc: Document, label: string, now?: () => number) {
    this.model = new InputDisplayModel(now);
    this.element = doc.createElement('div');
    this.element.className = 'input-display';
    this.element.setAttribute('aria-hidden', 'true');
    this.element.dataset.player = label;
    const tag = doc.createElement('span');
    tag.className = 'input-display-label';
    tag.textContent = label;
    this.element.append(tag);
    for (const action of ACTIONS) {
      const chip = doc.createElement('span');
      chip.className = 'input-chip';
      chip.dataset.action = action;
      chip.textContent = GLYPHS[action];
      chip.title = ACTION_NAMES[action];
      this.chips.set(action, chip);
      this.element.append(chip);
    }
  }

  observe(event: ActionEvent): void {
    this.model.apply(event);
    this.refresh();
  }

  clear(): void {
    this.model.clear();
    this.refresh();
  }

  setVisible(visible: boolean): void {
    this.element.hidden = !visible;
  }

  dispose(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.element.remove();
  }

  private refresh(): void {
    const lit = this.model.lit();
    for (const [action, chip] of this.chips) chip.classList.toggle('lit', lit.has(action));
    if (this.timer !== null) clearTimeout(this.timer);
    const wait = this.model.nextExpiryIn();
    this.timer = wait === null ? null : setTimeout(() => { this.timer = null; this.refresh(); }, wait + 1);
  }
}
