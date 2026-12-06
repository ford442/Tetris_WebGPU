/**
 * BoardPass (src/webgpu/passes/boardPass.ts) on a real device: the production block shader, the
 * explicit frame/material layouts and the instance vertex buffer validate together, and the board
 * costs the same number of draw calls whether it is empty, half full or full.
 */
import * as Matrix from 'gl-matrix';
import { describe, expect, it } from 'vitest';

import { BoardPass } from '../src/webgpu/passes/boardPass.js';
import { createBlockShaders } from '../src/webgpu/shaders/block/blockShader.js';
import { createBlockFragmentUniforms } from '../src/webgpu/shaders/block/uniforms.js';
import { createFresnelUniforms } from '../src/webgpu/sceneUniforms.js';
import { AUTHORED_MATERIAL_PARAMS_SIZE } from '../src/webgpu/blockMaterial.js';
import { BOARD_WORLD_CENTER_X, BOARD_WORLD_CENTER_Y } from '../src/webgpu/renderMetrics.js';
import { createEmptyGameState, type GameState } from '../src/game/gameState.js';
import { themes } from '../src/webgpu/themes.js';
import { acquireDawn, gpuRequired, skipMessage } from './helpers/dawn.js';
import type { BlockInstanceEffects } from '../src/webgpu/blockInstances.js';

const dawn = await acquireDawn();
const required = gpuRequired();
if (!dawn.ok && !required) console.warn(skipMessage('board-pass-dawn', dawn.reason));

const SIZE = 64;

function fx(): BlockInstanceEffects {
  return {
    rotationFlashTimer: 0,
    ghostTrailTimer: 0,
    magnetWorldX: 0,
    magnetWorldY: 0,
    magnetStrength: 0,
    hardDropTrail: { active: false, startRow: 0, endRow: 0, pieceX: 0, blocks: null, colorIdx: 4, timer: 0, duration: 0.35 },
    echoTrails: [],
    squashAndFlash: { blocks: [], x: 0, y: 0, timer: 0, active: false },
  };
}

function board(filledRows: number): GameState {
  const state = createEmptyGameState();
  state.activePiece = { blocks: [], x: 0, y: 0, rotation: 0, type: '' };
  for (let r = 20 - filledRows; r < 20; r++) for (let c = 0; c < 10; c++) state.playfield[r]![c] = 1 + ((r + c) % 7);
  return state;
}

function texture1x1(device: GPUDevice, rgba: number[]): GPUTexture {
  const texture = device.createTexture({
    size: [1, 1, 1],
    format: 'rgba8unorm',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  device.queue.writeTexture({ texture }, new Uint8Array(rgba), { bytesPerRow: 4 }, [1, 1, 1]);
  return texture;
}

async function makePass(device: GPUDevice): Promise<BoardPass> {
  const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
  const nearest = device.createSampler({ magFilter: 'nearest', minFilter: 'nearest' });
  const tile = texture1x1(device, [200, 200, 220, 255]);
  const fragmentUniforms = createBlockFragmentUniforms();
  const fragmentUniformBuffer = fragmentUniforms.createBuffer(device);
  fragmentUniforms.upload(device.queue, fragmentUniformBuffer);
  const fresnel = createFresnelUniforms();
  const fresnelParamsUniform = fresnel.createBuffer(device);
  const { vertex, fragment } = createBlockShaders();
  return BoardPass.create(device, {
    sceneFormat: 'rgba8unorm',
    vertexCode: vertex,
    fragmentCode: fragment,
    frame: {
      fragmentUniformBuffer,
      dissolveBuffer: device.createBuffer({ size: 800, usage: GPUBufferUsage.STORAGE }),
      fresnelParamsUniform,
      backdropTextureView: texture1x1(device, [0, 0, 0, 0]).createView(),
      backdropSampler: sampler,
    },
    material: {
      blockTexture: tile,
      blockSamplerColor: sampler,
      blockSamplerMask: nearest,
      iblSpecularTexture: texture1x1(device, [128, 128, 128, 255]),
      iblBrdfLutTexture: texture1x1(device, [255, 0, 0, 255]),
      iblSampler: sampler,
      blockMaterialMapTexture: texture1x1(device, [128, 128, 128, 0]),
      materialParamsBuffer: device.createBuffer({
        size: AUTHORED_MATERIAL_PARAMS_SIZE,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      }),
    },
  });
}

function viewProjection(): Float32Array {
  const view = Matrix.mat4.lookAt(Matrix.mat4.create(), [BOARD_WORLD_CENTER_X, BOARD_WORLD_CENTER_Y, 75], [BOARD_WORLD_CENTER_X, BOARD_WORLD_CENTER_Y, 0], [0, 1, 0]);
  const proj = Matrix.mat4.perspective(Matrix.mat4.create(), (42 * Math.PI) / 180, 1, 1, 150);
  return Matrix.mat4.multiply(Matrix.mat4.create(), proj, view) as Float32Array;
}

/** Render one frame; returns the draw calls the pass issued and the target's RGBA bytes. */
async function renderFrame(device: GPUDevice, pass: BoardPass, boards: GameState[]) {
  const color = device.createTexture({
    size: [SIZE, SIZE, 1],
    format: 'rgba8unorm',
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  });
  const depth = device.createTexture({ size: [SIZE, SIZE, 1], format: 'depth24plus', usage: GPUTextureUsage.RENDER_ATTACHMENT });
  pass.beginFrame();
  boards.forEach((b, i) => pass.addBoard(b, themes.imageSampled, fx(), 0, 0, i === 0 ? 0 : 30));

  const encoder = device.createCommandEncoder();
  const real = encoder.beginRenderPass({
    colorAttachments: [{ view: color.createView(), loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } }],
    depthStencilAttachment: { view: depth.createView(), depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' },
  });
  let draws = 0;
  let bindGroupSets = 0;
  const counting = {
    setPipeline: (p: GPURenderPipeline) => real.setPipeline(p),
    setBindGroup: (i: number, g: GPUBindGroup) => { bindGroupSets++; real.setBindGroup(i, g); },
    setVertexBuffer: (slot: number, b: GPUBuffer) => real.setVertexBuffer(slot, b),
    draw: (v: number, n?: number) => { draws++; real.draw(v, n); },
  } as unknown as GPURenderPassEncoder;
  pass.encode(counting, viewProjection());
  real.end();

  const bytesPerRow = SIZE * 4;
  const readback = device.createBuffer({ size: bytesPerRow * SIZE, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  encoder.copyTextureToBuffer({ texture: color }, { buffer: readback, bytesPerRow }, [SIZE, SIZE, 1]);
  device.queue.submit([encoder.finish()]);
  await readback.mapAsync(GPUMapMode.READ);
  const pixels = new Uint8Array(readback.getMappedRange().slice(0));
  readback.unmap();
  readback.destroy();
  color.destroy();
  depth.destroy();
  return { draws, bindGroupSets, pixels };
}

const coverage = (pixels: Uint8Array) => {
  let n = 0;
  for (let i = 3; i < pixels.length; i += 4) if (pixels[i]! > 0) n++;
  return n;
};

describe.skipIf(!dawn.ok && !required)('BoardPass on a device', () => {
  it('has an adapter (required when TETRIS_REQUIRE_GPU=1)', () => {
    if (!dawn.ok) throw new Error(`TETRIS_REQUIRE_GPU=1 but no adapter: ${dawn.reason}`);
  });

  it('validates: production block shader + explicit layouts + instance buffer, empty to full boards', async () => {
    if (!dawn.ok) return;
    const { device } = dawn.gpu;
    device.pushErrorScope('validation');
    const pass = await makePass(device);
    pass.setBorder(themes.imageSampled);
    for (const rows of [0, 4, 20]) await renderFrame(device, pass, [board(rows)]);
    await renderFrame(device, pass, [board(20), board(20)]);
    const error = await device.popErrorScope();
    expect(error?.message ?? null).toBeNull();
    pass.destroy();
  });

  it('board draw calls are constant however full the board is', async () => {
    if (!dawn.ok) return;
    const { device } = dawn.gpu;
    const pass = await makePass(device);
    pass.setBorder(themes.imageSampled);
    const counts: number[] = [];
    for (const rows of [1, 4, 12, 20]) {
      const frame = await renderFrame(device, pass, [board(rows)]);
      counts.push(frame.draws);
      expect(frame.bindGroupSets).toBe(2);
    }
    expect(counts).toEqual([2, 2, 2, 2]); // border + boards
    expect((await renderFrame(device, pass, [board(20), board(20)])).draws).toBe(2); // versus: still two
    pass.destroy();
  });

  it('draws something where the blocks are, and more of it for a fuller board', async () => {
    if (!dawn.ok) return;
    const { device } = dawn.gpu;
    const pass = await makePass(device);
    const empty = coverage((await renderFrame(device, pass, [board(0)])).pixels);
    const some = coverage((await renderFrame(device, pass, [board(3)])).pixels);
    const full = coverage((await renderFrame(device, pass, [board(20)])).pixels);
    expect(empty).toBe(0);
    expect(some).toBeGreaterThan(0);
    expect(full).toBeGreaterThan(some);
    pass.destroy();
  });

  it('destroy() is idempotent and a destroyed pass encodes nothing', async () => {
    if (!dawn.ok) return;
    const { device } = dawn.gpu;
    const pass = await makePass(device);
    pass.destroy();
    pass.destroy();
    let calls = 0;
    const spy = new Proxy({}, { get: () => () => { calls++; } }) as GPURenderPassEncoder;
    pass.encode(spy, viewProjection());
    expect(calls).toBe(0);
  });
});
