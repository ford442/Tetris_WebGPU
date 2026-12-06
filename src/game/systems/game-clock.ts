/**
 * Pause-aware gameplay time.
 *
 * Wall clocks (`Date.now()`, `performance.now()`) keep running while the game is paused, in hit-stop
 * and in a background tab, so a cooldown or an effect duration measured with one is quietly shortened
 * by every pause. This clock only moves when the live loop runs a rules tick
 * (`controller/gameLoop.ts` advances it by `SIM_TICK_MS` per tick), so pause and hit-stop freeze it by
 * construction, and it is exactly as fast as the match.
 *
 * It is **monotonic and never reset**, even across restarts: a timestamp taken from it (a cooldown's
 * "last fired at") stays meaningful in the next run instead of lying in that run's future. For "time
 * into this run" use `Game.modeElapsedMs`, which is the run's own clock.
 *
 * What does NOT belong on it: DOM overlays and audio that must finish on screen whatever the game is
 * doing (a flash must still end while paused), and wall-clock facts such as persisted timestamps or
 * network timeouts. Those keep `setTimeout` / `Date.now` (the latter with an eslint-disable and a reason
 * where `no-restricted-properties` covers the directory).
 */
export class GameClock {
  private ms = 0;

  /** Milliseconds of gameplay time since this clock was created. */
  now(): number {
    return this.ms;
  }

  /** Gameplay milliseconds since a timestamp previously read from `now()`. */
  elapsedSince(startMs: number): number {
    return this.ms - startMs;
  }

  /** Move time forward. Non-finite and non-positive deltas are ignored: time never runs backwards. */
  advance(dtMs: number): void {
    if (Number.isFinite(dtMs) && dtMs > 0) this.ms += dtMs;
  }
}
