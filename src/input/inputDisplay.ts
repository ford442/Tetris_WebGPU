import type { ReplayActionName } from '../replay/actions.js';

export type InputDisplayPlayer = 1 | 2;

const ACTIONS: ReadonlyArray<readonly [ReplayActionName, string]> = [
  ['left', 'Left'],
  ['right', 'Right'],
  ['down', 'Soft drop'],
  ['rotateCW', 'Rotate clockwise'],
  ['rotateCCW', 'Rotate counterclockwise'],
  ['hardDrop', 'Hard drop'],
  ['hold', 'Hold'],
];

/**
 * Passive, initially hidden display of held logical actions. The caller owns input
 * sampling and must clear or update the display when its input state changes.
 */
export class InputDisplay {
  private readonly element: HTMLDivElement;
  private readonly rows: HTMLDivElement[] = [];

  constructor(container: HTMLElement, playerCount: 1 | 2 = 1) {
    if (playerCount !== 1 && playerCount !== 2) {
      throw new RangeError('InputDisplay requires one or two players');
    }

    const document = container.ownerDocument;
    this.element = document.createElement('div');
    this.element.setAttribute('role', 'group');
    this.element.setAttribute('aria-label', 'Held inputs');
    this.element.style.cssText = [
      'position:absolute', 'top:1rem', 'left:1rem', 'z-index:100',
      'max-width:calc(100% - 2rem)', 'box-sizing:border-box',
      'padding:0.5rem 0.75rem', 'border:1px solid #fff', 'border-radius:0.4rem',
      'background:#111', 'color:#fff', 'font:14px/1.5 sans-serif',
      'pointer-events:none',
    ].join(';');
    this.element.hidden = true;

    for (let player = 1; player <= playerCount; player++) {
      const row = document.createElement('div');
      row.textContent = `Player ${player} — Held: None`;
      this.rows.push(row);
      this.element.appendChild(row);
    }
    container.appendChild(this.element);
  }

  /** Replace one player's held-action snapshot; duplicates and input order do not affect display order. */
  setHeldActions(player: InputDisplayPlayer, actions: Iterable<ReplayActionName>): void {
    const row = this.rows[player - 1];
    if (!row) throw new RangeError(`InputDisplay has no player ${player}`);
    const held = new Set(actions);
    const labels = ACTIONS.filter(([name]) => held.has(name)).map(([, label]) => label);
    const text = `Player ${player} — Held: ${labels.length ? labels.join(', ') : 'None'}`;
    if (row.textContent !== text) row.textContent = text;
  }

  show(): void {
    this.element.hidden = false;
  }

  hide(): void {
    this.element.hidden = true;
  }

  /** Clear both players without changing visibility. */
  clear(): void {
    for (let index = 0; index < this.rows.length; index++) {
      this.rows[index]!.textContent = `Player ${index + 1} — Held: None`;
    }
  }

  /** Remove the display from its container. */
  dispose(): void {
    this.element.remove();
  }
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
