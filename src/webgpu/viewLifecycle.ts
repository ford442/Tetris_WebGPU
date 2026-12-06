/**
 * Teardown for the WebGPU view: what device-loss recovery runs before re-initialising, and what
 * `View.dispose()` runs before the view goes away.
 *
 * Ownership: the pass objects (BoardPass, BloomSystem, BackdropCapture, the chore runner, the pass
 * timers, frame capture / offscreen present) each destroy their own resources and drop their
 * CPU-side caches. Plain textures and buffers held directly on the view die with their device:
 * the device registry destroys a replaced device on recovery, and `dispose()` releases it.
 */
import { releaseGpuDevice } from './gpuChores/deviceRegistry.js';

interface Destroyable {
  destroy(): void;
}

export interface GpuLifecycleHost {
  device?: GPUDevice;
  boardPass?: Destroyable;
  bloomSystem?: Destroyable;
  backdropCapture?: Destroyable;
  gpuChores?: Destroyable;
  frameCapture?: Destroyable;
  offscreenPresent?: Destroyable;
  passTimers: Destroyable | null;
  frostedGlassBindGroup?: GPUBindGroup;
}

function destroyQuietly(resource: Destroyable | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    /* already destroyed / device lost */
  }
}

/** Destroy every pass object the view owns. Safe to call twice and on a lost device. */
export function releaseViewGpuResources(view: GpuLifecycleHost): void {
  destroyQuietly(view.boardPass);
  destroyQuietly(view.bloomSystem);
  destroyQuietly(view.backdropCapture);
  destroyQuietly(view.gpuChores);
  destroyQuietly(view.frameCapture);
  destroyQuietly(view.offscreenPresent);
  destroyQuietly(view.passTimers);
  view.boardPass = undefined;
  view.gpuChores = undefined;
  view.frameCapture = undefined;
  view.offscreenPresent = undefined;
  view.passTimers = null;
  view.frostedGlassBindGroup = undefined;
}

/** Full teardown: pass objects, then the device itself (the registry destroys it). */
export function disposeViewGpu(view: GpuLifecycleHost): void {
  releaseViewGpuResources(view);
  releaseGpuDevice(view.device, 'view disposed');
}
