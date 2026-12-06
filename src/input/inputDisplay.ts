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
}
