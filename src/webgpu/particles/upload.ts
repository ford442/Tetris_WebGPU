import { PARTICLE_STRIDE_BYTES, PARTICLE_STRIDE_FLOATS } from './layout.js';

/** The CPU-side staging the emitter fills during a frame (see ParticleEmitter). */
export interface PendingParticleUploads {
  readonly pendingUploads: Float32Array;
  readonly pendingUploadIndices: Uint32Array;
  readonly pendingUploadCount: number;
}

/**
 * Visit the staged particles as runs whose slots are consecutive in the storage buffer. The emitter
 * hands out slots round-robin, so a frame's emits are one run (two when the ring wraps); each run is
 * one `writeBuffer` instead of one per particle. Runs are visited in emit order, so a slot written
 * twice in one frame (more emits than slots) still ends with the later particle.
 */
export function forEachParticleRun(
  pending: PendingParticleUploads,
  visit: (firstSlot: number, firstStaged: number, count: number) => void,
): void {
  const indices = pending.pendingUploadIndices;
  const total = pending.pendingUploadCount;
  let start = 0;
  while (start < total) {
    const firstSlot = indices[start] ?? 0;
    let end = start + 1;
    while (end < total && indices[end] === firstSlot + (end - start)) end++;
    visit(firstSlot, start, end - start);
    start = end;
  }
}

/** Upload the staged particles to the storage buffer: one write per contiguous run, no allocation. */
export function uploadPendingParticles(queue: GPUQueue, storage: GPUBuffer, pending: PendingParticleUploads): number {
  let writes = 0;
  forEachParticleRun(pending, (firstSlot, firstStaged, count) => {
    // TypedArray form: dataOffset and size are in elements, so no subarray view is created.
    queue.writeBuffer(
      storage,
      firstSlot * PARTICLE_STRIDE_BYTES,
      pending.pendingUploads,
      firstStaged * PARTICLE_STRIDE_FLOATS,
      count * PARTICLE_STRIDE_FLOATS,
    );
    writes++;
  });
  return writes;
}
