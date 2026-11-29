/**
 * Uniform layouts, measured on a real device.
 *
 * For every uniform block the renderer uploads (block fragment + vertex, scene/grid/particle,
 * background, particle compute, Fresnel, post-process) a compute shader declares the SAME struct
 * the real shader declares, reads every member into a storage buffer, and the bits that come back
 * are compared with what the CPU put at the layout's offset. That is the property that matters —
 * "the shader reads what the CPU wrote" — and it does not depend on any comment or any offset table.
 *
 * It replaces `block-uniform-layout.test.ts`, which parsed the offset *comments* out of the WGSL.
 * The comments were wrong (ten fields of FragmentUniforms read 16 bytes later than documented, and
 * the buffer was 16 bytes too small), so it passed while IBL and glass refraction silently read as
 * disabled. The last test here proves the harness catches exactly that layout.
 *
 * Skips with a printed reason without an adapter; fails under TETRIS_REQUIRE_GPU=1.
 */

import { describe, expect, it } from 'vitest';
import { makeShaderDataDefinitions } from 'webgpu-utils';

import { UniformBlock } from '../src/webgpu/uniformBlock.js';
import {
  BLOCK_FRAGMENT_UNIFORM_WGSL,
  BLOCK_VERTEX_FIELDS,
  BLOCK_VERTEX_SHADER_SOURCE,
  createBlockFragmentUniforms,
} from '../src/webgpu/shaders/block/uniforms.js';
import {
  createBackgroundUniforms,
  createFresnelUniforms,
  createParticleComputeUniforms,
  createSceneUniforms,
} from '../src/webgpu/sceneUniforms.js';
import { GRID_UNIFORMS_WGSL } from '../src/webgpu/shaders/grid.js';
import { BACKGROUND_UNIFORMS_WGSL } from '../src/webgpu/shaders/background.js';
import { ParticleShaders } from '../src/webgpu/shaders/particle.js';
import { PARTICLE_COMPUTE_UNIFORMS_WGSL } from '../src/webgpu/compute.js';
import { FRESNEL_PARAMS_WGSL } from '../src/webgpu/shaders/block/bindings.wgsl.js';
import { postProcessUniforms, PostProcessUniformsWGSL } from '../src/webgpu/postProcessUniforms.js';
import { UNIFORM_BUFFER_SIZES } from '../src/config/renderConfig.js';
import { acquireDawn, gpuRequired, skipMessage } from './helpers/dawn.js';
import {
  enumerateLeaves,
  extractStruct,
  fillSentinels,
  mismatches,
  readStructLeaves,
} from './helpers/uniformReadback.js';
import { LEGACY_FRAGMENT_UNIFORMS_WGSL, LEGACY_FRAGMENT_UNIFORM_OFFSETS } from './helpers/legacyFragmentUniforms.js';

const dawn = await acquireDawn();
const required = gpuRequired();
if (!dawn.ok && !required) console.warn(skipMessage('uniform-layout-dawn', dawn.reason));
if (dawn.ok) console.info(`[uniform-layout-dawn] ${dawn.gpu.description}`);
const available = dawn.ok;

/** f32 / u32 bit pattern of the integer `n`, the way the CPU would store it. */
function bitsOf(n: number, kind: 'f32' | 'u32' | 'i32'): number {
  if (kind !== 'f32') return n >>> 0;
  const f = new Float32Array([n]);
  return new Uint32Array(f.buffer)[0]!;
}

interface BlockCase {
  name: string;
  structSource: string;
  structName: string;
  make: () => UniformBlock<string, string>;
}

const VERTEX_STRUCT = extractStruct(BLOCK_VERTEX_SHADER_SOURCE, 'VertexUniforms');

const BLOCKS: BlockCase[] = [
  {
    name: 'block fragment uniforms',
    structSource: BLOCK_FRAGMENT_UNIFORM_WGSL,
    structName: 'FragmentUniforms',
    make: () => createBlockFragmentUniforms() as unknown as UniformBlock<string, string>,
  },
  {
    name: 'block vertex uniforms',
    structSource: VERTEX_STRUCT,
    structName: 'VertexUniforms',
    make: () =>
      new UniformBlock<string, string>({
        label: 'block-vertex-uniforms',
        wgsl: BLOCK_VERTEX_SHADER_SOURCE,
        structName: 'VertexUniforms',
        fields: BLOCK_VERTEX_FIELDS,
      }),
  },
  {
    name: 'scene (grid + particle) uniforms',
    structSource: GRID_UNIFORMS_WGSL,
    structName: 'Uniforms',
    make: () => createSceneUniforms() as unknown as UniformBlock<string, string>,
  },
  {
    name: 'background uniforms',
    structSource: BACKGROUND_UNIFORMS_WGSL,
    structName: 'Uniforms',
    make: () => createBackgroundUniforms() as unknown as UniformBlock<string, string>,
  },
  {
    name: 'particle compute uniforms',
    structSource: PARTICLE_COMPUTE_UNIFORMS_WGSL,
    structName: 'Uniforms',
    make: () => createParticleComputeUniforms() as unknown as UniformBlock<string, string>,
  },
  {
    name: 'Fresnel uniforms',
    structSource: FRESNEL_PARAMS_WGSL,
    structName: 'FresnelParams',
    make: () => createFresnelUniforms() as unknown as UniformBlock<string, string>,
  },
];

describe.skipIf(!available && !required)('uniform layouts on a software WebGPU adapter', () => {
  it('has an adapter (required when TETRIS_REQUIRE_GPU=1)', () => {
    if (!dawn.ok) throw new Error(`TETRIS_REQUIRE_GPU=1 but no adapter: ${dawn.reason}`);
  });

  describe.each(BLOCKS)('$name', (c) => {
    it('the shader reads every member at the offset the derived layout says', async () => {
      if (!dawn.ok) return;
      const block = c.make();
      const leaves = enumerateLeaves(block.definition);
      const expected = fillSentinels(block.arrayBuffer, leaves);
      const result = await readStructLeaves(dawn.gpu.device, c.structSource, c.structName, block.definition, block.arrayBuffer);
      expect(result.validationError).toBeNull();
      expect(mismatches(result, expected)).toEqual([]);
      expect(leaves.length).toBeGreaterThan(0);
    });

    it('writing a member BY NAME lands on the bytes the shader reads for that member', async () => {
      if (!dawn.ok) return;
      const block = c.make();
      new Uint8Array(block.arrayBuffer).fill(0);
      const leaves = enumerateLeaves(block.definition);
      const views = block.views as unknown as Record<string, Float32Array | Uint32Array>;

      // Write leaf i (+1) through the member's named view, at the view index its byte offset implies.
      leaves.forEach((leaf, i) => {
        if (leaf.member.startsWith('_')) return; // padding is never written by name
        const view = views[leaf.member];
        expect(view, `no view for member "${leaf.member}"`).toBeDefined();
        const index = (leaf.byteOffset - block.offsets[leaf.member]!) / 4;
        expect(Number.isInteger(index) && index >= 0 && index < view!.length, `${leaf.path}: view index ${index}`).toBe(true);
        view![index] = i + 1;
      });

      const result = await readStructLeaves(dawn.gpu.device, c.structSource, c.structName, block.definition, block.arrayBuffer);
      expect(result.validationError).toBeNull();
      const bad: string[] = [];
      leaves.forEach((leaf, i) => {
        const want = leaf.member.startsWith('_') ? 0 : bitsOf(i + 1, leaf.kind);
        if (result.bits[i] !== want) bad.push(`${leaf.path}: read 0x${result.bits[i]!.toString(16)}, wrote by name 0x${want.toString(16)}`);
      });
      expect(bad).toEqual([]);
    });

    it('the buffer is exactly the struct: its size is accepted, one vec4 less is a validation error', async () => {
      if (!dawn.ok) return;
      const block = c.make();
      const ok = await readStructLeaves(dawn.gpu.device, c.structSource, c.structName, block.definition, block.arrayBuffer, block.size);
      expect(ok.validationError).toBeNull();
      const small = await readStructLeaves(dawn.gpu.device, c.structSource, c.structName, block.definition, block.arrayBuffer, block.size - 16);
      // The error the original bug produced: "Binding size (224) ... is smaller than the minimum binding size (240)".
      expect(small.validationError, 'a too-small buffer must be rejected').not.toBeNull();
      expect(block.createBuffer(dawn.gpu.device).size).toBe(block.size);
    });

    it('is a whole number of vec4s, so the next binding never straddles it', () => {
      expect(c.make().size % 16).toBe(0);
    });
  });

  it('the particle shaders read a prefix of the scene struct at the same offsets (one shared buffer)', async () => {
    if (!dawn.ok) return;
    const scene = createSceneUniforms();
    const { vertex, fragment } = ParticleShaders();
    for (const [stage, source] of [['vertex', vertex], ['fragment', fragment]] as const) {
      const particleStruct = extractStruct(source, 'Uniforms');
      const def = makeShaderDataDefinitions(particleStruct).structs.Uniforms!;
      expect(def.size, `${stage}: particle struct must fit inside the scene buffer`).toBeLessThanOrEqual(scene.size);
      for (const [name, f] of Object.entries(def.fields)) {
        expect(scene.offsets[name as keyof typeof scene.offsets], `${stage}: ${name}`).toBe(f.offset);
      }
      // And the shader really reads the scene block's bytes there, through the larger buffer.
      const leaves = enumerateLeaves(def);
      const expected = fillSentinels(scene.arrayBuffer, leaves);
      const result = await readStructLeaves(dawn.gpu.device, particleStruct, 'Uniforms', def, scene.arrayBuffer, scene.size);
      expect(result.validationError, stage).toBeNull();
      expect(mismatches(result, expected), stage).toEqual([]);
    }
  });

  describe('post-process uniforms (hand-packed by PostProcessUniformManager)', () => {
    const def = () => makeShaderDataDefinitions(PostProcessUniformsWGSL).structs.PostProcessUniforms!;

    it('the CPU buffer size is the struct size', () => {
      expect(UNIFORM_BUFFER_SIZES.POST_PROCESS).toBe(def().size);
      expect(postProcessUniforms.pack().byteLength).toBe(def().size);
    });

    it('the shader reads each effect parameter the packer was given, padding stays zero', async () => {
      if (!dawn.ok) return;
      const d = def();
      // A distinct, exactly-representable value for every input key.
      const values = {
        time: 1, useGlitch: 2, shockwaveCenter: [3, 4], shockwaveTime: 5, holdWarp: 6,
        shockwaveParams: [7, 8, 9, 10], level: 11, warpSurge: 12, enableFXAA: 13, enableBloom: 14,
        enableFilmGrain: 15, enableCRT: 16, bloomIntensity: 17, bloomThreshold: 18, materialAwareBloom: 19,
        screenResolution: [20, 21], dangerLevel: 22, aberrationPulse: 23, hardDropBoost: 24,
        levelUpFlashColor: [25, 26, 27], levelUpFlashIntensity: 28, gameOverKaleidoTime: 29,
        lineClearLaserY: [30, 31, 32, 33], lineClearLaserIntensity: 34, blackHoleTime: 35,
        blackHoleCenter: [36, 37], neonBurst: 38, saturationBoost: 39, chromaticIntensity: 40,
        neonHyperInversionTime: 41,
      } as const;
      // WGSL member -> the value(s) the packer should have placed there.
      const expectedByMember: Record<string, number[]> = {
        time: [1], useGlitch: [2], shockwaveCenter: [3, 4], shockwaveTime: [5], holdWarp: [6],
        shockwaveParams: [7, 8, 9, 10], level: [11], warpSurge: [12], enableFXAA: [13], enableBloom: [14],
        enableFilmGrain: [15], enableCRT: [16], bloomIntensity: [17], bloomThreshold: [18],
        materialAwareBloom: [19], screenWidth: [20], screenHeight: [21], dangerLevel: [22],
        aberrationPulse: [23], hardDropBoost: [24], levelUpFlashColor: [25, 26, 27],
        levelUpFlashIntensity: [28], gameOverKaleidoTime: [29], lineClearLaserY: [30, 31, 32, 33],
        lineClearLaserIntensity: [34], blackHoleTime: [35], blackHoleCenter: [36, 37], neonBurst: [38],
        saturationBoost: [39], chromaticIntensity: [40], neonHyperInversionTime: [41],
      };
      const packed = postProcessUniforms.pack(values as never);
      // Copy: the manager reuses its array.
      const bytes = new Float32Array(packed).buffer;

      const result = await readStructLeaves(dawn.gpu.device, PostProcessUniformsWGSL, 'PostProcessUniforms', d, bytes);
      expect(result.validationError).toBeNull();

      const seen = new Map<string, number[]>();
      result.leaves.forEach((leaf, i) => {
        const f = new Float32Array(new Uint32Array([result.bits[i]!]).buffer)[0]!;
        seen.set(leaf.member, [...(seen.get(leaf.member) ?? []), f]);
      });
      for (const [member, want] of Object.entries(expectedByMember)) {
        expect(seen.get(member), `post-process member "${member}"`).toEqual(want);
      }
      // Every member the test did not name must be padding, and padding must be zero.
      for (const [member, got] of seen) {
        if (member in expectedByMember) continue;
        expect(member.startsWith('_'), `unexpected unmapped member "${member}"`).toBe(true);
        expect(got.every((v) => v === 0), `padding "${member}" is not zero`).toBe(true);
      }
    });
  });

  it('NEGATIVE CONTROL: the harness catches the original hand-written fragment layout', async () => {
    if (!dawn.ok) return;
    const def = makeShaderDataDefinitions(LEGACY_FRAGMENT_UNIFORMS_WGSL).structs.FragmentUniforms!;
    const leaves = enumerateLeaves(def);

    // Write the way the old code did: sentinel `index+1` at each HAND-WRITTEN offset.
    const bytes = new ArrayBuffer(def.size);
    const view = new DataView(bytes);
    const names = Object.keys(LEGACY_FRAGMENT_UNIFORM_OFFSETS);
    names.forEach((name, i) => {
      view.setFloat32(LEGACY_FRAGMENT_UNIFORM_OFFSETS[name as keyof typeof LEGACY_FRAGMENT_UNIFORM_OFFSETS], i + 1, true);
    });

    const result = await readStructLeaves(dawn.gpu.device, LEGACY_FRAGMENT_UNIFORMS_WGSL, 'FragmentUniforms', def, bytes);
    if (result.validationError) {
      // Acceptable: a driver that rejects `array<f32, N>` in a uniform (classic layout) fails the
      // struct outright — the bug is still caught, just earlier.
      expect(result.validationError).toBeTruthy();
      return;
    }

    // Which members did the shader read a different value for than the CPU meant to give it?
    const wrong: string[] = [];
    names.forEach((name, i) => {
      if (name.startsWith('_') || name === 'materialType') return;
      // First leaf of the member (vector members: their .x).
      const leaf = leaves.find((l) => l.member === name);
      if (!leaf) return;
      const idx = leaves.indexOf(leaf);
      if (result.bits[idx] !== bitsOf(i + 1, 'f32')) wrong.push(name);
    });
    // Exactly the ten members the P0 issue measured (the layout rules are deterministic, so this
    // is an equality, not a threshold): shifted by 16 bytes, or read as zero.
    expect([...wrong].sort()).toEqual([
      'bassLevel', 'columnHeights', 'comboEnergy', 'glassIor', 'glassThickness',
      'iblEnable', 'midLevel', 'padHeights', 'refractEnable', 'trebleLevel',
    ]);
    // And the buffer was too small for the struct (224 < 240): the first draw was a validation error.
    expect(def.size).toBeGreaterThan(224);
  });
});
