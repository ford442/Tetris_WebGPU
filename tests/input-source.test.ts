import { afterEach, describe, expect, it, vi } from 'vitest';
import Game from '../src/game.js';
import Controller from '../src/controller.js';
import VersusController from '../src/versus/VersusController.js';
import { FrameStepper } from '../src/replay/frameStepper.js';
import { ReplayRecorder } from '../src/replay/recorder.js';
import { decodeInputStream } from '../src/replay/format.js';
import { REPLAY_ACTION } from '../src/replay/actions.js';
import { GamepadActionSource, GAMEPAD_KEY_MAP, gamepadActionBit } from '../src/input/gamepad.js';
import { KeyboardInputSource, TouchInputSource, type InputSource, type InputTransition } from '../src/input/inputSource.js';
import { createDefaultInputSettings, inputKeyMap } from '../src/settings/inputSettings.js';

afterEach(() => vi.unstubAllGlobals());

const timers = () => ({ left: 0, right: 0, down: 0, rotateCW: 0, rotateCCW: 0, hardDrop: 0, hold: 0 });

describe('logical InputSource contract', () => {
  it('drains keyboard and touch events and translates gamepad edges and held synchronization', () => {
    const keyboard = new KeyboardInputSource();
    const touch = new TouchInputSource();
    const gamepad = new GamepadActionSource();
    const transitions: InputTransition[] = [];
    const read = (source: InputSource) => source.read((transition) => { transitions.push(transition); });
    keyboard.set('ArrowLeft', 'left', true);
    read(keyboard);
    read(keyboard); // an event is delivered once
    keyboard.set('ArrowLeft', 'left', false);
    read(keyboard);
    touch.setHeld('left', true);
    read(touch);
    touch.pulse('left');
    read(touch);
    touch.setHeld('left', false);
    read(touch);
    const left = gamepadActionBit('left');
    gamepad.setSample({ held: left, pressed: left, released: left });
    read(gamepad);
    expect(transitions.filter((event) => event.action === 'left')).toEqual([
      { code: 'ArrowLeft', action: 'left', kind: 'press' },
      { code: 'ArrowLeft', action: 'left', kind: 'release' },
      { code: 'Touch:left', action: 'left', kind: 'sync' },
      { code: 'Touch:left', action: 'left', kind: 'pulse', repeat: false },
      { code: 'Touch:left', action: 'left', kind: 'release' },
      { code: 'Gamepad:left', action: 'left', kind: 'release' },
      { code: 'Gamepad:left', action: 'left', kind: 'press' },
    ]);
    gamepad.setSample({ held: left, pressed: 0, released: 0 });
    const held: InputTransition[] = [];
    gamepad.read((event) => { if (event.action === 'left') held.push(event); });
    expect(held).toEqual([{ code: 'Gamepad:left', action: 'left', kind: 'sync' }]);
  });

  it('routes keyboard, touch and gamepad through one controller and replay sink', () => {
    vi.stubGlobal('document', { querySelector: () => null });
    const game = new Game();
    game.reset({ seed: 42 });
    const stepper = new FrameStepper(game);
    const recorder = new ReplayRecorder();
    recorder.start(42, game.modeId);
    stepper.sink = recorder;
    const keyboard = new KeyboardInputSource();
    const touch = new TouchInputSource();
    const gamepad = new GamepadActionSource();
    const controller = Object.assign(Object.create(Controller.prototype), {
      game, stepper, isPlaying: true, isPaused: false,
      keys: {}, keyMap: { ArrowLeft: 'left', 'Touch:left': 'left', ...GAMEPAD_KEY_MAP },
      actionTimers: timers(), lastDirection: null,
      keyboardSource: keyboard, touchSource: touch, gamepadSource: gamepad,
      inputDisplay: { setHeldActions: vi.fn() },
      viewWebGPU: {}, soundManager: { playMove: vi.fn() },
    }) as Controller;
    const internal = controller as unknown as {
      readInput(source: InputSource): void;
      handleTouchAction(action: 'left', repeat: boolean): void;
    };
    controller.handleKeyDown({ code: 'ArrowLeft', repeat: false } as KeyboardEvent);
    touch.setHeld('left', true);
    internal.readInput(touch);
    internal.handleTouchAction('left', false);
    const left = gamepadActionBit('left');
    gamepad.setSample({ held: left, pressed: left, released: 0 });
    internal.readInput(gamepad);
    controller.handleKeyUp({ code: 'ArrowLeft' } as KeyboardEvent);
    touch.setHeld('left', false);
    internal.readInput(touch);
    expect(controller.isActionPressed('left')).toBe(true);
    gamepad.setSample({ held: 0, pressed: 0, released: left });
    internal.readInput(gamepad);
    expect(controller.isActionPressed('left')).toBe(false);
    expect(game.runStats.inputs).toBe(3);
    const events = decodeInputStream(recorder.stop().inputs);
    expect(events.length).toBeGreaterThan(0);
    expect(events.every((event) => event.mask === REPLAY_ACTION.LEFT)).toBe(true);
  });

  it('keeps player sources and held states separate in versus', () => {
    const settings = createDefaultInputSettings();
    const games = [new Game(), new Game({ wasmBoardId: 1 })];
    for (const [i, game] of games.entries()) game.reset({ seed: 10 + i });
    const players = games.map((game, i) => ({
      game, stepper: new FrameStepper(game), keys: {},
      keyMap: { ...inputKeyMap(i === 0 ? settings.players.player1 : settings.players.player2), ...GAMEPAD_KEY_MAP },
      actionTimers: timers(), lastDirection: null,
    }));
    const controller = Object.assign(Object.create(VersusController.prototype), {
      players, isPlaying: true, isPaused: false, cpu: null,
      keyboardSource: new KeyboardInputSource(),
      inputDisplay: { setHeldActions: vi.fn() },
      soundManager: { playMove: vi.fn() },
    }) as VersusController;
    const internal = controller as unknown as {
      handleKeyDown(event: KeyboardEvent): void;
      readPlayerInput(player: 0 | 1, source: InputSource): void;
    };
    internal.handleKeyDown({ code: 'ArrowLeft', repeat: false, preventDefault: vi.fn() } as unknown as KeyboardEvent);
    const gamepad = new GamepadActionSource();
    const right = gamepadActionBit('right');
    gamepad.setSample({ held: right, pressed: right, released: 0 });
    internal.readPlayerInput(1, gamepad);
    expect(games.map((game) => game.runStats.inputs)).toEqual([1, 1]);
    expect(players[0]!.keys).toMatchObject({ ArrowLeft: true });
    expect(players[1]!.keys).toMatchObject({ 'Gamepad:right': true });
  });
});
