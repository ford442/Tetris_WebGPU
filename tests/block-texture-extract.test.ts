import { describe, expect, it } from 'vitest';
import { BLOCK_TILE_EXTRACT_SCALE } from '../src/webgpu/blockTextureExtract.js';
import { ATLAS_BLOCK_TEXTURE_PRESET } from '../src/webgpu/blockTexture.js';

describe('block texture extraction', () => {
  it('defines 2× upscale for the middle atlas tile crop', () => {
    expect(BLOCK_TILE_EXTRACT_SCALE).toBe(2);

    const imgW = 2816;
    const imgH = 1536;
    const sw = (ATLAS_BLOCK_TEXTURE_PRESET.subregionWidth ?? 1) * imgW;
    const sh = (ATLAS_BLOCK_TEXTURE_PRESET.subregionHeight ?? 1) * imgH;
    const inset = ATLAS_BLOCK_TEXTURE_PRESET.subregionInset ?? 0;

    const cropW = sw * (1.0 - inset * 2.0);
    const cropH = sh * (1.0 - inset * 2.0);

    // inset 0.01 keeps gold hinge strips; 2× of ~682×671.
    expect(Math.round(cropW * BLOCK_TILE_EXTRACT_SCALE)).toBe(1363);
    expect(Math.round(cropH * BLOCK_TILE_EXTRACT_SCALE)).toBe(1343);
  });
});
