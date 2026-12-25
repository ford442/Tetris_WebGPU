/** Logical gameplay actions shared by all physical input devices. */
export type InputAction = 'left' | 'right' | 'down' | 'rotateCW' | 'rotateCCW' | 'hardDrop' | 'hold';

export interface InputTransition {
  action: InputAction;
  /** Stable physical identity used to combine multiple held sources. */
  code: string;
  /** `sync` restores held movement without a fresh press; `pulse` is a touch gesture. */
  kind: 'press' | 'release' | 'sync' | 'pulse';
  repeat?: boolean;
}

export type InputSink = (transition: InputTransition) => boolean | void;

/** Drain the source's logical transitions. A sink can stop delivery by returning false. */
export interface InputSource {
  read(sink: InputSink): void;
}

/** DOM events are drained immediately rather than delayed until a simulation tick. */
export class KeyboardInputSource implements InputSource {
  private pending: InputTransition | null = null;

  set(code: string, action: InputAction, pressed: boolean): void {
    this.pending = { code, action, kind: pressed ? 'press' : 'release' };
  }

  read(sink: InputSink): void {
    const transition = this.pending;
    this.pending = null;
    if (transition) sink(transition);
  }
}

/** Touch buttons publish held state separately from their tap/swipe action. */
export class TouchInputSource implements InputSource {
  private pending: InputTransition | null = null;

  setHeld(action: InputAction, held: boolean): void {
    this.pending = { code: `Touch:${action}`, action, kind: held ? 'sync' : 'release' };
  }

  pulse(action: InputAction, repeat = false): void {
    this.pending = { code: `Touch:${action}`, action, kind: 'pulse', repeat };
  }

  read(sink: InputSink): void {
    const transition = this.pending;
    this.pending = null;
    if (transition) sink(transition);
  }
/**
 * The seam between physical devices and the game. An `InputSource` (keyboard, touch, gamepad) turns
 * its device into the *same* logical actions the replay stream records, and reports them to an
 * `InputSink` (a controller). Everything device-specific — key codes, stick deadzones, which pad is
 * which player — ends here; the sink applies actions through `FrameStepper.press()` as always.
 */

import type { Action, PlayerIndex } from './actions.js';

export type InputKind = 'keyboard' | 'touch' | 'gamepad';

/**
 * `down` / `up`: a control went down / up (held tracking, DAS). `pulse`: a one-shot press with no
 * held state (a touch tap — the touch layer already repeats on its own timer).
 */
export type ActionPhase = 'down' | 'up' | 'pulse';

export interface ActionEvent {
  player: PlayerIndex;
  action: Action;
  phase: ActionPhase;
  /** Names the physical control (`kb:KeyA`, `gp0:stickLeft`) so an action stays held while any of its controls is. */
  token: string;
  source: InputKind;
}

/** Things a device can ask of the app that are not board actions. */
export type SystemCommand = 'pause';

export interface InputSink {
  onAction(event: ActionEvent): void;
  onCommand(command: SystemCommand, source: InputKind): void;
}

export interface InputSource {
  readonly kind: InputKind;
  /** Start delivering to `sink`. */
  attach(sink: InputSink): void;
  /** Stop delivering; held controls are dropped without events (the sink clears its own state). */
  detach(): void;
  /**
   * Called once per fixed sim tick, before input is consumed. Event-driven devices (keyboard,
   * touch) do nothing; the gamepad samples `navigator.getGamepads()` here.
   */
  poll(): void;
  /** Forget every held control, emitting `up` for each (pause, blur, device change). */
  releaseAll(): void;
}

/** Passive listener for presentation (the input display): sees accepted presses and releases, changes nothing. */
export interface InputObserver {
  observe(event: ActionEvent): void;
  /** Everything was released (pause, new run). */
  clear(): void;
}
