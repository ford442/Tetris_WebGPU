/**
 * Gamepad input source. Pads have no events for presses, so `poll()` samples
 * `navigator.getGamepads()` — exactly once per fixed sim tick (the controller calls it right
 * before it reads input), then diffs against the last tick to emit down/up edges. Everything that
 * follows (held tracking, DAS/ARR, the replay recording) is shared with the keyboard.
 */

import type { InputProfile } from './inputProfile.js';
import type { ActionEvent, InputSink, InputSource } from './inputSource.js';
import { PAD_ACTIONS, readPadControls, isStandardPad, type PadControl, type PadSnapshot } from './gamepadMap.js';
import type { PadAssigner } from './padAssigner.js';

export interface GamepadHost {
  getGamepads(): ArrayLike<PadSnapshot | null>;
}

/** The slice of a Gamepad's haptics we use (Chromium: `vibrationActuator.playEffect`). */
interface PlayableActuator {
  playEffect?(type: 'dual-rumble', params: {
    startDelay: number;
    duration: number;
    weakMagnitude: number;
    strongMagnitude: number;
  }): Promise<unknown>;
}

export type RumbleKind = 'hardDrop' | 'lineClear';

export interface RumbleEffect {
  duration: number;
  weak: number;
  strong: number;
}

/** A hard drop is a short thud; line clears grow with lines (a tetris is the big one). */
export function rumbleEffect(kind: RumbleKind, lines = 0): RumbleEffect {
  if (kind === 'hardDrop') return { duration: 40, weak: 0.1, strong: 0.35 };
  const n = Math.max(1, Math.min(4, lines));
  return { duration: 70 + n * 50, weak: 0.25 + n * 0.1, strong: Math.min(1, 0.2 + n * 0.2) };
}

interface PadState {
  controls: Set<PadControl>;
  id: string;
  snapshot: PadSnapshot;
}

export class GamepadSource implements InputSource {
  readonly kind = 'gamepad' as const;
  private sink: InputSink | null = null;
  private abort: AbortController | null = null;
  private readonly pads = new Map<number, PadState>();
  /** False until a pad has been seen: skip `getGamepads()` (it allocates) on machines with none. */
  private maybePads = false;

  constructor(
    private readonly profile: InputProfile,
    private readonly assigner: PadAssigner,
    private readonly host: GamepadHost | null = typeof navigator !== 'undefined' && typeof navigator.getGamepads === 'function'
      ? (navigator as unknown as GamepadHost)
      : null,
    private readonly events: EventTarget | null = typeof window !== 'undefined' ? window : null,
  ) {}

  attach(sink: InputSink): void {
    this.detach();
    this.sink = sink;
    this.abort = new AbortController();
    const { signal } = this.abort;
    this.events?.addEventListener('gamepadconnected', () => { this.maybePads = true; }, { signal });
    // A pad already plugged in (and woken) before this source existed raises no further event.
    this.maybePads = this.anyPadPresent();
  }

  detach(): void {
    this.abort?.abort();
    this.abort = null;
    this.sink = null;
    this.pads.clear();
    this.assigner.clear();
  }

  private anyPadPresent(): boolean {
    const list = this.host?.getGamepads();
    if (!list) return false;
    for (let i = 0; i < list.length; i++) if (list[i]) return true;
    return false;
  }

  /** Sample every pad once and emit the edges since the last sample. */
  poll(): void {
    if (!this.host || !this.sink || !this.maybePads) return;
    const list = this.host.getGamepads();
    const deadzone = this.profile.controls.gamepad.deadzone;
    const seen = new Set<number>();

    for (let i = 0; i < list.length; i++) {
      const pad = list[i];
      if (!pad || !isStandardPad(pad)) continue;
      seen.add(pad.index);
      const prev = this.pads.get(pad.index);
      const controls = readPadControls(pad, deadzone, prev?.controls);
      this.pads.set(pad.index, { controls, id: pad.id, snapshot: pad });
      this.diff(pad, prev?.controls ?? EMPTY, controls);
    }

    for (const [index, state] of [...this.pads]) {
      if (seen.has(index)) continue;
      this.disconnect(index, state);
    }
  }

  private diff(pad: PadSnapshot, before: ReadonlySet<PadControl>, after: ReadonlySet<PadControl>): void {
    for (const c of after) if (!before.has(c)) this.edge(pad, c, 'down');
    for (const c of before) if (!after.has(c)) this.edge(pad, c, 'up');
  }

  private edge(pad: PadSnapshot, control: PadControl, phase: 'down' | 'up'): void {
    const sink = this.sink;
    if (!sink) return;
    // Any press claims a seat; releases always pass so a held control can never stick.
    let player = this.assigner.playerFor(pad.index);
    if (player === null && phase === 'down') player = this.assigner.claim(pad.index, pad.id);
    if (player === null) return;

    if (control === 'start') {
      if (phase === 'down') sink.onCommand('pause', 'gamepad');
      return;
    }
    const action = PAD_ACTIONS[control];
    if (!action) return;
    const event: ActionEvent = {
      player,
      action,
      phase,
      token: `gp${pad.index}:${control}`,
      source: 'gamepad',
    };
    sink.onAction(event);
  }

  /** A pad vanished: release what it held, free its seat, and pause if it was playing. */
  private disconnect(index: number, state: PadState): void {
    const player = this.assigner.playerFor(index);
    for (const c of state.controls) {
      if (c === 'start') continue;
      const action = PAD_ACTIONS[c];
      if (action && player !== null) {
        this.sink?.onAction({ player, action, phase: 'up', token: `gp${index}:${c}`, source: 'gamepad' });
      }
    }
    this.pads.delete(index);
    this.assigner.release(index);
    if (player !== null) this.sink?.onCommand('pause', 'gamepad');
  }

  /**
   * Release everything this source holds, then treat whatever is down *right now* as already
   * handled: it must be let go and pressed again to count. Without that, the Start press that
   * resumed (or started) a game is still down on the first tick and pauses it again.
   */
  releaseAll(): void {
    for (const [index, state] of this.pads) {
      const player = this.assigner.playerFor(index);
      if (player === null) continue;
      for (const c of state.controls) {
        const action = PAD_ACTIONS[c];
        if (action) this.sink?.onAction({ player, action, phase: 'up', token: `gp${index}:${c}`, source: 'gamepad' });
      }
    }
    this.snapshotHeld();
  }

  private snapshotHeld(): void {
    if (!this.host) return;
    const list = this.host.getGamepads();
    const deadzone = this.profile.controls.gamepad.deadzone;
    for (let i = 0; i < list.length; i++) {
      const pad = list[i];
      if (!pad || !isStandardPad(pad)) continue;
      this.pads.set(pad.index, { controls: readPadControls(pad, deadzone), id: pad.id, snapshot: pad });
    }
  }

  /** Vibrate the pad that drives `player`. Silent when there is none, rumble is off, or it cannot. */
  rumble(player: 0 | 1, kind: RumbleKind, lines = 0): void {
    if (!this.profile.controls.gamepad.rumble) return;
    const index = this.assigner.padOf(player);
    if (index === null) return;
    const pad = this.pads.get(index)?.snapshot as (PadSnapshot & { vibrationActuator?: PlayableActuator | null }) | undefined;
    const actuator = pad?.vibrationActuator;
    if (!actuator || typeof actuator.playEffect !== 'function') return;
    const fx = rumbleEffect(kind, lines);
    try {
      void Promise.resolve(actuator.playEffect('dual-rumble', {
        startDelay: 0,
        duration: fx.duration,
        weakMagnitude: fx.weak,
        strongMagnitude: fx.strong,
      })).catch(() => { /* a pad that cannot vibrate right now is not an error */ });
    } catch {
      /* some browsers throw synchronously */
    }
  }
}

const EMPTY: ReadonlySet<PadControl> = new Set();
