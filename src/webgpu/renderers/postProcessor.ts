import type { GpuChoreRunner } from '../gpuChores/runner.js';

type PostProcessView = {
  useMultiPassBloom: boolean;
  bloomEnabled: boolean;
  _bloomInputTexture: GPUTexture | null;
  /** View of `_bloomInputTexture`, recreated with it (on resize), never per frame. */
  _bloomInputView: GPUTextureView | null;
  _ppPassDescriptor: GPURenderPassDescriptor;
  postProcessPipeline: GPURenderPipeline;
  postProcessBindGroup: GPUBindGroup;
  backgroundVertexBuffer: GPUBuffer;
  ctxWebGPU: GPUCanvasContext;
  bloomSystem: {
    render: (
      source: GPUTextureView,
      destination: GPUTextureView,
      commandEncoder: GPUCommandEncoder,
      timing?: { start?: GPURenderPassTimestampWrites; end?: GPURenderPassTimestampWrites },
    ) => void;
  };
  canvasWebGPU: HTMLCanvasElement;
  recreateRenderTargets: () => void;
  hdrPlayfield?: boolean;
  /**
   * The texture the final pass renders into. Absent = the canvas swap chain. The view provides it so
   * `?present=offscreen` (software adapters that cannot back a canvas; see offscreenPresent.ts)
   * can substitute a plain texture without this class knowing why.
   */
  presentTexture?: () => GPUTexture;
  /** HDR *output* (rgba16float / extended canvas). It must go through the bloom composite, which owns the tone map. */
  presentation?: { info: { hdr: boolean } };
  /** `?capture`: copies the presented frame out; absent otherwise. */
  frameCapture?: { encode(encoder: GPUCommandEncoder, texture: GPUTexture): void };
  /** Optional post/juice compute helpers; absent means the static tuning. */
  gpuChores?: Pick<GpuChoreRunner, 'encodeLumaScan'>;
};

/** The slice of `GpuPassTimers` the post chain needs (timestampWrites for the descriptors). */
type PassTimerLike = {
  passWrites(region: 'postProcess'): GPURenderPassTimestampWrites | undefined;
  startWrites(region: 'bloom'): GPURenderPassTimestampWrites | undefined;
  endWrites(region: 'bloom'): GPURenderPassTimestampWrites | undefined;
};

export class PostProcessor {
  constructor(private readonly view: PostProcessView) {}

  resize(width: number, height: number) {
    this.view.canvasWebGPU.width = width;
    this.view.canvasWebGPU.height = height;
    this.view.recreateRenderTargets();
  }

  render(commandEncoder: GPUCommandEncoder, viewMatrix?: Float32Array, passTimers?: PassTimerLike) {
    if (viewMatrix) {
      void viewMatrix;
    }

    const bloomInput = this.view._bloomInputTexture;
    const bloomInputView = this.view._bloomInputView;
    if (bloomInput && bloomInputView && ((this.view.useMultiPassBloom && this.view.bloomEnabled)
      || this.view.hdrPlayfield || this.view.presentation?.info.hdr)) {
      const ppColorAttachment0 = (this.view._ppPassDescriptor.colorAttachments as GPURenderPassColorAttachment[])[0]!;
      ppColorAttachment0.view = bloomInputView;

      this.view._ppPassDescriptor.timestampWrites = passTimers?.passWrites('postProcess');
      const ppPassEncoder = commandEncoder.beginRenderPass(this.view._ppPassDescriptor);
      ppPassEncoder.setPipeline(this.view.postProcessPipeline);
      ppPassEncoder.setBindGroup(0, this.view.postProcessBindGroup);
      ppPassEncoder.setVertexBuffer(0, this.view.backgroundVertexBuffer);
      ppPassEncoder.draw(6);
      ppPassEncoder.end();


      // Measure the composited frame *before* bloom consumes it: the luma chore
      // is what the bloom threshold is derived from, so it has to see the same
      // pixels the threshold pass will. Read-only, self-throttled, and it
      // encodes into this same encoder — no second submit, no extra device.
      this.view.gpuChores?.encodeLumaScan(
        commandEncoder,
        bloomInputView,
        bloomInput.width,
        bloomInput.height,
      );

      const screenTexture = (this.view.presentTexture?.() ?? this.view.ctxWebGPU.getCurrentTexture());
      const textureViewScreen = screenTexture.createView();
      this.view.bloomSystem.render(
        bloomInputView,
        textureViewScreen,
        commandEncoder,
        passTimers
          ? { start: passTimers.startWrites('bloom'), end: passTimers.endWrites('bloom') }
          : undefined,
      );
      this.view.frameCapture?.encode(commandEncoder, screenTexture);
      return;
    }

    const screenTexture = (this.view.presentTexture?.() ?? this.view.ctxWebGPU.getCurrentTexture());
    const textureViewScreen = screenTexture.createView();
    const ppColorAttachment0 = (this.view._ppPassDescriptor.colorAttachments as GPURenderPassColorAttachment[])[0]!;
    ppColorAttachment0.view = textureViewScreen;

    this.view._ppPassDescriptor.timestampWrites = passTimers?.passWrites('postProcess');
    const ppPassEncoder = commandEncoder.beginRenderPass(this.view._ppPassDescriptor);
    ppPassEncoder.setPipeline(this.view.postProcessPipeline);
    ppPassEncoder.setBindGroup(0, this.view.postProcessBindGroup);
    ppPassEncoder.setVertexBuffer(0, this.view.backgroundVertexBuffer);
    ppPassEncoder.draw(6);
    ppPassEncoder.end();
    this.view.frameCapture?.encode(commandEncoder, screenTexture);
  }
}
