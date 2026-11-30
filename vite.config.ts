import { createHash } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import { resolveBase } from './scripts/lib/viteBase.mjs';

/** Content hash for the production tile — busts browser/CDN cache after edits. */
function blockTextureCacheKey(): string {
  try {
    const buf = readFileSync('public/block-tile.webp');
    return createHash('md5').update(buf).digest('hex').slice(0, 8);
  } catch {
    return 'missing';
  }
}

export default defineConfig({
  // VITE_BASE overrides; default '/tetris-webgpu/' (Pages) in production, '/' in dev.
  // Desktop/Tauri and non-Pages hosts: VITE_BASE=./ (see scripts/lib/viteBase.mjs).
  base: resolveBase(),
  define: {
    __BLOCK_TEXTURE_CACHE_KEY__: JSON.stringify(blockTextureCacheKey()),
  },
  server: {
    allowedHosts: ['code.noahcohn.com', 'localhost'],
  },
  plugins: [{
    name: 'omit-block-authoring-atlas',
    closeBundle() {
      const authoringPng = resolve('dist/block.png');
      if (existsSync(authoringPng)) rmSync(authoringPng);
    },
  }],
  build: {
    target: 'es2022',
    sourcemap: 'hidden',
  },
});
