#!/usr/bin/env node
/** Enforce the shipped non-video asset budget after `vite build`. */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const BUDGET_BYTES = 4 * 1024 * 1024;

function listShippedFiles(dir, prefix = '') {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) return listShippedFiles(path.join(dir, entry.name), relative);
    if (relative.startsWith('assets/video/') || relative.endsWith('.map')) return [];
    return [{ path: relative, bytes: fs.statSync(path.join(dir, relative)).size }];
  });
}

if (!fs.existsSync(DIST)) {
  console.error('[build-budget] dist/ missing; run npm run build first');
  process.exit(1);
}

const files = listShippedFiles(DIST);
const total = files.reduce((sum, file) => sum + file.bytes, 0);
const sourcePng = path.join(DIST, 'block.png');

if (fs.existsSync(sourcePng)) {
  console.error('[build-budget] authoring-only public/block.png must not ship');
  process.exit(1);
}
if (total > BUDGET_BYTES) {
  console.error(`[build-budget] ${total} bytes exceeds ${BUDGET_BYTES} byte budget`);
  for (const file of files.sort((a, b) => b.bytes - a.bytes).slice(0, 10)) {
    console.error(`  ${file.bytes}  ${file.path}`);
  }
  process.exit(1);
}
console.log(`[build-budget] ${total}/${BUDGET_BYTES} bytes (video assets excluded)`);
