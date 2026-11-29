/**
 * GPU pass timers: `timestampWrites` on pass descriptors, never `pass.writeTimestamp()`.
 *
 * The regression this pins: `writeTimestamp()` on a pass encoder needs the experimental
 * `chromium-experimental-timestamp-query-inside-passes` feature, which we do not request (we only
 * request `timestamp-query`). Stock Chrome throws on the first frame, and since the controller
 * renders before it steps the rules, not one tick ever ran.
 *
 * Three layers:
 *   1. a source ratchet: nothing under `src/` may call `.writeTimestamp(`;
 *   2. the descriptor contract on a fake device (disabled path, cached objects, index layout);
 *   3. a real frame's worth of passes on a Dawn device that HAS `timestamp-query`, with a
 *      validation error scope around it, resolved and read back through `GpuPassTimers`.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { GpuPassTimers, PASS_TIMER_REGIONS } from '../src/webgpu/gpuPassTimers.js';
import { acquireDawnWithFeatures, gpuRequired, skipMessage } from './helpers/dawn.js';

const SRC = join(__dirname, '..', 'src');

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) sourceFiles(full, out);
    else if (/\.(ts|wgsl)$/.test(name)) out.push(full);
  }
  return out;
}

/** Code with `//` and block comments removed, so prose that names the API does not trip the ratchet. */
function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

describe('no pass-encoder writeTimestamp()', () => {
  it('src/ never calls writeTimestamp (it needs a feature we do not request)', () => {
    const offenders = sourceFiles(SRC).filter((f) => /\bwriteTimestamp\s*\(/.test(stripComments(readFileSync(f, 'utf8'))));
    expect(offenders).toEqual([]);
  });

  it('the old beginRegion/endRegion API is gone', () => {
    const offenders = sourceFiles(SRC).filter((f) => /\b(beginRegion|endRegion)\s*\(/.test(stripComments(readFileSync(f, 'utf8'))));
    expect(offenders).toEqual([]);
  });
});

interface FakeQuerySet {
  type: string;
  count: number;
}

function fakeDevice(features: string[]): GPUDevice {
  const buffer = () => ({ mapAsync: async () => undefined, getMappedRange: () => new ArrayBuffer(256), unmap: () => undefined });
  return {
    features: new Set(features),
    createQuerySet: (d: FakeQuerySet) => ({ ...d }),
    createBuffer: buffer,
  } as unknown as GPUDevice;
}

describe('descriptor contract (fake device)', () => {
  it('is fully inert without timestamp-query', () => {
    const timers = new GpuPassTimers(fakeDevice([]));
    expect(timers.enabled).toBe(false);
    for (const r of PASS_TIMER_REGIONS) {
      expect(timers.passWrites(r)).toBeUndefined();
      expect(timers.startWrites(r)).toBeUndefined();
      expect(timers.endWrites(r)).toBeUndefined();
    }
    const encoder = { resolveQuerySet: () => { throw new Error('must not resolve'); } } as unknown as GPUCommandEncoder;
    timers.encodeResolve(encoder);
    expect(timers.snapshot()).toMatchObject({ enabled: false, frameMs: 0 });
  });

  it('gives every region a disjoint begin/end query pair inside the query set', () => {
    const timers = new GpuPassTimers(fakeDevice(['timestamp-query']));
    const used = new Set<number>();
    for (const r of PASS_TIMER_REGIONS) {
      const w = timers.passWrites(r)!;
      expect(w.beginningOfPassWriteIndex).toBeDefined();
      expect(w.endOfPassWriteIndex).toBeDefined();
      expect(w.beginningOfPassWriteIndex).not.toBe(w.endOfPassWriteIndex);
      for (const idx of [w.beginningOfPassWriteIndex!, w.endOfPassWriteIndex!]) {
        expect(idx).toBeGreaterThanOrEqual(0);
        expect(idx).toBeLessThan(PASS_TIMER_REGIONS.length * 2);
        expect(used.has(idx), `query ${idx} reused by ${r}`).toBe(false);
        used.add(idx);
      }
    }
  });

  it('start/end writes stamp one side of the same pair (multi-pass regions like bloom)', () => {
    const timers = new GpuPassTimers(fakeDevice(['timestamp-query']));
    const whole = timers.passWrites('bloom')!;
    const start = timers.startWrites('bloom')!;
    const end = timers.endWrites('bloom')!;
    expect(start.beginningOfPassWriteIndex).toBe(whole.beginningOfPassWriteIndex);
    expect(start.endOfPassWriteIndex).toBeUndefined();
    expect(end.endOfPassWriteIndex).toBe(whole.endOfPassWriteIndex);
    expect(end.beginningOfPassWriteIndex).toBeUndefined();
    expect(start.querySet).toBe(whole.querySet);
  });

  it('hands out the same cached objects every frame (no per-frame allocation)', () => {
    const timers = new GpuPassTimers(fakeDevice(['timestamp-query']));
    expect(timers.passWrites('mainPass')).toBe(timers.passWrites('mainPass'));
    expect(timers.snapshot()).toBe(timers.snapshot());
  });

  it('times the board and particle draw as ONE region: they share a render pass', () => {
    expect(PASS_TIMER_REGIONS).toContain('mainPass');
    expect(PASS_TIMER_REGIONS).not.toContain('particleDraw');
    expect(PASS_TIMER_REGIONS).not.toContain('mainBlocks');
  });
});

const dawn = await acquireDawnWithFeatures(['timestamp-query']);
const required = gpuRequired();
if (!dawn.ok) console.warn(skipMessage('gpu-pass-timers', dawn.reason));
else console.info(`[gpu-pass-timers] ${dawn.gpu.description}`);

const TRIVIAL = /* wgsl */ `
@compute @workgroup_size(1) fn cs() {}
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  var p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  return vec4f(p[i], 0.0, 1.0);
}
@fragment fn fs() -> @location(0) vec4f { return vec4f(1.0, 0.5, 0.25, 1.0); }
`;

// `describe.skipIf` without the "required" escape hatch: a software adapter that simply lacks
// `timestamp-query` is not a missing adapter, and the descriptor contract above already ran.
describe.skipIf(!dawn.ok && !required)('real device with timestamp-query', () => {
  it('has a timestamp-query device (required when TETRIS_REQUIRE_GPU=1)', () => {
    if (!dawn.ok) throw new Error(`TETRIS_REQUIRE_GPU=1 but no timestamp-query device: ${dawn.reason}`);
  });

  it('encodes a frame of timed passes with no validation error, then resolves and reads back', async () => {
    if (!dawn.ok) return;
    const { device } = dawn.gpu;
    const timers = new GpuPassTimers(device);
    expect(timers.enabled).toBe(true);

    const module = device.createShaderModule({ code: TRIVIAL });
    const computePipeline = device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'cs' } });
    const renderPipeline = device.createRenderPipeline({
      layout: 'auto',
      vertex: { module, entryPoint: 'vs' },
      fragment: { module, entryPoint: 'fs', targets: [{ format: 'rgba8unorm' }] },
    });
    const target = device.createTexture({
      size: [8, 8],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    const targetView = target.createView();

    const drawPass = (encoder: GPUCommandEncoder, timestampWrites: GPURenderPassTimestampWrites | undefined) => {
      const pass = encoder.beginRenderPass({
        colorAttachments: [{ view: targetView, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 } }],
        timestampWrites,
      });
      pass.setPipeline(renderPipeline);
      pass.draw(3);
      pass.end();
    };

    device.pushErrorScope('validation');
    // resolveInterval is 2, so frame 1 skips the resolve and frame 2 performs it.
    for (let frame = 0; frame < 4; frame++) {
      const encoder = device.createCommandEncoder();

      // particleCompute / dissolveCompute: compute passes that ARE the region.
      for (const region of ['particleCompute', 'dissolveCompute'] as const) {
        const cp = encoder.beginComputePass({ timestampWrites: timers.passWrites(region) });
        cp.setPipeline(computePipeline);
        cp.dispatchWorkgroups(1);
        cp.end();
      }
      // mainPass and postProcess: render passes that ARE the region.
      drawPass(encoder, timers.passWrites('mainPass'));
      drawPass(encoder, timers.passWrites('postProcess'));
      // bloom: several passes; start on the first, end on the last, none in between.
      drawPass(encoder, timers.startWrites('bloom'));
      drawPass(encoder, undefined);
      drawPass(encoder, timers.endWrites('bloom'));

      timers.encodeResolve(encoder);
      device.queue.submit([encoder.finish()]);
      await timers.afterSubmit();
    }
    const error = await device.popErrorScope();
    expect(error?.message).toBeUndefined();

    expect(timers.completedReadbacks).toBeGreaterThanOrEqual(1);
    const snap = timers.snapshot();
    expect(snap.enabled).toBe(true);
    expect(Number.isFinite(snap.frameMs)).toBe(true);
    expect(snap.frameMs).toBeGreaterThanOrEqual(0);
    for (const r of PASS_TIMER_REGIONS) {
      expect(Number.isFinite(snap.regions[r]), r).toBe(true);
      expect(snap.regions[r], r).toBeGreaterThanOrEqual(0);
    }
  });

  it('a pass-level timestamp is legal where an in-pass writeTimestamp is not', async () => {
    if (!dawn.ok) return;
    const { device } = dawn.gpu;
    const timers = new GpuPassTimers(device);
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass({ timestampWrites: timers.passWrites('particleCompute') });
    // The old code path: stock Chrome rejects this method, so it must not exist to call here either.
    expect((pass as unknown as { writeTimestamp?: unknown }).writeTimestamp).toBeUndefined();
    pass.end();
    device.queue.submit([encoder.finish()]);
  });
});
