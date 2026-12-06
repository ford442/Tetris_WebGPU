/**
 * Window events a renderer fires when it loses (or gets back) its GPU context while the page is
 * alive. `index.ts` listens and pauses whichever match is running; the view itself owns the overlay
 * and the rebuild. Same mechanism as `tetris-webgpu-device-lost` (src/webgpu/gpuContext.ts), but
 * these two are not fatal: a restore is expected.
 *
 * While a view reports `IView.renderContextLost`, controllers refuse to resume or start a match,
 * so nobody plays a board they cannot see.
 */
export const RENDER_CONTEXT_LOST_EVENT = 'tetris-render-context-lost';
export const RENDER_CONTEXT_RESTORED_EVENT = 'tetris-render-context-restored';

export function dispatchRenderContextEvent(
  type: typeof RENDER_CONTEXT_LOST_EVENT | typeof RENDER_CONTEXT_RESTORED_EVENT,
): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(type));
}
