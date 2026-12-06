/**
 * Service-worker build helpers, split out of generate-sw.mjs so tests can use a fixture dist/.
 *
 * The build id MUST hash file *contents* (not just URLs): precached URLs are served cache-first,
 * so a changed `release.wasm` / `block-material.json` behind an unchanged URL list would
 * otherwise yield a byte-identical sw.js and returning players would keep the stale file.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** Files never precached: the worker itself, its manifest, source maps, and video. */
export function isPrecacheExcluded(rel) {
  return (
    rel === 'sw.js' ||
    rel === 'sw-build.json' ||
    rel.endsWith('.map') ||
    rel.startsWith('assets/video/')
  );
}

/** @returns {string[]} sorted dist-relative POSIX paths */
export function walkDist(dir, prefix = '') {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir)) {
    const rel = prefix ? `${prefix}/${name}` : name;
    const full = path.join(dir, name);
    if (fs.statSync(full).isDirectory()) out.push(...walkDist(full, rel));
    else if (!isPrecacheExcluded(rel)) out.push(rel);
  }
  return out.sort();
}

/**
 * sha256 over every precached path AND its bytes → 12 hex chars.
 * @param {string} distDir
 * @param {string[]} relPaths dist-relative paths (any order)
 */
export function computeBuildId(distDir, relPaths) {
  const hash = crypto.createHash('sha256');
  for (const rel of [...relPaths].sort()) {
    hash.update(`${rel}\0`);
    hash.update(fs.readFileSync(path.join(distDir, rel)));
    hash.update('\0');
  }
  return hash.digest('hex').slice(0, 12);
}

/** Stamp the build id into index.html so `window.webgpuProbe` and the UI can report it. */
export function stampBuildId(html, buildId) {
  const tag = `<meta name="build-id" content="${buildId}">`;
  if (/<meta name="build-id"/.test(html)) {
    return html.replace(/<meta name="build-id"[^>]*>/, tag);
  }
  return html.replace(/<head>/i, `<head>\n    ${tag}`);
}
