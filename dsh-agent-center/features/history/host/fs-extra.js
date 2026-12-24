// GENERATED from shared/host/fs-extra.js. Edit that file, then run: node scripts/sync-shared.mjs
/**
 * Small filesystem helpers shared by the scanner and cache (no npm dependencies).
 */

import fs from 'node:fs/promises';
import { dirname } from 'node:path';

/** @param {string} path @returns {Promise<void>} */
export async function mkdirSafe(path) {
  try {
    await fs.mkdir(path, { recursive: true });
  } catch {
    // ignore
  }
}

const WIN_RETRY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

/**
 * Write text atomically (unique temp file + rename with Windows lock retry), best effort.
 * @param {string} path
 * @param {string} content
 * @returns {Promise<boolean>}
 */
export async function writeTextAtomic(path, content) {
  const unique = `${process.pid}.${Date.now().toString(36)}.${Math.random().toString(36).slice(2, 8)}`;
  const temporary = `${path}.${unique}.tmp`;
  try {
    await mkdirSafe(dirname(path));
    await fs.writeFile(temporary, content, 'utf8');
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        await fs.rename(temporary, path);
        return true;
      } catch (error) {
        if (!WIN_RETRY_CODES.has(error?.code) || attempt === 4) throw error;
        await new Promise((resolve) => setTimeout(resolve, 20 * (1 << attempt)));
      }
    }
    return true;
  } catch {
    try {
      await fs.unlink(temporary);
    } catch {
      // ignore cleanup failure
    }
    return false;
  }
}
