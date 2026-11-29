/**
 * One frame's uniform writes: values land in the right NAMED members, nothing is uploaded until the
 * single `uploadFrameUniforms`, and that is exactly one `writeBuffer` per block.
 */

import { describe, expect, it, vi } from 'vitest';

import { updateFrameUniforms, uploadFrameUniforms } from '../src/webgpu/viewUniforms.js';
import { createBlockFragmentUniforms } from '../src/webgpu/shaders/block/uniforms.js';
import {
  createBackgroundUniforms,
  createParticleComputeUniforms,
  createSceneUniforms,
} from '../src/webgpu/sceneUniforms.js';
import { BackgroundRenderer } from '../src/webgpu/renderers/backgroundRenderer.js';

function fakeView(over: Record<string, unknown> = {}) {
  const writeBuffer = vi.fn();
  const createCommandEncoder = vi.fn(() => ({}));
  const view = {
    device: { queue: { writeBuffer }, createCommandEncoder },
    fragmentUniforms: createBlockFragmentUniforms(),
    sceneUniforms: createSceneUniforms(),
    backgroundUniforms: createBackgroundUniforms(),
    computeUniforms: createParticleComputeUniforms(),
    fragmentUniformBuffer: { id: 'fragment' },
    particleUniformBuffer: { id: 'scene' },
    backgroundUniformBuffer: { id: 'background' },
    particleComputeUniformBuffer: { id: 'compute' },
    visualEffects: {
      getShockwaveParams: () => [0.1, 0.2, 0.3, 0.4],
      shockwaveCenter: [0.25, 0.75],
      shockwaveTimer: 0.5,
      warpSurge: 0.6,
      currentLevel: 4,
      gridRippleCenter: [3, 4],
      gridRippleTime: 0.125,
      backgroundResonance: 0.7,
      comboEnergy: 0.8,
      particleHitTimer: 0.9,
      movementFlashTimer: 0.15,
      lineClearFlashTimer: 0.35,
      magnetWorldX: 11,
      magnetWorldY: -22,
      magnetStrength: 1,
    },
    particleSystem: { lastEmitTime: 0, pendingUploadCount: 0 },
    canvasWebGPU: { width: 1280, height: 720 },
    state: { activePiece: { x: 3, blocks: [[1, 1], [1, 1]] }, lockTimer: 50, lockDelayTime: 100 },
    vpMatrix: new Float32Array(16).fill(2),
    useGlitch: true,
    iblEnabled: false,
    backdropRefractionEnabled: true,
    chaosMode: { setUnderwaterMode: vi.fn() },
    jellyfishSystem: { update: vi.fn() },
    ...over,
  };
  return { view, writeBuffer };
}

describe('updateFrameUniforms', () => {
  it('writes values into the named members and uploads NOTHING itself', () => {
    const { view, writeBuffer } = fakeView();
    const result = updateFrameUniforms(view as never, 0.016, 12.5);
    expect(writeBuffer).not.toHaveBeenCalled();

    const frag = view.fragmentUniforms.views;
    expect(frag.time[0]).toBe(12.5);
    expect(frag.useGlitch[0]).toBe(1);
    expect(frag.lockPercent[0]).toBe(0.5);
    expect(frag.level[0]).toBe(4);
    expect(frag.particleIntensity[0]).toBeCloseTo(0.9, 6);
    expect(frag.movementFlash[0]).toBeCloseTo(0.15, 6);
    expect(frag.lineClearFlash[0]).toBeCloseTo(0.35, 6);
    expect(frag.magnetWorldX[0]).toBe(11);
    expect(frag.magnetWorldY[0]).toBe(-22);
    expect(frag.magnetStrength[0]).toBe(1);
    expect(frag.comboEnergy[0]).toBeCloseTo(0.8, 6);
    expect(frag.iblEnable[0]).toBe(0);
    expect(frag.refractEnable[0]).toBe(1);

    const bg = view.backgroundUniforms.views;
    expect(bg.time[0]).toBe(12.5);
    expect(bg.level[0]).toBe(4);
    expect(Array.from(bg.resolution)).toEqual([1280, 720]);
    expect(bg.lockPercent[0]).toBe(0.5);
    expect(bg.warpSurge[0]).toBeCloseTo(0.6, 6);
    expect(bg.resonance[0]).toBeCloseTo(0.7, 6);
    expect(bg.comboEnergy[0]).toBeCloseTo(0.8, 6);
    // The ghost column in background UV space is derived from the active piece, not left at its sentinel.
    expect(bg.ghostX[0]).toBe(Math.fround(result.ghostUVX));
    expect(bg.ghostWidth[0]).toBe(Math.fround(result.ghostUVW));
    expect(result.ghostUVW).toBeGreaterThan(0);

    const scene = view.sceneUniforms.views;
    expect(scene.time[0]).toBe(12.5);
    expect(scene.lockPercent[0]).toBe(0.5);
    expect(Array.from(scene.rippleCenter)).toEqual([3, 4]);
    expect(scene.rippleTime[0]).toBe(0.125);
    expect(scene.viewProjectionMatrix.every((v) => v === 2)).toBe(true);

    const compute = view.computeUniforms.views;
    expect(compute.deltaTime[0]).toBeCloseTo(0.016, 6);
    expect(compute.time[0]).toBe(12.5);
    expect(compute.shockwaveTimer[0]).toBe(0.5);
    expect(Array.from(compute.shockwaveCenter)).toEqual([0.25, 0.75]);
    expect(Array.from(compute.shockwaveParams).map((v) => Number(v.toFixed(3)))).toEqual([0.1, 0.2, 0.3, 0.4]);
  });

  it('the ripple centre and time sit where the grid shader reads them, not where the old table said', () => {
    const { view } = fakeView();
    updateFrameUniforms(view as never, 0.016, 1);
    const scene = view.sceneUniforms;
    // vec2<f32> after an f32 aligns to 8: 88, not the 84 the old hand-written writes used.
    expect(scene.offsets.rippleCenter).toBe(88);
    expect(scene.offsets.rippleTime).toBe(96);
    // The background's scalars after the vec3 colours pack into the last vec3's tail: 60, not 64.
    expect(view.backgroundUniforms.offsets.lockPercent).toBe(60);
  });

  it('a disabled shockwave zeroes the compute parameters without allocating a fresh array', () => {
    const { view } = fakeView();
    (view as unknown as { useShockwave: boolean }).useShockwave = false;
    updateFrameUniforms(view as never, 0.016, 1);
    expect(view.computeUniforms.views.shockwaveTimer[0]).toBe(0);
    expect(Array.from(view.computeUniforms.views.shockwaveParams)).toEqual([0, 0, 0, 0]);
  });

  it('keeps the underwater side effects but no longer scribbles over unrelated members', () => {
    const { view } = fakeView({
      reactiveVideoBackground: { isSeaCreatureLevel: true, seaCreatureIntensity: 5, creatureSwimOffset: 6 },
    });
    updateFrameUniforms(view as never, 0.016, 1);
    expect(view.chaosMode.setUnderwaterMode).toHaveBeenCalledWith(true);
    expect(view.jellyfishSystem.update).toHaveBeenCalledTimes(1);
    const frag = view.fragmentUniforms.views;
    // These used to be overwritten with 1.0 / 0.6 / 0.8 / 0.5 / intensity on underwater levels.
    expect(frag.movementFlash[0]).toBeCloseTo(0.15, 6);
    expect(frag.lineClearFlash[0]).toBeCloseTo(0.35, 6);
    expect(frag.magnetWorldX[0]).toBe(11);
    // ...and, running past the flash slots, the authored glass opacity curve (min = 5.0).
    expect(frag.glassParams[0]).toBe(0);
  });
});

describe('uploadFrameUniforms', () => {
  it('is exactly one writeBuffer per block, of the whole block, to its own buffer', () => {
    const { view, writeBuffer } = fakeView();
    updateFrameUniforms(view as never, 0.016, 1);
    uploadFrameUniforms(view as never);

    expect(writeBuffer).toHaveBeenCalledTimes(4);
    const byBuffer = new Map(writeBuffer.mock.calls.map((c) => [(c[0] as { id: string }).id, c]));
    expect([...byBuffer.keys()].sort()).toEqual(['background', 'compute', 'fragment', 'scene']);
    expect(byBuffer.get('fragment')![2]).toBe(view.fragmentUniforms.arrayBuffer);
    expect(byBuffer.get('scene')![2]).toBe(view.sceneUniforms.arrayBuffer);
    expect(byBuffer.get('background')![2]).toBe(view.backgroundUniforms.arrayBuffer);
    expect(byBuffer.get('compute')![2]).toBe(view.computeUniforms.arrayBuffer);
    for (const call of writeBuffer.mock.calls) expect(call[1]).toBe(0);
  });

  it('a second frame re-uploads the same arrays: nothing is allocated per frame', () => {
    const { view, writeBuffer } = fakeView();
    const byId = () => ({
      fragment: view.fragmentUniforms.arrayBuffer,
      scene: view.sceneUniforms.arrayBuffer,
      background: view.backgroundUniforms.arrayBuffer,
      compute: view.computeUniforms.arrayBuffer,
    });
    const before = byId();
    for (let frame = 0; frame < 3; frame++) {
      updateFrameUniforms(view as never, 0.016, frame);
      uploadFrameUniforms(view as never);
    }
    expect(writeBuffer).toHaveBeenCalledTimes(12);
    // The CPU blocks are the same ArrayBuffers every frame (identity, not equality)...
    const after = byId();
    for (const id of Object.keys(before) as (keyof typeof before)[]) expect(after[id]).toBe(before[id]);
    // ...and every upload sends exactly that buffer.
    for (const call of writeBuffer.mock.calls) {
      expect(call[2]).toBe(before[(call[0] as { id: keyof typeof before }).id]);
    }
  });
});

describe('background theme colours', () => {
  it('are CPU-side only and persist across frames (the old path uploaded them separately)', () => {
    const { view, writeBuffer } = fakeView();
    const renderer = new BackgroundRenderer(view as never);
    renderer.setThemeColors([[1, 0, 0], [0, 1, 0], [0, 0, 1]]);
    expect(writeBuffer).not.toHaveBeenCalled();
    updateFrameUniforms(view as never, 0.016, 1);
    updateFrameUniforms(view as never, 0.016, 2);
    const bg = view.backgroundUniforms.views;
    expect(Array.from(bg.color1)).toEqual([1, 0, 0, ...Array.from(bg.color1).slice(3)]);
    expect(Array.from(bg.color2).slice(0, 3)).toEqual([0, 1, 0]);
    expect(Array.from(bg.color3).slice(0, 3)).toEqual([0, 0, 1]);
  });
});
