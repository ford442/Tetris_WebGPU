import { describe, expect, it, beforeEach } from 'vitest';
import {
  getProceduralBlockTextureGradientStops,
  getTextureMipLevelCount,
  paintProceduralBlockTexture,
  resolveBlockTextureUrl,
  resolveBlockTextureAssetUrl,
  setBlockTextureConfig,
  getBlockTextureConfig,
  resetBlockTextureConfig,
  getAtlasSamplingParams,
  applyBlockTextureConfigForImageDimensions,
  createBlockTextureSamplerDescriptor,
  createBlockTextureColorBindingView,
  createBlockTextureMaskBindingView,
  createBlockTextureMaskSamplerDescriptor,
  ATLAS_BLOCK_TEXTURE_PRESET,
  SINGLE_TILE_TEXTURE_CONFIG,
  type BlockTextureGradient,
  type BlockTexturePainter,
} from '../src/webgpu/blockTexture.js';

class MockGradient implements BlockTextureGradient {
  stops: Array<{ offset: number; color: string }> = [];

  addColorStop(offset: number, color: string): void {
    this.stops.push({ offset, color });
  }
}

class MockPainter implements BlockTexturePainter {
  fillStyle: string | BlockTextureGradient | CanvasGradient = '';
  strokeStyle = '';
  lineWidth = 1;
  readonly gradient = new MockGradient();
  gradientArgs: [number, number, number, number] | null = null;
  readonly fillRects: Array<[number, number, number, number]> = [];
  readonly strokeRects: Array<{ strokeStyle: string; lineWidth: number; rect: [number, number, number, number] }> = [];

  createLinearGradient(x0: number, y0: number, x1: number, y1: number): BlockTextureGradient {
    this.gradientArgs = [x0, y0, x1, y1];
    return this.gradient;
  }

  fillRect(x: number, y: number, width: number, height: number): void {
    this.fillRects.push([x, y, width, height]);
  }

  strokeRect(x: number, y: number, width: number, height: number): void {
    this.strokeRects.push({
      strokeStyle: this.strokeStyle,
      lineWidth: this.lineWidth,
      rect: [x, y, width, height],
    });
  }
}

describe('block texture helpers', () => {
  beforeEach(() => {
    // Reset to default config before each test
    resetBlockTextureConfig();
  });

  it('resolves the block texture asset from the deployment base', () => {
    const url = resolveBlockTextureUrl('https://example.com/src/webgpu/blockTexture.ts');
    expect(url.startsWith('/block-tile.webp')).toBe(true);
    expect(url).toMatch(/[?&]v=[0-9a-f]{8}$/);
  });

  it('computes mip levels from the largest texture dimension', () => {
    expect(getTextureMipLevelCount(256, 256)).toBe(9);
    expect(getTextureMipLevelCount(2816, 1536)).toBe(12);
  });

  it('creates a full-mip color binding view and a mip-0 mask view', () => {
    const colorView = createBlockTextureColorBindingView({
      mipLevelCount: 12,
      createView: (desc: GPUTextureViewDescriptor) => desc,
    } as unknown as GPUTexture);
    expect(colorView).toEqual({
      format: 'rgba8unorm',
      dimension: '2d',
      baseMipLevel: 0,
      mipLevelCount: 5,
    });

    const maskView = createBlockTextureMaskBindingView({
      mipLevelCount: 12,
      createView: (desc: GPUTextureViewDescriptor) => desc,
    } as unknown as GPUTexture);
    expect(maskView).toEqual({
      format: 'rgba8unorm',
      dimension: '2d',
      baseMipLevel: 0,
      mipLevelCount: 1,
    });
  });

  it('creates linear color and nearest mask sampler descriptors', () => {
    expect(createBlockTextureSamplerDescriptor()).toEqual({
      magFilter: 'linear',
      minFilter: 'linear',
      mipmapFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
      lodMinClamp: 0,
      lodMaxClamp: 4,
      maxAnisotropy: 16,
    });
    expect(createBlockTextureMaskSamplerDescriptor()).toEqual({
      magFilter: 'nearest',
      minFilter: 'nearest',
      mipmapFilter: 'nearest',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
      lodMinClamp: 0,
      lodMaxClamp: 0,
    });
  });

  it('paints a glass-and-metal fallback texture layout', () => {
    const painter = new MockPainter();
    const size = 256;

    paintProceduralBlockTexture(painter, size);

    expect(painter.fillStyle).toBe(painter.gradient);
    expect(painter.gradientArgs).toEqual([0, 0, size, size]);
    expect(painter.fillRects).toEqual([[0, 0, size, size]]);
    expect(painter.gradient.stops).toEqual(getProceduralBlockTextureGradientStops());
    expect(painter.strokeRects).toEqual([
      { strokeStyle: '#d4af37', lineWidth: 8, rect: [4, 4, size - 8, size - 8] },
      { strokeStyle: '#f0e68c', lineWidth: 2, rect: [12, 12, size - 24, size - 24] },
      { strokeStyle: 'rgba(255, 255, 255, 0.45)', lineWidth: 6, rect: [20, 20, size - 40, size * 0.34] },
      { strokeStyle: 'rgba(110, 180, 255, 0.22)', lineWidth: 3, rect: [28, size * 0.44, size - 56, size * 0.34] },
    ]);
  });
});

describe('block texture configuration', () => {
  beforeEach(() => {
    resetBlockTextureConfig();
  });

  it('defaults to the shipped cropped tile', () => {
    const config = getBlockTextureConfig();
    expect(config.url).toBe('block-tile.webp');
    expect(config.samplingMode).toBe('single');
    expect(config.subregionX).toBe(0);
    expect(config.subregionY).toBe(0);
    expect(config.subregionWidth).toBe(1);
    expect(config.subregionHeight).toBe(1);
    expect(config.subregionInset).toBe(0);
    expect(config.materialDetectionMode).toBe('warmth');
  });

  it('keeps the block.png atlas crop as a named authoring preset', () => {
    const config = ATLAS_BLOCK_TEXTURE_PRESET;
    expect(config.url).toBe('block.png');
    expect(config.samplingMode).toBe('subregion');
    expect(config.subregionX).toBeCloseTo(0.368, 3);
    expect(config.subregionY).toBeCloseTo(0.193, 3);
    expect(config.subregionWidth).toBeCloseTo(0.247, 3);
    expect(config.subregionHeight).toBeCloseTo(0.446, 3);
    expect(config.subregionInset).toBeCloseTo(0.01, 3);
    // Warmth, not color_signal: color_signal classified most of the crystal window as metal on this atlas.
    expect(config.materialDetectionMode).toBe('warmth');
  });

  it('has correct single tile configuration preset', () => {
    expect(SINGLE_TILE_TEXTURE_CONFIG.samplingMode).toBe('single');
    expect(SINGLE_TILE_TEXTURE_CONFIG.materialDetectionMode).toBe('luminance');
    expect(SINGLE_TILE_TEXTURE_CONFIG.atlasColumns).toBeUndefined();
  });

  it('can update configuration partially', () => {
    setBlockTextureConfig({ url: './custom.png' });
    const config = getBlockTextureConfig();
    expect(config.url).toBe('./custom.png');
    // Other values should remain unchanged
    expect(config.samplingMode).toBe('single');
  });

  it('can switch to single tile mode', () => {
    setBlockTextureConfig({
      samplingMode: 'single',
      materialDetectionMode: 'luminance',
    });
    const config = getBlockTextureConfig();
    expect(config.samplingMode).toBe('single');
    expect(config.materialDetectionMode).toBe('luminance');
  });

  it('can configure atlas parameters', () => {
    setBlockTextureConfig({
      atlasColumns: 8,
      atlasRows: 4,
      atlasTileColumn: 3,
      atlasTileRow: 2,
      atlasTileInset: 0.05,
    });
    const config = getBlockTextureConfig();
    expect(config.atlasColumns).toBe(8);
    expect(config.atlasRows).toBe(4);
    expect(config.atlasTileColumn).toBe(3);
    expect(config.atlasTileRow).toBe(2);
    expect(config.atlasTileInset).toBe(0.05);
  });

  it('can configure subregion mode', () => {
    setBlockTextureConfig({
      samplingMode: 'subregion',
      subregionX: 0.25,
      subregionY: 0.25,
      subregionWidth: 0.5,
      subregionHeight: 0.5,
    });
    const config = getBlockTextureConfig();
    expect(config.samplingMode).toBe('subregion');
    expect(config.subregionX).toBe(0.25);
    expect(config.subregionY).toBe(0.25);
    expect(config.subregionWidth).toBe(0.5);
    expect(config.subregionHeight).toBe(0.5);
  });

  it('keeps Mask Lab inset on the 2816 atlas path', () => {
    setBlockTextureConfig({ subregionInset: 0.01, authoredGlassMin: 0.08 });
    applyBlockTextureConfigForImageDimensions(2816, 1536);
    const config = getBlockTextureConfig();
    expect(config.subregionX).toBeCloseTo(0.368, 3);
    expect(config.subregionY).toBeCloseTo(0.193, 3);
    expect(config.subregionInset).toBeCloseTo(0.01, 3);
    expect(config.authoredGlassMin).toBeCloseTo(0.08, 5);
  });

  it('does not apply atlas crop or color_signal detection to a 768 single tile', () => {
    setBlockTextureConfig({
      samplingMode: 'subregion',
      subregionX: 0.368,
      subregionY: 0.193,
      subregionWidth: 0.247,
      subregionHeight: 0.446,
      subregionInset: 0.01,
      materialDetectionMode: 'color_signal',
      authoredGlassMin: 0.08,
    });
    applyBlockTextureConfigForImageDimensions(768, 768);
    const config = getBlockTextureConfig();
    expect(config.samplingMode).toBe('single');
    expect(config.subregionX).toBe(0);
    expect(config.subregionWidth).toBe(1);
    expect(config.subregionInset).toBeCloseTo(0.04, 5);
    expect(config.materialDetectionMode).toBe('warmth');
    expect(config.authoredGlassMin).toBeCloseTo(0.08, 5);
  });

  it('can configure material detection thresholds', () => {
    setBlockTextureConfig({
      materialDetectionMode: 'luminance',
      metalThresholdLow: 0.3,
      metalThresholdHigh: 0.7,
    });
    const config = getBlockTextureConfig();
    expect(config.materialDetectionMode).toBe('luminance');
    expect(config.metalThresholdLow).toBe(0.3);
    expect(config.metalThresholdHigh).toBe(0.7);
  });

  it('resets to defaults correctly', () => {
    setBlockTextureConfig({ url: './changed.png', samplingMode: 'subregion' });
    resetBlockTextureConfig();
    const config = getBlockTextureConfig();
    expect(config.url).toBe('block-tile.webp');
    expect(config.samplingMode).toBe('single');
  });

  it('returns correct atlas sampling params', () => {
    setBlockTextureConfig({
      atlasColumns: 6,
      atlasRows: 5,
      atlasTileColumn: 2,
      atlasTileRow: 3,
      atlasTileInset: 0.04,
    });
    const params = getAtlasSamplingParams();
    expect(params.columns).toBe(6);
    expect(params.rows).toBe(5);
    expect(params.tileColumn).toBe(2);
    expect(params.tileRow).toBe(3);
    expect(params.inset).toBe(0.04);
  });

  it('uses previous atlas values when not specified', () => {
    // Seed atlas values explicitly, then switch modes — they should persist
    setBlockTextureConfig({
      samplingMode: 'atlas',
      atlasColumns: 4,
      atlasRows: 3,
      atlasTileInset: 0.03,
    });
    setBlockTextureConfig({ samplingMode: 'single' });
    const params = getAtlasSamplingParams();
    // Should keep the previously-set atlas values even in single mode
    expect(params.columns).toBe(4);
    expect(params.rows).toBe(3);
    expect(params.inset).toBe(0.03);
  });

  it('uses fallback defaults when atlas params are undefined', () => {
    // Start with a fresh single-tile config
    setBlockTextureConfig({
      url: './single.png',
      samplingMode: 'single',
      atlasColumns: undefined,
      atlasRows: undefined,
      atlasTileColumn: undefined,
      atlasTileRow: undefined,
      atlasTileInset: undefined,
    });
    const params = getAtlasSamplingParams();
    // Should use fallback defaults (1 for dimensions, 0 for inset)
    expect(params.columns).toBe(1);
    expect(params.rows).toBe(1);
    expect(params.tileColumn).toBe(0);
    expect(params.tileRow).toBe(0);
    expect(params.inset).toBe(0);
  });

  it('resolveBlockTextureUrl returns configured URL', () => {
    setBlockTextureConfig({ url: './new-texture.png' });
    const url = resolveBlockTextureUrl();
    expect(url.startsWith('/new-texture.png')).toBe(true);
    expect(url).toMatch(/[?&]v=[0-9a-f]{8}$/);
  });

  it('resolves a companion mask path without using the color tile URL', () => {
    setBlockTextureConfig({ url: 'block.png' });
    const mask = resolveBlockTextureAssetUrl('hinge-mask.png');
    expect(mask.startsWith('/hinge-mask.png')).toBe(true);
    expect(resolveBlockTextureUrl()).toMatch(/^\/block\.png/);
  });
});
