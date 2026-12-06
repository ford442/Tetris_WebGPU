/**
 * BoardPass: the instanced block draw (border + board(s) + ghost + trails), as one owned module.
 *
 *   create(device, opts)   pipeline (explicit layouts), cube geometry, instance + frame buffers,
 *                          the @group(0) frame and @group(1) material bind groups — all built once
 *   setBorder(theme, x)    re-pack the static border instances (theme change)
 *   beginFrame() / addBoard(...)   fill the CPU instance batch (no GPU calls, no allocation)
 *   encode(pass, vp)       upload view-projection + instances, then TWO draws: border and boards
 *   destroy()              every buffer it created
 *
 * Draw calls are constant however full the board is: before this the board cost one bind group and
 * one draw per cell, and split-screen's second board overwrote the first one's uniforms before submit.
 */

import { CubeData } from '../geometry.js';
import { createRenderPipelineChecked } from '../pipelineChecked.js';
import {
  BLOCK_INSTANCE_ATTRIBUTES,
  BLOCK_INSTANCE_STRIDE,
  BOARD_INSTANCE_BUDGET,
  BORDER_INSTANCE_COUNT,
  BlockInstanceBatch,
  appendBoardInstances,
  appendBorderInstances,
  type BlockInstanceEffects,
} from '../blockInstances.js';
import {
  createBlockFrameBindGroupEntries,
  createBlockMaterialBindGroupEntries,
  createBlockPipelineLayouts,
  type BlockFrameBindGroupResources,
  type BlockMaterialBindGroupResources,
} from '../shaders/block/bindings.js';
import { blockVertexLayout } from '../shaders/block/uniforms.js';
import type { GameState } from '../../game/gameState.js';
import type { ThemeColors } from '../themes.js';
import { shaderLogger } from '../../utils/logger.js';

/** Boards one frame can hold (single player = 1, local versus = 2). */
export const MAX_BOARDS = 2;

export interface BoardPassOptions {
  sceneFormat: GPUTextureFormat;
  vertexCode: string;
  fragmentCode: string;
  frame: Omit<BlockFrameBindGroupResources, 'vertexUniformBuffer'>;
  material: BlockMaterialBindGroupResources;
}

/** Counters the perf overlay / tests read. */
export interface BoardPassStats {
  drawCalls: number;
  instances: number;
}

export class BoardPass {
  readonly pipeline: GPURenderPipeline;
  readonly stats: BoardPassStats = { drawCalls: 0, instances: 0 };
  private readonly batch = new BlockInstanceBatch(BOARD_INSTANCE_BUDGET * MAX_BOARDS);
  private readonly borderBatch = new BlockInstanceBatch(BORDER_INSTANCE_COUNT);
  private readonly ownedBuffers: GPUBuffer[];
  private destroyed = false;

  private constructor(
    private readonly device: GPUDevice,
    pipeline: GPURenderPipeline,
    private readonly frameBindGroup: GPUBindGroup,
    private readonly materialBindGroup: GPUBindGroup,
    private readonly frameUniformBuffer: GPUBuffer,
    private readonly geometry: { position: GPUBuffer; normal: GPUBuffer; uv: GPUBuffer; vertexCount: number },
    private readonly instanceBuffer: GPUBuffer,
    private readonly borderInstanceBuffer: GPUBuffer,
  ) {
    this.pipeline = pipeline;
    this.ownedBuffers = [
      frameUniformBuffer, geometry.position, geometry.normal, geometry.uv, instanceBuffer, borderInstanceBuffer,
    ];
  }

  static async create(device: GPUDevice, opts: BoardPassOptions): Promise<BoardPass> {
    const layouts = createBlockPipelineLayouts(device);
    const vertexModule = device.createShaderModule({ label: 'block vertex', code: opts.vertexCode });
    const fragmentModule = device.createShaderModule({ label: 'block fragment', code: opts.fragmentCode });
    logCompilationWarnings(vertexModule, 'Vertex');
    logCompilationWarnings(fragmentModule, 'Fragment');

    const pipeline = await createRenderPipelineChecked(device, {
      label: 'main pipeline',
      layout: layouts.pipeline,
      vertex: {
        module: vertexModule,
        entryPoint: 'main',
        buffers: [
          { arrayStride: 12, attributes: [{ shaderLocation: 0, format: 'float32x3', offset: 0 }] },
          { arrayStride: 12, attributes: [{ shaderLocation: 1, format: 'float32x3', offset: 0 }] },
          { arrayStride: 8, attributes: [{ shaderLocation: 2, format: 'float32x2', offset: 0 }] },
          { arrayStride: BLOCK_INSTANCE_STRIDE, stepMode: 'instance', attributes: BLOCK_INSTANCE_ATTRIBUTES },
        ],
      },
      fragment: {
        module: fragmentModule,
        entryPoint: 'main',
        targets: [{
          format: opts.sceneFormat,
          blend: {
            // Canvas uses alphaMode='premultiplied', so blocks must output premultiplied RGB.
            color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
            alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
          },
        }],
      },
      primitive: { topology: 'triangle-list' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
    });

    const cube = CubeData();
    const geometry = {
      position: createVertexBuffer(device, 'block cube positions', cube.positions),
      normal: createVertexBuffer(device, 'block cube normals', cube.normals),
      uv: createVertexBuffer(device, 'block cube uvs', cube.uvs),
      vertexCount: cube.positions.length / 3,
    };

    const frameUniformBuffer = device.createBuffer({
      label: 'block VertexUniforms (view-projection)',
      size: blockVertexLayout().size,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const instanceBuffer = device.createBuffer({
      label: 'block instances (boards)',
      size: BOARD_INSTANCE_BUDGET * MAX_BOARDS * BLOCK_INSTANCE_STRIDE,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    const borderInstanceBuffer = device.createBuffer({
      label: 'block instances (border)',
      size: BORDER_INSTANCE_COUNT * BLOCK_INSTANCE_STRIDE,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });

    const frameBindGroup = device.createBindGroup({
      label: 'block frame bind group',
      layout: layouts.frame,
      entries: createBlockFrameBindGroupEntries({ ...opts.frame, vertexUniformBuffer: frameUniformBuffer }),
    });
    const materialBindGroup = device.createBindGroup({
      label: 'block material bind group',
      layout: layouts.material,
      entries: createBlockMaterialBindGroupEntries(opts.material),
    });

    return new BoardPass(
      device, pipeline, frameBindGroup, materialBindGroup, frameUniformBuffer, geometry,
      instanceBuffer, borderInstanceBuffer,
    );
  }

  /** Re-pack the static border (init and theme change); one small upload, not per frame. */
  setBorder(theme: ThemeColors, worldOffsetX = 0): void {
    this.borderBatch.reset();
    appendBorderInstances(this.borderBatch, theme, worldOffsetX);
    this.device.queue.writeBuffer(this.borderInstanceBuffer, 0, this.borderBatch.data, 0, this.borderBatch.count * (BLOCK_INSTANCE_STRIDE / 4));
  }

  /** Start a frame's instance list. */
  beginFrame(): void {
    this.batch.reset();
  }

  /** Append one board (its cells, ghost, telegraph and trails) to this frame's list. */
  addBoard(
    state: GameState,
    theme: ThemeColors,
    fx: BlockInstanceEffects,
    visualX: number,
    visualY: number,
    worldOffsetX = 0,
  ): number {
    return appendBoardInstances(this.batch, state, theme, fx, visualX, visualY, worldOffsetX);
  }

  /** Instances queued for this frame (all boards). */
  get instanceCount(): number {
    return this.batch.count;
  }

  /**
   * Upload this frame's view-projection and instances, then draw the border and every board:
   * two draw calls, one bind-group pair, regardless of how many blocks there are.
   */
  encode(pass: GPURenderPassEncoder, viewProjection: Float32Array): void {
    if (this.destroyed) return;
    const queue = this.device.queue;
    queue.writeBuffer(this.frameUniformBuffer, 0, viewProjection);
    if (this.batch.count > 0) {
      queue.writeBuffer(this.instanceBuffer, 0, this.batch.data, 0, this.batch.count * (BLOCK_INSTANCE_STRIDE / 4));
    }

    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.frameBindGroup);
    pass.setBindGroup(1, this.materialBindGroup);
    pass.setVertexBuffer(0, this.geometry.position);
    pass.setVertexBuffer(1, this.geometry.normal);
    pass.setVertexBuffer(2, this.geometry.uv);

    let draws = 0;
    if (this.borderBatch.count > 0) {
      pass.setVertexBuffer(3, this.borderInstanceBuffer);
      pass.draw(this.geometry.vertexCount, this.borderBatch.count);
      draws++;
    }
    if (this.batch.count > 0) {
      pass.setVertexBuffer(3, this.instanceBuffer);
      pass.draw(this.geometry.vertexCount, this.batch.count);
      draws++;
    }
    this.stats.drawCalls = draws;
    this.stats.instances = this.batch.count + this.borderBatch.count;
  }

  /** Release every GPU buffer this pass created. Idempotent. */
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    for (const buffer of this.ownedBuffers) buffer.destroy();
  }
}

function createVertexBuffer(device: GPUDevice, label: string, data: Float32Array): GPUBuffer {
  const buffer = device.createBuffer({ label, size: data.byteLength, usage: GPUBufferUsage.VERTEX, mappedAtCreation: true });
  new Float32Array(buffer.getMappedRange()).set(data);
  buffer.unmap();
  return buffer;
}

function logCompilationWarnings(module: GPUShaderModule, stage: string): void {
  if (typeof module.getCompilationInfo !== 'function') return;
  void module.getCompilationInfo().then((info) => {
    if (info.messages.length > 0) shaderLogger.warn(`${stage}:`, info.messages);
  });
}
