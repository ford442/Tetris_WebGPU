import { describe, expect, it } from 'vitest';
import { InputDisplay } from '../src/input/inputDisplay.js';

class FakeElement {
  readonly children: FakeElement[] = [];
  readonly attributes = new Map<string, string>();
  readonly style = { cssText: '' };
  readonly ownerDocument = fakeDocument;
  parent: FakeElement | null = null;
  textContent = '';
  hidden = false;

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  appendChild(child: FakeElement): void {
    child.parent = this;
    this.children.push(child);
  }

  remove(): void {
    if (!this.parent) return;
    const index = this.parent.children.indexOf(this);
    if (index >= 0) this.parent.children.splice(index, 1);
    this.parent = null;
  }
}

const fakeDocument = { createElement: () => new FakeElement() };

function setup(playerCount: 1 | 2 = 1) {
  const container = new FakeElement();
  const display = new InputDisplay(container as unknown as HTMLElement, playerCount);
  const overlay = container.children[0]!;
  return { container, display, overlay };
}

describe('InputDisplay', () => {
  it('creates an initially hidden, labelled, non-interactive single-player display', () => {
    const { display, overlay } = setup();
    expect(overlay.hidden).toBe(true);
    expect(overlay.attributes.get('role')).toBe('group');
    expect(overlay.attributes.get('aria-label')).toBe('Held inputs');
    expect(overlay.attributes.has('aria-live')).toBe(false);
    expect(overlay.style.cssText).toContain('pointer-events:none');
    expect(overlay.children.map((row) => row.textContent)).toEqual(['Player 1 — Held: None']);
    display.show();
    expect(overlay.hidden).toBe(false);
    display.hide();
    expect(overlay.hidden).toBe(true);
    display.show();
    expect(overlay.hidden).toBe(false);
  });

  it('replaces snapshots in a stable order and supports all logical actions', () => {
    const { display, overlay } = setup();
    display.setHeldActions(1, ['hold', 'right', 'left', 'rotateCW', 'down', 'hardDrop', 'rotateCCW', 'left']);
    expect(overlay.children[0]!.textContent).toBe(
      'Player 1 — Held: Left, Right, Soft drop, Rotate clockwise, Rotate counterclockwise, Hard drop, Hold',
    );
    display.setHeldActions(1, ['hold']);
    expect(overlay.children[0]!.textContent).toBe('Player 1 — Held: Hold');
    display.setHeldActions(1, []);
    expect(overlay.children[0]!.textContent).toBe('Player 1 — Held: None');
    expect(() => display.setHeldActions(2, ['left'])).toThrow(RangeError);
  });

  it('keeps players independent, clears while hidden, and disposes only its own overlay', () => {
    const { container, display, overlay } = setup(2);
    const sibling = new FakeElement();
    container.appendChild(sibling);
    display.setHeldActions(1, ['left']);
    display.setHeldActions(2, ['right', 'hold']);
    expect(overlay.children.map((row) => row.textContent)).toEqual([
      'Player 1 — Held: Left',
      'Player 2 — Held: Right, Hold',
    ]);
    display.show();
    display.hide();
    display.clear();
    expect(overlay.hidden).toBe(true);
    display.show();
    expect(overlay.children.map((row) => row.textContent)).toEqual([
      'Player 1 — Held: None',
      'Player 2 — Held: None',
    ]);
    display.dispose();
    display.dispose();
    expect(container.children).toEqual([sibling]);
  });
});
