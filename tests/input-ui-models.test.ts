import { describe, expect, it } from 'vitest';
import { bindKey, defaultBindingSet } from '../src/input/bindings.js';
import { FLASH_MS, InputDisplayModel } from '../src/input/inputDisplay.js';
import type { ActionEvent } from '../src/input/inputSource.js';
import { buildControlsReference, summarizeMovement } from '../src/ui/controlsReference.js';
import { RunStats } from '../src/game/runStats.js';

const ev = (action: ActionEvent['action'], phase: ActionEvent['phase'], token = `t:${action}`): ActionEvent =>
  ({ player: 0, action, phase, token, source: 'keyboard' });

describe('controls reference is generated from the live bindings', () => {
  it('lists every action with its keys, and reflects a rebind', () => {
    const before = buildControlsReference(defaultBindingSet());
    expect(before.find((r) => r.id === 'key-hardDrop')!.keys).toEqual(['Space', '↑', 'W']);
    expect(before.find((r) => r.id === 'key-rotateCW')!.keys).toEqual(['X', 'E', 'L']);

    const r = bindKey(defaultBindingSet(), 0, 'rotateCW', 'KeyV');
    if (!r.ok) throw new Error('bind failed');
    const after = buildControlsReference(r.set);
    expect(after.find((x) => x.id === 'key-rotateCW')!.keys).toContain('V');
  });

  it('labels keys through the keyboard layout where one is available', () => {
    const azerty = { get: (c: string) => ({ KeyQ: 'a', KeyA: 'q' } as Record<string, string>)[c] };
    const rows = buildControlsReference(defaultBindingSet(), { layout: azerty });
    expect(rows.find((x) => x.id === 'key-left')!.keys).toEqual(['←', 'Q']);
  });

  it('versus rows describe both players; gamepad rows only appear with a pad', () => {
    const rows = buildControlsReference(defaultBindingSet());
    expect(rows.filter((r) => r.scope === 'versus').map((r) => r.keys[0])).toEqual(['P1', 'P2']);
    expect(rows.some((r) => r.scope === 'gamepad')).toBe(false);
    const withPad = buildControlsReference(defaultBindingSet(), { gamepad: true });
    expect(withPad.find((r) => r.id === 'pad-hardDrop')!.keys).toEqual(expect.arrayContaining(['RT', 'D-pad ↑']));
    expect(withPad.find((r) => r.id === 'pad-pause')!.keys).toEqual(['Start']);
  });

  it('an unbound action says so instead of rendering an empty chip', () => {
    const set = defaultBindingSet();
    set[1].hold = [];
    const p2 = buildControlsReference(set).find((r) => r.id === 'versus-p2')!;
    expect(p2.label).toContain('Hold: unbound');
  });

  it('summarises movement keys for the HUD', () => {
    expect(summarizeMovement(defaultBindingSet()[0])).toBe('← → ↓');
    expect(summarizeMovement(defaultBindingSet()[1])).toBe('A D S');
  });
});

describe('InputDisplayModel', () => {
  it('lights held actions until released, and taps for a moment', () => {
    let t = 0;
    const m = new InputDisplayModel(() => t);
    m.apply(ev('left', 'down'));
    m.apply(ev('rotateCW', 'down'));
    m.apply(ev('rotateCW', 'up'));
    expect([...m.lit()].sort()).toEqual(['left', 'rotateCW']);
    t = FLASH_MS + 1;
    expect([...m.lit()]).toEqual(['left']);
    m.apply(ev('left', 'up'));
    expect(m.lit().size).toBe(0);
  });

  it('keeps an action lit while any of its controls is held, and shows a touch pulse', () => {
    let t = 0;
    const m = new InputDisplayModel(() => t);
    m.apply(ev('left', 'down', 'kb'));
    m.apply(ev('left', 'down', 'pad'));
    m.apply(ev('left', 'up', 'kb'));
    t = 1000;
    expect(m.lit().has('left')).toBe(true);
    m.apply(ev('hold', 'pulse'));
    expect(m.lit().has('hold')).toBe(true);
    expect(m.nextExpiryIn()).toBeGreaterThan(0);
    m.clear();
    expect(m.lit().size).toBe(0);
    expect(m.nextExpiryIn()).toBeNull();
  });
});

describe('run stats: keys per piece', () => {
  it('counts presses and divides by pieces placed', () => {
    const s = new RunStats();
    expect(s.snapshot(1000).keysPerPiece).toBe(0);
    for (let i = 0; i < 9; i++) s.recordKeyPress();
    s.onPieceLocked();
    s.onPieceLocked();
    s.onPieceLocked();
    const snap = s.snapshot(3000);
    expect(snap.keyPresses).toBe(9);
    expect(snap.keysPerPiece).toBe(3);
    expect(snap.pps).toBe(1);
    s.reset();
    expect(s.snapshot(1000).keyPresses).toBe(0);
  });
});
