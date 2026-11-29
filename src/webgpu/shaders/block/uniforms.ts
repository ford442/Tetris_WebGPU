/**
 * Block shader uniform layouts — DERIVED from the WGSL, not mirrored from it.
 *
 *   FragmentUniforms  ../wgsl/block/uniforms.wgsl   one per frame, written by name, one upload
 *   VertexUniforms    ../wgsl/block/vertex.wgsl     one per block, packed into a batch buffer
 *
 * There is no offset or size constant in this file on purpose. See `src/webgpu/uniformBlock.ts` for
 * the failure this replaced, and `tests/uniform-layout-dawn.test.ts` for the proof, on a real device,
 * that the shader reads what the CPU wrote.
 */
import fragmentWgsl from '../wgsl/block/uniforms.wgsl?raw';
import vertexWgsl from '../wgsl/block/vertex.wgsl?raw';
import { UniformBlock } from '../../uniformBlock.js';

/** WGSL `FragmentUniforms` struct (the source the CPU layout is derived from). */
export const BLOCK_FRAGMENT_UNIFORM_WGSL = fragmentWgsl;
/** WGSL source that declares `VertexUniforms` (the whole block vertex shader). */
export const BLOCK_VERTEX_SHADER_SOURCE = vertexWgsl;

/**
 * Every member of `FragmentUniforms` the CPU writes (padding members `_*` excluded). The list only
 * names things — types, offsets and size come from the WGSL — and `UniformBlock` throws at
 * construction when it and the struct disagree, so neither side can drift silently.
 */
export const BLOCK_FRAGMENT_FIELDS = [
  'lightPosition',
  'eyePosition',
  'time',
  'useGlitch',
  'lockPercent',
  'level',
  'metallic',
  'roughness',
  'transmission',
  'ior',
  'subsurface',
  'clearcoat',
  'anisotropic',
  'dispersion',
  'materialType',
  'particleIntensity',
  'enablePBR',
  'textureMix',
  'movementFlash',
  'lineClearFlash',
  'magnetWorldX',
  'magnetWorldY',
  'magnetStrength',
  'comboEnergy',
  'iblEnable',
  'refractEnable',
  'glassParams',
  'columnHeights',
  'glassIor',
  'glassThickness',
  'bassLevel',
  'midLevel',
  'trebleLevel',
] as const;

export type BlockFragmentField = (typeof BLOCK_FRAGMENT_FIELDS)[number];

export type BlockFragmentUniforms = UniformBlock<BlockFragmentField, 'materialType'>;

/** A fresh CPU copy of FragmentUniforms (one per view). */
export function createBlockFragmentUniforms(): BlockFragmentUniforms {
  return new UniformBlock<BlockFragmentField, 'materialType'>({
    label: 'block-fragment-uniforms',
    wgsl: BLOCK_FRAGMENT_UNIFORM_WGSL,
    structName: 'FragmentUniforms',
    fields: BLOCK_FRAGMENT_FIELDS,
  });
}

export const BLOCK_VERTEX_FIELDS = ['viewProjectionMatrix', 'modelMatrix', 'normalMatrix', 'colorVertex'] as const;
export type BlockVertexField = (typeof BLOCK_VERTEX_FIELDS)[number];

export interface BlockVertexLayout {
  /** `VertexUniforms` size in bytes (the bind group's `size`). */
  size: number;
  /** Member offsets in FLOATS, for packing into a `Float32Array` batch. */
  floatOffsets: Readonly<Record<BlockVertexField, number>>;
}

let vertexLayout: BlockVertexLayout | null = null;

/**
 * Layout of the per-block vertex uniforms, derived once from the WGSL. Lazy because the derivation
 * needs the WebGPU shader-stage constants; nothing on the WebGL2 path should pay for it.
 */
export function blockVertexLayout(): BlockVertexLayout {
  if (vertexLayout) return vertexLayout;
  const block = new UniformBlock<BlockVertexField>({
    label: 'block-vertex-uniforms',
    wgsl: BLOCK_VERTEX_SHADER_SOURCE,
    structName: 'VertexUniforms',
    fields: BLOCK_VERTEX_FIELDS,
  });
  const floatOffsets = {} as Record<BlockVertexField, number>;
  for (const f of BLOCK_VERTEX_FIELDS) floatOffsets[f] = block.offsets[f] / 4;
  vertexLayout = { size: block.size, floatOffsets };
  return vertexLayout;
}

/**
 * Bytes between two blocks' vertex uniforms in the shared batch buffer: WebGPU's default
 * `minUniformBufferOffsetAlignment`. A dynamic offset, so it is a device rule, not a layout fact.
 */
export const BLOCK_VERTEX_UNIFORM_STRIDE = 256;
