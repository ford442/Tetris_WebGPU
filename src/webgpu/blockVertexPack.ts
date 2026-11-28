/**
 * Packing one block's `VertexUniforms` (view-projection, model, normal matrices + vertex colour)
 * into the shared batch buffer, at the offsets the WGSL struct really has
 * (`blockVertexLayout()`, derived from vertex.wgsl) and the device's uniform-offset alignment.
 *
 * Five call sites used to repeat `set(.., at + 16)`, `set(.., at + 32)`, `set(.., at + 48)` and a
 * twelve-line "clear padding" block by hand, and a sixth (the versus garbage telegraph) packed a
 * different, wrong shape at a stride of 36 floats — so only its first row landed in the slot its
 * bind group reads.
 */
import { BLOCK_VERTEX_UNIFORM_STRIDE, blockVertexLayout } from './shaders/block/uniforms.js';

/** Floats between two blocks in the batch buffer (one dynamic-offset slot). */
export const BLOCK_VERTEX_STRIDE_FLOATS = BLOCK_VERTEX_UNIFORM_STRIDE / 4;

/** Write one block's vertex uniforms at float offset `at` of `batch`. Allocation-free. */
export function packBlockVertexUniforms(
  batch: Float32Array,
  at: number,
  viewProjection: ArrayLike<number>,
  model: ArrayLike<number>,
  normal: ArrayLike<number>,
  color: ArrayLike<number>,
): void {
  const o = blockVertexLayout().floatOffsets;
  batch.set(viewProjection, at + o.viewProjectionMatrix);
  batch.set(model, at + o.modelMatrix);
  batch.set(normal, at + o.normalMatrix);
  batch.set(color, at + o.colorVertex);
}
