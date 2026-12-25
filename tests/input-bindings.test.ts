import { describe, expect, it } from 'vitest';
import { ACTIONS } from '../src/input/actions.js';
import {
  bindKey,
  bindingsAreDefault,
  buildKeyMap,
  defaultBindingSet,
  findBindingOwner,
  MAX_KEYS_PER_ACTION,
  parseBindingSet,
  resetBindings,
  unbindKey,
} from '../src/input/bindings.js';
import { keyLabel, loadKeyLayoutMap } from '../src/input/keyLabels.js';

describe('default bindings', () => {
  it('have no key bound twice, across both players', () => {
    const set = defaultBindingSet();
    const seen = new Set<string>();
    for (const p of [0, 1] as const) {
      for (const a of ACTIONS) {
        for (const code of set[p][a]) {
          expect(seen.has(code), code).toBe(false);
          seen.add(code);
        }
      }
    }
  });

  it('keep the keys the game always shipped with', () => {
    const map = buildKeyMap(defaultBindingSet());
    expect(map.get('ArrowLeft')).toEqual({ player: 0, action: 'left' });
    expect(map.get('Space')).toEqual({ player: 0, action: 'hardDrop' });
    expect(map.get('KeyC')).toEqual({ player: 0, action: 'hold' });
    expect(map.get('KeyW')).toEqual({ player: 1, action: 'hardDrop' });
    expect(map.get('Tab')).toEqual({ player: 1, action: 'hold' });
  });
});

describe('bindKey', () => {
  it('adds a free key', () => {
    const r = bindKey(defaultBindingSet(), 0, 'rotateCW', 'KeyV');
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.set[0].rotateCW).toContain('KeyV');
  });

  it('detects a conflict with the same player and with the other player', () => {
    const set = defaultBindingSet();
    const same = bindKey(set, 0, 'left', 'ArrowRight');
    expect(same).toMatchObject({ ok: false, reason: 'conflict', conflict: { player: 0, action: 'right' } });
    const other = bindKey(set, 0, 'left', 'KeyD');
    expect(other).toMatchObject({ ok: false, reason: 'conflict', conflict: { player: 1, action: 'right' } });
  });

  it('replace moves the key from its old owner', () => {
    const r = bindKey(defaultBindingSet(), 0, 'left', 'KeyD', { replace: true });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.set[0].left).toContain('KeyD');
      expect(r.set[1].right).not.toContain('KeyD');
      expect(r.replaced).toEqual({ player: 1, action: 'right' });
      expect(findBindingOwner(r.set, 'KeyD')).toEqual({ player: 0, action: 'left' });
    }
  });

  it('refuses the keys the game owns, malformed codes, and a fifth key', () => {
    const set = defaultBindingSet();
    for (const code of ['Escape', 'Enter', 'KeyH', 'KeyM']) {
      expect(bindKey(set, 0, 'left', code)).toMatchObject({ ok: false, reason: 'reserved' });
    }
    expect(bindKey(set, 0, 'left', '')).toMatchObject({ ok: false, reason: 'invalid' });
    expect(bindKey(set, 0, 'left', '<script>')).toMatchObject({ ok: false, reason: 'invalid' });
    let cur = set;
    for (const code of ['KeyV', 'KeyB', 'KeyN', 'KeyP', 'KeyO']) {
      const r = bindKey(cur, 0, 'hold', code);
      if (r.ok) cur = r.set;
    }
    expect(cur[0].hold.length).toBe(MAX_KEYS_PER_ACTION);
    expect(bindKey(cur, 0, 'hold', 'KeyU')).toMatchObject({ ok: false, reason: 'full' });
  });

  it('does not mutate its input', () => {
    const set = defaultBindingSet();
    bindKey(set, 0, 'rotateCW', 'KeyV');
    unbindKey(set, 0, 'left', 'ArrowLeft');
    expect(bindingsAreDefault(set)).toBe(true);
  });
});

describe('unbind and reset', () => {
  it('can unbind an action completely, and reset restores defaults', () => {
    let set = unbindKey(defaultBindingSet(), 0, 'left', 'ArrowLeft');
    expect(set[0].left).toEqual([]);
    expect(bindingsAreDefault(set)).toBe(false);
    set = resetBindings(set);
    expect(bindingsAreDefault(set)).toBe(true);
  });

  it('resetting one player does not steal a key the other player took', () => {
    let set = defaultBindingSet();
    set = unbindKey(set, 0, 'left', 'ArrowLeft');
    const r = bindKey(set, 1, 'left', 'ArrowLeft');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const reset = resetBindings(r.set, 0);
    expect(reset[1].left).toContain('ArrowLeft');
    expect(reset[0].left).not.toContain('ArrowLeft');
    expect(bindingsAreDefault(reset, 1)).toBe(false);
  });
});

describe('parseBindingSet', () => {
  it('survives garbage and keeps defaults for what is missing', () => {
    expect(bindingsAreDefault(parseBindingSet(undefined))).toBe(true);
    expect(bindingsAreDefault(parseBindingSet('nope'))).toBe(true);
    const partial = parseBindingSet([{ left: ['KeyJ'] }, {}]);
    expect(partial[0].left).toEqual(['KeyJ']);
    expect(partial[0].right).toEqual(['ArrowRight']);
  });

  it('keeps an explicitly empty list, drops reserved / duplicate / oversized / non-string entries', () => {
    const parsed = parseBindingSet([
      { left: [], right: ['Escape', 'KeyJ', 'KeyJ', 42, 'x'.repeat(99)], down: ['KeyJ'] },
      { left: ['KeyJ', 'KeyU'] },
    ]);
    expect(parsed[0].left).toEqual([]);
    expect(parsed[0].right).toEqual(['KeyJ']);
    expect(parsed[0].down).toEqual([]); // KeyJ is already P1 right
    expect(parsed[1].left).toEqual(['KeyU']);
  });

  it('round-trips through JSON', () => {
    const r = bindKey(defaultBindingSet(), 1, 'hold', 'KeyG');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(parseBindingSet(JSON.parse(JSON.stringify(r.set)))).toEqual(r.set);
  });
});

describe('key labels', () => {
  it('names special keys and falls back to the code', () => {
    expect(keyLabel('ArrowLeft')).toBe('←');
    expect(keyLabel('ShiftLeft')).toBe('L-Shift');
    expect(keyLabel('KeyZ')).toBe('Z');
    expect(keyLabel('Digit4')).toBe('4');
    expect(keyLabel('IntlBackslash')).toBe('IntlBackslash');
  });

  it('uses what the layout prints on the physical key (AZERTY: the QWERTY-Q position prints A)', () => {
    const azerty = { get: (c: string) => ({ KeyQ: 'a', KeyW: 'z', KeyA: 'q' } as Record<string, string>)[c] };
    expect(keyLabel('KeyQ', azerty)).toBe('A');
    expect(keyLabel('KeyW', azerty)).toBe('Z');
    expect(keyLabel('ArrowLeft', azerty)).toBe('←');
    expect(keyLabel('KeyX', azerty)).toBe('X'); // not in the map: fall back
  });

  it('loadKeyLayoutMap resolves null where the API is missing or rejects', async () => {
    expect(await loadKeyLayoutMap({})).toBeNull();
    expect(await loadKeyLayoutMap({ keyboard: { getLayoutMap: () => Promise.reject(new Error('denied')) } })).toBeNull();
    const map = { get: () => 'q' };
    expect(await loadKeyLayoutMap({ keyboard: { getLayoutMap: () => Promise.resolve(map) } })).toBe(map);
  });
});
