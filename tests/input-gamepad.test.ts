import { describe, expect, it, vi } from 'vitest';
import { GamepadSource, rumbleEffect, type GamepadHost } from '../src/input/gamepadSource.js';
import { actionsOf, readPadControls, PAD_BUTTON_INDEX, type PadControl, type PadSnapshot } from '../src/input/gamepadMap.js';
import { InputProfile } from '../src/input/inputProfile.js';
import { defaultControlSettings } from '../src/input/controlSettings.js';
import { PadAssigner } from '../src/input/padAssigner.js';
import type { ActionEvent, InputSink, SystemCommand } from '../src/input/inputSource.js';
import { MenuIntentTracker, MENU_REPEAT_DELAY_MS, MENU_REPEAT_INTERVAL_MS } from '../src/input/menuIntents.js';

function pad(index: number, pressed: PadControl[] = [], axes: [number, number] = [0, 0], over: Partial<PadSnapshot> = {}): PadSnapshot {
  const buttons = Array.from({ length: 17 }, () => ({ pressed: false, value: 0 }));
  for (const c of pressed) buttons[PAD_BUTTON_INDEX[c]!] = { pressed: true, value: 1 };
  return { index, id: `Pad ${index} (STANDARD GAMEPAD)`, connected: true, mapping: 'standard', buttons, axes: [axes[0], axes[1], 0, 0], ...over };
}

class Rig implements InputSink {
  pads: (PadSnapshot | null)[] = [];
  polls = 0;
  events: ActionEvent[] = [];
  commands: SystemCommand[] = [];
  readonly host: GamepadHost = { getGamepads: () => { this.polls++; return this.pads; } };
  readonly target = new EventTarget();
  readonly profile = new InputProfile(defaultControlSettings());
  constructor(players: 1 | 2 = 1, preferred: (id: string) => 0 | 1 | undefined = () => undefined) {
    this.assigner = new PadAssigner(() => players, preferred);
    this.source = new GamepadSource(this.profile, this.assigner, this.host, this.target);
    this.pads = [pad(0)];
    this.source.attach(this);
    this.polls = 0;
  }
  readonly assigner: PadAssigner;
  readonly source: GamepadSource;
  onAction(e: ActionEvent) { this.events.push(e); }
  onCommand(c: SystemCommand) { this.commands.push(c); }
  summary() { return this.events.map((e) => `${e.player}:${e.action}:${e.phase}`); }
}

describe('standard-mapping pad reading', () => {
  it('maps d-pad and face buttons to the logical actions', () => {
    expect([...actionsOf(readPadControls(pad(0, ['dpadLeft', 'a', 'y']), 0.4))].sort()).toEqual(['hold', 'left', 'rotateCW']);
    expect([...actionsOf(readPadControls(pad(0, ['dpadUp']), 0.4))]).toEqual(['hardDrop']);
  });

  it('applies the stick deadzone', () => {
    expect(readPadControls(pad(0, [], [0.3, 0]), 0.4).size).toBe(0);
    expect(readPadControls(pad(0, [], [-0.6, 0]), 0.4).has('stickLeft')).toBe(true);
    expect(readPadControls(pad(0, [], [0.5, 0.1]), 0.4).has('stickRight')).toBe(true);
    // a radial deadzone: a diagonal under the threshold in magnitude is still dead
    expect(readPadControls(pad(0, [], [0.28, 0.28]), 0.4).size).toBe(0);
  });

  it('a diagonal flick fires one direction (the dominant axis), and stick-up maps to no action', () => {
    const c = readPadControls(pad(0, [], [-0.7, 0.5]), 0.4);
    expect([...c]).toEqual(['stickLeft']);
    const up = readPadControls(pad(0, [], [0, -0.9]), 0.4);
    expect(up.has('stickUp')).toBe(true);
    expect(actionsOf(up).size).toBe(0);
  });

  it('hysteresis: a held stick does not flutter at the deadzone edge', () => {
    const first = readPadControls(pad(0, [], [-0.45, 0]), 0.4);
    expect(first.has('stickLeft')).toBe(true);
    expect(readPadControls(pad(0, [], [-0.36, 0]), 0.4, first).has('stickLeft')).toBe(true);
    expect(readPadControls(pad(0, [], [-0.36, 0]), 0.4).has('stickLeft')).toBe(false);
    expect(readPadControls(pad(0, [], [-0.2, 0]), 0.4, first).has('stickLeft')).toBe(false);
  });

  it('ignores NaN axes and out-of-range buttons from odd devices', () => {
    const odd = pad(0, [], [Number.NaN, Number.NaN]);
    expect(readPadControls({ ...odd, buttons: [] }, 0.4).size).toBe(0);
  });
});

describe('GamepadSource', () => {
  it('samples getGamepads once per poll and emits edges, not levels', () => {
    const rig = new Rig();
    rig.pads = [pad(0, ['dpadLeft'])];
    rig.source.poll();
    expect(rig.polls).toBe(1);
    expect(rig.summary()).toEqual(['0:left:down']);
    rig.source.poll();
    rig.source.poll();
    expect(rig.summary()).toEqual(['0:left:down']); // still held: no new events
    rig.pads = [pad(0)];
    rig.source.poll();
    expect(rig.summary()).toEqual(['0:left:down', '0:left:up']);
    expect(rig.polls).toBe(4);
  });

  it('uses tokens per control so a d-pad and a stick on the same action do not cancel each other', () => {
    const rig = new Rig();
    rig.pads = [pad(0, ['dpadLeft'], [-0.9, 0])];
    rig.source.poll();
    const tokens = rig.events.map((e) => e.token).sort();
    expect(tokens).toEqual(['gp0:dpadLeft', 'gp0:stickLeft']);
  });

  it('Start is the pause command, once per press', () => {
    const rig = new Rig();
    rig.pads = [pad(0, ['start'])];
    rig.source.poll();
    rig.source.poll();
    expect(rig.commands).toEqual(['pause']);
    expect(rig.events).toEqual([]);
  });

  it('does not touch getGamepads while no pad has ever been seen', () => {
    const rig = new Rig();
    rig.pads = [];
    rig.source.detach();
    rig.source.attach(rig);
    rig.polls = 0;
    rig.source.poll();
    expect(rig.polls).toBe(0);
    rig.pads = [pad(0, ['a'])];
    rig.target.dispatchEvent(new Event('gamepadconnected'));
    rig.source.poll();
    expect(rig.polls).toBe(1);
    expect(rig.summary()).toEqual(['0:rotateCW:down']);
  });

  it('hot-plug: a disconnect releases held controls, pauses play, and frees the seat for the replug', () => {
    const rig = new Rig();
    rig.pads = [pad(0, ['dpadRight'])];
    rig.source.poll();
    rig.pads = [null];
    rig.source.poll();
    expect(rig.summary()).toEqual(['0:right:down', '0:right:up']);
    expect(rig.commands).toEqual(['pause']);
    expect(rig.assigner.playerFor(0)).toBeNull();
    rig.pads = [pad(0, ['dpadLeft'])];
    rig.source.poll();
    expect(rig.summary().at(-1)).toBe('0:left:down');
  });

  it('ignores pads without the standard mapping', () => {
    const rig = new Rig();
    rig.pads = [pad(0, ['a'], [0, 0], { mapping: '' })];
    rig.source.poll();
    expect(rig.events).toEqual([]);
  });

  it('releaseAll emits ups, and what is still down afterwards must be let go and pressed again', () => {
    const rig = new Rig();
    rig.pads = [pad(0, ['dpadLeft'])];
    rig.source.poll();
    rig.source.releaseAll();
    expect(rig.summary()).toEqual(['0:left:down', '0:left:up']);
    rig.source.poll();
    expect(rig.summary()).toEqual(['0:left:down', '0:left:up']); // still held: not a new press
    rig.pads = [pad(0)];
    rig.source.poll();
    rig.pads = [pad(0, ['dpadLeft'])];
    rig.source.poll();
    expect(rig.summary().at(-1)).toBe('0:left:down');
  });

  it('the Start press that resumed a game does not pause it again on the first tick', () => {
    const rig = new Rig();
    rig.pads = [pad(0, ['start'])];
    rig.source.releaseAll(); // controller.resume() -> releaseAllInputs()
    rig.source.poll();
    rig.source.poll();
    expect(rig.commands).toEqual([]);
    rig.pads = [pad(0)];
    rig.source.poll();
    rig.pads = [pad(0, ['start'])];
    rig.source.poll();
    expect(rig.commands).toEqual(['pause']);
  });
});

describe('device → player assignment (local versus)', () => {
  it('solo: every pad is player 1', () => {
    const rig = new Rig(1);
    rig.pads = [pad(0, ['a']), pad(1, ['b'])];
    rig.source.poll();
    expect(rig.events.map((e) => e.player)).toEqual([0, 0]);
  });

  it('versus: pads join in order of first press, a third is ignored', () => {
    const rig = new Rig(2);
    rig.pads = [pad(0), pad(1), pad(2)];
    rig.source.poll();
    rig.pads = [pad(0), pad(1, ['dpadLeft']), pad(2)];
    rig.source.poll(); // pad 1 presses first: it takes player 1
    rig.pads = [pad(0, ['dpadRight']), pad(1, ['dpadLeft']), pad(2)];
    rig.source.poll();
    rig.pads = [pad(0, ['dpadRight']), pad(1, ['dpadLeft']), pad(2, ['a'])];
    rig.source.poll();
    expect(rig.summary()).toEqual(['0:left:down', '1:right:down']);
    expect(rig.assigner.padOf(0)).toBe(1);
    expect(rig.assigner.padOf(1)).toBe(0);
    expect(rig.assigner.playerFor(2)).toBeNull();
  });

  it('versus: a remembered preference (by pad id) takes its player when free', () => {
    const rig = new Rig(2, (id) => (id.startsWith('Pad 0') ? 1 : undefined));
    rig.pads = [pad(0, ['a'])];
    rig.source.poll();
    expect(rig.events[0]!.player).toBe(1);
    rig.pads = [pad(0, ['a']), pad(1, ['a'])];
    rig.source.poll();
    expect(rig.assigner.playerFor(1)).toBe(0);
  });
});

describe('rumble', () => {
  function rumbleRig(rumble = true) {
    const rig = new Rig();
    const playEffect = vi.fn(() => Promise.resolve('complete'));
    rig.pads = [{ ...pad(0, ['a']), vibrationActuator: { playEffect } } as PadSnapshot];
    rig.profile.update({ gamepad: { ...rig.profile.controls.gamepad, rumble } });
    rig.source.poll();
    return { rig, playEffect };
  }

  it('plays a dual-rumble effect on the pad that drives the player', () => {
    const { rig, playEffect } = rumbleRig();
    rig.source.rumble(0, 'lineClear', 4);
    expect(playEffect).toHaveBeenCalledWith('dual-rumble', expect.objectContaining({ duration: rumbleEffect('lineClear', 4).duration }));
  });

  it('a tetris rumbles harder and longer than a single, and a hard drop is a short thud', () => {
    expect(rumbleEffect('lineClear', 4).strong).toBeGreaterThan(rumbleEffect('lineClear', 1).strong);
    expect(rumbleEffect('lineClear', 4).duration).toBeGreaterThan(rumbleEffect('hardDrop').duration);
    expect(rumbleEffect('lineClear', 99).strong).toBeLessThanOrEqual(1);
  });

  it('is silent when switched off, with no pad for the player, or when the pad cannot vibrate', () => {
    const off = rumbleRig(false);
    off.rig.source.rumble(0, 'hardDrop');
    expect(off.playEffect).not.toHaveBeenCalled();

    const on = rumbleRig();
    on.rig.source.rumble(1, 'hardDrop'); // nobody is player 2
    expect(on.playEffect).not.toHaveBeenCalled();

    const plain = new Rig();
    plain.pads = [pad(0, ['a'])];
    plain.source.poll();
    expect(() => plain.source.rumble(0, 'hardDrop')).not.toThrow();
  });

  it('swallows a rejecting or throwing actuator', async () => {
    const rig = new Rig();
    rig.pads = [{ ...pad(0, ['a']), vibrationActuator: { playEffect: () => Promise.reject(new Error('busy')) } } as PadSnapshot];
    rig.source.poll();
    expect(() => rig.source.rumble(0, 'hardDrop')).not.toThrow();
    rig.pads = [{ ...pad(0, ['a']), vibrationActuator: { playEffect: () => { throw new Error('nope'); } } } as PadSnapshot];
    rig.source.poll();
    expect(() => rig.source.rumble(0, 'hardDrop')).not.toThrow();
    await Promise.resolve();
  });
});

describe('MenuIntentTracker', () => {
  it('fires once per press and auto-repeats directions only after a delay', () => {
    const t = new MenuIntentTracker();
    expect(t.update(new Set<PadControl>(['dpadDown']), 0)).toEqual(['down']);
    expect(t.update(new Set<PadControl>(['dpadDown']), 100)).toEqual([]);
    expect(t.update(new Set<PadControl>(['dpadDown']), MENU_REPEAT_DELAY_MS)).toEqual(['down']);
    expect(t.update(new Set<PadControl>(['dpadDown']), MENU_REPEAT_DELAY_MS + MENU_REPEAT_INTERVAL_MS)).toEqual(['down']);
    expect(t.update(new Set(), MENU_REPEAT_DELAY_MS + 200)).toEqual([]);
    expect(t.update(new Set<PadControl>(['stickDown']), 1000)).toEqual(['down']);
  });

  it('confirm / back / start are edge-only (holding A does not click forever)', () => {
    const t = new MenuIntentTracker();
    expect(t.update(new Set<PadControl>(['a']), 0)).toEqual(['confirm']);
    expect(t.update(new Set<PadControl>(['a']), 5000)).toEqual([]);
    expect(t.update(new Set<PadControl>(['b', 'start']), 5100).sort()).toEqual(['back', 'start']);
  });
});
