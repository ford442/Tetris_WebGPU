import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BlockShaders,
  Shaders,
  createBlockShaders,
  PBRBlockShaders,
  BLOCK_PIPELINE_BINDINGS,
  BLOCK_FRAGMENT_FIELDS,
  createBlockFragmentUniforms,
  createBlockFrameBindGroupEntries,
  createBlockMaterialBindGroupEntries,
  assertBlockShaderBindings,
} from '../src/webgpu/shaders/index.js';
import { VideoBackgroundShader, VideoBackgroundShaders, ParticleShaders } from '../src/webgpu/shaders/index.js';

describe('shader module facade exports', () => {
  it('exposes a single block shader factory from the modular shader index', () => {
    expect(BlockShaders).toBeTypeOf('function');
    expect(Shaders).toBe(createBlockShaders);
    expect(PBRBlockShaders).toBe(createBlockShaders);
    expect(BlockShaders).toBe(createBlockShaders);
  });

  it('exposes both video shader export names for compatibility', () => {
    expect(VideoBackgroundShader).toBeTypeOf('function');
    expect(VideoBackgroundShader).toBe(VideoBackgroundShaders);
  });

  it('continues to expose particle shader factory', () => {
    const shader = ParticleShaders();
    expect(shader.vertex.length).toBeGreaterThan(0);
    expect(shader.fragment.length).toBeGreaterThan(0);
  });
});

describe('authoritative block shader structure', () => {
  it('declares all required frame/material bindings in the block shader', () => {
    const { vertex, fragment } = createBlockShaders();
    assertBlockShaderBindings(vertex, fragment);
    expect(vertex).toContain('@binding(0) @group(0) var<uniform> vUniforms');
    expect(fragment).toContain('struct FragmentUniforms');
    expect(fragment).toContain('dissolveField');
    expect(fragment).toContain('fresnelParams');
    // Particle interaction injected once (no duplicate WGSL paste or duplicate locals)
    const interactionMarker = 'applyParticleInteraction';
    expect(fragment.split(interactionMarker).length - 1).toBe(2); // fn def + one call site
    expect(fragment.split('let particleIntensity').length - 1).toBe(1);
    expect(fragment).not.toContain('applyMaterialParticleInteraction');
  });

  it('sizes the CPU block from the WGSL struct, not a literal', () => {
    const block = createBlockFragmentUniforms();
    // The struct's own size (explicit `_pad*` members end it on a 16-byte boundary).
    expect(block.size).toBe(224);
    expect(block.size % 16).toBe(0);
    expect(block.arrayBuffer.byteLength).toBe(block.size);
    expect(BLOCK_FRAGMENT_FIELDS.length).toBeGreaterThan(20);
  });

  it('the frame + material entry builders together supply every active pipeline binding', () => {
    const dummyTex = { createView: () => ({}) } as unknown as GPUTexture;
    const frame = createBlockFrameBindGroupEntries({
      vertexUniformBuffer: {} as GPUBuffer,
      fragmentUniformBuffer: { size: 224 } as GPUBuffer,
      dissolveBuffer: {} as GPUBuffer,
      fresnelParamsUniform: {} as GPUBuffer,
      backdropTextureView: {} as GPUTextureView,
      backdropSampler: {} as GPUSampler,
    });
    const material = createBlockMaterialBindGroupEntries({
      blockTexture: dummyTex,
      blockSamplerColor: {} as GPUSampler,
      blockSamplerMask: {} as GPUSampler,
      iblSpecularTexture: dummyTex,
      iblBrdfLutTexture: dummyTex,
      iblSampler: {} as GPUSampler,
      blockMaterialMapTexture: dummyTex,
      materialParamsBuffer: {} as GPUBuffer,
    });
    const bindings = [...frame, ...material].map((e) => e.binding).sort((a, b) => a - b);
    expect(bindings).toEqual([...BLOCK_PIPELINE_BINDINGS].sort((a, b) => a - b));
    expect(BLOCK_PIPELINE_BINDINGS).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]);
  });

  it('authored metal path uses split-sum IBL and does not clamp HDR before bloom', () => {
    const { fragment } = createBlockShaders();
    expect(fragment).toContain('splitSumSpecular');
    expect(fragment).toContain('iblSpecular');
    expect(fragment).toContain('clearcoatSpecular');
    expect(fragment).not.toContain('clamp(finalColor');
  });
});

describe('derivative builtins stay at the top of the fragment entry point', () => {
  // dpdx/dpdy/fwidth (and textureSample) must run in UNIFORM control flow. The shading helpers are reached
  // through branches on per-pixel values, so they take a `SurfaceDerivatives` computed once at the top of
  // `main` instead of calling the builtins themselves. A helper that calls them directly compiles only until
  // someone calls it from a branch — which is how the block shader stopped compiling in Chromium.
  const dir = join(process.cwd(), 'src/webgpu/shaders/wgsl/block');
  const strip = (t: string) => t.replace(/\/\/[^\n]*/g, '');

  it('only surfaceDerivatives() calls dpdx/dpdy/fwidth in the block WGSL', () => {
    const offenders: string[] = [];
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.wgsl'))) {
      const text = strip(readFileSync(join(dir, file), 'utf8'));
      // Drop the body of surfaceDerivatives itself, then nothing may call a derivative builtin.
      const withoutAllowed = text.replace(/fn surfaceDerivatives\([^)]*\)[^{]*\{[^}]*\}/, '');
      if (/\b(dpdx|dpdy|dpdxFine|dpdyFine|dpdxCoarse|dpdyCoarse|fwidth)\s*\(/.test(withoutAllowed)) offenders.push(file);
    }
    expect(offenders).toEqual([]);
  });

  it('the fragment entry point takes the derivatives as its first statement', () => {
    const text = strip(readFileSync(join(dir, 'fragmentMain.wgsl'), 'utf8'));
    const body = text.slice(text.indexOf('fn main('));
    const firstStatement = body.slice(body.indexOf('{') + 1).trim().split('\n')[0]!.trim();
    expect(firstStatement).toBe('let surf = surfaceDerivatives(vWorldPos.xyz, vUV);');
  });

  it('the implicit-LOD textureSample is not used in the binding-dependent helpers (they run in per-pixel branches)', () => {
    const text = strip(readFileSync(join(dir, 'pbrFunctions.wgsl'), 'utf8'));
    expect(text).not.toMatch(/\btextureSample\(/);
  });
});
