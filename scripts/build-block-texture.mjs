#!/usr/bin/env node
/**
 * Crop the authored atlas to its live tile and encode the production WebP.
 * The source PNG remains in public/ for authoring and material-contract tests;
 * Vite removes it from dist so only the cropped tile is shipped.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE = path.join(ROOT, 'public', 'block.png');
const OUTPUT = path.join(ROOT, 'public', 'block-tile.webp');
const MAX_BYTES = 1024 * 1024;
const SOURCE_CROP = { x: 0.368, y: 0.193, width: 0.247, height: 0.446, inset: 0.01 };

async function main() {
  const source = sharp(SOURCE);
  const { width, height } = await source.metadata();
  if (!width || !height) throw new Error('public/block.png has no image dimensions');

  const { x, y, width: cropWidth, height: cropHeight, inset } = SOURCE_CROP;
  const left = Math.floor(x * width + cropWidth * width * inset);
  const top = Math.floor(y * height + cropHeight * height * inset);
  const right = Math.ceil((x + cropWidth * (1 - inset)) * width);
  const bottom = Math.ceil((y + cropHeight * (1 - inset)) * height);
  const crop = { left, top, width: right - left, height: bottom - top };

  if (crop.width < 64 || crop.height < 64 || right > width || bottom > height) {
    throw new Error(`invalid authored tile crop: ${JSON.stringify(crop)} from ${width}x${height}`);
  }

  await source
    .extract(crop)
    .webp({ quality: 100, effort: 6 })
    .toFile(OUTPUT);

  const [tile, output] = await Promise.all([
    sharp(OUTPUT).metadata(),
    fs.promises.stat(OUTPUT),
  ]);
  if (tile.width !== crop.width || tile.height !== crop.height) {
    throw new Error(`generated tile dimensions differ from crop: ${tile.width}x${tile.height}`);
  }
  if (output.size > MAX_BYTES) {
    throw new Error(`generated block tile is ${output.size} bytes; budget is ${MAX_BYTES}`);
  }
  console.log(`[block-texture] ${crop.width}x${crop.height}, ${output.size} bytes`);
}

main().catch((error) => {
  console.error(`[block-texture] ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
