/** Particle uploads are batched into contiguous slot runs (src/webgpu/particles/upload.ts). */
import { describe, expect, it } from 'vitest';

import { forEachParticleRun, uploadPendingParticles } from '../src/webgpu/particles/upload.js';
import { PARTICLE_STRIDE_BYTES, PARTICLE_STRIDE_FLOATS } from '../src/webgpu/particles/layout.js';

function staged(slots: number[]) {
  const pendingUploads = new Float32Array(slots.length * PARTICLE_STRIDE_FLOATS);
  slots.forEach((_, i) => pendingUploads.fill(i + 1, i * PARTICLE_STRIDE_FLOATS, (i + 1) * PARTICLE_STRIDE_FLOATS));
  return { pendingUploads, pendingUploadIndices: Uint32Array.from(slots), pendingUploadCount: slots.length };
}

const runs = (slots: number[]) => {
  const out: Array<[number, number, number]> = [];
  forEachParticleRun(staged(slots), (a, b, c) => out.push([a, b, c]));
  return out;
};

describe('particle upload batching', () => {
  it('a frame of round-robin emits is one run', () => {
    expect(runs([5, 6, 7, 8])).toEqual([[5, 0, 4]]);
  });

  it('splits where the ring wraps and where slots jump', () => {
    expect(runs([98, 99, 0, 1])).toEqual([[98, 0, 2], [0, 2, 2]]);
    expect(runs([3, 4, 9])).toEqual([[3, 0, 2], [9, 2, 1]]);
  });

  it('nothing staged, nothing written', () => {
    expect(runs([])).toEqual([]);
  });

  it('writes each run once, with element offsets into the staging array (no subarray)', () => {
    const writes: unknown[][] = [];
    const queue = { writeBuffer: (...args: unknown[]) => writes.push(args) } as unknown as GPUQueue;
    const storage = {} as GPUBuffer;
    const pending = staged([10, 11, 12, 0]);
    expect(uploadPendingParticles(queue, storage, pending)).toBe(2);
    expect(writes).toEqual([
      [storage, 10 * PARTICLE_STRIDE_BYTES, pending.pendingUploads, 0, 3 * PARTICLE_STRIDE_FLOATS],
      [storage, 0, pending.pendingUploads, 3 * PARTICLE_STRIDE_FLOATS, PARTICLE_STRIDE_FLOATS],
    ]);
  });
});
