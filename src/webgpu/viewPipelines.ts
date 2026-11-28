/**
 * WebGPU pipeline, buffer, and bind-group setup for the View renderer.
 * Extracted from viewWebGPU.ts to keep the orchestrator thin.
 *
 * These functions operate on the `View` instance (typed loosely as `any` to
 * avoid a circular import) and mutate its GPU-resource fields in place.
 */
import * as Matrix from 'gl-matrix';
import {
  PostProcessShaders,
  MaterialAwarePostProcessShaders,
  PBRBlockShaders,
  ParticleShaders,
  GridShader,
  BackgroundShaders,
  VideoBackgroundShaders,
} from './shaders.js';
import { ParticleComputeShader, LineClearComputeShader, LINE_CLEAR_RESULTS_BYTE_SIZE } from './compute.js';
import { CubeData, FullScreenQuadData, GridData } from './geometry.js';
import { BOARD_WORLD_CENTER_X, BOARD_WORLD_CENTER_Y } from './renderMetrics.js';
import {
  resolveBlockTextureUrl,
  resolveBlockTextureAssetUrl,
  getTextureMipLevelCount,
  createBlockTextureColorSamplerDescriptor,
  createBlockTextureMaskSamplerDescriptor,
  setBlockTextureConfig,
  getBlockTextureConfig,
  applyBlockTextureConfigForImageDimensions,
} from './blockTexture.js';
import {
  BLOCK_TILE_EXTRACT_SCALE,
  extractBlockTileFromImage,
  loadCompanionMaskImage,
} from './blockTextureExtract.js';
import { UNIFORM_BUFFER_SIZES } from '../config/renderConfig.js';
import { createBlockFragmentUniforms } from './shaders/block/uniforms.js';
import {
  createBackgroundUniforms,
  createFresnelUniforms,
  createParticleComputeUniforms,
  createSceneUniforms,
} from './sceneUniforms.js';
import { textureLogger, shaderLogger, isDebugEnabled } from '../utils/logger.js';
import { DebugTextureShaders } from './debug_shaders.js';
import { BloomSystem } from './bloomSystem.js';
import { createComputePipelineChecked, createRenderPipelineChecked } from './pipelineChecked.js';
import { FrameCapture } from './frameCapture.js';
import {
  AutoBloomController,
  GpuChoreRunner,
  baselineBloomThreshold,
  exposeChoreDebugHandle,
} from './gpuChores/index.js';
import { createBlockBindGroupEntries } from './shaders/block/bindings.js';
import { writeMaterialParams, type MaterialViewLike } from './viewMaterials.js';
import { BackdropCapture } from './backdropCapture.js';
import { shouldEnableBackdropRefraction } from './glassRefraction.js';
import {
  loadIblResources,
  resolvePlayfieldColorFormat,
  shouldEnableHdrPlayfield,
  shouldEnableIbl,
} from './ibl/iblResources.js';
import { adaptiveDisablesIbl } from './adaptiveQuality.js';
import {
  generateMipmaps as generateMipmapsUtil,
  createSolidFallbackTexture,
  createProceduralFallbackTexture,
  createPostProcessBindGroupEntries,
  createFlatMaterialMapTexture,
  createMaterialMapTexture,
} from './viewTextures.js';
import {
  AUTHORED_MATERIAL_PARAMS_SIZE,
  getAuthoredBlockMaterial,
  loadAuthoredBlockMaterial,
  materialGlassConfigOverrides,
} from './blockMaterial.js';
import { bakeMaterialMapFromTile } from './blockMaterialCanvas.js';
import { tryLoadKtx2Texture } from './ktx2.js';
import { loadGameSettings } from '../config/gameSettings.js';
import {
  checkBlockMaterialContract,
  measureBlockMaterialContract,
} from './blockMaterialMaps.js';

/**
 * Load the authored block texture (block.png), extracting the tile and
 * generating mipmaps. Falls back to a procedural then solid texture on error.
 */
export async function loadBlockTexture(view: any): Promise<void> {
  view.blockSamplerColor = view.device.createSampler(createBlockTextureColorSamplerDescriptor());
  view.blockSamplerMask = view.device.createSampler(createBlockTextureMaskSamplerDescriptor());
  view.blockSampler = view.blockSamplerColor;

  // The authored material contract decides the glass curve, the gold grade and
  // which maps to load, so it has to be applied to the texture config *before* the
  // tile is extracted. A missing or invalid file keeps the reference material.
  const materialLoad = await loadAuthoredBlockMaterial();
  if (materialLoad.applied) {
    textureLogger.info('Authored block material applied:', materialLoad.material.name);
  } else if (materialLoad.errors.length) {
    textureLogger.warn('block-material.json not applied:', materialLoad.errors.join('; '));
  }
  setBlockTextureConfig(materialGlassConfigOverrides(materialLoad.material));

  try {
    const textureUrl = resolveBlockTextureUrl(import.meta.url);
    textureLogger.info('Loading from:', textureUrl);
    const textureLoadTimeoutMs = 10000;

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.src = textureUrl;

    await new Promise<void>((resolve, reject) => {
      let timeoutId = 0;
      const cleanup = () => {
        window.clearTimeout(timeoutId);
        img.onload = null;
        img.onerror = null;
      };
      timeoutId = window.setTimeout(() => {
        cleanup();
        reject(new Error(`Timed out loading ${textureUrl} after ${textureLoadTimeoutMs}ms`));
      }, textureLoadTimeoutMs);
      img.onload = () => {
        cleanup();
        resolve();
      };
      img.onerror = () => {
        cleanup();
        reject(new Error(`Failed to load ${textureUrl}`));
      };
    });

    applyBlockTextureConfigForImageDimensions(img.width, img.height);

    // Authored tile is uploaded as a SINGLE texture, so the shader uses SINGLE mode.
    setBlockTextureConfig({ samplingMode: 'single', metalThresholdLow: 0.75, metalThresholdHigh: 1.15 });

    // Re-apply the authored glass/gold overrides: the dimension probe above resets
    // the config to an atlas/single-tile preset.
    setBlockTextureConfig(materialGlassConfigOverrides(getAuthoredBlockMaterial()));

    const cfg = getBlockTextureConfig();
    const maskImg = await loadCompanionMaskImage(cfg, textureLoadTimeoutMs);
    if (cfg.maskUrl && !maskImg) {
      textureLogger.warn('Failed to load block mask; using heuristic mask bake');
    }

    const extracted = extractBlockTileFromImage(img, BLOCK_TILE_EXTRACT_SCALE, cfg, maskImg);

    // Optional pre-compressed albedo: BC7 costs ~4x less VRAM than the extracted
    // RGBA tile, which matters once content packs ship several brick sets. Only taken
    // when the adapter exposes texture-compression-bc and the container parses;
    // otherwise the PNG below stays canonical. The metal mask still comes from the
    // extracted tile's alpha, so the mask semantics are identical either way.
    const ktx2Path = getAuthoredBlockMaterial().maps.albedoKtx2;
    if (ktx2Path) {
      const compressed = await tryLoadKtx2Texture(
        view.device,
        resolveBlockTextureAssetUrl(ktx2Path),
        'block albedo (ktx2)',
      );
      if (compressed) {
        textureLogger.info('Using pre-compressed albedo:', ktx2Path);
        view.blockAlbedoKtx2Texture = compressed;
      } else {
        textureLogger.info('KTX2 albedo unavailable; using the PNG tile:', ktx2Path);
      }
    }

    const imageBitmap = await createImageBitmap(extracted.canvas, {
      premultiplyAlpha: 'none',
      colorSpaceConversion: 'none',
    });
    view.blockTexture = view.device.createTexture({
      size: [imageBitmap.width, imageBitmap.height, 1],
      format: 'rgba8unorm',
      mipLevelCount: getTextureMipLevelCount(imageBitmap.width, imageBitmap.height),
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
    });
    view.device.queue.copyExternalImageToTexture({ source: imageBitmap }, { texture: view.blockTexture }, [imageBitmap.width, imageBitmap.height]);
    generateMipmapsUtil(view.device, view.blockTexture, imageBitmap.width, imageBitmap.height, view.blockTexture.mipLevelCount);
    await view.device.queue.onSubmittedWorkDone();
    view.authoredBlockTextureLoaded = true;

    // Bake + upload the packed material map (normal.xy / roughness / metallic) from
    // the same extracted tile, then assert the authored tile still satisfies the
    // visual contract. A contract failure is logged, not thrown: the frame should
    // still render, but the regression has to be visible in the console and in CI
    // (scripts/validate-block-material.mjs runs the same check on the PNGs).
    try {
      const material = getAuthoredBlockMaterial();
      const { bake, canvas } = bakeMaterialMapFromTile(extracted.canvas, material);
      view.blockMaterialMapTexture = await createMaterialMapTexture(view.device, canvas);
      view.authoredMaterialMapLoaded = true;

      const ctx = extracted.canvas.getContext('2d', { willReadFrequently: true });
      if (ctx) {
        const albedo = ctx.getImageData(0, 0, extracted.width, extracted.height).data;
        const contract = checkBlockMaterialContract(
          measureBlockMaterialContract(albedo, extracted.width, extracted.height, bake.rgba),
          material,
        );
        if (contract.ok) {
          textureLogger.info('Block material contract satisfied', contract.metrics);
        } else {
          textureLogger.warn('Block material contract FAILED:', contract.failures.join(' | '));
        }
      }
    } catch (mapError) {
      view.authoredMaterialMapLoaded = false;
      textureLogger.warn('Material map bake failed; using contract fallback:', mapError);
    }
    textureLogger.info(
      'Loaded extracted tile:',
      Math.round(extracted.sourceWidth), 'x', Math.round(extracted.sourceHeight),
      '→', imageBitmap.width, 'x', imageBitmap.height,
      `(${extracted.scale}×) with`, view.blockTexture.mipLevelCount, 'mips',
    );
  } catch (e) {
    view.authoredBlockTextureLoaded = false;
    textureLogger.error('Failed to load block texture:', e);
    try {
      view.blockTexture = createProceduralFallbackTexture(view.device);
      textureLogger.warn('Using procedural fallback texture');
    } catch (fallbackError) {
      textureLogger.error('Procedural fallback failed, using solid texture:', fallbackError);
      view.blockTexture = createSolidFallbackTexture(view.device);
    }
  }
}

/**
 * Create all render/compute pipelines, GPU buffers, render targets, bind-group
 * caches, and camera matrices. Assumes the device, context, and block texture
 * are already initialized.
 */
export async function initGpuResources(view: any, presentationFormat: GPUTextureFormat): Promise<void> {
  const device: GPUDevice = view.device;
  const quality = view.userGameSettings?.quality as string | undefined;
  const hdr = shouldEnableHdrPlayfield({
    powerPreference: view.gpuPowerPreference,
    quality,
  });
  view.hdrPlayfield = hdr;
  view.sceneColorFormat = resolvePlayfieldColorFormat(device, hdr, presentationFormat);
  const sceneFormat = view.sceneColorFormat as GPUTextureFormat;
  view.iblEnabled = shouldEnableIbl({
    powerPreference: view.gpuPowerPreference,
    quality,
    adaptiveDisableIbl: adaptiveDisablesIbl(view.adaptiveState?.stepIndex ?? 0),
  });
  // Backdrop capture must exist before any block bind group is built (including the
  // border, built inside renderPlayfield_Border_WebGPU below): those bind groups are
  // created once and hold @binding(11)/@binding(12) for the lifetime of the device.
  view.backdropCapture?.destroy?.();
  view.backdropCapture = await BackdropCapture.create(device);

  // @binding(13)/@binding(14) are held for the lifetime of every block bind group,
  // so both must exist before the first one is built (including the border's).
  if (!view.blockMaterialMapTexture) {
    view.blockMaterialMapTexture = createFlatMaterialMapTexture(device, getAuthoredBlockMaterial());
    view.authoredMaterialMapLoaded = false;
  }
  view.materialParamsBuffer = device.createBuffer({
    label: 'AuthoredMaterialParams',
    size: AUTHORED_MATERIAL_PARAMS_SIZE,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  view.backdropRefractionEnabled = shouldEnableBackdropRefraction({
    powerPreference: view.gpuPowerPreference,
    quality,
    adaptiveDisableIbl: adaptiveDisablesIbl(view.adaptiveState?.stepIndex ?? 0),
  });

  const ibl = await loadIblResources(device);
  view.iblSpecularTexture = ibl.specularTexture;
  view.iblBrdfLutTexture = ibl.brdfLutTexture;
  view.iblSampler = ibl.sampler;

  const shaderMain = PBRBlockShaders();
  let vertexCode = shaderMain.vertex;
  let fragmentCode = shaderMain.fragment;

  if (isDebugEnabled()) {
    // When debugging, visualize baked mask channels instead of full PBR.
    const dbg = DebugTextureShaders();
    const modeRaw = typeof localStorage !== 'undefined' ? localStorage.getItem('tetris_debug_mode') : null;
    const mode = modeRaw ? Number(modeRaw) : 3;

    // Modes: 0 raw texture, 1 luminance, 2 metal/glass heuristic,
    // 3 baked metal alpha, 4 glass mask, 5 final alpha approx.
    switch (mode) {
      case 0: fragmentCode = dbg.fragmentRawTexture; break;
      case 1: fragmentCode = dbg.fragmentLuminance; break;
      case 2: fragmentCode = dbg.fragmentMask; break;
      case 3: fragmentCode = dbg.fragmentBakedMetalAlpha; break;
      case 4: fragmentCode = dbg.fragmentGlassMask; break;
      case 5: fragmentCode = dbg.fragmentFinalAlphaApprox; break;
      default: fragmentCode = dbg.fragmentBakedMetalAlpha; break;
    }
    vertexCode = dbg.vertex;
    textureLogger.info('Debug mode: using texture mask visualization', { mode });
  }

  const cubeData = CubeData();
  view.numberOfVertices = cubeData.positions.length / 3;
  view.vertexBuffer = view.CreateGPUBuffer(device, cubeData.positions);
  view.normalBuffer = view.CreateGPUBuffer(device, cubeData.normals);
  view.uvBuffer = view.CreateGPUBuffer(device, cubeData.uvs);

  const vertexModule = device.createShaderModule({ code: vertexCode });
  const fragmentModule = device.createShaderModule({ code: fragmentCode });

  void vertexModule.getCompilationInfo().then(info => { if (info.messages.length > 0) shaderLogger.warn('Vertex:', info.messages); });
  void fragmentModule.getCompilationInfo().then(info => { if (info.messages.length > 0) shaderLogger.warn('Fragment:', info.messages); });

  view.pipeline = await createRenderPipelineChecked(device, {
    label: 'main pipeline', layout: 'auto',
    vertex: { module: vertexModule, entryPoint: 'main', buffers: [
      { arrayStride: 12, attributes: [{ shaderLocation: 0, format: 'float32x3', offset: 0 }] },
      { arrayStride: 12, attributes: [{ shaderLocation: 1, format: 'float32x3', offset: 0 }] },
      { arrayStride: 8, attributes: [{ shaderLocation: 2, format: 'float32x2', offset: 0 }] },
    ]},
    fragment: { module: fragmentModule, entryPoint: 'main', targets: [{ format: sceneFormat, blend: {
      // Canvas uses alphaMode='premultiplied', so blocks must output premultiplied RGB.
      color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
      alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
    }}]},
    primitive: { topology: 'triangle-list' },
    depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
  });

  const backgroundShader = BackgroundShaders();
  const bgData = FullScreenQuadData();
  view.backgroundVertexBuffer = view.CreateGPUBuffer(device, bgData.positions);
  view.backgroundPipeline = await createRenderPipelineChecked(device, {
    label: 'background pipeline', layout: 'auto',
    vertex: { module: device.createShaderModule({ code: backgroundShader.vertex }), entryPoint: 'main', buffers: [{ arrayStride: 12, attributes: [{ shaderLocation: 0, format: 'float32x3', offset: 0 }] }] },
    fragment: { module: device.createShaderModule({ code: backgroundShader.fragment }), entryPoint: 'main', targets: [{ format: sceneFormat }] },
    primitive: { topology: 'triangle-list' },
  });

  // Every uniform buffer below is sized from its WGSL struct (UniformBlock), never from a literal.
  view.backgroundUniforms = createBackgroundUniforms();
  view.backgroundUniformBuffer = view.backgroundUniforms.createBuffer(device);
  view.backgroundBindGroup = device.createBindGroup({ layout: view.backgroundPipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: view.backgroundUniformBuffer } }] });

  const videoBgShader = VideoBackgroundShaders();
  view.videoBackgroundPipeline = await createRenderPipelineChecked(device, {
    label: 'video background pipeline', layout: 'auto',
    vertex: { module: device.createShaderModule({ code: videoBgShader.vertex }), entryPoint: 'main', buffers: [{ arrayStride: 12, attributes: [{ shaderLocation: 0, format: 'float32x3', offset: 0 }] }] },
    fragment: { module: device.createShaderModule({ code: videoBgShader.fragment }), entryPoint: 'main', targets: [{ format: sceneFormat }] },
    primitive: { topology: 'triangle-list' },
  });
  view.videoCoverScaleUniformBuffer = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(view.videoCoverScaleUniformBuffer, 0, new Float32Array([1, 1, 0, 0]));

  // Initialize Frosted Glass Backboard.
  await view.initFrostedGlassBackboard();

  const bgColors = view.currentTheme.backgroundColors;
  view.backgroundRenderer.setThemeColors(bgColors);

  const gridShader = GridShader();
  const gridData = GridData();
  view.gridVertexCount = gridData.length / 3;
  view.gridVertexBuffer = view.CreateGPUBuffer(device, gridData);
  view.gridPipeline = await createRenderPipelineChecked(device, {
    label: 'grid pipeline', layout: 'auto',
    vertex: { module: device.createShaderModule({ code: gridShader.vertex }), entryPoint: 'main', buffers: [{ arrayStride: 12, attributes: [{ shaderLocation: 0, format: 'float32x3', offset: 0 }] }] },
    fragment: { module: device.createShaderModule({ code: gridShader.fragment }), entryPoint: 'main', targets: [{ format: sceneFormat, blend: {
      color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
      alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
    }}]},
    primitive: { topology: 'line-list' },
    depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'less' },
  });

  view.particleStorageBuffer = device.createBuffer({
    size: 64 * view.particleSystem.maxParticles,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
  });
  view.computeUniforms = createParticleComputeUniforms();
  view.particleComputeUniformBuffer = view.computeUniforms.createBuffer(device);
  view.particleComputePipeline = await createComputePipelineChecked(device, {
    label: 'particle compute pipeline', layout: 'auto',
    compute: { module: device.createShaderModule({ code: ParticleComputeShader }), entryPoint: 'main' },
  });
  view.particleComputeBindGroup = device.createBindGroup({
    layout: view.particleComputePipeline.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: { buffer: view.particleStorageBuffer } }, { binding: 1, resource: { buffer: view.particleComputeUniformBuffer } }],
  });

  const particleShader = ParticleShaders();
  view.particlePipeline = await createRenderPipelineChecked(device, {
    label: 'particle pipeline', layout: 'auto',
    vertex: { module: device.createShaderModule({ code: particleShader.vertex }), entryPoint: 'main', buffers: [{
      arrayStride: 64, stepMode: 'instance',
      attributes: [
        { shaderLocation: 0, format: 'float32x3', offset: 0 },
        { shaderLocation: 1, format: 'float32x4', offset: 32 },
        { shaderLocation: 2, format: 'float32', offset: 48 },
        { shaderLocation: 3, format: 'float32', offset: 52 },
        { shaderLocation: 4, format: 'float32', offset: 56 },
        { shaderLocation: 5, format: 'float32x3', offset: 16 },
      ],
    }]},
    fragment: { module: device.createShaderModule({ code: particleShader.fragment }), entryPoint: 'main', targets: [{ format: sceneFormat, blend: {
      color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
      alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
    }}]},
    primitive: { topology: 'triangle-list' },
    depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'less' },
  });

  // One buffer feeds the grid AND the particle pipelines (the latter read a prefix of the grid struct).
  view.sceneUniforms = createSceneUniforms();
  view.particleUniformBuffer = view.sceneUniforms.createBuffer(device);
  view.particleRenderBindGroup = device.createBindGroup({ layout: view.particlePipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: view.particleUniformBuffer } }] });
  view.gridBindGroup = device.createBindGroup({ layout: view.gridPipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: view.particleUniformBuffer } }] });

  const ppShader = view.useEnhancedPostProcess ? MaterialAwarePostProcessShaders() : PostProcessShaders();
  view.postProcessPipeline = await createRenderPipelineChecked(device, {
    label: 'post process pipeline', layout: 'auto',
    vertex: { module: device.createShaderModule({ code: ppShader.vertex }), entryPoint: 'main', buffers: [{ arrayStride: 12, attributes: [{ shaderLocation: 0, format: 'float32x3', offset: 0 }] }] },
    fragment: { module: device.createShaderModule({ code: ppShader.fragment }), entryPoint: 'main', targets: [{ format: sceneFormat }] },
    primitive: { topology: 'triangle-list' },
  });

  view.postProcessUniformBuffer = device.createBuffer({ size: UNIFORM_BUFFER_SIZES.POST_PROCESS, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  view.sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });

  view.offscreenTexture = device.createTexture({
    size: [view.canvasWebGPU.width, view.canvasWebGPU.height, 1],
    format: sceneFormat, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
  });
  view._offscreenTextureView = view.offscreenTexture.createView();
  view.depthTexture = device.createTexture({ size: [view.canvasWebGPU.width, view.canvasWebGPU.height, 1], format: 'depth24plus', usage: GPUTextureUsage.RENDER_ATTACHMENT });
  view._bloomInputTexture = device.createTexture({
    size: [view.canvasWebGPU.width, view.canvasWebGPU.height, 1],
    format: sceneFormat,
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
  });
  view._depthTextureView = view.depthTexture.createView();

  // Initialize Pass Descriptors once - GC optimized.
  view._backgroundPassDescriptor = {
    colorAttachments: [{ view: view._offscreenTextureView, clearValue: { r: 0.0, g: 0.0, b: 0.0, a: 0.0 }, loadOp: 'clear', storeOp: 'store' }],
  };
  view._mainPassDescriptor = {
    colorAttachments: [{ view: view._offscreenTextureView, loadOp: 'load', storeOp: 'store' }],
    depthStencilAttachment: { view: view._depthTextureView, depthClearValue: 1.0, depthLoadOp: 'clear', depthStoreOp: 'store' },
  };
  view._ppPassDescriptor = {
    colorAttachments: [{ view: undefined as any, clearValue: { r: 0.0, g: 0.0, b: 0.0, a: 0.0 }, loadOp: 'clear', storeOp: 'store' }],
  };

  view.postProcessBindGroup = device.createBindGroup({
    layout: view.postProcessPipeline.getBindGroupLayout(0),
    entries: createPostProcessBindGroupEntries(view),
  });

  // Initialize multi-pass bloom system.
  // The composite pass writes to the canvas, so it follows the presentation: SDR ACES into the
  // preferred 8-bit format by default, the extended-range Display P3 permutation under HDR output.
  view.bloomSystem = await BloomSystem.create(device, view.canvasWebGPU.width, view.canvasWebGPU.height, {
    format: presentationFormat,
    hdr: view.presentation?.info.hdr === true,
  });
  view.frameCapture?.destroy();
  // A captured frame needs COPY_SRC somewhere: on the canvas texture (`?capture`) or on the
  // offscreen target (`?present=offscreen`). A new device invalidates the old offscreen texture.
  view.offscreenPresent?.destroy();
  view.offscreenPresent = undefined;
  view.frameCapture = view.presentation?.info.capture || view.presentation?.info.present === 'offscreen'
    ? new FrameCapture(device)
    : undefined;
  // Conservative values to prevent block washout. These stay the *floor* under
  // auto-bloom: the luma chore can raise the threshold on a bright frame, never
  // lower it below this hand-tuned baseline.
  view.bloomSystem.setParameters({
    threshold: baselineBloomThreshold(view.hdrPlayfield),
    intensity: view.bloomIntensity,
    scatter: 0.52,
    clamp: 65472,
    knee: 0.1,
  });

  // GPU chores ride this same device — they never request one of their own.
  view.gpuChores?.destroy();
  view.gpuChores = GpuChoreRunner.create({
    device,
    rendererName: 'webgpu',
    powerPreference: view.gpuPowerPreference,
    quality: loadGameSettings().quality,
  });
  view.autoBloom = new AutoBloomController();
  exposeChoreDebugHandle(() => view.gpuChores?.status());

  // The CPU copy of FragmentUniforms and the GPU buffer behind it are both sized from the WGSL struct.
  view.fragmentUniforms = createBlockFragmentUniforms();
  view.fragmentUniformBuffer = view.fragmentUniforms.createBuffer(device);

  view.fresnelUniforms = createFresnelUniforms();
  view.fresnelParamsUniform = view.fresnelUniforms.createBuffer(device);

  const eyePosition = [0.0, BOARD_WORLD_CENTER_Y, 75.0];

  Matrix.mat4.identity(view.VIEWMATRIX);
  Matrix.mat4.lookAt(view.VIEWMATRIX, eyePosition, [BOARD_WORLD_CENTER_X, BOARD_WORLD_CENTER_Y, 0.0], [0.0, 1.0, 0.0]);
  Matrix.mat4.identity(view.PROJMATRIX);
  // Increased FOV (42° vs 35°) for more dramatic depth on floating panel.
  Matrix.mat4.perspective(view.PROJMATRIX, (42 * Math.PI) / 180, view.canvasWebGPU.width / view.canvasWebGPU.height, 1, 150);
  Matrix.mat4.identity(view.vpMatrix);
  Matrix.mat4.multiply(view.vpMatrix, view.PROJMATRIX, view.VIEWMATRIX);

  // Static light + the starting eye; everything else is rewritten every frame, and the whole
  // struct goes up in one upload (uploadFrameUniforms) before the first frame's passes.
  view.fragmentUniforms.views.lightPosition.set([-5.0, 0.0, 0.0]);
  view.fragmentUniforms.views.eyePosition.set(eyePosition);

  // Create material uniform buffer for PBR (binding 4) - MUST be before renderPlayfield_Border_WebGPU.
  view.materialUniformBuffer = device.createBuffer({
    size: 16, // metallic, roughness, transmission, padding
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const materialDefaults = new Float32Array([0.5, 0.3, 0.0, 0.0]);
  device.queue.writeBuffer(view.materialUniformBuffer, 0, materialDefaults);

  // --- GPU line-clear + dissolve field (compute writes, block fragment reads) ---
  view.dissolveBuffer = device.createBuffer({
    size: 200 * 4,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  view.boardBuffer = device.createBuffer({
    size: 200 * 4,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
  });
  view.clearFlagsBuffer = device.createBuffer({
    size: 20 * 4,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  view.lineClearResultsBuffer = device.createBuffer({
    size: LINE_CLEAR_RESULTS_BYTE_SIZE,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
  });
  view.lineClearResultsStaging = device.createBuffer({
    size: LINE_CLEAR_RESULTS_BYTE_SIZE,
    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  });
  view.lineClearUniformBuffer = device.createBuffer({
    size: 16, // dt + decayRate + pad(8)
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  view.lineClearComputePipeline = await createComputePipelineChecked(device, {
    label: 'line-clear compute pipeline', layout: 'auto',
    compute: {
      module: device.createShaderModule({ code: LineClearComputeShader }),
      entryPoint: 'detect_lines',
    },
  });
  view.lineClearComputeBindGroup = device.createBindGroup({
    layout: view.lineClearComputePipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: view.boardBuffer } },
      { binding: 1, resource: { buffer: view.dissolveBuffer } },
      { binding: 2, resource: { buffer: view.clearFlagsBuffer } },
      { binding: 3, resource: { buffer: view.lineClearResultsBuffer } },
      { binding: 4, resource: { buffer: view.lineClearUniformBuffer } },
    ],
  });
  view.gpuLineClearReady = true;

  view.renderPlayfield_Border_WebGPU();

  view.vertexUniformBuffer = device.createBuffer({
    size: view.state.playfield.length * 10 * 256,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });

  const maxBlocks = 200;
  view.uniformBindGroup_CACHE = [];
  for (let i = 0; i < maxBlocks; i++) {
    const bindGroup = device.createBindGroup({
      label: `block_bindgroup_${i}`, layout: view.pipeline.getBindGroupLayout(0),
      entries: createBlockBindGroupEntries({
        vertexUniformBuffer: view.vertexUniformBuffer,
        vertexUniformOffset: i * 256,
        fragmentUniformBuffer: view.fragmentUniformBuffer,
        blockTexture: view.blockTexture,
        blockColorTexture: view.blockAlbedoKtx2Texture,
        blockSamplerColor: view.blockSamplerColor,
        blockSamplerMask: view.blockSamplerMask,
        dissolveBuffer: view.dissolveBuffer,
        fresnelParamsUniform: view.fresnelParamsUniform,
        iblSpecularTexture: view.iblSpecularTexture,
        iblBrdfLutTexture: view.iblBrdfLutTexture,
        iblSampler: view.iblSampler,
        backdropTextureView: view.backdropCapture.textureView,
        backdropSampler: view.backdropCapture.sampler,
        blockMaterialMapTexture: view.blockMaterialMapTexture,
        materialParamsBuffer: view.materialParamsBuffer,
      }),
    });
    view.uniformBindGroup_CACHE.push(bindGroup);
  }

  // Write the authored material contract once here. updateMaterialUniforms() also
  // pushes it, but that only runs on setTheme — without this, a session that never
  // switches theme would render with a zeroed AuthoredMaterialParams block (no gold
  // grade, no normal mapping).
  writeMaterialParams(view as MaterialViewLike);
}
