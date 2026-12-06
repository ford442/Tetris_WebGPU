/**
 * WebGPU boot probe (#485 follow-up).
 *
 * This game is WebGPU-only: the *active* renderer — TS WebGPU **or** the
 * Emscripten C++ renderer, never both — either gets a real GPU device or the
 * boot hard-fails (`webgpu/fatalBootOverlay.ts`). There is deliberately no
 * WebGL rescue. `window.webgpuProbe` is the single, always-set record of what
 * happened, so a failure in the field (or in CI) is a JSON blob away instead
 * of a guess from a stack trace.
 *
 * The probe never requests its own adapter/device — it reads the diagnostics
 * {@link import('./gpuContext.js').requestGpuAdapterAndDevice} already left
 * behind, so recording a probe never risks a second live device.
 */
import { getLastGpuAcquireDiagnostics, type GpuAdapterAttempt } from './gpuContext.js';
import type { GpuLimitsReport } from './gpuLimits.js';
import { getLastPresentation, type PresentationInfo } from './presentation.js';

export type ProbeRenderer = 'ts' | 'cpp';

/**
 * Where a failed boot stopped. `device`: no adapter/device (the original hard-fail). `pipeline`:
 * a device was acquired but a render/compute pipeline the board needs was rejected — the renderer
 * would have drawn nothing, which used to be reported as a successful probe.
 */
export type ProbeFailureStage = 'device' | 'pipeline';

export interface WebgpuProbeResult {
  ok: boolean;
  browser: string;
  /** Build id stamped into index.html by generate-sw (null in dev). Names the version in bug reports. */
  buildId?: string | null;
  reason: string | null;
  /** Set when `ok` is false: how far the boot got. Absent on success. */
  failedStage?: ProbeFailureStage;
  adapter: string | null;
  /** Which adapter-request attempt succeeded (`power-preference` | `default` | `compatibility`), or null. */
  adapterAttempt: GpuAdapterAttempt | null;
  renderer: ProbeRenderer;
  /** Device features that were actually enabled. */
  features: string[];
  /** Limits: what the game asked for, what the adapter offers, what the device was granted. */
  limits: GpuLimitsReport | null;
  /** Canvas format / colour space / tone mapping / usage, and why HDR is or isn't active. */
  presentation: PresentationInfo | null;
}

declare global {
  interface Window {
    webgpuProbe?: WebgpuProbeResult;
  }
}

function safeUserAgent(): string {
  try {
    return typeof navigator !== 'undefined' ? navigator.userAgent ?? '' : '';
  } catch {
    return '';
  }
}

/**
 * Chrome and Edge are both Chromium but gate WebGPU behind different flags,
 * so the acceptance bar for this probe is that they read differently in the
 * JSON — not just that we know "some Chromium browser" failed.
 */
export function detectBrowser(ua: string = safeUserAgent()): string {
  if (/Edg\//.test(ua)) return 'edge';
  if (/OPR\//.test(ua) || /\bOPX\//.test(ua)) return 'opera';
  if (/Chrome\//.test(ua)) return 'chrome';
  if (/Firefox\//.test(ua)) return 'firefox';
  if (/Version\/.*Safari\//.test(ua)) return 'safari';
  return 'other';
}

/** Browser-specific hint appended to a failure reason (Chrome vs Edge flags differ). */
function annotateReasonForBrowser(reason: string, browser: string): string {
  if (browser === 'chrome') {
    return `${reason} (Chrome: check chrome://flags/#enable-unsafe-webgpu and GPU drivers)`;
  }
  if (browser === 'edge') {
    return `${reason} (Edge: check edge://flags/#enable-unsafe-webgpu and GPU drivers)`;
  }
  return reason;
}

/** The deployed build's content hash, from `<meta name=\"build-id\">`; null in dev/tests. */
export function readBuildId(): string | null {
  if (typeof document === 'undefined') return null;
  return document.querySelector('meta[name="build-id"]')?.getAttribute('content') || null;
}

export function recordWebgpuProbe(result: WebgpuProbeResult): void {
  if (typeof window === 'undefined') return;
  window.webgpuProbe = result;
}

/** The most recently recorded probe, or `null` if none has run yet. */
export function getWebgpuProbe(): WebgpuProbeResult | null {
  return typeof window !== 'undefined' ? window.webgpuProbe ?? null : null;
}

/**
 * Build and record the boot probe for the renderer that just attempted
 * acquisition. `reasonOverride` lets a caller report a failure that never
 * reached `requestGpuAdapterAndDevice` at all (e.g. the cpp wasm artifact is
 * missing from disk) instead of the last device-acquisition diagnostics.
 */
export function buildWebgpuProbe(
  renderer: ProbeRenderer,
  ok: boolean,
  reasonOverride?: string | null,
  failedStage: ProbeFailureStage = 'device',
): WebgpuProbeResult {
  const diagnostics = getLastGpuAcquireDiagnostics();
  const browser = detectBrowser();
  const rawReason = ok ? null : (reasonOverride ?? diagnostics.reason ?? 'unknown-failure');
  const result: WebgpuProbeResult = {
    ok,
    browser,
    buildId: readBuildId(),
    reason: rawReason ? annotateReasonForBrowser(rawReason, browser) : null,
    ...(ok ? {} : { failedStage }),
    adapter: diagnostics.adapterDescription,
    adapterAttempt: diagnostics.adapterAttempt,
    renderer,
    features: [...diagnostics.enabledFeatures],
    limits: diagnostics.limits,
    presentation: ok ? getLastPresentation() : null,
  };
  recordWebgpuProbe(result);
  return result;
}
