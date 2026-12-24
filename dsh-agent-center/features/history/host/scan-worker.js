// GENERATED from shared/host/scan-worker.js. Edit that file, then run: node scripts/sync-shared.mjs
/**
 * Worker-thread entry for scans.
 *
 * Several providers read multi-GB SQLite stores through the synchronous `node:sqlite` API (a full
 * Devin pass measured 22 s of uninterrupted event-loop block). The plugin's Host half shares its
 * process with every other DSH plugin and the live agent sessions, so scans run here and only the
 * finished snapshot crosses back. Supports both persistent warm jobs (via `postMessage`) and legacy
 * one-shot `workerData` invocations.
 */

import { parentPort, workerData } from 'node:worker_threads';
import { runScan } from './scanner.js';

if (workerData && typeof workerData === 'object' && typeof workerData.dataDir === 'string') {
  try {
    const snapshot = await runScan({ dataDir: workerData.dataDir, config: workerData.config });
    parentPort?.postMessage({ ok: true, snapshot });
  } catch (error) {
    parentPort?.postMessage({
      ok: false,
      error: error instanceof Error ? (error.stack || error.message) : String(error),
    });
  }
} else {
  let queue = Promise.resolve();
  parentPort?.on('message', (job) => {
    if (!job || typeof job !== 'object') return;
    queue = queue.then(async () => {
      try {
        const snapshot = await runScan({ dataDir: job.dataDir, config: job.config });
        parentPort?.postMessage({ id: job.id, ok: true, snapshot });
      } catch (error) {
        parentPort?.postMessage({
          id: job.id,
          ok: false,
          error: error instanceof Error ? (error.stack || error.message) : String(error),
        });
      }
    });
  });
}
