import type { BackgroundUniforms } from '../sceneUniforms.js';

type BackgroundView = {
  backgroundPipeline: GPURenderPipeline;
  videoBackgroundPipeline: GPURenderPipeline;
  backgroundVertexBuffer: GPUBuffer;
  backgroundBindGroup: GPUBindGroup;
  /** CPU copy of the procedural-background uniforms; uploaded once per frame with everything else. */
  backgroundUniforms: BackgroundUniforms;
  videoCoverScaleUniformBuffer: GPUBuffer;
  sampler: GPUSampler;
  useReactiveVideo: boolean;
  device: GPUDevice;
  canvasWebGPU: HTMLCanvasElement;
  reactiveVideoBackground?: { videoElement?: HTMLVideoElement };
};

export class BackgroundRenderer {
  /** Last cover scale written, and the buffer it went to (re-created on device loss). */
  private readonly coverScale = new Float32Array([1, 1, 0, 0]);
  private coverScaleTarget: GPUBuffer | null = null;

  constructor(private readonly view: BackgroundView) {}

  /** The three gradient stops. CPU-side only: the frame's single upload carries them to the GPU. */
  setThemeColors(backgroundColors: [number, number, number][]) {
    const { color1, color2, color3 } = this.view.backgroundUniforms.views;
    color1.set(backgroundColors[0]!);
    color2.set(backgroundColors[1]!);
    color3.set(backgroundColors[2]!);
  }

  draw(passEncoder: GPURenderPassEncoder, isVideoPlaying: boolean, videoTexture: GPUExternalTexture | null) {
    // Procedural underlay — always visible so missing/slow MP4s never flash black
    passEncoder.setPipeline(this.view.backgroundPipeline);
    passEncoder.setVertexBuffer(0, this.view.backgroundVertexBuffer);
    passEncoder.setBindGroup(0, this.view.backgroundBindGroup);
    passEncoder.draw(6);

    if (isVideoPlaying && videoTexture && this.view.useReactiveVideo) {
      this.updateCoverScale();
      passEncoder.setPipeline(this.view.videoBackgroundPipeline);
      passEncoder.setVertexBuffer(0, this.view.backgroundVertexBuffer);
      passEncoder.setBindGroup(0, this.createVideoBindGroup(videoTexture));
      passEncoder.draw(6);
    }
  }

  /** Computes an object-fit:cover UV scale so the video fills the canvas without stretching. */
  private updateCoverScale() {
    const video = this.view.reactiveVideoBackground?.videoElement;
    const videoWidth = video?.videoWidth || 0;
    const videoHeight = video?.videoHeight || 0;
    if (!videoWidth || !videoHeight) return;

    const canvasAspect = this.view.canvasWebGPU.width / this.view.canvasWebGPU.height;
    const videoAspect = videoWidth / videoHeight;
    const ratio = canvasAspect / videoAspect;

    const scaleX = ratio >= 1 ? 1 : ratio;
    const scaleY = ratio >= 1 ? 1 / ratio : 1;

    const scale = this.coverScale;
    const target = this.view.videoCoverScaleUniformBuffer;
    if (target === this.coverScaleTarget && scale[0] === scaleX && scale[1] === scaleY) return;
    this.coverScaleTarget = target;
    scale[0] = scaleX;
    scale[1] = scaleY;
    this.view.device.queue.writeBuffer(target, 0, scale);
  }

  private createVideoBindGroup(videoTexture: GPUExternalTexture): GPUBindGroup {
    return this.view.device.createBindGroup({
      layout: this.view.videoBackgroundPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: this.view.sampler },
        { binding: 1, resource: videoTexture },
        { binding: 2, resource: { buffer: this.view.videoCoverScaleUniformBuffer } },
      ],
    });
  }
}
