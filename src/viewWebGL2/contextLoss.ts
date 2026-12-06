/**
 * WebGL context-loss wiring, kept apart from the view so it can be tested without a GL context.
 *
 * A browser may drop a WebGL context at any time (mobile backgrounding, a GPU reset, a driver update,
 * too many contexts). Two things are easy to get wrong:
 *  - `webglcontextlost` must be `preventDefault()`ed, or the browser never fires
 *    `webglcontextrestored` and the loss is permanent;
 *  - the context object survives a restore but every resource created from it does not, so the
 *    handler for `webglcontextrestored` has to rebuild programs, buffers, textures and targets.
 */

export interface ContextLossHandlers {
  /** The context is gone. Stop issuing GL calls; they are silently ignored until a restore. */
  onLost(): void;
  /** The browser handed the context back, with every resource invalid. Rebuild. */
  onRestored(): void;
}

/**
 * Listen for loss and restore on `canvas`. Removing the listeners is the caller's `signal`: aborting
 * it before an intentional `WEBGL_lose_context.loseContext()` (dispose) keeps that loss from being
 * mistaken for a real one.
 */
export function watchContextLoss(
  canvas: EventTarget,
  handlers: ContextLossHandlers,
  signal: AbortSignal,
): void {
  canvas.addEventListener(
    'webglcontextlost',
    (event) => {
      event.preventDefault();
      handlers.onLost();
    },
    { signal },
  );
  canvas.addEventListener('webglcontextrestored', () => handlers.onRestored(), { signal });
}
