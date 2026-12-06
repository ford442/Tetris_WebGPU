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
