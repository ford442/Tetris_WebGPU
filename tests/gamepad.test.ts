import { afterEach, describe, expect, it, vi } from 'vitest';
import Game from '../src/game.js';
import Controller from '../src/controller.js';
import { GAMEPAD_ACTIONS, GAMEPAD_KEY_MAP, GAMEPAD_MENU, GamepadActionSource, GamepadInput, gamepadActionBit } from '../src/input/gamepad.js';
import { navigateGamepadMenu, startGamepadMenu, stopGamepadMenu } from '../src/a11y/gamepadMenu.js';
import { FrameStepper } from '../src/replay/frameStepper.js';
import { ReplayRecorder } from '../src/replay/recorder.js';
import { decodeInputStream } from '../src/replay/format.js';
import { REPLAY_ACTION } from '../src/replay/actions.js';
import { createDefaultInputSettings } from '../src/settings/inputSettings.js';
import { releaseKey, type ControllerInputHost } from '../src/controller/keyboard.js';
import { isActionPressed } from '../src/input/dasArr.js';
import { switchPausedMode } from '../src/a11y/modeSwitch.js';

function pad(index: number, buttons: number[] = [], x = 0, y = 0, id = `pad-${index}`): Gamepad {
  return {
    index, id, connected: true, mapping: 'standard', axes: [x, y], timestamp: 0,
    buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: buttons.includes(i), touched: false, value: buttons.includes(i) ? 1 : 0 })),
  } as unknown as Gamepad;
}

afterEach(() => {
  stopGamepadMenu();
  vi.unstubAllGlobals();
});

describe('standard gamepad input', () => {
  it('maps buttons and deadzone axes to edges, ignoring unsupported pads', () => {
    let pads: (Gamepad | null)[] = [pad(0, [0, 1, 4, 9, 12, 13, 14, 15], 0.5, -0.5)];
    vi.stubGlobal('navigator', { getGamepads: () => pads });
    const input = new GamepadInput();
    const first = input.poll()[0];
    for (const action of GAMEPAD_ACTIONS) expect(first.pressed & gamepadActionBit(action)).toBeTruthy();
    expect(first.pressed & GAMEPAD_MENU.pause).toBeTruthy();
    expect(input.poll()[0].pressed).toBe(0);
    pads = [pad(0, [], 0.5, -0.5)];
    expect(input.poll()[0].held).toBe(0);
    pads = [pad(0, [], 0.51, 0.51)];
    expect(input.poll()[0].pressed).toBe(gamepadActionBit('right') | gamepadActionBit('down'));
    pads = [{ ...pad(0), mapping: '' }];
    expect(input.poll()[0].released).toBe(gamepadActionBit('right') | gamepadActionBit('down'));
  });

  it('keeps player slots stable across disconnect, sparse arrays, and replacement', () => {
    let pads: (Gamepad | null)[] = [pad(0, [14]), null, pad(2, [15])];
    const getGamepads = vi.fn(() => pads);
    vi.stubGlobal('navigator', { getGamepads });
    const input = new GamepadInput();
    expect(input.poll().map((s) => s.pressed)).toEqual([gamepadActionBit('left'), gamepadActionBit('right')]);
    pads = [null, null, pad(2, [15])];
    const disconnected = input.poll();
    expect(disconnected[0].released).toBe(gamepadActionBit('left'));
    expect(disconnected[1].held).toBe(gamepadActionBit('right'));
    pads = [null, pad(1, [13]), pad(2, [15])];
    expect(input.poll().map((s) => s.pressed)).toEqual([gamepadActionBit('down'), 0]);
    pads = [null, pad(1, [13], 0, 0, 'replacement'), pad(2, [15])];
    const replacement = input.poll()[0];
    expect(replacement.released).toBe(gamepadActionBit('down'));
    expect(replacement.pressed).toBe(gamepadActionBit('down'));
    expect(getGamepads).toHaveBeenCalledTimes(4);
  });

  it('tolerates unavailable or blocked browser APIs', () => {
    vi.stubGlobal('navigator', { getGamepads: () => { throw new Error('denied'); } });
    expect(new GamepadInput().poll()[0]).toEqual({ held: 0, pressed: 0, released: 0 });
  });
});

describe('live gamepad actions', () => {
  it('records a fresh press once, repeats via DAS, and records the resulting replay actions', () => {
    let buttons = [14];
    vi.stubGlobal('navigator', { getGamepads: () => [pad(0, buttons)] });
    vi.stubGlobal('document', { querySelector: () => null });
    const game = new Game();
    game.reset({ seed: 42 });
    const stepper = new FrameStepper(game);
    const recorder = new ReplayRecorder();
    recorder.start(42, game.modeId);
    stepper.sink = recorder;
    const controller = Object.assign(Object.create(Controller.prototype), {
      game, stepper, isPlaying: true, isPaused: false,
      keys: {}, keyMap: { ...GAMEPAD_KEY_MAP },
      actionTimers: { left: 0, right: 0, down: 0, rotateCW: 0, rotateCCW: 0, hardDrop: 0, hold: 0 },
      lastDirection: null, hint: { update: vi.fn() },
      lastPiecesPlaced: 0, inputSettings: createDefaultInputSettings(),
      inputDisplay: { setHeldActions: vi.fn() },
      gamepadSource: new GamepadActionSource(),
      viewWebGPU: {}, soundManager: { playMove: vi.fn() },
    }) as Controller;
    controller.handleInput(16.7);
    stepper.advance();
    for (let i = 0; i < 10; i++) {
      controller.handleInput(16.7);
      stepper.advance();
    }
    expect(game.runStats.inputs).toBe(1);
    const events = decodeInputStream(recorder.stop().inputs);
    expect(events.length).toBeGreaterThan(1);
    expect(events.every((event) => event.mask === REPLAY_ACTION.LEFT)).toBe(true);
    buttons = [];
    controller.handleInput(16.7);
    expect(controller.isActionPressed('left')).toBe(false);
  });

  it('keeps SOCD direction while another physical key still holds it', () => {
    const keys: Record<string, boolean> = { ArrowLeft: true, KeyA: true, ArrowRight: true };
    const keyMap = { ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right' };
    const host = {
      keys, keyMap, lastDirection: 'left',
      isActionPressed: (action: string) => isActionPressed(action, keys, keyMap),
    } as unknown as ControllerInputHost;
    releaseKey(host, 'ArrowLeft');
    expect(host.lastDirection).toBe('left');
    releaseKey(host, 'KeyA');
    expect(host.lastDirection).toBe('right');
  });
});

describe('menu navigation', () => {
  it('moves focus, confirms, and stops its polling loop when gameplay resumes', () => {
    let active: FakeElement;
    class FakeElement {
      id = '';
      hidden = false;
      parentElement: FakeElement | null = null;
      items: FakeElement[] = [];
      click = vi.fn();
      focus(): void { active = this; }
      contains(element: FakeElement): boolean { return this.items.includes(element); }
      querySelectorAll(): FakeElement[] { return this.items; }
    }
    const root = new FakeElement();
    root.id = 'pause-menu';
    const first = new FakeElement();
    const second = new FakeElement();
    root.items = [first, second];
    active = first;
    vi.stubGlobal('HTMLElement', FakeElement);
    vi.stubGlobal('HTMLInputElement', class extends FakeElement {});
    vi.stubGlobal('HTMLSelectElement', class extends FakeElement {});
    vi.stubGlobal('getComputedStyle', () => ({ display: 'block', visibility: 'visible' }));
    vi.stubGlobal('document', {
      querySelector: () => null,
      getElementById: (id: string) => id === 'pause-menu' ? root : null,
      get activeElement() { return active; },
      body: root,
    });
    navigateGamepadMenu(gamepadActionBit('down'));
    expect(active).toBe(second);
    navigateGamepadMenu(GAMEPAD_MENU.confirm);
    expect(second.click).toHaveBeenCalledOnce();

    let replayVisible = false;
    let selected = 'marathon';
    const calls: string[] = [];
    second.click.mockImplementation(() => switchPausedMode(
      'versus',
      () => { calls.push('solo'); replayVisible = true; },
      () => { calls.push('versus'); },
      () => { calls.push('online'); },
      () => { calls.push('hide replay'); replayVisible = false; },
      (mode) => { selected = mode; },
      () => { calls.push('start'); },
    ));
    vi.stubGlobal('navigator', { getGamepads: () => [pad(0, [0])] });
    navigateGamepadMenu(new GamepadInput().poll()[0].pressed);
    expect(selected).toBe('versus');
    expect(replayVisible).toBe(false);
    expect(calls).toEqual(['solo', 'versus', 'online', 'hide replay', 'start']);

    const callbacks = new Map<number, FrameRequestCallback>();
    let id = 0;
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { callbacks.set(++id, cb); return id; });
    vi.stubGlobal('cancelAnimationFrame', (n: number) => callbacks.delete(n));
    const getGamepads = vi.fn(() => []);
    vi.stubGlobal('navigator', { getGamepads });
    startGamepadMenu();
    startGamepadMenu();
    expect(callbacks.size).toBe(1);
    const callback = callbacks.get(1)!;
    callbacks.delete(1);
    callback(16);
    expect(getGamepads).toHaveBeenCalledOnce();
    expect(callbacks.size).toBe(1);
    stopGamepadMenu();
    expect(callbacks.size).toBe(0);
  });
});
