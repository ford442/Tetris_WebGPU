/**
 * `?present=offscreen`: render the frame's final pass into an ordinary texture instead of the canvas
 * swap chain, and let the existing capture path (`frameCapture.ts`, `view.captureFrame()`) read it.
 *
 * Why it exists: a software adapter — headless Chromium on SwiftShader, which is what the E2E suite
 * runs — can configure a WebGPU canvas but cannot BACK one. The first `getCurrentTexture()` logs
 * `Could not find SharedImageBackingFactory ... WebgpuSwapChainTexture`, and the GPU process drops the
 * device ("A valid external Instance reference no longer exists"). So on that stack no frame can be
 * presented, and the only way for a test to prove "the board draws" is to render somewhere that is
 * not the swap chain. Nothing about the game's rendering changes — same passes, same shaders, same
 * final format — only the destination of the last one; the canvas stays blank.
 *
 * Test/diagnostic only: never on by default, and nothing in the normal path references it.
 */

export type PresentMode = 'canvas' | 'offscreen';

/** `?present=offscreen` selects the offscreen target; anything else (or nothing) is the canvas. */
export function resolvePresentMode(search?: string): PresentMode {
  const source = search ?? (typeof window !== 'undefined' ? window.location.search : '');
  try {
    return new URLSearchParams(source).get('present')?.toLowerCase() === 'offscreen' ? 'offscreen' : 'canvas';
  } catch {
    return 'canvas';
  }
}

/** One texture the size of the canvas, recreated only when the size changes. */
export class OffscreenPresentTarget {
  private texture: GPUTexture | null = null;

  constructor(
    private readonly device: GPUDevice,
    private readonly format: GPUTextureFormat,
  ) {}

  /** The texture the final pass renders into this frame. */
  acquire(width: number, height: number): GPUTexture {
    const t = this.texture;
    if (t && t.width === width && t.height === height) return t;
    t?.destroy();
    this.texture = this.device.createTexture({
      label: 'offscreen present target',
      size: [width, height, 1],
      format: this.format,
      // RENDER_ATTACHMENT: the final pass; COPY_SRC: frameCapture's readback.
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    return this.texture;
  }

  destroy(): void {
    this.texture?.destroy();
    this.texture = null;
  }
}
