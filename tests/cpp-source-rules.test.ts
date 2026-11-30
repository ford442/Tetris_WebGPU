/**
 * Rules for cpp/src that a compiler will not enforce. Each one is a bug that shipped.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

import { describe, expect, it } from 'vitest';

const ROOT = process.cwd();
const SRC = join(ROOT, 'cpp/src');

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (relative(SRC, p).startsWith('generated')) return [];
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

const sources = walk(SRC).filter((p) => /\.(cpp|h)$/.test(p));
const read = (p: string): string => readFileSync(p, 'utf8');

describe('cpp/src rules', () => {
  it('has sources to check', () => {
    expect(sources.length).toBeGreaterThan(10);
  });

  it('never zero-initialises a C WGPU descriptor (`WGPUXDescriptor d = {}`)', () => {
    // A zeroed C descriptor is not a default one: sampleCount = 0 and maxAnisotropy = 0 are validation
    // errors ("The sample count (0) of the texture is not supported"). Use the wgpu:: C++ structs (defaults
    // built in) or start from the WGPU_*_INIT macro.
    const offenders: string[] = [];
    for (const file of sources) {
      read(file).split('\n').forEach((line, i) => {
        if (/\bWGPU\w*(Descriptor|State|Layout|Entry|Configuration|Attachment)\b[^;=]*=\s*\{\s*\}\s*;/.test(line)) {
          offenders.push(`${relative(ROOT, file)}:${i + 1}: ${line.trim()}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });

  it('keeps the GPU code on the RAII wgpu:: bindings (no manual wgpu*Release)', () => {
    const offenders = sources.filter((f) => /\bwgpu\w+Release\s*\(/.test(read(f))).map((f) => relative(ROOT, f));
    expect(offenders).toEqual([]);
  });

  it('never calls wgpuSurfacePresent / Surface::Present (emdawnwebgpu aborts on it; canvases present implicitly)', () => {
    const offenders = sources
      .filter((f) => /wgpuSurfacePresent\s*\(|\bsurface\.Present\s*\(/.test(read(f).replace(/\/\/[^\n]*/g, '')))
      .map((f) => relative(ROOT, f));
    expect(offenders).toEqual([]);
  });

  it('passes the surface a CSS selector derived from the canvas id, never the bare id', () => {
    const context = read(join(SRC, 'gpu/context.cpp'));
    expect(context).toContain('css_selector_for_canvas_id(');
    expect(context).not.toMatch(/selector\s*=\s*ctx->canvas_id/);
  });

  it('keeps every file under the 1000-line repo limit', () => {
    const tooLong = sources
      .map((f) => [relative(ROOT, f), read(f).split('\n').length] as const)
      .filter(([, n]) => n > 1000);
    expect(tooLong).toEqual([]);
  });

  it('has no mutable global GPU state outside the one owning handle in gpu_renderer.cpp', () => {
    const offenders: string[] = [];
    for (const file of sources.filter((f) => f.includes('/gpu/'))) {
      read(file).split('\n').forEach((line, i) => {
        if (/^\s*static\s+(?!constexpr|const\b|inline\b)[\w:<>]+\s+g_\w+/.test(line)) {
          offenders.push(`${relative(ROOT, file)}:${i + 1}: ${line.trim()}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });
});
