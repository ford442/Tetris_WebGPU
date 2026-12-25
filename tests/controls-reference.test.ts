import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDefaultInputSettings, INPUT_SETTINGS_CHANGE_EVENT } from '../src/settings/inputSettings.js';
import { formatControlKey, initControlsReference } from '../src/ui/controlsReference.js';

class FakeNode {
  className = '';
  textContent = '';
  children: FakeNode[] = [];
  append(...nodes: FakeNode[]): void { this.children.push(...nodes); }
  replaceChildren(...nodes: FakeNode[]): void { this.children = nodes.flatMap((node) => node.children); }
}

describe('pause controls reference', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('formats layout keys and safe fallback labels', () => {
    const layout = new Map([['KeyQ', 'a'], ['KeyX', ''], ['KeyZ', '\u0000']]);
    expect(formatControlKey('KeyQ', layout)).toBe('A');
    expect(formatControlKey('KeyX', layout)).toBe('X');
    expect(formatControlKey('KeyZ', layout)).toBe('Z');
    expect(formatControlKey('ArrowUp', layout)).toBe('Up arrow');
    expect(formatControlKey('ShiftRight')).toBe('Right Shift');
    expect(formatControlKey('Numpad2')).toBe('Numpad 2');
    expect(formatControlKey('IntlBackslash')).toBe('IntlBackslash');
  });

  it('refreshes both players on pause and on settings edits, rejecting stale layout results', async () => {
    const observers: (() => void)[] = [];
    class FakeObserver {
      constructor(callback: () => void) { observers.push(callback); }
      observe(): void {}
    }
    const callbacks: ((layout: Map<string, string>) => void)[] = [];
    const getLayoutMap = vi.fn(() => new Promise<Map<string, string>>((resolve) => callbacks.push(resolve)));
    const win = new EventTarget();
    const stored = createDefaultInputSettings();
    vi.stubGlobal('localStorage', { getItem: () => JSON.stringify({ input: stored }) });
    vi.stubGlobal('navigator', { keyboard: { getLayoutMap }, userAgent: '' });
    vi.stubGlobal('window', win);
    vi.stubGlobal('MutationObserver', FakeObserver);
    vi.stubGlobal('document', {
      createElement: () => new FakeNode(),
      createDocumentFragment: () => new FakeNode(),
      createTextNode: (text: string) => Object.assign(new FakeNode(), { textContent: text }),
    });
    const root = new FakeNode();
    const menu = { style: { display: 'none' } };
    initControlsReference(menu as HTMLElement, root as unknown as HTMLElement);
    const value = (playerIndex: number, actionIndex: number): string =>
      root.children[playerIndex * 2 + 1].children[actionIndex].children[0].textContent;
    expect(root.children[0].textContent).toBe('Player 1');
    expect(root.children[2].textContent).toBe('Player 2');
    expect(value(0, 5)).toBe('Up arrow, Space');
    expect(value(1, 3)).toBe('E, L');
    expect(value(1, 6)).toBe('Tab');

    stored.players.player1.bindings.left = ['KeyB'];
    stored.players.player2.bindings.hold = [];
    menu.style.display = 'flex';
    observers[0]();
    expect(value(0, 0)).toBe('B');
    expect(value(1, 6)).toBe('Unbound');
    const edited = createDefaultInputSettings();
    edited.players.player1.bindings.left = ['KeyV'];
    win.dispatchEvent(Object.assign(new Event(INPUT_SETTINGS_CHANGE_EVENT), { detail: edited }));
    callbacks[0](new Map([['KeyV', 'stale']]));
    callbacks[1](new Map([['KeyV', 'stale']]));
    callbacks[2](new Map([['KeyV', 'w']]));
    await Promise.resolve();
    expect(value(0, 0)).toBe('W');
    expect(value(1, 6)).toBe('Tab');
    menu.style.display = 'none';
    observers[0]();
    expect(getLayoutMap).toHaveBeenCalledTimes(3);
  });

  it('keeps fallback labels if layout access throws or rejects', async () => {
    const win = new EventTarget();
    vi.stubGlobal('window', win);
    vi.stubGlobal('localStorage', undefined);
    vi.stubGlobal('MutationObserver', class { observe(): void {} });
    vi.stubGlobal('document', {
      createElement: () => new FakeNode(),
      createDocumentFragment: () => new FakeNode(),
      createTextNode: (text: string) => Object.assign(new FakeNode(), { textContent: text }),
    });
    for (const getLayoutMap of [
      () => { throw new Error('denied'); },
      () => Promise.reject(new Error('denied')),
    ]) {
      vi.stubGlobal('navigator', { keyboard: { getLayoutMap }, userAgent: '' });
      const root = new FakeNode();
      initControlsReference({ style: { display: 'none' } } as HTMLElement, root as unknown as HTMLElement);
      await Promise.resolve();
      expect(root.children[1].children[5].children[0].textContent).toBe('Up arrow, Space');
    }
  });
});
