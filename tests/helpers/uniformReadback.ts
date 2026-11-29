/**
 * Measure a uniform struct's layout the way the shader sees it.
 *
 * Given the WGSL text of a struct and its reflected definition, build a compute shader that declares
 * the SAME struct as `var<uniform>` and copies every leaf member (each f32 / u32 / i32, each vector
 * component, each matrix element, each array element) into a storage buffer as raw bits. Fill the
 * uniform buffer with a distinct value per leaf, run it on a real device, and the bits that come back
 * say which bytes the shader actually read for each member — independent of how any CPU table
 * computed its offsets, and independent of any comment.
 *
 * This is the test the old `block-uniform-layout.test.ts` was not: it parsed the offset COMMENTS in
 * the WGSL, which were wrong, and passed.
 */

import type { StructDefinition, TypeDefinition } from 'webgpu-utils';

import { readBuffer } from './dawn.js';

export type LeafKind = 'f32' | 'u32' | 'i32';

export interface Leaf {
  /** Dotted path, e.g. `u.columnHeights[7]`. */
  path: string;
  /** Top-level member this leaf belongs to. */
  member: string;
  /** WGSL expression that reads it, e.g. `u.columnHeights[1].w`. */
  expr: string;
  /** Where the CPU layout says it lives. */
  byteOffset: number;
  kind: LeafKind;
}

const SCALAR = /^(f32|u32|i32)$/;
const VEC = /^vec([234])(?:<(f32|u32|i32)>|([fui]))$/;
const MAT = /^mat([234])x([234])(?:<f32>|f)$/;

function kindOfSuffix(s: string | undefined): LeafKind {
  if (s === 'u') return 'u32';
  if (s === 'i') return 'i32';
  return 'f32';
}

function walk(
  type: TypeDefinition,
  expr: string,
  path: string,
  member: string,
  offset: number,
  out: Leaf[],
): void {
  const t = type as TypeDefinition & {
    type?: string;
    fields?: Record<string, { offset: number; type: TypeDefinition }>;
    elementType?: TypeDefinition;
    numElements?: number;
  };

  if (t.fields) {
    for (const [name, f] of Object.entries(t.fields)) {
      walk(f.type, `${expr}.${name}`, `${path}.${name}`, member, offset + f.offset, out);
    }
    return;
  }

  if (t.elementType && t.numElements !== undefined) {
    // webgpu-utils reports the stride the *array type* has; a uniform array's stride must be a
    // multiple of 16, which the shader compile enforces (and this test would then fail to build).
    const stride = t.size / t.numElements;
    for (let i = 0; i < t.numElements; i++) {
      walk(t.elementType, `${expr}[${i}]`, `${path}[${i}]`, member, offset + i * stride, out);
    }
    return;
  }

  const name = t.type ?? '';
  if (SCALAR.test(name)) {
    out.push({ path, member, expr, byteOffset: offset, kind: name as LeafKind });
    return;
  }
  const vec = VEC.exec(name);
  if (vec) {
    const n = Number(vec[1]);
    const kind = vec[2] ? (vec[2] as LeafKind) : kindOfSuffix(vec[3]);
    for (let c = 0; c < n; c++) {
      out.push({ path: `${path}.${'xyzw'[c]}`, member, expr: `${expr}.${'xyzw'[c]}`, byteOffset: offset + c * 4, kind });
    }
    return;
  }
  const mat = MAT.exec(name);
  if (mat) {
    const cols = Number(mat[1]);
    const rows = Number(mat[2]);
    // Column stride is the column vector's size rounded to its alignment: 16 for vec3/vec4 columns, 8 for vec2.
    const colStride = rows === 2 ? 8 : 16;
    for (let c = 0; c < cols; c++) {
      for (let r = 0; r < rows; r++) {
        out.push({
          path: `${path}[${c}][${r}]`,
          member,
          expr: `${expr}[${c}][${r}]`,
          byteOffset: offset + c * colStride + r * 4,
          kind: 'f32',
        });
      }
    }
    return;
  }
  throw new Error(`uniformReadback: unsupported type "${name}" at ${path} — extend enumerateLeaves`);
}

/** Every leaf of a struct, in member order, with the offset the reflected layout assigns it. */
export function enumerateLeaves(definition: StructDefinition, root = 'u'): Leaf[] {
  const out: Leaf[] = [];
  for (const [name, f] of Object.entries(definition.fields)) {
    walk(f.type, `${root}.${name}`, `${root}.${name}`, name, f.offset, out);
  }
  return out;
}

/** `struct <name> { ... };` out of a larger WGSL source (no nested braces in uniform structs). */
export function extractStruct(source: string, name: string): string {
  const m = new RegExp(`struct\\s+${name}\\s*\\{[^}]*\\}\\s*;?`).exec(source);
  if (!m) throw new Error(`uniformReadback: struct ${name} not found in source`);
  return m[0].endsWith(';') ? m[0] : `${m[0]};`;
}

/** The compute shader that reads every leaf of `u` as raw bits into `outBits`. */
export function buildReadShader(structSource: string, structName: string, leaves: readonly Leaf[]): string {
  const lines = leaves.map((l, i) => {
    const bits = l.kind === 'u32' ? l.expr : `bitcast<u32>(${l.expr})`;
    return `  outBits[${i}] = ${bits};`;
  });
  return `
${structSource}
@group(0) @binding(0) var<uniform> u : ${structName};
@group(0) @binding(1) var<storage, read_write> outBits : array<u32>;
@compute @workgroup_size(1) fn main() {
${lines.join('\n')}
}
`;
}

export interface ReadResult {
  leaves: readonly Leaf[];
  /** What the shader read for each leaf (raw 32-bit pattern), same order as `leaves`. */
  bits: Uint32Array;
  /** Validation error text from creating the module/pipeline/bind group or dispatching, else null. */
  validationError: string | null;
}

/**
 * Upload `cpuBytes` (whole struct) to a uniform buffer of `bufferSize` bytes and read every leaf
 * back through a shader that declares `structSource`. `bufferSize` defaults to the struct size;
 * pass less to prove a too-small buffer is rejected, more to model a shared (prefix-struct) buffer.
 */
export async function readStructLeaves(
  device: GPUDevice,
  structSource: string,
  structName: string,
  definition: StructDefinition,
  cpuBytes: ArrayBuffer,
  bufferSize: number = definition.size,
): Promise<ReadResult> {
  const leaves = enumerateLeaves(definition);
  const code = buildReadShader(structSource, structName, leaves);

  device.pushErrorScope('validation');
  const uniform = device.createBuffer({
    size: bufferSize,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  device.queue.writeBuffer(uniform, 0, cpuBytes, 0, Math.min(cpuBytes.byteLength, bufferSize));
  const out = device.createBuffer({
    size: Math.max(16, leaves.length * 4),
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
  });
  const module = device.createShaderModule({ label: `readback ${structName}`, code });
  const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'main' } });
  const bindGroup = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: uniform } },
      { binding: 1, resource: { buffer: out } },
    ],
  });
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginComputePass();
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, bindGroup);
  pass.dispatchWorkgroups(1);
  pass.end();
  device.queue.submit([encoder.finish()]);
  const error = await device.popErrorScope();

  let bits = new Uint32Array(leaves.length);
  if (!error) bits = new Uint32Array(await readBuffer(device, out, leaves.length * 4));
  uniform.destroy();
  out.destroy();
  return { leaves, bits, validationError: error ? error.message.split('\n')[0]! : null };
}

/**
 * Fill every leaf of `bytes` with a distinct, normal (non-denormal) value: leaf `i` gets `i + 1`
 * as an f32, or as an integer for u32/i32. Returns the bit pattern written per leaf.
 */
export function fillSentinels(bytes: ArrayBuffer, leaves: readonly Leaf[]): Uint32Array {
  const view = new DataView(bytes);
  const expected = new Uint32Array(leaves.length);
  leaves.forEach((leaf, i) => {
    const v = i + 1;
    if (leaf.kind === 'f32') view.setFloat32(leaf.byteOffset, v, true);
    else view.setUint32(leaf.byteOffset, v, true);
    expected[i] = view.getUint32(leaf.byteOffset, true);
  });
  return expected;
}

/** Leaves whose shader-read bits differ from what the CPU wrote at the layout's offset. */
export function mismatches(result: ReadResult, expected: Uint32Array): string[] {
  const bad: string[] = [];
  result.leaves.forEach((leaf, i) => {
    if (result.bits[i] !== expected[i]) {
      bad.push(`${leaf.path} @${leaf.byteOffset}: shader read 0x${result.bits[i]!.toString(16)}, CPU wrote 0x${expected[i]!.toString(16)}`);
    }
  });
  return bad;
}
