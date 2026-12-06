import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { listShippedFiles } from '../scripts/build-budget-lib.mjs';

describe('build budget file listing', () => {
  let dir = '';
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('walks nested dist/ directories, skipping video and source maps', () => {
    dir = mkdtempSync(join(tmpdir(), 'budget-'));
    mkdirSync(join(dir, 'assets', 'deep'), { recursive: true });
    mkdirSync(join(dir, 'assets', 'video'), { recursive: true });
    writeFileSync(join(dir, 'index.html'), 'a'.repeat(10));
    writeFileSync(join(dir, 'assets', 'EmscriptenView-x.js'), 'b'.repeat(20));
    writeFileSync(join(dir, 'assets', 'deep', 'c.js'), 'c'.repeat(30));
    writeFileSync(join(dir, 'assets', 'c.js.map'), 'ignored');
    writeFileSync(join(dir, 'assets', 'video', 'bg.mp4'), 'ignored');

    const files = listShippedFiles(dir).sort((x, y) => x.path < y.path ? -1 : 1);
    expect(files).toEqual([
      { path: 'assets/EmscriptenView-x.js', bytes: 20 },
      { path: 'assets/deep/c.js', bytes: 30 },
      { path: 'index.html', bytes: 10 },
    ]);
  });
});
