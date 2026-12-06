import { describe, expect, it } from 'vitest';
import { createBlockShaders } from '../src/webgpu/shaders/block/blockShader.js';
import {
  assertBlockShaderBindings,
  BLOCK_FRAGMENT_BINDING_SPECS,
  BLOCK_FRAME_LAYOUT_ENTRIES,
  BLOCK_MATERIAL_LAYOUT_ENTRIES,
  BLOCK_PIPELINE_BINDING_SPECS,
  BLOCK_VERTEX_BINDING_SPECS,
  createBlockFrameBindGroupEntries,
  createBlockMaterialBindGroupEntries,
} from '../src/webgpu/shaders/block/bindings.js';

const dummyTex = { createView: () => ({}), format: 'rgba8unorm' } as unknown as GPUTexture;

const frameEntries = () =>
  createBlockFrameBindGroupEntries({
    vertexUniformBuffer: {} as GPUBuffer,
    fragmentUniformBuffer: { size: 224 } as GPUBuffer,
    dissolveBuffer: {} as GPUBuffer,
    fresnelParamsUniform: {} as GPUBuffer,
    backdropTextureView: {} as GPUTextureView,
    backdropSampler: {} as GPUSampler,
  });

const materialEntries = () =>
  createBlockMaterialBindGroupEntries({
    blockTexture: dummyTex,
    blockSamplerColor: {} as GPUSampler,
    blockSamplerMask: {} as GPUSampler,
    iblSpecularTexture: dummyTex,
    iblBrdfLutTexture: dummyTex,
    iblSampler: {} as GPUSampler,
    blockMaterialMapTexture: dummyTex,
    materialParamsBuffer: {} as GPUBuffer,
  });

const bindingsOfGroup = (group: number) =>
  BLOCK_PIPELINE_BINDING_SPECS.filter((s) => s.group === group).map((s) => s.binding);

describe('block bind group layouts (frame / material)', () => {
  it('shader declares each required @binding in its group', () => {
    const { vertex, fragment } = createBlockShaders();
    for (const spec of BLOCK_VERTEX_BINDING_SPECS) {
      expect(vertex).toContain(`@binding(${spec.binding}) @group(${spec.group})`);
    }
    for (const spec of BLOCK_FRAGMENT_BINDING_SPECS) {
      expect(fragment).toContain(`@binding(${spec.binding}) @group(${spec.group})`);
    }
    assertBlockShaderBindings(vertex, fragment);
  });

  it('the shader uses exactly two groups: 0 = frame, 1 = material', () => {
    const { vertex, fragment } = createBlockShaders();
    const groups = new Set([...`${vertex}\n${fragment}`.matchAll(/@group\((\d+)\)/g)].map((m) => Number(m[1])));
    expect([...groups].sort()).toEqual([0, 1]);
  });

  it('frame layout, frame entries and the group-0 specs name the same bindings', () => {
    expect(BLOCK_FRAME_LAYOUT_ENTRIES.map((e) => e.binding)).toEqual(bindingsOfGroup(0));
    expect(frameEntries().map((e) => e.binding)).toEqual(bindingsOfGroup(0));
  });

  it('material layout, material entries and the group-1 specs name the same bindings', () => {
    expect(BLOCK_MATERIAL_LAYOUT_ENTRIES.map((e) => e.binding)).toEqual(bindingsOfGroup(1));
    expect(materialEntries().map((e) => e.binding)).toEqual(bindingsOfGroup(1));
  });

  it('every binding number is used once across both groups (C++ keeps the same numbers in one group)', () => {
    const all = [...bindingsOfGroup(0), ...bindingsOfGroup(1)].sort((a, b) => a - b);
    expect(all).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]);
  });

  it('layout entry kinds match the spec kinds', () => {
    const layout = new Map([...BLOCK_FRAME_LAYOUT_ENTRIES, ...BLOCK_MATERIAL_LAYOUT_ENTRIES].map((e) => [e.binding, e]));
    for (const spec of BLOCK_PIPELINE_BINDING_SPECS) {
      const entry = layout.get(spec.binding)!;
      const kind = entry.buffer ? (entry.buffer.type === 'uniform' ? 'uniform' : 'storage') : entry.texture ? 'texture' : 'sampler';
      expect(kind, `binding ${spec.binding}`).toBe(spec.kind);
    }
  });

  it('the vertex uniform is the only vertex-visible binding (per-block data is instanced)', () => {
    const vertexVisible = [...BLOCK_FRAME_LAYOUT_ENTRIES, ...BLOCK_MATERIAL_LAYOUT_ENTRIES].filter((e) => e.visibility & 1);
    expect(vertexVisible.map((e) => e.binding)).toEqual([0]);
  });

  it('fails fast when a required binding is removed from shader source', () => {
    const { vertex, fragment } = createBlockShaders();
    const broken = fragment.replace('@binding(5) @group(0)', '@binding(99) @group(0)');
    expect(() => assertBlockShaderBindings(vertex, broken)).toThrow(/binding\(5\)/);
  });
});
