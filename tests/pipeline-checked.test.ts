/**
 * Pipelines that cannot fail silently (src/webgpu/pipelineChecked.ts), against a real device.
 *
 * `device.createRenderPipeline()` never throws on a bad shader — it returns an invalid pipeline and
 * the board silently draws nothing. The async variants reject; these tests pin that the rejection
 * carries the pipeline's label and Tint's message, which is what the boot probe reports.
 */

import { describe, expect, it } from 'vitest';

import {
  createComputePipelineChecked,
  createRenderPipelineChecked,
  GpuPipelineError,
} from '../src/webgpu/pipelineChecked.js';
import { acquireDawn, gpuRequired, skipMessage } from './helpers/dawn.js';

const GOOD = /* wgsl */ `
@compute @workgroup_size(1) fn cs() {}
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  var p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  return vec4f(p[i], 0.0, 1.0);
}
@fragment fn fs() -> @location(0) vec4f { return vec4f(1.0); }
`;

// The exact class of bug that shipped: a `let` that is later assigned.
const BAD_FRAGMENT = /* wgsl */ `
@fragment fn fs() -> @location(0) vec4f {
  let danger = 0.5;
  danger *= 2.0;
  return vec4f(danger);
}
`;

const dawn = await acquireDawn();
const required = gpuRequired();
if (!dawn.ok && !required) console.warn(skipMessage('pipeline-checked', dawn.reason));

describe.skipIf(!dawn.ok && !required)('createRender/ComputePipelineChecked', () => {
  it('has an adapter (required when TETRIS_REQUIRE_GPU=1)', () => {
    if (!dawn.ok) throw new Error(`TETRIS_REQUIRE_GPU=1 but no adapter: ${dawn.reason}`);
  });

  it('resolves a valid render pipeline', async () => {
    if (!dawn.ok) return;
    const { device } = dawn.gpu;
    const module = device.createShaderModule({ code: GOOD });
    const pipeline = await createRenderPipelineChecked(device, {
      label: 'good',
      layout: 'auto',
      vertex: { module, entryPoint: 'vs' },
      fragment: { module, entryPoint: 'fs', targets: [{ format: 'rgba8unorm' }] },
    });
    expect(pipeline).toBeTruthy();
  });

  it('rejects a render pipeline whose shader does not compile, naming the pipeline and Tint\'s error', async () => {
    if (!dawn.ok) return;
    const { device } = dawn.gpu;
    const vs = device.createShaderModule({ code: GOOD });
    const fs = device.createShaderModule({ code: BAD_FRAGMENT });
    const result = await createRenderPipelineChecked(device, {
      label: 'main pipeline',
      layout: 'auto',
      vertex: { module: vs, entryPoint: 'vs' },
      fragment: { module: fs, entryPoint: 'fs', targets: [{ format: 'rgba8unorm' }] },
    }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(result).toBeInstanceOf(GpuPipelineError);
    const err = result as GpuPipelineError;
    expect(err.label).toBe('main pipeline');
    expect(err.kind).toBe('render');
    expect(err.message).toContain('render pipeline "main pipeline" rejected');
    // Not just "[Invalid ShaderModule] is invalid due to a previous error": the shader's own error, with
    // its position, so the probe reason and the overlay say what to fix.
    expect(err.message).toContain("cannot assign to 'let danger'");
    expect(err.message).toMatch(/fragment shader \d+:\d+:/);
    // One line: it ends up in window.webgpuProbe.reason and the overlay.
    expect(err.message).not.toContain('\n');
  });

  it('rejects a compute pipeline with a missing entry point', async () => {
    if (!dawn.ok) return;
    const { device } = dawn.gpu;
    const module = device.createShaderModule({ code: GOOD });
    const result = await createComputePipelineChecked(device, {
      label: 'particle compute pipeline',
      layout: 'auto',
      compute: { module, entryPoint: 'nope' },
    }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(result).toBeInstanceOf(GpuPipelineError);
    expect((result as GpuPipelineError).kind).toBe('compute');
    expect((result as GpuPipelineError).message).toContain('particle compute pipeline');
  });

  it('the sync API would have returned an "ok" pipeline for the same bad shader (why this exists)', async () => {
    if (!dawn.ok) return;
    const { device } = dawn.gpu;
    const vs = device.createShaderModule({ code: GOOD });
    const fs = device.createShaderModule({ code: BAD_FRAGMENT });
    device.pushErrorScope('validation');
    const syncPipeline = device.createRenderPipeline({
      layout: 'auto',
      vertex: { module: vs, entryPoint: 'vs' },
      fragment: { module: fs, entryPoint: 'fs', targets: [{ format: 'rgba8unorm' }] },
    });
    const scoped = await device.popErrorScope();
    expect(syncPipeline).toBeTruthy(); // no throw, no rejection: an invalid object
    expect(scoped).toBeTruthy(); // only the error scope knew
  });
});
