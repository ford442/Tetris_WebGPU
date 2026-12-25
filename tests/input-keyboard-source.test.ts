import { describe, expect, it } from 'vitest';
import { bindKey, defaultBindingSet } from '../src/input/bindings.js';
import { defaultControlSettings } from '../src/input/controlSettings.js';
import { InputProfile } from '../src/input/inputProfile.js';
import type { ActionEvent, InputSink } from '../src/input/inputSource.js';
import { KeyboardSource } from '../src/input/keyboardSource.js';

function key(type: 'keydown' | 'keyup', code: string, over: Record<string, unknown> = {}): Event & { prevented: boolean } {
  const e = new Event(type, { cancelable: true }) as Event & { prevented: boolean };
  Object.assign(e, { code, repeat: false, ctrlKey: false, metaKey: false, altKey: false }, over);
  e.prevented = false;
  const original = e.preventDefault.bind(e);
  e.preventDefault = () => { e.prevented = true; original(); };
  return e;
}

function rig(options: ConstructorParameters<typeof KeyboardSource>[1] = {}) {
  const target = new EventTarget();
  const profile = new InputProfile(defaultControlSettings());
  const events: ActionEvent[] = [];
  const sink: InputSink = { onAction: (e) => events.push(e), onCommand: () => {} };
  const source = new KeyboardSource(profile, { ...options, target: target as unknown as Document });
  source.attach(sink);
  return { target, profile, events, source };
}

describe('KeyboardSource', () => {
  it('turns bound keys into logical down / up events for the right player', () => {
    const { target, events } = rig();
    target.dispatchEvent(key('keydown', 'ArrowLeft'));
    target.dispatchEvent(key('keydown', 'KeyW'));
    target.dispatchEvent(key('keyup', 'ArrowLeft'));
    expect(events.map((e) => `${e.player}:${e.action}:${e.phase}:${e.token}`)).toEqual([
      '0:left:down:kb:ArrowLeft',
      '1:hardDrop:down:kb:KeyW',
      '0:left:up:kb:ArrowLeft',
    ]);
  });

  it('ignores unbound keys, auto-repeat and modified presses (Ctrl+Z is not a rotate)', () => {
    const { target, events } = rig();
    target.dispatchEvent(key('keydown', 'KeyP'));
    target.dispatchEvent(key('keydown', 'ArrowLeft', { repeat: true }));
    target.dispatchEvent(key('keydown', 'KeyZ', { ctrlKey: true }));
    expect(events).toEqual([]);
  });

  it('a rebind applies to the very next key press, and the old key goes dead', () => {
    const { target, events, profile } = rig();
    const r = bindKey(profile.controls.bindings, 0, 'rotateCW', 'KeyV');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    profile.update({ bindings: r.set });
    target.dispatchEvent(key('keydown', 'KeyV'));
    expect(events.at(-1)).toMatchObject({ action: 'rotateCW', phase: 'down' });
    const removed = defaultBindingSet();
    removed[0].rotateCW = [];
    profile.update({ bindings: removed });
    events.length = 0;
    target.dispatchEvent(key('keydown', 'KeyX'));
    expect(events).toEqual([]);
  });

  it('releases the key it pressed even if it was rebound while held', () => {
    const { target, events, profile } = rig();
    target.dispatchEvent(key('keydown', 'ArrowLeft'));
    const none = defaultBindingSet();
    none[0].left = [];
    profile.update({ bindings: none });
    target.dispatchEvent(key('keyup', 'ArrowLeft'));
    expect(events.at(-1)).toMatchObject({ action: 'left', phase: 'up' });
  });

  it('can be limited to one player (online play is player 1 only)', () => {
    const { target, events } = rig({ players: [0] });
    target.dispatchEvent(key('keydown', 'KeyA'));
    target.dispatchEvent(key('keydown', 'ArrowDown'));
    expect(events.map((e) => e.action)).toEqual(['down']);
  });

  it('prevents default only when asked (so Tab / Space do not act on the page during play)', () => {
    let playing = false;
    const { target } = rig({ preventDefault: () => playing });
    const idle = key('keydown', 'Space');
    target.dispatchEvent(idle);
    expect(idle.prevented).toBe(false);
    playing = true;
    const live = key('keydown', 'Tab');
    target.dispatchEvent(live);
    expect(live.prevented).toBe(true);
  });

  it('releaseAll emits ups for what is held; detach stops delivery', () => {
    const { target, events, source } = rig();
    target.dispatchEvent(key('keydown', 'ArrowDown'));
    source.releaseAll();
    expect(events.at(-1)).toMatchObject({ action: 'down', phase: 'up' });
    source.detach();
    events.length = 0;
    target.dispatchEvent(key('keydown', 'ArrowDown'));
    expect(events).toEqual([]);
  });
});
