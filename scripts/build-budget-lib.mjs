/** Shipped-file listing for the build budget (split out so tests can use a fixture dist/). */

import fs from 'node:fs';
import path from 'node:path';

/**
 * @param {string} dir
 * @param {string} [prefix]
 * @returns {{ path: string, bytes: number }[]}
 */
export function listShippedFiles(dir, prefix = '') {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) return listShippedFiles(path.join(dir, entry.name), relative);
    if (relative.startsWith('assets/video/') || relative.endsWith('.map')) return [];
    return [{ path: relative, bytes: fs.statSync(path.join(dir, entry.name)).size }];
  });
}
