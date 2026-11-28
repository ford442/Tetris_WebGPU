import { describe, expect, it, beforeEach } from 'vitest';
import { createBlockFragmentUniforms } from '../src/webgpu/shaders/block/uniforms.js';
import { createBackgroundUniforms } from '../src/webgpu/sceneUniforms.js';
import { updateMaterialUniforms, writeMaterialParams } from '../src/webgpu/viewMaterials.js';
import { Materials } from '../src/webgpu/materials.js';
import { resetBlockTextureConfig, setBlockTextureConfig } from '../src/webgpu/blockTexture.js';

/**
 * updateMaterialUniforms writes the material members BY NAME into the CPU copy of FragmentUniforms
 * (layout derived from the WGSL); the frame's single upload happens elsewhere. So these tests read the
 * named views — there is no byte offset to get wrong.
 */
function makeView(overrides: Record<string, unknown> = {}) {
  const writes: Array<{ offset: number; data: ArrayBufferView }> = [];
  const view = {
    device: {
      queue: {
        writeBuffer: (_buf: unknown, offset: number, data: ArrayBufferView) => {
          writes.push({ offset, data: new Float32Array(data as Float32Array) });
        },
      },
    },
    currentMaterial: Materials.imageSampled,
    usePremiumMaterials: true,
    authoredBlockTextureLoaded: true,
    fragmentUniforms: createBlockFragmentUniforms(),
    backgroundUniforms: createBackgroundUniforms(),
    useWireframe: false,
    ...overrides,
  };
  return { view, writes };
}

describe('updateMaterialUniforms', () => {
  beforeEach(() => {
    resetBlockTextureConfig();
  });

  it('writes textureMix, enablePBR and the authored glass curve into the named members', () => {
    const { view, writes } = makeView();
    updateMaterialUniforms(view as never);

    const f = view.fragmentUniforms.views;
    expect(f.textureMix[0]).toBeCloseTo(0.94, 5);
    expect(f.enablePBR[0]).toBeCloseTo(1.0, 5);
    // glassParams is a vec4f: x = min, y = max, z = fresnel power.
    expect(f.glassParams[0]).toBeCloseTo(0.8, 5);
    expect(f.glassParams[1]).toBeCloseTo(0.88, 5);
    expect(f.glassParams[2]).toBeCloseTo(2.0, 5);
    // It only touches the CPU copy: no per-field uploads (the frame uploads once).
    expect(writes).toEqual([]);
  });

  it('writes the PBR scalars and the material type', () => {
    const { view } = makeView();
    updateMaterialUniforms(view as never);
    const f = view.fragmentUniforms.views;
    const m = Materials.imageSampled;
    expect(f.metallic[0]).toBeCloseTo(m.metallic, 5);
    expect(f.roughness[0]).toBeCloseTo(m.roughness, 5);
    expect(f.transmission[0]).toBeCloseTo(m.transmission, 5);
    expect(f.ior[0]).toBeCloseTo(m.ior, 5);
    expect(f.materialType[0]).toBe(0);
  });

  it('uses reduced textureMix when authored block texture failed to load', () => {
    const { view } = makeView({ authoredBlockTextureLoaded: false });
    updateMaterialUniforms(view as never);
    expect(view.fragmentUniforms.views.textureMix[0]).toBeCloseTo(0.55, 5);
  });

  it('follows the block texture config for the glass curve and the refraction members', () => {
    setBlockTextureConfig({
      authoredGlassMin: 0.3,
      authoredGlassMax: 0.6,
      authoredGlassFresnelPower: 3,
      authoredGlassIor: 1.4,
      authoredGlassThickness: 0.07,
    });
    const { view } = makeView();
    updateMaterialUniforms(view as never);
    const f = view.fragmentUniforms.views;
    expect(Array.from(f.glassParams.subarray(0, 3))).toEqual([
      Math.fround(0.3), Math.fround(0.6), Math.fround(3),
    ]);
    expect(f.glassIor[0]).toBeCloseTo(1.4, 5);
    expect(f.glassThickness[0]).toBeCloseTo(0.07, 5);
  });

  it('does not own refractEnable: that is per-frame state written by updateFrameUniforms', () => {
    const { view } = makeView({ backdropRefractionEnabled: false });
    view.fragmentUniforms.views.refractEnable[0] = 0.5;
    updateMaterialUniforms(view as never);
    expect(view.fragmentUniforms.views.refractEnable[0]).toBe(0.5);
  });

  it('allocates nothing per call: the same views, no uploads, repeatable', () => {
    const { view, writes } = makeView();
    for (let i = 0; i < 3; i++) updateMaterialUniforms(view as never);
    expect(writes).toEqual([]);
  });
});

describe('writeMaterialParams', () => {
  it('uploads the authored contract through a reused scratch array', () => {
    const { view, writes } = makeView({ materialParamsBuffer: {} });
    writeMaterialParams(view as never);
    writeMaterialParams(view as never);
    expect(writes.length).toBe(2);
    expect(writes[0]!.data.byteLength).toBe(48);
    expect(Array.from(writes[0]!.data as Float32Array)).toEqual(Array.from(writes[1]!.data as Float32Array));
  });
});
