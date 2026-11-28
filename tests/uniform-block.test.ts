/**
 * UniformBlock: layout derived from WGSL, validated against the CPU field list in BOTH directions,
 * written by name, uploaded whole. No GPU needed (the on-device proof is uniform-layout-dawn.test.ts).
 */

import { describe, expect, it, vi } from 'vitest';

import { UniformBlock } from '../src/webgpu/uniformBlock.js';
import { BLOCK_FRAGMENT_FIELDS, createBlockFragmentUniforms } from '../src/webgpu/shaders/block/uniforms.js';

const WGSL = /* wgsl */ `
struct Demo {
  a: f32,
  b: vec2<f32>,
  c: vec3<f32>,
  d: f32,
  e: u32,
  _padA: f32,
  m: mat4x4<f32>,
  arr: array<vec4f, 3>,
};
`;
const FIELDS = ['a', 'b', 'c', 'd', 'e', 'm', 'arr'] as const;

describe('UniformBlock', () => {
  it('derives offsets and size from the WGSL layout rules, not from the caller', () => {
    const b = new UniformBlock<(typeof FIELDS)[number], 'e'>({ label: 'demo', wgsl: WGSL, structName: 'Demo', fields: FIELDS });
    // a@0, b@8 (vec2 aligns to 8), c@16 (vec3 aligns to 16), d@28 (packs into c's tail), e@32,
    // _padA@36, m@48, arr@112; 160 bytes.
    expect(b.offsets).toEqual({ a: 0, b: 8, c: 16, d: 28, e: 32, m: 48, arr: 112 });
    expect(b.size).toBe(160);
    expect(b.arrayBuffer.byteLength).toBe(160);
  });

  it('gives typed views onto ONE buffer, u32 members as Uint32Array', () => {
    const b = new UniformBlock<(typeof FIELDS)[number], 'e'>({ label: 'demo', wgsl: WGSL, structName: 'Demo', fields: FIELDS });
    expect(b.views.e).toBeInstanceOf(Uint32Array);
    expect(b.views.a).toBeInstanceOf(Float32Array);
    expect(b.views.arr.length).toBe(12);
    for (const f of FIELDS) {
      expect(b.views[f].buffer, f).toBe(b.arrayBuffer);
      expect(b.views[f].byteOffset, f).toBe(b.offsets[f]);
    }
    b.views.d[0] = 7;
    b.views.arr[11] = 9;
    const f32 = new Float32Array(b.arrayBuffer);
    expect(f32[28 / 4]).toBe(7);
    expect(f32[(112 + 44) / 4]).toBe(9);
  });

  it('throws at construction when the CPU lists a member the WGSL does not have', () => {
    expect(() => new UniformBlock({ label: 'demo', wgsl: WGSL, structName: 'Demo', fields: [...FIELDS, 'ghost'] as never }))
      .toThrow(/not in WGSL: ghost/);
  });

  it('throws at construction when the WGSL has a member the CPU never writes', () => {
    expect(() => new UniformBlock({ label: 'demo', wgsl: WGSL, structName: 'Demo', fields: ['a', 'b', 'c', 'd', 'e', 'm'] as never }))
      .toThrow(/not written by the CPU: arr/);
  });

  it('does not require padding members (`_*`) to be listed; they are not part of the typed field set', () => {
    const b = new UniformBlock<(typeof FIELDS)[number], 'e'>({ label: 'demo', wgsl: WGSL, structName: 'Demo', fields: FIELDS });
    expect('_padA' in b.offsets).toBe(false);
    expect(Object.keys(b.offsets).sort()).toEqual([...FIELDS].sort());
  });

  it('throws a useful error for an unknown struct name', () => {
    expect(() => new UniformBlock({ label: 'demo', wgsl: WGSL, structName: 'Nope', fields: [] as never }))
      .toThrow(/declares no struct "Nope"/);
  });

  it('does not leave a GPUShaderStage global behind (the WebGL2 path must not see WebGPU)', () => {
    const g = globalThis as { GPUShaderStage?: unknown };
    const before = g.GPUShaderStage;
    delete g.GPUShaderStage;
    try {
      new UniformBlock<(typeof FIELDS)[number], 'e'>({ label: 'demo', wgsl: WGSL, structName: 'Demo', fields: FIELDS });
      expect(g.GPUShaderStage).toBeUndefined();
    } finally {
      if (before !== undefined) g.GPUShaderStage = before;
    }
  });

  it('upload() is one writeBuffer of the whole struct', () => {
    const b = new UniformBlock<(typeof FIELDS)[number], 'e'>({ label: 'demo', wgsl: WGSL, structName: 'Demo', fields: FIELDS });
    const writeBuffer = vi.fn();
    const buffer = {} as GPUBuffer;
    b.upload({ writeBuffer } as unknown as GPUQueue, buffer);
    expect(writeBuffer).toHaveBeenCalledTimes(1);
    expect(writeBuffer).toHaveBeenCalledWith(buffer, 0, b.arrayBuffer);
  });
});

describe('block fragment uniforms (the P0 struct)', () => {
  it('is listed and derived consistently, 224 bytes, 16-byte multiple', () => {
    const b = createBlockFragmentUniforms();
    expect(Object.keys(b.offsets).sort()).toEqual([...BLOCK_FRAGMENT_FIELDS].sort());
    expect(b.size).toBe(224);
  });

  it('places the members the issue found mis-offset where a vec4-friendly layout puts them', () => {
    const o = createBlockFragmentUniforms().offsets;
    // Every vec4f is 16-aligned; scalars after them are not shifted by an implicit gap.
    expect(o.glassParams % 16).toBe(0);
    expect(o.columnHeights % 16).toBe(0);
    // glassParams is the whole vec4 now, and the struct no longer nests anything.
    expect(o.columnHeights - o.glassParams).toBe(16);
  });

  it('columnHeights is flat, indexed by column (10 used of 12)', () => {
    const b = createBlockFragmentUniforms();
    expect(b.views.columnHeights.length).toBe(12);
    expect(b.views.glassParams.length).toBe(4);
    expect(b.views.eyePosition.length).toBe(4);
  });
});
