import { TouchControls, addTouchControlStyles, type TouchAction } from './touchControls.js';
import type { InputProfile } from './inputProfile.js';
import type { InputSink, InputSource } from './inputSource.js';

/**
 * On-screen touch buttons / swipes as an input source. The touch layer repeats on its own timer
 * (using the player's DAS/ARR), so each fire is a one-shot `pulse` with no held state.
 */
export class TouchSource implements InputSource {
  readonly kind = 'touch' as const;
  private sink: InputSink | null = null;
  private controls: TouchControls | null = null;

  constructor(
    private readonly profile: InputProfile,
    private readonly onFirstTouch: () => void,
  ) {}

  attach(sink: InputSink): void {
    this.sink = sink;
    if (this.controls) return;
    addTouchControlStyles();
    // App-lifetime DOM (see docs/ARCHITECTURE.md "Listener lifetime"): built once, never torn down.
    this.controls = new TouchControls(
      (action) => this.fire(action),
      {},
      this.onFirstTouch,
      () => {
        const h = this.profile.handling(0);
        return { das: h.das, arr: h.arr };
      },
    );
  }

  detach(): void {
    this.sink = null;
  }

  poll(): void {
    /* event driven */
  }

  releaseAll(): void {
    /* pulses hold nothing */
  }

  private fire(action: TouchAction): void {
    if (action === 'pause') {
      this.sink?.onCommand('pause', 'touch');
      return;
    }
    this.sink?.onAction({ player: 0, action, phase: 'pulse', token: `touch:${action}`, source: 'touch' });
  }
}
