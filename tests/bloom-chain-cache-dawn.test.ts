/**
 * BloomSystem caches its chain (src/webgpu/bloomSystem.ts): the 15 bind groups and pass
 * descriptors are built once per input view and pyramid, not every frame, and are rebuilt after a
 * resize or a new input view. Runs on a real device so the cached groups are proven valid too.
 */
import { describe, expect, it } from 'vitest';

import { BloomSystem } from '../src/webgpu/bloomSystem.js';
import { acquireDawn, gpuRequired, skipMessage } from './helpers/dawn.js';

const dawn = await acquireDawn();
const required = gpuRequired();
if (!dawn.ok && !required) console.warn(skipMessage('bloom-chain-cache-dawn', dawn.reason));

const FORMAT: GPUTextureFormat = 'rgba8unorm';

function target(device: GPUDevice, size: number, usage: number): GPUTexture {
  return device.createTexture({ size: [size, size, 1], format: FORMAT, usage });
}

function frame(device: GPUDevice, bloom: BloomSystem, input: GPUTextureView, output: GPUTexture): void {
  const encoder = device.createCommandEncoder();
  bloom.render(input, output.createView(), encoder);
  device.queue.submit([encoder.finish()]);
}

describe.skipIf(!dawn.ok && !required)('bloom chain caching on a device', () => {
  it('has an adapter (required when TETRIS_REQUIRE_GPU=1)', () => {
    if (!dawn.ok) throw new Error(`TETRIS_REQUIRE_GPU=1 but no adapter: ${dawn.reason}`);
  });

  it('builds the chain once across frames and again after resize or a new input', async () => {
    if (!dawn.ok) return;
    const { device } = dawn.gpu;
    device.pushErrorScope('validation');
    const bloom = await BloomSystem.create(device, 64, 64, { format: FORMAT });
    const sample = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT;
    const out = GPUTextureUsage.RENDER_ATTACHMENT;
    const input = target(device, 64, sample).createView();
    const output = target(device, 64, out);

    for (let i = 0; i < 5; i++) frame(device, bloom, input, output);
    expect(bloom.bindGroupBuilds).toBe(1);

    await bloom.resize(32, 32);
    const smallInput = target(device, 32, sample).createView();
    const smallOutput = target(device, 32, out);
    for (let i = 0; i < 3; i++) frame(device, bloom, smallInput, smallOutput);
    expect(bloom.bindGroupBuilds).toBe(2);

    const otherInput = target(device, 32, sample).createView();
    frame(device, bloom, otherInput, smallOutput);
    frame(device, bloom, otherInput, smallOutput);
    expect(bloom.bindGroupBuilds).toBe(3);

    await device.queue.onSubmittedWorkDone();
    expect((await device.popErrorScope())?.message ?? null).toBeNull();
    bloom.destroy();
  });
});
