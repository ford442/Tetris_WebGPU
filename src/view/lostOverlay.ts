/**
 * The non-blocking "GPU lost" banner shared by every renderer: WebGPU device loss
 * (`webgpu/gpuContext.ts`) and WebGL2 context loss (`viewWebGL2/viewWebGL2.ts`).
 *
 * One overlay, one id, whichever renderer lost its GPU. `pointer-events: none`, so it never eats input
 * by itself: whoever shows it is responsible for stopping play (the controllers refuse to resume while
 * `IView.renderContextLost` is set).
 */
export const DEVICE_LOST_OVERLAY_ID = 'tetris-device-lost-overlay';

/** Show the banner (creating it once) or update its message. */
export function showDeviceLostOverlay(element: HTMLElement | undefined, message: string): void {
  if (!element || typeof document === 'undefined') return;
  let overlay = document.getElementById(DEVICE_LOST_OVERLAY_ID) as HTMLDivElement | null;
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.id = DEVICE_LOST_OVERLAY_ID;
    overlay.setAttribute('role', 'status');
    overlay.setAttribute('aria-live', 'polite');
    overlay.style.cssText = [
      'position:absolute', 'top:0', 'left:0', 'right:0', 'bottom:0',
      'display:flex', 'align-items:center', 'justify-content:center',
      'z-index:1000', 'pointer-events:none',
      'font-family:sans-serif', 'font-size:18px', 'color:#fff',
      'background:rgba(0,0,0,0.6)', 'text-align:center', 'padding:1em',
    ].join(';');
    element.appendChild(overlay);
  }
  overlay.textContent = message;
}

export function removeDeviceLostOverlay(): void {
  if (typeof document === 'undefined') return;
  document.getElementById(DEVICE_LOST_OVERLAY_ID)?.remove();
}
