/**
 * A uniform block whose byte layout is DERIVED FROM ITS WGSL, never written down twice.
 *
 * The bug this exists to make impossible: the block fragment struct documented `glassParams` as
 * "120-127" when a struct of four f32 is 16 bytes, so ten members read 16 bytes later than the CPU
 * wrote them (IBL and glass refraction silently off) and the buffer was 16 bytes smaller than the
 * struct (a validation error on the first draw). The background and grid/particle structs had the
 * same class of mistake (a `vec3f` followed by an `f32` packs the scalar into the vec3's tail; a
 * `vec2f` after an `f32` rounds up to 8). Nothing noticed because the only test parsed the comments.
 *
 * So: the layout comes from {@link https://github.com/greggman/webgpu-utils webgpu-utils}, which
 * implements the WGSL layout rules; the CPU writes members by NAME through typed-array views onto
 * ONE `ArrayBuffer`; and a frame ends in ONE `queue.writeBuffer` per block (no per-field uploads, no
 * per-frame allocation). `tests/uniform-layout-dawn.test.ts` closes the loop on a real device by
 * having the shader read every member back.
 *
 * The field list is passed in and checked against the WGSL in BOTH directions at construction, so
 * adding a member to the shader without teaching the CPU about it (or the reverse) throws at boot
 * instead of reading zeros. Members whose name starts with `_` are padding: never written.
 */

import { makeShaderDataDefinitions, makeStructuredView, type StructDefinition } from 'webgpu-utils';

export type UniformViews<F extends string, U extends F = never> = {
  readonly [K in F]: K extends U ? Uint32Array : Float32Array;
};

export interface UniformBlockOptions<F extends string> {
  /** For error messages and as the GPU buffer label. */
  label: string;
  /** WGSL source that declares `structName` (and any struct it nests). Only parsed, never compiled here. */
  wgsl: string;
  structName: string;
  /** Every non-padding member the CPU writes. Must equal the struct's members (minus `_*` padding). */
  fields: readonly F[];
}

/**
 * `makeShaderDataDefinitions` reads `GPUShaderStage` for entry-point reflection even when the source
 * has no entry points. That global only exists where WebGPU does, and this module is reachable on
 * the WebGL2 fallback path and in plain Node. The values are fixed by the spec, so provide them for
 * the duration of the call and take them away again: no permanent global, no feature-detection
 * (`typeof GPUShaderStage`) elsewhere changes its answer.
 */
function reflectWgsl(wgsl: string): ReturnType<typeof makeShaderDataDefinitions> {
  const g = globalThis as { GPUShaderStage?: unknown };
  const provided = g.GPUShaderStage === undefined;
  if (provided) g.GPUShaderStage = { VERTEX: 0x1, FRAGMENT: 0x2, COMPUTE: 0x4 };
  try {
    return makeShaderDataDefinitions(wgsl);
  } finally {
    if (provided) delete g.GPUShaderStage;
  }
}

export class UniformBlock<F extends string, U extends F = never> {
  readonly label: string;
  /** The struct's size in bytes: what the GPU buffer must be at least (its `minBindingSize`). */
  readonly size: number;
  /** The CPU copy; `upload()` writes all of it. */
  readonly arrayBuffer: ArrayBuffer;
  /** Member name -> typed view onto {@link arrayBuffer}. Write `views.time[0] = t`. */
  readonly views: UniformViews<F, U>;
  /** Member name -> byte offset, as the WGSL layout rules place it. */
  readonly offsets: Readonly<Record<F, number>>;
  /** The reflected struct, for tests that walk every leaf. */
  readonly definition: StructDefinition;

  constructor(options: UniformBlockOptions<F>) {
    const { label, wgsl, structName, fields } = options;
    this.label = label;

    const definition = reflectWgsl(wgsl).structs[structName];
    if (!definition) throw new Error(`${label}: WGSL declares no struct "${structName}"`);
    this.definition = definition;
    this.size = definition.size;

    const members = Object.keys(definition.fields);
    const real = members.filter((m) => !m.startsWith('_'));
    const missingInWgsl = fields.filter((f) => !members.includes(f));
    const missingInCpu = real.filter((m) => !(fields as readonly string[]).includes(m));
    if (missingInWgsl.length > 0 || missingInCpu.length > 0) {
      throw new Error(
        `${label}: CPU field list and WGSL struct "${structName}" disagree` +
          (missingInWgsl.length ? `; not in WGSL: ${missingInWgsl.join(', ')}` : '') +
          (missingInCpu.length ? `; not written by the CPU: ${missingInCpu.join(', ')}` : ''),
      );
    }

    const view = makeStructuredView(definition);
    this.arrayBuffer = view.arrayBuffer;
    this.views = view.views as unknown as UniformViews<F, U>;

    const offsets = {} as Record<F, number>;
    for (const f of fields) offsets[f] = definition.fields[f]!.offset;
    this.offsets = offsets;
  }

  /** The one upload: the whole struct, once per frame. */
  upload(queue: GPUQueue, buffer: GPUBuffer): void {
    queue.writeBuffer(buffer, 0, this.arrayBuffer);
  }

  /** Create the GPU buffer for this block, sized to the struct (never a separately-kept number). */
  createBuffer(device: GPUDevice, label: string = this.label): GPUBuffer {
    return device.createBuffer({
      label,
      size: this.size,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
  }
}
