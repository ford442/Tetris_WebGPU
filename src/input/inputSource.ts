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
}
