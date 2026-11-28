/**
 * Blocking fatal overlay shown when the active WebGPU renderer (TS or cpp)
 * cannot acquire a device. No 2D/GL board is drawn behind it — this replaces
 * the game entirely until the page is reloaded on a working setup. See
 * docs/webgpu-boot-probe.md.
 */
import type { WebgpuProbeResult } from './bootProbe.js';

export const FATAL_WEBGPU_OVERLAY_ID = 'tetris-fatal-webgpu-overlay';

function rendererLabel(renderer: WebgpuProbeResult['renderer']): string {
  return renderer === 'cpp' ? 'C++ WebGPU renderer' : 'TS WebGPU renderer';
}

interface FatalOverlayContent {
  /** `data-stage` on the overlay: how far the renderer got before it died. */
  stage: 'device' | 'pipeline' | 'runtime';
  title: string;
  body: string;
  hint: string;
}

function mountFatalOverlay(container: HTMLElement | null | undefined, content: FatalOverlayContent): void {
  if (typeof document === 'undefined') return;
  removeFatalWebgpuOverlay();

  const overlay = document.createElement('div');
  overlay.id = FATAL_WEBGPU_OVERLAY_ID;
  overlay.setAttribute('role', 'alertdialog');
  overlay.setAttribute('aria-live', 'assertive');
  overlay.setAttribute('data-stage', content.stage);
  overlay.style.cssText = [
    'position:fixed', 'inset:0', 'z-index:100000',
    'display:flex', 'flex-direction:column', 'align-items:center', 'justify-content:center',
    'gap:12px', 'padding:24px', 'text-align:center', 'box-sizing:border-box',
    'font-family:sans-serif', 'color:#fff', 'background:#0a0a0f',
    'pointer-events:auto',
  ].join(';');

  const title = document.createElement('h1');
  title.textContent = content.title;
  title.style.cssText = 'font-size:22px;margin:0;';

  const body = document.createElement('p');
  body.style.cssText = 'max-width:560px;font-size:15px;line-height:1.5;color:#ccc;margin:0;';
  body.textContent = content.body;

  const hint = document.createElement('p');
  hint.style.cssText = 'max-width:560px;font-size:13px;color:#888;margin:0;';
  hint.textContent = content.hint;

  overlay.append(title, body, hint);
  (container ?? document.body).appendChild(overlay);
}

/** Boot failed: no device (`device`), or a device whose pipelines were rejected (`pipeline`). */
export function showFatalWebgpuOverlay(container: HTMLElement | null | undefined, probe: WebgpuProbeResult): void {
  const label = rendererLabel(probe.renderer);
  const reason = probe.reason ? `Reason: ${probe.reason}` : 'Reason unknown.';
  if (probe.failedStage === 'pipeline') {
    mountFatalOverlay(container, {
      stage: 'pipeline',
      title: 'The renderer could not start',
      body: `The ${label} got a GPU device on ${probe.browser}, but a shader pipeline the board needs was rejected, `
        + `so nothing could be drawn. ${reason}`,
      hint: 'WebGL fallback is intentionally disabled for this build — see docs/webgpu-boot-probe.md.',
    });
    return;
  }
  mountFatalOverlay(container, {
    stage: 'device',
    title: 'WebGPU is required',
    body: `The ${label} could not get a GPU device on ${probe.browser}. ${reason}`,
    hint: 'WebGL fallback is intentionally disabled for this build — see docs/webgpu-boot-probe.md.',
  });
}

/**
 * The renderer was working and then kept throwing: the match was stopped rather than left running
 * behind a board nobody can see (controller/gameLoop.ts).
 */
export function showFatalRendererStoppedOverlay(container: HTMLElement | null | undefined, reason: string): void {
  mountFatalOverlay(container, {
    stage: 'runtime',
    title: 'The renderer stopped',
    body: `The board can no longer be drawn, so the match was stopped instead of running blind. Reason: ${reason}`,
    hint: 'Reload the page to start a new game. Details are in the browser console.',
  });
}

export function removeFatalWebgpuOverlay(): void {
  if (typeof document === 'undefined') return;
  document.getElementById(FATAL_WEBGPU_OVERLAY_ID)?.remove();
}
