/**
 * Per-frame scene uniform blocks (grid/particle, background, particle compute, Fresnel), each
 * DERIVED from the WGSL struct it feeds. See `uniformBlock.ts` for why there are no offsets here.
 *
 * The block fragment and vertex uniforms live in `shaders/block/uniforms.ts`; the post-process
 * block keeps its own packer (`postProcessUniforms.ts`) and is verified against its WGSL on a
 * device by `tests/uniform-layout-dawn.test.ts`, like every block in this file.
 */

import { UniformBlock } from './uniformBlock.js';
import { GRID_UNIFORMS_WGSL } from './shaders/grid.js';
import { BACKGROUND_UNIFORMS_WGSL } from './shaders/background.js';
import { PARTICLE_COMPUTE_UNIFORMS_WGSL } from './compute.js';
import { FRESNEL_PARAMS_WGSL } from './shaders/block/bindings.wgsl.js';

/**
 * Grid + particle render uniforms. ONE buffer feeds both pipelines: the particle shaders declare a
 * prefix of this struct (`viewProjectionMatrix`, `time`), which is legal for a uniform binding as
 * long as the buffer is at least as large as the larger struct — and the prefix offsets agree, which
 * `tests/uniform-layout-dawn.test.ts` asserts.
 */
export const SCENE_UNIFORM_FIELDS = [
  'viewProjectionMatrix',
  'time',
  'ghostX',
  'ghostWidth',
  'warpSurge',
  'lockPercent',
  'rippleCenter',
  'rippleTime',
] as const;
export type SceneUniformField = (typeof SCENE_UNIFORM_FIELDS)[number];
export type SceneUniforms = UniformBlock<SceneUniformField>;

export function createSceneUniforms(): SceneUniforms {
  return new UniformBlock<SceneUniformField>({
    label: 'scene-uniforms',
    wgsl: GRID_UNIFORMS_WGSL,
    structName: 'Uniforms',
    fields: SCENE_UNIFORM_FIELDS,
  });
}

export const BACKGROUND_UNIFORM_FIELDS = [
  'time',
  'level',
  'resolution',
  'color1',
  'color2',
  'color3',
  'lockPercent',
  'warpSurge',
  'ghostX',
  'ghostWidth',
  'resonance',
  'comboEnergy',
] as const;
export type BackgroundUniformField = (typeof BACKGROUND_UNIFORM_FIELDS)[number];
export type BackgroundUniforms = UniformBlock<BackgroundUniformField>;

export function createBackgroundUniforms(): BackgroundUniforms {
  return new UniformBlock<BackgroundUniformField>({
    label: 'background-uniforms',
    wgsl: BACKGROUND_UNIFORMS_WGSL,
    structName: 'Uniforms',
    fields: BACKGROUND_UNIFORM_FIELDS,
  });
}

export const PARTICLE_COMPUTE_UNIFORM_FIELDS = [
  'deltaTime',
  'time',
  'shockwaveTimer',
  'shockwaveCenter',
  'shockwaveParams',
] as const;
export type ParticleComputeUniformField = (typeof PARTICLE_COMPUTE_UNIFORM_FIELDS)[number];
export type ParticleComputeUniforms = UniformBlock<ParticleComputeUniformField>;

export function createParticleComputeUniforms(): ParticleComputeUniforms {
  return new UniformBlock<ParticleComputeUniformField>({
    label: 'particle-compute-uniforms',
    wgsl: PARTICLE_COMPUTE_UNIFORMS_WGSL,
    structName: 'Uniforms',
    fields: PARTICLE_COMPUTE_UNIFORM_FIELDS,
  });
}

export const FRESNEL_UNIFORM_FIELDS = ['intensity', 'fresnelPower', 'hardDropBoost'] as const;
export type FresnelUniformField = (typeof FRESNEL_UNIFORM_FIELDS)[number];
export type FresnelUniforms = UniformBlock<FresnelUniformField>;

export function createFresnelUniforms(): FresnelUniforms {
  return new UniformBlock<FresnelUniformField>({
    label: 'fresnel-uniforms',
    wgsl: FRESNEL_PARAMS_WGSL,
    structName: 'FresnelParams',
    fields: FRESNEL_UNIFORM_FIELDS,
  });
}
