import type { Action } from './actions.js';
import type { InputProfile } from './inputProfile.js';
import type { InputSink, InputSource } from './inputSource.js';

export interface KeyboardSourceOptions {
  /** Called per bound key-down; return true to `preventDefault()` (stops Tab / Space / arrows acting on the page). */
  preventDefault?: () => boolean;
  /** Only these players' bindings drive this source (Online versus is P1-only). Default: all. */
  players?: readonly (0 | 1)[];
  target?: Document;
}

/** Physical keys → logical actions, through the live bindings (so a rebind applies to the next press). */
export class KeyboardSource implements InputSource {
  readonly kind = 'keyboard' as const;
  private sink: InputSink | null = null;
  private abort: AbortController | null = null;
  /** code → the player it was pressed for, so a rebind mid-hold still releases the right thing. */
  private readonly down = new Map<string, { player: 0 | 1; action: Action }>();

  constructor(
    private readonly profile: InputProfile,
    private readonly options: KeyboardSourceOptions = {},
  ) {}

  attach(sink: InputSink): void {
    this.detach();
    this.sink = sink;
    this.abort = new AbortController();
    const { signal } = this.abort;
    const target = this.options.target ?? document;
    target.addEventListener('keydown', (e) => this.onKeyDown(e as KeyboardEvent), { signal });
    target.addEventListener('keyup', (e) => this.onKeyUp(e as KeyboardEvent), { signal });
  }

  detach(): void {
    this.abort?.abort();
    this.abort = null;
    this.sink = null;
    this.down.clear();
  }

  poll(): void {
    /* event driven */
  }

  releaseAll(): void {
    const sink = this.sink;
    for (const [code, t] of [...this.down]) {
      this.down.delete(code);
      sink?.onAction({ player: t.player, action: t.action, phase: 'up', token: `kb:${code}`, source: 'keyboard' });
    }
  }

  private onKeyDown(event: KeyboardEvent): void {
    if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
    const target = this.profile.keyMap().get(event.code);
    if (!target) return;
    if (this.options.players && !this.options.players.includes(target.player)) return;
    if (this.down.has(event.code)) return;
    this.down.set(event.code, target);
    if (this.options.preventDefault?.()) event.preventDefault();
    this.sink?.onAction({
      player: target.player,
      action: target.action,
      phase: 'down',
      token: `kb:${event.code}`,
      source: 'keyboard',
    });
  }

  private onKeyUp(event: KeyboardEvent): void {
    const t = this.down.get(event.code);
    if (!t) return;
    this.down.delete(event.code);
    this.sink?.onAction({
      player: t.player,
      action: t.action,
      phase: 'up',
      token: `kb:${event.code}`,
      source: 'keyboard',
    });
  }
}
