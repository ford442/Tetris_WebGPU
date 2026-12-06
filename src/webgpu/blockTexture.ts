export const PROCEDURAL_BLOCK_TEXTURE_SIZE = 256;
export const BLOCK_TEXTURE_MAX_LOD = 4;

export type GradientStop = {
  offset: number;
  color: string;
};

export interface BlockTextureGradient {
  addColorStop(offset: number, color: string): void;
}

export interface BlockTexturePainter {
  createLinearGradient(x0: number, y0: number, x1: number, y1: number): BlockTextureGradient;
  fillStyle: string | BlockTextureGradient | CanvasGradient | CanvasPattern;
  strokeStyle: string | CanvasGradient | CanvasPattern;
  lineWidth: number;
  fillRect(x: number, y: number, width: number, height: number): void;
  strokeRect(x: number, y: number, width: number, height: number): void;
}

declare const __BLOCK_TEXTURE_CACHE_KEY__: string | undefined;

function appendBlockTextureCacheBust(url: string): string {
  if (!url || url.startsWith('data:')) return url;
  const key =
    typeof __BLOCK_TEXTURE_CACHE_KEY__ !== 'undefined'
      ? __BLOCK_TEXTURE_CACHE_KEY__
      : '';
  if (!key || key === 'missing') return url;
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}v=${key}`;
}

/** Resolve an explicit public-asset path (color tile, companion mask, etc.). */
export function resolveBlockTextureAssetUrl(assetPath: string): string {
  if (/^(https?:|data:)/.test(assetPath)) {
    return appendBlockTextureCacheBust(assetPath);
  }
  if (assetPath.startsWith('/')) {
    return appendBlockTextureCacheBust(assetPath);
  }
  const base =
    (typeof import.meta !== 'undefined' && import.meta.env?.BASE_URL) || '/';
  const normalizedBase = base.endsWith('/') ? base : `${base}/`;
  const asset = assetPath.replace(/^\.\//, '');
  return appendBlockTextureCacheBust(`${normalizedBase}${asset}`);
}

/**
 * Resolve the active color tile URL.
 * `moduleUrl` is legacy (ignored); companion masks must use `resolveBlockTextureAssetUrl(cfg.maskUrl)`.
 */
export function resolveBlockTextureUrl(_moduleUrl?: string): string {
  return resolveBlockTextureAssetUrl(currentTextureConfig.url);
}

/** Default authored block texture URL (honours Vite base path). */
export function getDefaultBlockTextureUrl(): string {
  return resolveBlockTextureUrl();
}

// ============================================================================
// BLOCK TEXTURE SAMPLING CONFIGURATION
// ============================================================================

/**
 * Sampling mode for block textures
 * - 'single': Use entire texture as one block (default for simple textures)
 * - 'atlas': Sample from a grid atlas (default for block.png)
 * - 'subregion': Sample from a specific subregion within the texture
 */
export type BlockTextureSamplingMode = 'single' | 'atlas' | 'subregion';

/**
 * Configuration for how to sample block textures
 * This enables support for different image sources with varying layouts
 */
export interface BlockTextureConfig {
  /** URL or path to the texture image */
  url: string;
  
  /** Sampling mode - how to interpret the texture */
  samplingMode: BlockTextureSamplingMode;
  
  // Atlas mode configuration
  /** Number of columns in the texture atlas (for 'atlas' mode) */
  atlasColumns?: number;
  /** Number of rows in the texture atlas (for 'atlas' mode) */
  atlasRows?: number;
  /** Which column to sample from (0-based, for 'atlas' mode) */
  atlasTileColumn?: number;
  /** Which row to sample from (0-based, for 'atlas' mode) */
  atlasTileRow?: number;
  /** Inset to avoid bleeding at tile edges (0.0 - 0.5) */
  atlasTileInset?: number;
  
  // Subregion mode configuration (normalized 0.0 - 1.0 coordinates)
  /** Left coordinate of subregion (for 'subregion' mode) */
  subregionX?: number;
  /** Top coordinate of subregion (for 'subregion' mode) */
  subregionY?: number;
  /** Width of subregion (for 'subregion' mode) */
  subregionWidth?: number;
  /** Height of subregion (for 'subregion' mode) */
  subregionHeight?: number;
  /** Inset inside the subregion to avoid atlas hinge seams (0.0 - 0.2) */
  subregionInset?: number;
  
  // Material detection configuration
  /** Method to use for detecting metal vs glass regions */
  materialDetectionMode?: 'luminance' | 'color_signal' | 'warmth' | 'alpha' | 'none';
  /** Threshold for metal detection (material-specific) */
  metalThresholdLow?: number;
  /** Threshold for metal detection (material-specific) */
  metalThresholdHigh?: number;
  
  // Fallback behavior
  /** Whether to use procedural texture if loading fails */
  useProceduralFallback?: boolean;

  /**
   * Optional companion mask image for metal-vs-glass segmentation.
   * If provided, we crop this mask identically to the texture tile and
   * pack it into the extracted tile's alpha channel (white/opaque=metal).
   *
   * This enables artist/user-provided textures without shader tweaks.
   */
  maskUrl?: string;

  /**
   * How to interpret the mask image.
   * - 'auto' uses mask alpha if it's meaningfully non-opaque, otherwise uses red.
   * - 'alpha' uses mask alpha.
   * - 'red' uses the red channel.
   */
  maskChannel?: 'auto' | 'alpha' | 'red';

  /** If maskChannel is 'red' or 'alpha', threshold used to classify metal. */
  maskThreshold?: number;

  /** Feather radius (in extracted pixels, before baking). ~1-2px usually enough. */
  maskFeatherPx?: number;

  /**
   * Outer-ring force used by the extractor to keep the correct metal component connected
   * to the border (prevents metal/glass halo/disconnected islands).
   *
   * Higher => thicker forced frame region (more conservative "metal stays metal").
   * Lower  => thinner forced frame region (more aggressive glassing near edges).
   *
   * This is the geometric hinge force — it lives in the extractor, not the shader.
   */
  maskOuterForce?: number;

  /**
   * Morphological dilate of the binary metal mask (extracted pixels) before feathering.
   * 1px is enough to keep gold hinges opaque under nearest sampling at cube edges.
   */
  maskDilatePx?: number;

  /**
   * Warmth-based heuristic shaping (used when materialDetectionMode='warmth' and no maskImage).
   *
   * Metal "warmth" signal is (r - b) multiplied by a band-pass luma gate:
   *   lumaBand = smoothstep(lumaBandA0, lumaBandA1, luma) * (1 - smoothstep(lumaBandB0, lumaBandB1, luma))
   */
  warmthLumaBandA0?: number;
  warmthLumaBandA1?: number;
  warmthLumaBandB0?: number;
  warmthLumaBandB1?: number;

  /** Optional clamp for the warmth signal (r - b) prior to Otsu thresholding. */
  warmthSignalClampMin?: number;
  warmthSignalClampMax?: number;

  /**
   * Authored sampled-block glass opacity tuning.
   * Written to the GPU as GlassParams (see getGlassParams).
   *   glassOpacity = mix(min, max, pow(1 - NdotV, fresnelPower))
   *
   * Lower min => more transmissive face-on crystal.
   * Higher max => thicker glass at grazing angles.
   */
  authoredGlassMin?: number;
  authoredGlassMax?: number;
  authoredGlassFresnelPower?: number;

  /**
   * Authored sampled-block screen-space refraction tuning (see GlassRefractionParams).
   * `authoredGlassIor` bends the captured background behind the crystal;
   * `authoredGlassThickness` scales the screen-space offset that bend produces.
   */
  authoredGlassIor?: number;
  authoredGlassThickness?: number;
}

/**
 * Named glass opacity curve. CPU writes this once from getBlockTextureConfig();
 * the fragment shader reads FragmentUniforms.glassParams (not a generic reserved slot).
 */
export interface GlassParams {
  min: number;
  max: number;
  fresnelPower: number;
}

/** Reference curve matching go.1ink.us/tetris — translucent stained-glass windows, Fresnel edges. */
export const DEFAULT_GLASS_PARAMS: GlassParams = {
  min: 0.80, // classic go.1ink.us build: windowAlpha = 0.8
  max: 0.88,
  fresnelPower: 2.0,
};

/**
 * Named screen-space refraction curve for the authored crystal. CPU writes this
 * once from getBlockTextureConfig(); the fragment shader reads
 * FragmentUniforms.glassIor / .glassThickness (not a generic reserved slot).
 */
export interface GlassRefractionParams {
  /** Index of refraction used for `refract(-V, N, 1/ior)`. */
  ior: number;
  /** Screen-space offset scale (UV units) applied to the refracted direction. */
  thickness: number;
}

/**
 * block.png is stained glass over a video portal, not a thick window: a modest
 * IOR keeps the bend readable without tearing the frame off the background.
 */
export const DEFAULT_GLASS_REFRACTION_PARAMS: GlassRefractionParams = {
  ior: 1.22,
  thickness: 0.035,
};

/**
 * Jewelry gold albedo used to grade atlas metal (which is often silver-chrome).
 * Mix 0.78 keeps hinge shading (dark valleys) while forcing a warm brass hue.
 * Must stay in sync with `gradeGoldMetalAlbedo` in fragmentMain.wgsl and GLSL.
 */
export const GOLD_JEWELRY_ALBEDO = [0.90, 0.68, 0.22] as const;
export const GOLD_GRADE_MIX = 0.78;
export const GOLD_GRADE_SHADE_MIN = 0.38;
export const GOLD_GRADE_SHADE_MAX = 1.23;

/** CPU copy of the shader gold grade (unit-testable). */
export function gradeGoldMetalAlbedo(r: number, g: number, b: number): [number, number, number] {
  const luma = 0.299 * r + 0.587 * g + 0.114 * b;
  const shade = GOLD_GRADE_SHADE_MIN + (GOLD_GRADE_SHADE_MAX - GOLD_GRADE_SHADE_MIN) * Math.max(0, Math.min(1, luma));
  const gr = GOLD_JEWELRY_ALBEDO[0] * shade;
  const gg = GOLD_JEWELRY_ALBEDO[1] * shade;
  const gb = GOLD_JEWELRY_ALBEDO[2] * shade;
  const t = GOLD_GRADE_MIX;
  return [r + (gr - r) * t, g + (gg - g) * t, b + (gb - b) * t];
}

/** Optional albedo LOD bias (negative = sharper). Mask sampling never uses this. */
export const BLOCK_COLOR_LOD_BIAS = 0.0;

export const BLOCK_TEXTURE_CONFIG_JSON = 'blockTextureConfig.json';

/**
 * Authoring preset for the 2816×1536 block.png atlas — subregion mode picking the middle
 * crystal block. block.png is authoring-only and is not shipped; the runtime default is
 * DEFAULT_BLOCK_TEXTURE_CONFIG (the cropped tile). Applied for large images by
 * applyBlockTextureConfigForImageDimensions and by the texture mask lab.
 *
 * Pixel analysis of the 2816×1536 image located gold hinge valleys at:
 *   columns: x ≈ 344, 1037, 1733, 2430
 *   rows:    y ≈ 296, 981
 * The middle full block occupies x=[1037,1733], y=[296,981] (≈696×685 px, nearly square).
 * Normalised: x=1037/2816≈0.368, y=296/1536≈0.193, w=696/2816≈0.247, h=685/1536≈0.446
 *
 * Inset 0.01 keeps those gold hinge strips on the tile border (inset 0.04 shaved
 * them off and left silver-chrome inner metal). Do not crop the top atlas row
 * as a square — the horizontal gold bar at y≈296 would sit in the glass.
 */
export const ATLAS_BLOCK_TEXTURE_PRESET: BlockTextureConfig = {
  url: 'block.png',
  samplingMode: 'subregion',
  subregionX: 0.368,
  subregionY: 0.193,
  subregionWidth: 0.247,
  subregionHeight: 0.446,
  subregionInset: 0.01,
  // 'warmth' (the gold's r-b signal inside a mid-luma band), not 'color_signal'.
  // color_signal (r + g - 0.5b) reads the bright warm crystal as metal on this atlas
  // and floods ~60% of the window: tests/block-material-contract.test.ts measured a
  // centre glass mean of 0.37 against the contract's 0.6 minimum. Warmth segments the
  // same tile into a clean hinge frame plus a fully transmissive well.
  materialDetectionMode: 'warmth',
  metalThresholdLow: 0.75,
  metalThresholdHigh: 1.20,
  useProceduralFallback: true,
  maskChannel: 'auto',
  authoredGlassMin: DEFAULT_GLASS_PARAMS.min,
  authoredGlassMax: DEFAULT_GLASS_PARAMS.max,
  authoredGlassFresnelPower: DEFAULT_GLASS_PARAMS.fresnelPower,
  authoredGlassIor: DEFAULT_GLASS_REFRACTION_PARAMS.ior,
  authoredGlassThickness: DEFAULT_GLASS_REFRACTION_PARAMS.thickness,

  // Extractor heuristic defaults (geometric hinge force lives here, not in the shader)
  maskOuterForce: 0.13,
  maskDilatePx: 1,
  maskFeatherPx: 1,
  warmthLumaBandA0: 0.25,
  warmthLumaBandA1: 0.55,
  warmthLumaBandB0: 0.82,
  warmthLumaBandB1: 0.95,
};

/**
 * Shipped default: the pre-cropped tile (public/block-tile.webp), sampled whole.
 * Must stay in sync with public/blockTextureConfig.json (tests/glass-params.test.ts).
 */
export const DEFAULT_BLOCK_TEXTURE_CONFIG: BlockTextureConfig = {
  ...ATLAS_BLOCK_TEXTURE_PRESET,
  url: 'block-tile.webp',
  samplingMode: 'single',
  subregionX: 0,
  subregionY: 0,
  subregionWidth: 1,
  subregionHeight: 1,
  subregionInset: 0,
};

/** Configuration for single-tile textures (e.g., a single 256x256 block image) */
export const SINGLE_TILE_TEXTURE_CONFIG: BlockTextureConfig = {
  url: 'block.png',
  samplingMode: 'single',
  materialDetectionMode: 'luminance',
  metalThresholdLow: 0.40,
  metalThresholdHigh: 0.55,
  useProceduralFallback: true,
  authoredGlassMin: DEFAULT_GLASS_PARAMS.min,
  authoredGlassMax: DEFAULT_GLASS_PARAMS.max,
  authoredGlassFresnelPower: DEFAULT_GLASS_PARAMS.fresnelPower,
  authoredGlassIor: DEFAULT_GLASS_REFRACTION_PARAMS.ior,
  authoredGlassThickness: DEFAULT_GLASS_REFRACTION_PARAMS.thickness,

  // Extractor heuristic defaults
  maskOuterForce: 0.13,
  maskDilatePx: 1,
  maskFeatherPx: 1,
  warmthLumaBandA0: 0.25,
  warmthLumaBandA1: 0.55,
  warmthLumaBandB0: 0.82,
  warmthLumaBandB1: 0.95,
};

/** Current active texture configuration (can be changed at runtime) */
let currentTextureConfig: BlockTextureConfig = { ...DEFAULT_BLOCK_TEXTURE_CONFIG };

/**
 * Set the active texture configuration
 * Call this before view.preRender() to use a different texture source
 */
export function setBlockTextureConfig(config: Partial<BlockTextureConfig>): void {
  currentTextureConfig = { ...currentTextureConfig, ...config };
}

/**
 * Get the current texture configuration
 */
export function getBlockTextureConfig(): BlockTextureConfig {
  return currentTextureConfig;
}

/**
 * Single opacity curve for TS WebGPU + WebGL2. Reads authored fields from the
 * active BlockTextureConfig only — no 0.38/0.78 material/shader fallbacks.
 */
export function getGlassParams(config: BlockTextureConfig = getBlockTextureConfig()): GlassParams {
  return {
    min: config.authoredGlassMin ?? DEFAULT_GLASS_PARAMS.min,
    max: config.authoredGlassMax ?? DEFAULT_GLASS_PARAMS.max,
    fresnelPower: config.authoredGlassFresnelPower ?? DEFAULT_GLASS_PARAMS.fresnelPower,
  };
}

/** Pack GlassParams into the vec4 stored at FragmentUniforms.glassParams (x = min, y = max, z = fresnel power). */
export function glassParamsToVec4(params: GlassParams = getGlassParams()): Float32Array {
  return new Float32Array([params.min, params.max, params.fresnelPower, 0.0]);
}

/**
 * Same values as {@link glassParamsToVec4}, written into an existing `vec4f` view with no
 * allocation — for the per-frame uniform path.
 */
export function writeGlassParams(out: Float32Array, config: BlockTextureConfig = getBlockTextureConfig()): void {
  out[0] = config.authoredGlassMin ?? DEFAULT_GLASS_PARAMS.min;
  out[1] = config.authoredGlassMax ?? DEFAULT_GLASS_PARAMS.max;
  out[2] = config.authoredGlassFresnelPower ?? DEFAULT_GLASS_PARAMS.fresnelPower;
  out[3] = 0.0;
}

/**
 * Screen-space refraction curve for the authored crystal, from the same config
 * source as {@link getGlassParams}. Values are clamped to the range the shader
 * can use: an IOR at or below 1 makes `refract` degenerate, and an unbounded
 * thickness would sample the backdrop far outside the block.
 */
export function getGlassRefractionParams(
  config: BlockTextureConfig = getBlockTextureConfig(),
): GlassRefractionParams {
  const ior = config.authoredGlassIor ?? DEFAULT_GLASS_REFRACTION_PARAMS.ior;
  const thickness = config.authoredGlassThickness ?? DEFAULT_GLASS_REFRACTION_PARAMS.thickness;
  return {
    ior: Math.min(2.5, Math.max(1.01, ior)),
    thickness: Math.min(0.25, Math.max(0.0, thickness)),
  };
}

/**
 * Shader-identical authored alpha:
 *   metalOpaque = step(0.5, metalMask)
 *   glassOpacity = mix(min, max, pow(1-NdotV, power))
 *   finalAlpha = mix(1, glassOpacity, 1-metalOpaque)
 *   materialAlpha = mix(finalAlpha, 1, metalOpaque)
 */
export function evalAuthoredOutAlpha(
  metalMask: number,
  ndotV: number,
  params: GlassParams = getGlassParams(),
  vertexAlpha = 1,
): number {
  const metalOpaque = metalMask >= 0.5 ? 1 : 0;
  const edgeFresnel = 1 - Math.max(0, Math.min(1, ndotV));
  const power = Math.max(params.fresnelPower, 0.001);
  const glassFresnel = Math.pow(edgeFresnel, power);
  const glassOpacity = params.min + (params.max - params.min) * glassFresnel;
  const finalAlpha = 1 + (glassOpacity - 1) * (1 - metalOpaque);
  const materialAlpha = finalAlpha + (1 - finalAlpha) * metalOpaque;
  return materialAlpha * vertexAlpha;
}

/** Glass / extractor fields that are valid on both atlas and single-tile images. */
function pickGlassMaskTuning(config: BlockTextureConfig): Partial<BlockTextureConfig> {
  return {
    url: config.url,
    authoredGlassMin: config.authoredGlassMin,
    authoredGlassMax: config.authoredGlassMax,
    authoredGlassFresnelPower: config.authoredGlassFresnelPower,
    maskOuterForce: config.maskOuterForce,
    maskDilatePx: config.maskDilatePx,
    maskFeatherPx: config.maskFeatherPx,
    maskUrl: config.maskUrl,
    maskChannel: config.maskChannel,
    maskThreshold: config.maskThreshold,
    warmthLumaBandA0: config.warmthLumaBandA0,
    warmthLumaBandA1: config.warmthLumaBandA1,
    warmthLumaBandB0: config.warmthLumaBandB0,
    warmthLumaBandB1: config.warmthLumaBandB1,
    warmthSignalClampMin: config.warmthSignalClampMin,
    warmthSignalClampMax: config.warmthSignalClampMax,
  };
}

/** Atlas-only crop / detection — must not clobber the 768×768 single-tile path. */
function pickAtlasTuning(config: BlockTextureConfig): Partial<BlockTextureConfig> {
  return {
    ...pickGlassMaskTuning(config),
    materialDetectionMode: config.materialDetectionMode,
    metalThresholdLow: config.metalThresholdLow,
    metalThresholdHigh: config.metalThresholdHigh,
    subregionInset: config.subregionInset,
  };
}

/** Resolve blockTextureConfig.json against the Vite deployment base. */
export function resolveBlockTextureConfigUrl(): string {
  const base =
    (typeof import.meta !== 'undefined' && import.meta.env?.BASE_URL) || '/';
  const normalizedBase = base.endsWith('/') ? base : `${base}/`;
  return appendBlockTextureCacheBust(`${normalizedBase}${BLOCK_TEXTURE_CONFIG_JSON}`);
}

/** Bound so a stalled blockTextureConfig.json cannot hang `index.ts` before createView. */
export const AUTH_CONFIG_FETCH_TIMEOUT_MS = 4000;

/**
 * Load persisted BlockTextureConfig JSON next to the tile (public/blockTextureConfig.json).
 * Returns true when a file was applied; false keeps DEFAULT_BLOCK_TEXTURE_CONFIG.
 */
export async function loadAuthoredBlockTextureConfig(
  fetchImpl: typeof fetch = fetch,
  timeoutMs = AUTH_CONFIG_FETCH_TIMEOUT_MS,
): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const aborted = new Promise<never>((_, reject) => {
    const onAbort = () => {
      controller.signal.removeEventListener('abort', onAbort);
      reject(Object.assign(new Error('Authored config fetch timed out'), { name: 'AbortError' }));
    };
    controller.signal.addEventListener('abort', onAbort);
  });
  try {
    const url = resolveBlockTextureConfigUrl();
    const res = await Promise.race([
      fetchImpl(url, { signal: controller.signal }),
      aborted,
    ]);
    if (!res.ok) return false;
    const json: unknown = await res.json();
    if (!json || typeof json !== 'object' || Array.isArray(json)) return false;
    setBlockTextureConfig(json as Partial<BlockTextureConfig>);
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Reset to default configuration
 */
export function resetBlockTextureConfig(): void {
  currentTextureConfig = { ...DEFAULT_BLOCK_TEXTURE_CONFIG };
}

/**
 * Pick atlas vs single-tile crop based on authored image dimensions.
 * go.1ink.us uses a 768×768 single tile; this repo's default atlas is 2816×1536.
 * Wrong subregion coords on a single tile crop a corner sliver and break glass masks.
 */
export function applyBlockTextureConfigForImageDimensions(width: number, height: number): void {
  const maxDim = Math.max(width, height);
  if (maxDim >= 2000) {
    setBlockTextureConfig({ ...ATLAS_BLOCK_TEXTURE_PRESET, ...pickAtlasTuning(getBlockTextureConfig()) });
    return;
  }

  setBlockTextureConfig({
    ...SINGLE_TILE_TEXTURE_CONFIG,
    subregionX: 0,
    subregionY: 0,
    subregionWidth: 1,
    subregionHeight: 1,
    subregionInset: 0.04,
    materialDetectionMode: 'warmth',
    metalThresholdLow: 0.75,
    metalThresholdHigh: 1.15,
    ...pickGlassMaskTuning(getBlockTextureConfig()),
  });
}

/**
 * Generate atlas sampling parameters for WGSL shaders
 * Returns shader-compatible string values for the current config
 */
export function getAtlasSamplingParams(): {
  columns: number;
  rows: number;
  tileColumn: number;
  tileRow: number;
  inset: number;
} {
  const config = currentTextureConfig;
  return {
    columns: config.atlasColumns ?? 1,
    rows: config.atlasRows ?? 1,
    tileColumn: config.atlasTileColumn ?? 0,
    tileRow: config.atlasTileRow ?? 0,
    inset: config.atlasTileInset ?? 0.0,
  };
}

export function getTextureMipLevelCount(width: number, height: number): number {
  return Math.floor(Math.log2(Math.max(width, height))) + 1;
}

/** Linear anisotropic sampler for albedo. Mask alpha must not use this. */
export function createBlockTextureColorSamplerDescriptor(): GPUSamplerDescriptor {
  return {
    magFilter: 'linear',
    minFilter: 'linear',
    mipmapFilter: 'linear',
    addressModeU: 'clamp-to-edge',
    addressModeV: 'clamp-to-edge',
    lodMinClamp: 0,
    lodMaxClamp: BLOCK_TEXTURE_MAX_LOD,
    maxAnisotropy: 16,
  };
}

/** Nearest mip-0 sampler for baked metal/glass alpha — prevents linear-filter halos. */
export function createBlockTextureMaskSamplerDescriptor(): GPUSamplerDescriptor {
  return {
    magFilter: 'nearest',
    minFilter: 'nearest',
    mipmapFilter: 'nearest',
    addressModeU: 'clamp-to-edge',
    addressModeV: 'clamp-to-edge',
    lodMinClamp: 0,
    lodMaxClamp: 0,
  };
}

/** @deprecated Use createBlockTextureColorSamplerDescriptor */
export function createBlockTextureSamplerDescriptor(): GPUSamplerDescriptor {
  return createBlockTextureColorSamplerDescriptor();
}

function textureMipCount(texture: GPUTexture): number {
  const count = texture.mipLevelCount ?? 1;
  return Math.max(1, count);
}

/** Color view: full mip chain so anisotropy and mip-3 roughness variance work. */
export function createBlockTextureColorBindingView(texture: GPUTexture): GPUTextureView {
  const mips = Math.min(textureMipCount(texture), BLOCK_TEXTURE_MAX_LOD + 1);
  return texture.createView({
    format: 'rgba8unorm',
    dimension: '2d',
    baseMipLevel: 0,
    mipLevelCount: mips,
  });
}

/** Mask view: mip 0 only of the same RGBA tile. */
export function createBlockTextureMaskBindingView(texture: GPUTexture): GPUTextureView {
  return texture.createView({
    format: 'rgba8unorm',
    dimension: '2d',
    baseMipLevel: 0,
    mipLevelCount: 1,
  });
}

/** @deprecated Use createBlockTextureColorBindingView for albedo. */
export function createBlockTextureBindingView(texture: GPUTexture): GPUTextureView {
  return createBlockTextureColorBindingView(texture);
}

export function getProceduralBlockTextureGradientStops(): GradientStop[] {
  return [
    { offset: 0, color: '#d9dde5' },
    { offset: 0.24, color: '#f7fbff' },
    { offset: 0.5, color: '#ffffff' },
    { offset: 0.76, color: '#c3ccd9' },
    { offset: 1, color: '#8c96a6' },
  ];
}

export function paintProceduralBlockTexture(ctx: BlockTexturePainter, size = PROCEDURAL_BLOCK_TEXTURE_SIZE): void {
  const gradient = ctx.createLinearGradient(0, 0, size, size);
  for (const stop of getProceduralBlockTextureGradientStops()) {
    gradient.addColorStop(stop.offset, stop.color);
  }

  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, size, size);

  ctx.strokeStyle = '#d4af37';
  ctx.lineWidth = 8;
  ctx.strokeRect(4, 4, size - 8, size - 8);

  ctx.strokeStyle = '#f0e68c';
  ctx.lineWidth = 2;
  ctx.strokeRect(12, 12, size - 24, size - 24);

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
  ctx.lineWidth = 6;
  ctx.strokeRect(20, 20, size - 40, size * 0.34);

  ctx.strokeStyle = 'rgba(110, 180, 255, 0.22)';
  ctx.lineWidth = 3;
  ctx.strokeRect(28, size * 0.44, size - 56, size * 0.34);
}
