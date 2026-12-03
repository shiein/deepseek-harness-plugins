/** Required SQLite reads must fail the provider scan so its previous cache stays usable. */
export async function readUsageDatabase(utils, path, read, options = {}) {
  try {
    const db = await utils.openSqliteDatabase(path, { ...options, readOnly: true });
    try {
      return read(db);
    } finally {
      db.close();
    }
  } catch (error) {
    throw new Error(`SQLite query failed (${path}): ${error?.message ?? String(error)}`, { cause: error });
  }
}

/** Older scans may have cached a failed query as zero rows. Verify those entries once. */
export function checkedUsageCache(cache, path, fingerprint) {
  const cached = cache.get(path, fingerprint);
  if (cached?.length === 0 && cache.peek?.(path)?.state?.queryVerified !== true) return undefined;
  return cached;
}
