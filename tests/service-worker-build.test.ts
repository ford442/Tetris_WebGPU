import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

let dist = '';

function buildSw(): { sw: string; manifest: { buildId: string; files: string[] }; html: string } {
  const r = spawnSync('node', ['scripts/generate-sw.mjs'], {
    encoding: 'utf8',
    env: { ...process.env, TETRIS_DIST_DIR: dist, VITE_BASE: '/tetris-webgpu/' },
  });
  expect(r.status, r.stderr).toBe(0);
  return {
    sw: readFileSync(join(dist, 'sw.js'), 'utf8'),
    manifest: JSON.parse(readFileSync(join(dist, 'sw-build.json'), 'utf8')),
    html: readFileSync(join(dist, 'index.html'), 'utf8'),
  };
}

describe('generate-sw build id', () => {
  beforeEach(() => {
    dist = mkdtempSync(join(tmpdir(), 'sw-'));
    mkdirSync(join(dist, 'assets'), { recursive: true });
    writeFileSync(join(dist, 'index.html'), '<!doctype html><html><head></head><body></body></html>');
    writeFileSync(join(dist, 'release.wasm'), 'wasm-v1');
    writeFileSync(join(dist, 'block-material.json'), '{"a":1}');
    writeFileSync(join(dist, 'assets', 'app-abc.js'), 'console.log(1)');
    writeFileSync(join(dist, 'assets', 'app-abc.js.map'), 'map');
  });
  afterEach(() => rmSync(dist, { recursive: true, force: true }));

  it('changes the worker when one unhashed asset changes behind an unchanged URL list', () => {
    const first = buildSw();
    writeFileSync(join(dist, 'block-material.json'), '{"a":2}');
    // index.html was stamped by the first run; restore the pristine page so only the JSON differs.
    writeFileSync(join(dist, 'index.html'), '<!doctype html><html><head></head><body></body></html>');
    const second = buildSw();
    expect(second.manifest.files).toEqual(first.manifest.files);
    expect(second.manifest.buildId).not.toBe(first.manifest.buildId);
    expect(second.sw).not.toBe(first.sw);
  });

  it('is deterministic, excludes source maps, and stamps the id into index.html', () => {
    const first = buildSw();
    writeFileSync(join(dist, 'index.html'), '<!doctype html><html><head></head><body></body></html>');
    const second = buildSw();
    expect(second.manifest.buildId).toBe(first.manifest.buildId);
    expect(first.manifest.files.some((f) => f.endsWith('.map'))).toBe(false);
    expect(first.html).toContain(`<meta name="build-id" content="${first.manifest.buildId}">`);
  });
});

describe('release tooling guards', () => {
  it('build-cpp fails release builds on emsdk drift unless explicitly overridden', () => {
    const src = readFileSync('scripts/build-cpp.mjs', 'utf8');
    expect(src).toContain('TETRIS_ALLOW_EMSDK_DRIFT');
    expect(src).toMatch(/checkEmsdkDrift\(\);\s*\n\s*if \(WEBGPU_ENV/);
  });

  it('deploy.py no longer requires block.png and skips source maps and C++ rebuilds', () => {
    const py = readFileSync('deploy.py', 'utf8');
    expect(py).not.toMatch(/'block\.png',/);
    expect(py).toContain('sw-build.json');
    expect(py).toContain("'.map'");
    expect(py).not.toContain('build:all');
  });

  it('asbuild:debug writes only to build/', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { scripts: Record<string, string> };
    expect(pkg.scripts['asbuild:debug']).not.toContain('public/');
  });
});
