/**
 * Frame-rate independence for per-frame visual constants.
 *
 * Code written as `x *= 0.95` or `x += (target - x) * 0.2` once per rendered frame runs 2.4x faster on
 * a 144 Hz display than on a 60 Hz one. The fix is to keep the constant's meaning ("this is the factor
 * per 1/60 s frame") and raise it to the number of 60 Hz frames the real `dt` spans. At 60 Hz the
 * exponent is 1, so the tuned feel is unchanged; at any other rate the curve in *seconds* is the same
 * (decays compose: decay(f, a) * decay(f, b) === decay(f, a + b)).
 *
 * Use it for visuals that follow the render `dt`. The rules never need it: they run in fixed
 * `SIM_TICK_MS` ticks regardless of refresh rate (replay/frameStepper.ts).
 */

/** The rate every per-frame constant in the codebase was tuned at. */
export const REFERENCE_FRAME_RATE = 60;

/**
 * How many reference (60 Hz) frames `dtSeconds` spans: 1 at 60 Hz, ~0.42 at 144 Hz, 2 at 30 Hz.
 * Non-finite or non-positive input spans none, so a bad `dt` freezes an effect instead of corrupting it.
 */
export function frameScale(dtSeconds: number): number {
  return Number.isFinite(dtSeconds) && dtSeconds > 0 ? dtSeconds * REFERENCE_FRAME_RATE : 0;
}

/** `perFrameFactor` (e.g. 0.95 for `x *= 0.95`) applied over `dtSeconds`: `x *= frameDecay(0.95, dt)`. */
export function frameDecay(perFrameFactor: number, dtSeconds: number): number {
  const factor = Math.min(Math.max(perFrameFactor, 0), 1);
  return Math.pow(factor, frameScale(dtSeconds));
}

/** `perFrameK` (e.g. 0.2 for `x += (t - x) * 0.2`) applied over `dtSeconds`: `x += (t - x) * frameLerp(0.2, dt)`. */
export function frameLerp(perFrameK: number, dtSeconds: number): number {
  return 1 - frameDecay(1 - perFrameK, dtSeconds);
}
