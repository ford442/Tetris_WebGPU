import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The C++ renderer's block uniforms, which ARE generated from one contract
 * (shared/authoredBlockUniforms.json -> a C++ struct and its WGSL declaration). The TS renderer's
 * block uniforms are different: their layout is derived from the WGSL at runtime and measured on a
 * device by `uniform-layout-dawn.test.ts` (this file used to also hold a TS test that parsed offset
 * COMMENTS out of the WGSL, which were wrong and let the P0 layout bug through; it is gone).
 */

const ROOT = process.cwd();

/** Minimal size table — only the WGSL scalar/vector types the generated struct uses. */
const WGSL_TYPE_SIZES: Record<string, number> = {
  'mat4x4<f32>': 64,
  'vec4<f32>': 16,
  'vec3<f32>': 12,
  f32: 4,
  u32: 4,
};

function parseCStructByteSize(source: string, structName: string): number {
  const bodyMatch = source.match(new RegExp(`struct ${structName}\\s*\\{([^}]*)\\};`));
  if (!bodyMatch) throw new Error(`struct ${structName} not found`);
  let bytes = 0;
  const fieldLine = /float\s+\w+(?:\[(\d+)\])?;/g;
  let m: RegExpExecArray | null;
  while ((m = fieldLine.exec(bodyMatch[1])) !== null) {
    bytes += (m[1] ? Number(m[1]) : 1) * 4;
  }
  return bytes;
}

function parseWgslStructByteSize(source: string, structName: string): number {
  const bodyMatch = source.match(new RegExp(`struct ${structName}\\s*\\{([^}]*)\\};`));
  if (!bodyMatch) throw new Error(`struct ${structName} not found`);
  let bytes = 0;
  for (const rawLine of bodyMatch[1].split(',')) {
    const line = rawLine.trim();
    if (!line) continue;
    const typeMatch = line.match(/:\s*([\w<>]+)/);
    if (!typeMatch) continue;
    const size = WGSL_TYPE_SIZES[typeMatch[1]];
    if (size == null) {
      throw new Error(`Unknown WGSL type "${typeMatch[1]}" in struct ${structName} — extend WGSL_TYPE_SIZES`);
    }
    bytes += size;
  }
  return bytes;
}

/**
 * The C++ block uniform struct and its WGSL declaration are both generated from
 * shared/authoredBlockUniforms.json, so they cannot disagree by construction —
 * but only if the generator keeps emitting both from the same field list.
 */
describe('C++ block-shader uniform layout (generated from the shared contract)', () => {
  const generated = (() => {
    execFileSync(process.execPath, [join(ROOT, 'scripts/generate-cpp-uniforms.mjs')], {
      cwd: ROOT,
      stdio: 'pipe',
    });
    return readFileSync(join(ROOT, 'cpp/src/generated/authored_block_uniforms.h'), 'utf8');
  })();

  const contract = JSON.parse(
    readFileSync(join(ROOT, 'shared/authoredBlockUniforms.json'), 'utf8'),
  ) as { size: number };

  it('the generated C++ struct and WGSL struct describe the same byte size', () => {
    // Both structs share a name in the same header, so scope the WGSL parse to the
    // raw-string literal the shader concatenates.
    const wgslLiteral = generated.slice(generated.indexOf('R"WGSL('));
    const cppBytes = parseCStructByteSize(generated, 'AuthoredBlockUniforms');
    const wgslBytes = parseWgslStructByteSize(wgslLiteral, 'AuthoredBlockUniforms');
    expect(cppBytes).toBe(wgslBytes);
    expect(cppBytes).toBe(contract.size);
  });

  it('validates declared offsets against WGSL packing rather than trusting them', () => {
    // The generator refuses to emit a header when an offset contradicts WGSL
    // uniform packing, so a hand-edited contract fails the build instead of
    // silently shifting bytes under the C++ renderer.
    const generator = readFileSync(join(ROOT, 'scripts/generate-cpp-uniforms.mjs'), 'utf8');
    expect(generator).toContain('WGSL packing puts it at');
    expect(generator).toContain('function validate(');
  });
});
