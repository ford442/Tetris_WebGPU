/**
 * CPU-side block bind-group helpers — single source for required pipeline bindings.
 */

import {
  createBlockTextureColorBindingView,
  createBlockTextureMaskBindingView,
} from '../../blockTexture.js';
import { blockVertexLayout } from './uniforms.js';
import { AUTHORED_MATERIAL_PARAMS_SIZE } from '../../blockMaterial.js';
import {
  BLOCK_FRAGMENT_BINDING_SPECS,
  BLOCK_VERTEX_BINDING_SPECS,
} from './bindings.wgsl.js';

export { BLOCK_PIPELINE_BINDINGS, BLOCK_PIPELINE_BINDING_SPECS, BLOCK_FRAGMENT_BINDING_SPECS, BLOCK_VERTEX_BINDING_SPECS } from './bindings.wgsl.js';
export {
  BLOCK_FRAGMENT_FIELDS,
  blockVertexLayout,
  createBlockFragmentUniforms,
} from './uniforms.js';

/** Frame-rate resources: @group(0). Rebuilt only when the device (or the backdrop) is recreated. */
export interface BlockFrameBindGroupResources {
  /** `VertexUniforms` (view-projection), written once per frame. */
  vertexUniformBuffer: GPUBuffer;
  fragmentUniformBuffer: GPUBuffer;
  dissolveBuffer: GPUBuffer;
  fresnelParamsUniform: GPUBuffer;
  /** Captured scene backdrop sampled by the glass path (see BackdropCapture). */
  backdropTextureView: GPUTextureView;
  backdropSampler: GPUSampler;
}

/** Material resources: @group(1). Rebuilt when a texture / map / sampler is swapped. */
export interface BlockMaterialBindGroupResources {
  blockTexture: GPUTexture;
  /**
   * Optional pre-compressed albedo (BC7 via KTX2) bound at @binding(2) instead of the
   * extracted tile. @binding(9) always keeps the uncompressed tile: the baked metal
   * mask is sampled with a nearest mip-0 sampler and block compression would fringe it.
   */
  blockColorTexture?: GPUTexture;
  blockSamplerColor: GPUSampler;
  blockSamplerMask: GPUSampler;
  iblSpecularTexture: GPUTexture;
  iblBrdfLutTexture: GPUTexture;
  iblSampler: GPUSampler;
  /** Packed normal/roughness/metallic map, or the 1x1 flat fallback. */
  blockMaterialMapTexture: GPUTexture;
  /** AuthoredMaterialParams uniform buffer (the visual contract). */
  materialParamsBuffer: GPUBuffer;
}

export type BlockBindGroupResources = BlockFrameBindGroupResources & BlockMaterialBindGroupResources;

const FRAG = 2; // GPUShaderStage.FRAGMENT (a literal so this module loads without WebGPU globals)
const VERT = 1; // GPUShaderStage.VERTEX
const filterableTexture: GPUTextureBindingLayout = { sampleType: 'float', viewDimension: '2d' };
const filteringSampler: GPUSamplerBindingLayout = { type: 'filtering' };

/** Explicit layout entries for @group(0) (frame). Binding numbers come from bindings.wgsl.ts. */
export const BLOCK_FRAME_LAYOUT_ENTRIES: GPUBindGroupLayoutEntry[] = [
  { binding: 0, visibility: VERT, buffer: { type: 'uniform' } },
  { binding: 1, visibility: FRAG, buffer: { type: 'uniform' } },
  { binding: 5, visibility: FRAG, buffer: { type: 'read-only-storage' } },
  { binding: 6, visibility: FRAG, buffer: { type: 'uniform' } },
  { binding: 11, visibility: FRAG, texture: filterableTexture },
  { binding: 12, visibility: FRAG, sampler: filteringSampler },
];

/** Explicit layout entries for @group(1) (material). */
export const BLOCK_MATERIAL_LAYOUT_ENTRIES: GPUBindGroupLayoutEntry[] = [
  { binding: 2, visibility: FRAG, texture: filterableTexture },
  { binding: 3, visibility: FRAG, sampler: filteringSampler },
  { binding: 4, visibility: FRAG, texture: filterableTexture },
  { binding: 7, visibility: FRAG, texture: filterableTexture },
  { binding: 8, visibility: FRAG, sampler: filteringSampler },
  { binding: 9, visibility: FRAG, texture: filterableTexture },
  // A nearest sampler is bound here; 'filtering' accepts both kinds.
  { binding: 10, visibility: FRAG, sampler: filteringSampler },
  { binding: 13, visibility: FRAG, texture: filterableTexture },
  { binding: 14, visibility: FRAG, buffer: { type: 'uniform' } },
];

export interface BlockPipelineLayouts {
  frame: GPUBindGroupLayout;
  material: GPUBindGroupLayout;
  pipeline: GPUPipelineLayout;
}

/**
 * The block pipeline's explicit layouts. Explicit (not `layout: 'auto'`) so the frame and material
 * bind groups are built once against a layout object the pipeline does not own, and survive a
 * pipeline rebuild (e.g. the `?debug` fragment swap) unchanged.
 */
export function createBlockPipelineLayouts(device: GPUDevice): BlockPipelineLayouts {
  const frame = device.createBindGroupLayout({ label: 'block frame (group 0)', entries: BLOCK_FRAME_LAYOUT_ENTRIES });
  const material = device.createBindGroupLayout({ label: 'block material (group 1)', entries: BLOCK_MATERIAL_LAYOUT_ENTRIES });
  const pipeline = device.createPipelineLayout({ label: 'block pipeline layout', bindGroupLayouts: [frame, material] });
  return { frame, material, pipeline };
}

/** Entries for the @group(0) (frame) bind group. */
export function createBlockFrameBindGroupEntries(resources: BlockFrameBindGroupResources): GPUBindGroupEntry[] {
  return [
    {
      binding: 0,
      resource: { buffer: resources.vertexUniformBuffer, offset: 0, size: blockVertexLayout().size },
    },
    {
      binding: 1,
      resource: {
        buffer: resources.fragmentUniformBuffer,
        offset: 0,
        // The whole buffer: it was created from the struct's derived size, so it IS the struct.
        size: resources.fragmentUniformBuffer.size,
      },
    },
    { binding: 5, resource: { buffer: resources.dissolveBuffer } },
    { binding: 6, resource: { buffer: resources.fresnelParamsUniform } },
    { binding: 11, resource: resources.backdropTextureView },
    { binding: 12, resource: resources.backdropSampler },
  ];
}

/**
 * Entries for the @group(1) (material) bind group.
 * Color + mask are two views / two samplers of the same RGBA tile.
 */
export function createBlockMaterialBindGroupEntries(resources: BlockMaterialBindGroupResources): GPUBindGroupEntry[] {
  return [
    { binding: 2, resource: blockColorView(resources.blockColorTexture ?? resources.blockTexture) },
    { binding: 3, resource: resources.blockSamplerColor },
    { binding: 4, resource: resources.iblSpecularTexture.createView() },
    { binding: 7, resource: resources.iblBrdfLutTexture.createView() },
    { binding: 8, resource: resources.iblSampler },
    { binding: 9, resource: createBlockTextureMaskBindingView(resources.blockTexture) },
    { binding: 10, resource: resources.blockSamplerMask },
    { binding: 13, resource: resources.blockMaterialMapTexture.createView() },
    {
      binding: 14,
      resource: { buffer: resources.materialParamsBuffer, offset: 0, size: AUTHORED_MATERIAL_PARAMS_SIZE },
    },
  ];
}

/**
 * Albedo view. The rgba8unorm path uses the LOD-clamped view the sampler expects;
 * a block-compressed texture carries its own mip chain and is bound whole.
 */
function blockColorView(texture: GPUTexture): GPUTextureView {
  return texture.format === 'rgba8unorm'
    ? createBlockTextureColorBindingView(texture)
    : texture.createView();
}

/** Assert shader sources declare every required @binding in the group its layout puts it in. */
export function assertBlockShaderBindings(vertexSource: string, fragmentSource: string): void {
  for (const spec of BLOCK_VERTEX_BINDING_SPECS) {
    const pattern = `@binding(${spec.binding}) @group(${spec.group})`;
    if (!vertexSource.includes(pattern)) {
      throw new Error(`Block vertex shader missing ${pattern}`);
    }
  }
  for (const spec of BLOCK_FRAGMENT_BINDING_SPECS) {
    const pattern = `@binding(${spec.binding}) @group(${spec.group})`;
    if (!fragmentSource.includes(pattern)) {
      throw new Error(`Block fragment shader missing ${pattern}`);
    }
  }
  if (!fragmentSource.includes('struct FragmentUniforms')) {
    throw new Error('Block fragment shader missing FragmentUniforms struct');
  }
  if (!fragmentSource.includes('struct AuthoredMaterialParams')) {
    throw new Error('Block fragment shader missing AuthoredMaterialParams struct');
  }
}
