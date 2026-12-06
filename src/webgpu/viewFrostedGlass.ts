/**
 * Frosted Glass Backboard initialization and uniform updates.
 * Extracted from viewWebGPU.ts to keep file sizes manageable.
 */

import * as Matrix from 'gl-matrix';
import { FrostedGlassShaders } from './shaders.js';
import { FullScreenQuadData } from './geometry.js';
import { renderLogger } from '../utils/logger.js';
import { createRenderPipelineChecked } from './pipelineChecked.js';

export interface FrostedGlassResources {
  frostedGlassPipeline: GPURenderPipeline;
  frostedGlassVertexBuffer: GPUBuffer;
  frostedGlassUniformBuffer: GPUBuffer;
  frostedGlassTexture: GPUTexture;
  frostedGlassTextureView: GPUTextureView;
}

/**
 * Initialize the frosted glass backboard pipeline and resources.
 */
export async function initFrostedGlassBackboard(
  device: GPUDevice,
  canvas: HTMLCanvasElement,
  createGPUBuffer: (device: GPUDevice, data: Float32Array) => GPUBuffer,
  colorFormat?: GPUTextureFormat,
): Promise<FrostedGlassResources> {
  const presentationFormat = colorFormat ?? navigator.gpu.getPreferredCanvasFormat();
  const frostedShader = FrostedGlassShaders();

  const frostedGlassPipeline = await createRenderPipelineChecked(device, {
    label: 'frosted glass pipeline', layout: 'auto',
    vertex: {
      module: device.createShaderModule({ code: frostedShader.vertex }),
      entryPoint: 'main',
      buffers: [{ arrayStride: 12, attributes: [{ shaderLocation: 0, format: 'float32x3' as GPUVertexFormat, offset: 0 }] }]
    },
    fragment: {
      module: device.createShaderModule({ code: frostedShader.fragment }),
      entryPoint: 'main',
      targets: [{ format: presentationFormat, blend: {
        color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
        alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
      }}]
    },
    primitive: { topology: 'triangle-list' },
    depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'less' }
  });

  const quadData = FullScreenQuadData();
  const frostedGlassVertexBuffer = createGPUBuffer(device, quadData.positions);

  const frostedGlassUniformBuffer = device.createBuffer({
    size: 160,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
  });

  const frostedGlassTexture = device.createTexture({
    size: [canvas.width, canvas.height, 1],
    format: presentationFormat,
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT
  });
  const frostedGlassTextureView = frostedGlassTexture.createView();

  renderLogger.info('Backboard initialized');

  return {
    frostedGlassPipeline,
    frostedGlassVertexBuffer,
    frostedGlassUniformBuffer,
    frostedGlassTexture,
    frostedGlassTextureView,
  };
}

/** The backboard's model matrix never changes: translate(0, 0, -1) * scale(12, 24, 1). */
const FROSTED_GLASS_MODEL = (() => {
  const m = Matrix.mat4.create();
  Matrix.mat4.translate(m, m, [0, 0, -1.0]);
  Matrix.mat4.scale(m, m, [12.0, 24.0, 1.0]);
  return m as Float32Array;
})();
const DEFAULT_TINT = [0.5, 0.5, 0.5, 0.3];
const frostedGlassUniformData = new Float32Array(40);

/** Write this frame's frosted-glass uniforms (view-projection + tint). Allocation-free. */
export function writeFrostedGlassUniforms(
  device: GPUDevice,
  uniformBuffer: GPUBuffer,
  vpMatrix: Float32Array,
  borderColor: number[] | undefined,
): void {
  const uniformData = frostedGlassUniformData;
  uniformData.set(vpMatrix, 0);
  uniformData.set(FROSTED_GLASS_MODEL, 16);
  uniformData.set(borderColor || DEFAULT_TINT, 32);
  uniformData[36] = 0.5; // frostAmount
  uniformData[37] = 0.85; // opacity
  device.queue.writeBuffer(uniformBuffer, 0, uniformData);
}

/** The backboard's bind group: built once per pipeline/sampler/texture, not per frame. */
export function createFrostedGlassBindGroup(
  device: GPUDevice,
  pipeline: GPURenderPipeline,
  uniformBuffer: GPUBuffer,
  sampler: GPUSampler,
  textureView: GPUTextureView,
): GPUBindGroup {
  return device.createBindGroup({
    label: 'frosted glass bind group',
    layout: pipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: uniformBuffer } },
      { binding: 1, resource: sampler },
      { binding: 2, resource: textureView },
    ],
  });
}
