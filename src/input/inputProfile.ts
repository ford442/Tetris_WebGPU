import type { PlayerIndex } from './actions.js';
import { buildKeyMap, type KeyTarget } from './bindings.js';
import {
  cloneControlSettings,
  defaultControlSettings,
  type ControlSettings,
} from './controlSettings.js';
import type { HandlingSettings } from './handling.js';

/**
 * The live control settings every controller reads. One instance is shared by the controllers and
 * the settings UI, so a rebind or a slider takes effect on the next key event / sim tick without
 * restarting anything. It never touches the game: only the input side listens to it.
 */
export class InputProfile {
  private current: ControlSettings;
  private keyMapCache: Map<string, KeyTarget> | null = null;
  private readonly listeners = new Set<(controls: ControlSettings) => void>();

  constructor(initial: ControlSettings = defaultControlSettings()) {
    this.current = cloneControlSettings(initial);
  }

  get controls(): Readonly<ControlSettings> {
    return this.current;
  }

  /** Replace everything (settings load, reset). Listeners are told once. */
  set(next: ControlSettings): void {
    this.current = cloneControlSettings(next);
    this.keyMapCache = null;
    for (const fn of [...this.listeners]) fn(this.current);
  }

  update(patch: Partial<ControlSettings>): void {
    this.set({ ...this.current, ...patch });
  }

  /** Physical key code → who it drives. Cached until the bindings change. */
  keyMap(): ReadonlyMap<string, KeyTarget> {
    return (this.keyMapCache ??= buildKeyMap(this.current.bindings));
  }

  handling(player: PlayerIndex): Readonly<HandlingSettings> {
    return this.current.handling[player];
  }

  onChange(fn: (controls: ControlSettings) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
}
