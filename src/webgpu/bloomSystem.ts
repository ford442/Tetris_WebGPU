interface BloomSystemScratch {
  _thresholdData?: Float32Array;
  _blurData?: Float32Array;
  _upsampleData?: Float32Array;
  _compositeData?: Float32Array;
}
/**
 * BloomSystem - Professional Multi-Pass Bloom Effect for WebGPU
 *
 * Implements a high-quality bloom post-processing effect using:
 * 1. Luminance threshold pass (extracts bright pixels)
 * 2. Downsample passes (3 levels: 1/2, 1/4, 1/8)
 * 3. Gaussian blur passes (separable horizontal + vertical)
 * 4. Upsample & combine passes (additive blending with scatter)
 * 5. Final composite pass (blend bloom with original image)
 *
 * Uses half-precision (rgba16float) textures for efficiency and
 * supports dynamic resizing and parameter adjustment.
 */

import {
  ThresholdShader,
  DownsampleShader,
  BlurHorizontalShader,
  BlurVerticalShader,
  UpsampleCombineShader,
  createCompositeShader,
} from './bloomShaders.js';
import { DEFAULT_HDR_PEAK } from './presentation.js';
import { createRenderPipelineChecked } from './pipelineChecked.js';

export interface BloomParameters {
  /** Luminance threshold (0.0 - 1.0), default 0.35 */
  threshold: number;
  /** Bloom intensity (0.0 - 2.0), default 1.0 */
  intensity: number;
  /** How much bloom spreads (0.5 - 1.0), default 0.7 */
  scatter: number;
  /** Max bloom brightness to prevent HDR overflow, default 65472 */
  clamp: number;
  /** Smooth knee for threshold falloff, default 0.1 */
  knee: number;
}

const DEFAULT_BLOOM_PARAMS: BloomParameters = {
  // MODIFIED: Raised from 0.35 to 0.75 - only top 25% brightest pixels bloom
  // Normal Tetris blocks have moderate brightness (~0.4-0.6), won't trigger bloom
  // Only special effects, line clears, and very bright elements will glow
  threshold: 0.75,

  // MODIFIED: Reduced from 1.0 to 0.4 - 60% reduction in glow strength
  // Prevents washout while maintaining pleasant accent glow
  intensity: 0.4,

  // MODIFIED: Reduced from 0.7 to 0.55 - 21% tighter blur radius
  // Works optimally with 5-tap Gaussian kernel for sharp block edges
  scatter: 0.55,

  // Unchanged: Max bloom brightness prevents extreme HDR overflow
  clamp: 65472,

  // Unchanged: Smooth knee for gradual threshold falloff
  knee: 0.1
};

/**
 * Where the composite pass writes. Omitted = the SDR canvas format, byte-identical to
 * the pre-HDR behaviour.
 */
export interface BloomOutputOptions {
  /** Canvas texture format (`PresentationInfo.format`). */
  format?: GPUTextureFormat;
  /** Use the extended-range, Display P3 tone map (canvas accepted `toneMapping: 'extended'`). */
  hdr?: boolean;
  /** Peak output value for HDR, in output units where 1.0 is SDR white. */
  hdrPeak?: number;
}

export { DEFAULT_HDR_PEAK };

// Number of mip levels for the bloom pyramid
const BLOOM_MIP_LEVELS = 3;

/** One full-screen pass of the chain, built once and replayed every frame. */
interface BloomStep {
  pipeline: GPURenderPipeline;
  bindGroup: GPUBindGroup;
  descriptor: GPURenderPassDescriptor;
}

interface BloomChain {
  /** The bloom-input view every bind group below was built against. */
  input: GPUTextureView;
  threshold: BloomStep;
  steps: BloomStep[];
  composite: BloomStep;
  compositeAttachment: GPURenderPassColorAttachment;
}

// ============================================================================
// BLOOM SYSTEM CLASS
// ============================================================================

export class BloomSystem implements BloomSystemScratch {
  _thresholdData?: Float32Array;
  _blurData?: Float32Array;
  _upsampleData?: Float32Array;
  _compositeData?: Float32Array;

  private device: GPUDevice;
  /** Canvas format the composite pass writes to (rgba16float under HDR output). */
  private outputFormat: GPUTextureFormat;
  private hdrOutput: boolean;
  private hdrPeak: number;
  private width: number;
  private height: number;
  
  // Parameters
  private params: BloomParameters;
  
  // Pipelines
  private thresholdPipeline!: GPURenderPipeline;
  private downsamplePipeline!: GPURenderPipeline;
  private blurHorizontalPipeline!: GPURenderPipeline;
  private blurVerticalPipeline!: GPURenderPipeline;
  private upsampleCombinePipeline!: GPURenderPipeline;
  private compositePipeline!: GPURenderPipeline;
  
  // Render targets for each mip level
  // Level 0: 1/2 resolution, Level 1: 1/4, Level 2: 1/8
  private bloomTextures: GPUTexture[] = [];
  private bloomTextureViews: GPUTextureView[] = [];
  
  // Ping-pong textures for blur (horizontal -> vertical)
  private blurTempTextures: GPUTexture[] = [];
  private blurTempTextureViews: GPUTextureView[] = [];
  
  // Uniform buffers
  private thresholdUniformBuffer!: GPUBuffer;
  private blurUniformBuffers: GPUBuffer[] = [];
  private upsampleUniformBuffers: GPUBuffer[] = [];
  private compositeUniformBuffer!: GPUBuffer;
  
  // Bind groups + pass descriptors for the current input view and pyramid (see ensureChain).
  private chain: BloomChain | null = null;
  private chainBuilds = 0;
  
  // Samplers
  private linearSampler!: GPUSampler;
  private linearClampSampler!: GPUSampler;
  
  // Fullscreen quad vertex buffer (shared)
  private vertexBuffer!: GPUBuffer;
  
  /**
   * Build the bloom chain. Its six pipelines are created asynchronously so an invalid one REJECTS
   * (a `GpuPipelineError`) instead of leaving a silently-invalid pipeline behind a blank frame.
   */
  static async create(
    device: GPUDevice,
    width: number,
    height: number,
    output: BloomOutputOptions = {},
  ): Promise<BloomSystem> {
    const system = new BloomSystem(device, width, height, output);
    await system.createPipelines();
    return system;
  }

  private constructor(device: GPUDevice, width: number, height: number, output: BloomOutputOptions = {}) {
    this.device = device;
    this.width = width;
    this.height = height;
    this.outputFormat = output.format ?? navigator.gpu.getPreferredCanvasFormat();
    this.hdrOutput = output.hdr === true;
    this.hdrPeak = output.hdrPeak ?? DEFAULT_HDR_PEAK;
    this.params = { ...DEFAULT_BLOOM_PARAMS };
    
    this.initialize();
  }
  
  /**
   * Initialize all WebGPU resources
   */
  private initialize(): void {
    this.createSamplers();
    this.createVertexBuffer();
    // Pipelines are built asynchronously (and can reject) in BloomSystem.create().
    this.createTextures();
    this.createUniformBuffers();
  }
  
  /**
   * Create texture samplers
   */
  private createSamplers(): void {
    this.linearSampler = this.device.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
      mipmapFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge'
    });
    
    this.linearClampSampler = this.device.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge'
    });
  }
  
  /**
   * Create fullscreen quad vertex buffer
   */
  private createVertexBuffer(): void {
    // 6 vertices for a fullscreen quad (2 triangles)
    // We use vertex shader to generate positions, so this is just a placeholder
    const vertices = new Float32Array([
      -1, -1, 0,  1, -1, 0,  -1, 1, 0,
      -1,  1, 0,  1, -1, 0,   1, 1, 0
    ]);
    
    this.vertexBuffer = this.device.createBuffer({
      size: vertices.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      mappedAtCreation: true
    });
    new Float32Array(this.vertexBuffer.getMappedRange()).set(vertices);
    this.vertexBuffer.unmap();
  }
  
  /**
   * Create all render pipelines
   */
  private async createPipelines(): Promise<void> {
    // Common vertex state
    const vertexState: GPUVertexState = {
      module: this.device.createShaderModule({ code: ThresholdShader }),
      entryPoint: 'vsMain',
      buffers: [{
        arrayStride: 12,
        attributes: [{ shaderLocation: 0, format: 'float32x3', offset: 0 }]
      }]
    };
    
    // Threshold pipeline
    this.thresholdPipeline = await createRenderPipelineChecked(this.device, {
      label: 'Bloom Threshold Pipeline',
      layout: 'auto',
      vertex: vertexState,
      fragment: {
        module: this.device.createShaderModule({ code: ThresholdShader }),
        entryPoint: 'fsMain',
        targets: [{ format: 'rgba16float' }]
      },
      primitive: { topology: 'triangle-list' }
    });
    
    // Downsample pipeline
    this.downsamplePipeline = await createRenderPipelineChecked(this.device, {
      label: 'Bloom Downsample Pipeline',
      layout: 'auto',
      vertex: {
        module: this.device.createShaderModule({ code: DownsampleShader }),
        entryPoint: 'vsMain',
        buffers: [{
          arrayStride: 12,
          attributes: [{ shaderLocation: 0, format: 'float32x3', offset: 0 }]
        }]
      },
      fragment: {
        module: this.device.createShaderModule({ code: DownsampleShader }),
        entryPoint: 'fsMain',
        targets: [{ format: 'rgba16float' }]
      },
      primitive: { topology: 'triangle-list' }
    });
    
    // Blur horizontal pipeline
    this.blurHorizontalPipeline = await createRenderPipelineChecked(this.device, {
      label: 'Bloom Blur Horizontal Pipeline',
      layout: 'auto',
      vertex: {
        module: this.device.createShaderModule({ code: BlurHorizontalShader }),
        entryPoint: 'vsMain',
        buffers: [{
          arrayStride: 12,
          attributes: [{ shaderLocation: 0, format: 'float32x3', offset: 0 }]
        }]
      },
      fragment: {
        module: this.device.createShaderModule({ code: BlurHorizontalShader }),
        entryPoint: 'fsMain',
        targets: [{ format: 'rgba16float' }]
      },
      primitive: { topology: 'triangle-list' }
    });
    
    // Blur vertical pipeline
    this.blurVerticalPipeline = await createRenderPipelineChecked(this.device, {
      label: 'Bloom Blur Vertical Pipeline',
      layout: 'auto',
      vertex: {
        module: this.device.createShaderModule({ code: BlurVerticalShader }),
        entryPoint: 'vsMain',
        buffers: [{
          arrayStride: 12,
          attributes: [{ shaderLocation: 0, format: 'float32x3', offset: 0 }]
        }]
      },
      fragment: {
        module: this.device.createShaderModule({ code: BlurVerticalShader }),
        entryPoint: 'fsMain',
        targets: [{ format: 'rgba16float' }]
      },
      primitive: { topology: 'triangle-list' }
    });
    
    // Upsample & combine pipeline
    this.upsampleCombinePipeline = await createRenderPipelineChecked(this.device, {
      label: 'Bloom Upsample Combine Pipeline',
      layout: 'auto',
      vertex: {
        module: this.device.createShaderModule({ code: UpsampleCombineShader }),
        entryPoint: 'vsMain',
        buffers: [{
          arrayStride: 12,
          attributes: [{ shaderLocation: 0, format: 'float32x3', offset: 0 }]
        }]
      },
      fragment: {
        module: this.device.createShaderModule({ code: UpsampleCombineShader }),
        entryPoint: 'fsMain',
        targets: [{ format: 'rgba16float' }]
      },
      primitive: { topology: 'triangle-list' }
    });
    
    // Composite pipeline (SDR ACES, or the extended-range permutation under HDR output)
    const compositeModule = this.device.createShaderModule({
      label: this.hdrOutput ? 'Bloom Composite Shader (HDR)' : 'Bloom Composite Shader',
      code: createCompositeShader({ hdr: this.hdrOutput }),
    });
    this.compositePipeline = await createRenderPipelineChecked(this.device, {
      label: 'Bloom Composite Pipeline',
      layout: 'auto',
      vertex: {
        module: compositeModule,
        entryPoint: 'vsMain',
        buffers: [{
          arrayStride: 12,
          attributes: [{ shaderLocation: 0, format: 'float32x3', offset: 0 }]
        }]
      },
      fragment: {
        module: compositeModule,
        entryPoint: 'fsMain',
        targets: [{ format: this.outputFormat }]  // Output to screen format
      },
      primitive: { topology: 'triangle-list' }
    });
  }
  
  /**
   * Create bloom textures for each mip level
   */
  private createTextures(): void {
    // Clean up existing textures (and the bind groups that referenced them).
    this.destroyTextures();
    this.chain = null;
    
    const mipSizes = [
      { w: Math.max(1, Math.floor(this.width / 2)), h: Math.max(1, Math.floor(this.height / 2)) },
      { w: Math.max(1, Math.floor(this.width / 4)), h: Math.max(1, Math.floor(this.height / 4)) },
      { w: Math.max(1, Math.floor(this.width / 8)), h: Math.max(1, Math.floor(this.height / 8)) }
    ];
    
    for (let i = 0; i < BLOOM_MIP_LEVELS; i++) {
      const mip = mipSizes[i]!;
      // Main bloom texture for this mip level
      const texture = this.device.createTexture({
        label: `Bloom Texture Mip ${i}`,
        size: [mip.w, mip.h, 1],
        format: 'rgba16float',
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING
      });
      
      this.bloomTextures.push(texture);
      this.bloomTextureViews.push(texture.createView());
      
      // Temporary texture for blur ping-pong
      const tempTexture = this.device.createTexture({
        label: `Bloom Temp Texture Mip ${i}`,
        size: [mip.w, mip.h, 1],
        format: 'rgba16float',
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING
      });
      
      this.blurTempTextures.push(tempTexture);
      this.blurTempTextureViews.push(tempTexture.createView());
    }
  }
  
  /**
   * Create uniform buffers for each pass
   */
  private createUniformBuffers(): void {
    // Threshold uniform buffer (16 bytes aligned)
    this.thresholdUniformBuffer = this.device.createBuffer({
      label: 'Bloom Threshold Uniforms',
      size: 16,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
    });
    
    // Blur uniform buffers (one per mip level)
    this.blurUniformBuffers = [];
    for (let i = 0; i < BLOOM_MIP_LEVELS; i++) {
      const buffer = this.device.createBuffer({
        label: `Bloom Blur Uniforms Mip ${i}`,
        size: 16,  // vec2 texelSize + float mipLevel + padding
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
      });
      this.blurUniformBuffers.push(buffer);
    }
    
    // Upsample uniform buffers (one per mip level pair)
    this.upsampleUniformBuffers = [];
    for (let i = 0; i < BLOOM_MIP_LEVELS; i++) {
      const buffer = this.device.createBuffer({
        label: `Bloom Upsample Uniforms Mip ${i}`,
        size: 16,  // float scatter + intensity + clamp + mipLevel
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
      });
      this.upsampleUniformBuffers.push(buffer);
    }
    
    // Composite uniform buffer
    this.compositeUniformBuffer = this.device.createBuffer({
      label: 'Bloom Composite Uniforms',
      size: 16,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
    });
    
    this.updateUniforms();
  }
  
  /**
   * Update all uniform values
   */
  private updateUniforms(): void {
    // Threshold uniforms: threshold, knee, intensity, scatter
    if(!this._thresholdData) this._thresholdData = new Float32Array(4);
    this._thresholdData.set([
      this.params.threshold,
      this.params.knee,
      this.params.intensity,
      this.params.scatter
    ]);
    this.device.queue.writeBuffer(this.thresholdUniformBuffer, 0, this._thresholdData);
    
    // Blur uniforms: texelSize (vec2), mipLevel (f32), padding (f32)
    const mipSizes = [
      { w: Math.max(1, Math.floor(this.width / 2)), h: Math.max(1, Math.floor(this.height / 2)) },
      { w: Math.max(1, Math.floor(this.width / 4)), h: Math.max(1, Math.floor(this.height / 4)) },
      { w: Math.max(1, Math.floor(this.width / 8)), h: Math.max(1, Math.floor(this.height / 8)) }
    ];
    
    for (let i = 0; i < BLOOM_MIP_LEVELS; i++) {
      if(!this._blurData) this._blurData = new Float32Array(4);
      const mip = mipSizes[i]!;
      this._blurData.set([
        1.0 / mip.w,
        1.0 / mip.h,
        i,
        0.0  // padding
      ]);
      this.device.queue.writeBuffer(this.blurUniformBuffers[i]!, 0, this._blurData);
    }
    
    // Upsample uniforms: scatter, intensity, clamp, mipLevel
    for (let i = 0; i < BLOOM_MIP_LEVELS; i++) {
      if(!this._upsampleData) this._upsampleData = new Float32Array(4);
      this._upsampleData.set([
        this.params.scatter,
        this.params.intensity,
        this.params.clamp,
        i
      ]);
      this.device.queue.writeBuffer(this.upsampleUniformBuffers[i]!, 0, this._upsampleData);
    }
    
    // Composite uniforms: intensity, clamp, hdrPeak (0 under SDR), padding
    if(!this._compositeData) this._compositeData = new Float32Array(4);
    this._compositeData.set([
      this.params.intensity,
      this.params.clamp,
      this.hdrOutput ? this.hdrPeak : 0.0,
      0.0
    ]);
    this.device.queue.writeBuffer(this.compositeUniformBuffer, 0, this._compositeData);
  }
  
  /**
   * Build every bind group and pass descriptor of the chain for one input view. They depend only on
   * the input view and the pyramid textures, so they are rebuilt when either changes (resize, a new
   * bloom input texture), never per frame. Before this the chain created 15 bind groups and 15
   * descriptor objects every frame.
   */
  private ensureChain(input: GPUTextureView): BloomChain {
    if (this.chain && this.chain.input === input) return this.chain;

    const quad = (label: string, view: GPUTextureView): GPURenderPassDescriptor => ({
      label,
      colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } }],
    });
    const group = (label: string, pipeline: GPURenderPipeline, entries: GPUBindGroupEntry[]) =>
      this.device.createBindGroup({ label, layout: pipeline.getBindGroupLayout(0), entries });

    const threshold: BloomStep = {
      pipeline: this.thresholdPipeline,
      bindGroup: group('Bloom Threshold Bind Group', this.thresholdPipeline, [
        { binding: 0, resource: { buffer: this.thresholdUniformBuffer } },
        { binding: 1, resource: input },
        { binding: 2, resource: this.linearSampler },
      ]),
      descriptor: quad('Bloom Threshold Pass', this.bloomTextureViews[0]!),
    };

    // Middle of the chain, in encode order.
    const steps: BloomStep[] = [];
    // Downsample mip 0 -> 1 -> 2.
    for (let i = 1; i < BLOOM_MIP_LEVELS; i++) {
      steps.push({
        pipeline: this.downsamplePipeline,
        bindGroup: group(`Bloom Downsample Bind Group Mip ${i}`, this.downsamplePipeline, [
          { binding: 0, resource: this.bloomTextureViews[i - 1]! },
          { binding: 1, resource: this.linearSampler },
        ]),
        descriptor: quad(`Bloom Downsample Pass Mip ${i}`, this.bloomTextureViews[i]!),
      });
    }
    // Separable blur per mip: bloom[i] -> temp[i] (horizontal) -> bloom[i] (vertical).
    for (let i = 0; i < BLOOM_MIP_LEVELS; i++) {
      steps.push({
        pipeline: this.blurHorizontalPipeline,
        bindGroup: group(`Bloom Blur Horizontal Bind Group Mip ${i}`, this.blurHorizontalPipeline, [
          { binding: 0, resource: { buffer: this.blurUniformBuffers[i]! } },
          { binding: 1, resource: this.bloomTextureViews[i]! },
          { binding: 2, resource: this.linearClampSampler },
        ]),
        descriptor: quad(`Bloom Blur Horizontal Pass Mip ${i}`, this.blurTempTextureViews[i]!),
      });
      steps.push({
        pipeline: this.blurVerticalPipeline,
        bindGroup: group(`Bloom Blur Vertical Bind Group Mip ${i}`, this.blurVerticalPipeline, [
          { binding: 0, resource: { buffer: this.blurUniformBuffers[i]! } },
          { binding: 1, resource: this.blurTempTextureViews[i]! },
          { binding: 2, resource: this.linearClampSampler },
        ]),
        descriptor: quad(`Bloom Blur Vertical Pass Mip ${i}`, this.bloomTextureViews[i]!),
      });
    }
    // Upsample + combine from the lowest mip up, each result blitted back into the higher mip.
    for (let i = BLOOM_MIP_LEVELS - 1; i > 0; i--) {
      const lowRes = this.bloomTextureViews[i]!;
      const highRes = this.bloomTextureViews[i - 1]!;
      const temp = this.blurTempTextureViews[i - 1]!;
      steps.push({
        pipeline: this.upsampleCombinePipeline,
        bindGroup: group(`Bloom Upsample Bind Group Mip ${i}`, this.upsampleCombinePipeline, [
          { binding: 0, resource: { buffer: this.upsampleUniformBuffers[i]! } },
          { binding: 1, resource: lowRes },
          { binding: 2, resource: this.linearSampler },
          { binding: 3, resource: highRes },
          { binding: 4, resource: this.linearSampler },
        ]),
        descriptor: quad(`Bloom Upsample Pass Mip ${i}`, temp),
      });
      steps.push({
        pipeline: this.downsamplePipeline,
        bindGroup: group(`Bloom Blit Bind Group Mip ${i - 1}`, this.downsamplePipeline, [
          { binding: 0, resource: temp },
          { binding: 1, resource: this.linearSampler },
        ]),
        descriptor: quad(`Bloom Blit Pass Mip ${i - 1}`, highRes),
      });
    }

    // The composite's output (the canvas texture) changes every frame: its attachment is patched in render().
    const compositeAttachment: GPURenderPassColorAttachment = {
      view: input, // placeholder until the first render() sets the real target
      loadOp: 'clear',
      storeOp: 'store',
      clearValue: { r: 0, g: 0, b: 0, a: 1 },
    };
    const composite: BloomStep = {
      pipeline: this.compositePipeline,
      bindGroup: group('Bloom Composite Bind Group', this.compositePipeline, [
        { binding: 0, resource: { buffer: this.compositeUniformBuffer } },
        { binding: 1, resource: input },
        { binding: 2, resource: this.linearSampler },
        { binding: 3, resource: this.bloomTextureViews[0]! },
        { binding: 4, resource: this.linearSampler },
      ]),
      descriptor: { label: 'Bloom Composite Pass', colorAttachments: [compositeAttachment] },
    };

    this.chain = { input, threshold, steps, composite, compositeAttachment };
    this.chainBuilds++;
    return this.chain;
  }

  private encodeStep(commandEncoder: GPUCommandEncoder, step: BloomStep): void {
    const pass = commandEncoder.beginRenderPass(step.descriptor);
    pass.setPipeline(step.pipeline);
    pass.setBindGroup(0, step.bindGroup);
    pass.setVertexBuffer(0, this.vertexBuffer);
    pass.draw(6);
    pass.end();
  }

  /** How many times the chain's bind groups were (re)built — once per input view / resize. */
  get bindGroupBuilds(): number {
    return this.chainBuilds;
  }

  /**
   * Execute the complete bloom pipeline
   * Convenience method that runs all passes in sequence.
   *
   * `timing` brackets the chain for the GPU pass timers: `start` rides on the first pass
   * (threshold), `end` on the last (composite), so the region spans everything in between.
   */
  render(
    inputTexture: GPUTextureView,
    outputTexture: GPUTextureView,
    commandEncoder: GPUCommandEncoder,
    timing?: { start?: GPURenderPassTimestampWrites; end?: GPURenderPassTimestampWrites },
  ): void {
    const chain = this.ensureChain(inputTexture);

    // 1. Extract bright pixels (the bloom timer region starts here).
    chain.threshold.descriptor.timestampWrites = timing?.start;
    this.encodeStep(commandEncoder, chain.threshold);

    // 2-4. Downsample pyramid, blur each mip, upsample + combine.
    for (const step of chain.steps) this.encodeStep(commandEncoder, step);

    // 5. Composite with the original into this frame's output (the region ends here).
    chain.compositeAttachment.view = outputTexture;
    chain.composite.descriptor.timestampWrites = timing?.end;
    this.encodeStep(commandEncoder, chain.composite);
  }

  /**
   * Set bloom parameters
   */
  setParameters(params: Partial<BloomParameters>): void {
    // Called every frame by the render loop: update in place instead of spreading a new object.
    Object.assign(this.params, params);
    this.updateUniforms();
  }
  
  /**
   * Get current bloom parameters
   */
  getParameters(): BloomParameters {
    return { ...this.params };
  }
  
  /**
   * Resize textures when viewport changes.
   * Awaits GPU completion before destroying old textures to avoid
   * "destroyed texture used in submit" validation errors.
   */
  async resize(width: number, height: number): Promise<void> {
    this.width = width;
    this.height = height;

    await this.device.queue.onSubmittedWorkDone();

    // Recreate textures with new size
    this.createTextures();

    // Update uniform buffers with new texel sizes
    this.updateUniforms();
  }
  
  /**
   * Clean up textures
   */
  private destroyTextures(): void {
    for (const texture of this.bloomTextures) {
      texture.destroy();
    }
    this.bloomTextures = [];
    this.bloomTextureViews = [];
    
    for (const texture of this.blurTempTextures) {
      texture.destroy();
    }
    this.blurTempTextures = [];
    this.blurTempTextureViews = [];
  }
  
  /**
   * Clean up uniform buffers
   */
  private destroyUniformBuffers(): void {
    this.thresholdUniformBuffer?.destroy();
    
    for (const buffer of this.blurUniformBuffers) {
      buffer.destroy();
    }
    this.blurUniformBuffers = [];
    
    for (const buffer of this.upsampleUniformBuffers) {
      buffer.destroy();
    }
    this.upsampleUniformBuffers = [];
    
    this.compositeUniformBuffer?.destroy();
  }
  
  /**
   * Clean up all resources
   */
  destroy(): void {
    this.chain = null;
    this.destroyTextures();
    this.destroyUniformBuffers();
    this.vertexBuffer?.destroy();
  }
}

export { DEFAULT_BLOOM_PARAMS };
