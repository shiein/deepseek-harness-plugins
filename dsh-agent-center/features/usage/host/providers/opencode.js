/**
 * OpenCode provider.
 *
 * OpenCode stores usage in two places under its data directory
 * (`$OPENCODE_DATA_DIR`, `$XDG_DATA_HOME/opencode` or `~/.local/share/opencode`):
 *
 * 1. SQLite `opencode.db` (and older `opencode-next.db`). Table `message` has one row
 *    per chat message; the `data` JSON of an assistant row carries:
 *      { role: "assistant", modelID, providerID, cost, time: { created },
 *        tokens: { input, output, reasoning, cache: { read, write } } }
 *    `tokens.input` is the uncached prompt size; cache read/write are separate.
 *    `cost` is the USD cost OpenCode computed for that response.
 *
 * 2. Legacy JSON store `storage/message/<sessionID>/<messageID>.json` with the same
 *    object shape. OpenCode migrated these rows into SQLite in place, so the same
 *    message id can exist in both stores: the SQLite row wins and the legacy file is
 *    skipped by id (verified on this machine: 455/455 legacy ids are in opencode.db).
 *
 * `reasoning` is folded into `output` by OpenCode's token accounting, so it is not
 * reported separately (avoids double counting output).
 */

import { join } from 'node:path';
import { addUsage, finalizeCells, mergeCells } from '../cells.js';
import { readUsageDatabase } from '../usage-database.js';

export const meta = {
  id: 'opencode',
  name: 'OpenCode',
  color: '#f97316',
  homepage: 'https://opencode.ai',
  cacheVersion: 3, // store message IDs for warm scans and retain tokens covered by reported cost
};

/**
 * @param {import('../scanner-types.js').ScanContext} ctx
 * @returns {string[]}
 */
function dataDirs(ctx) {
  const raw = process.env.OPENCODE_DATA_DIR || '';
  const dirs = [];
  if (raw.trim() !== '') {
    for (const part of raw.split(',')) {
      const expanded = ctx.utils.expandPath(part.trim());
      if (expanded) dirs.push(expanded);
    }
  } else {
    if (ctx.env.platform === 'win32' && ctx.env.localAppData) dirs.push(join(ctx.env.localAppData, 'opencode'));
    dirs.push(join(ctx.env.xdgData, 'opencode'));
    if (ctx.env.platform === 'win32' && ctx.env.appData) dirs.push(join(ctx.env.appData, 'opencode'));
  }
  return [...new Set(dirs.filter(Boolean))];
}

/**
 * Fingerprint of a live SQLite database including its write-ahead log.
 * @param {typeof import('../scan-utils.js')} utils
 * @param {string} dbPath
 * @returns {Promise<{ fingerprint: string, bytes: number }|null>}
 */
async function sqliteInfo(utils, dbPath) {
  const db = await utils.statSafe(dbPath);
  if (db === null) return null;
  let fingerprint = `${db.size}:${Math.round(db.mtimeMs)}`;
  const wal = await utils.statSafe(`${dbPath}-wal`);
  if (wal !== null) fingerprint += `|${wal.size}:${Math.round(wal.mtimeMs)}`;
  return { fingerprint, bytes: db.size + (wal?.size ?? 0) };
}

/** @param {unknown} value @returns {number} */
function num(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.round(number) : 0;
}

/** @param {unknown} value @returns {number} */
function costNum(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
}

/**
 * Add one OpenCode assistant message payload to the cell map.
 * @param {Map<string, import('../scanner-types.js').Cell>} map
 * @param {any} data
 * @param {string} fallbackTs
 * @param {typeof import('../scan-utils.js')} utils
 * @returns {boolean} whether usage was added
 */
function addOpenCodeMessage(map, data, fallbackTs, utils, rowType, sessionFolder = '') {
  if (!data || typeof data !== 'object') return false;
  // V1 message rows keep the role in `data.role`; V2 `session_message` rows keep it in
  // the row's `type` column.
  const role = typeof rowType === 'string' && rowType !== '' ? rowType : data.role;
  if (role !== 'assistant') return false;
  const tokens = data.tokens && typeof data.tokens === 'object' ? data.tokens : null;
  if (!tokens) return false;
  const input = num(tokens.input);
  // OpenCode's `output` excludes reasoning tokens; fold reasoning in (T3 Code does the same).
  const output = num(tokens.output) + num(tokens.reasoning);
  const cache = tokens.cache && typeof tokens.cache === 'object' ? tokens.cache : {};
  const cacheRead = num(cache.read);
  const cacheWrite = num(cache.write);
  if (input + output + cacheRead + cacheWrite === 0) return false;
  const model =
    (data.model && typeof data.model.id === 'string' && data.model.id) ||
    (typeof data.modelID === 'string' && data.modelID) ||
    (data.model && typeof data.model.modelID === 'string' && data.model.modelID) ||
    'unknown';
  const ts = Number(data.time && data.time.created) || Number(fallbackTs) || 0;
  const fromMessage = data.path && typeof data.path === 'object'
    ? (typeof data.path.cwd === 'string' && data.path.cwd) || (typeof data.path.root === 'string' && data.path.root) || ''
    : '';
  const folder = fromMessage || sessionFolder;
  addUsage(map, {
    model,
    project: folder,
    day: utils.localDay(ts),
    ts,
    input,
    output,
    cacheRead,
    cacheWrite,
    costUsd: costNum(data.cost) || undefined,
    messages: 1,
  });
  return true;
}

/** Read the preferred message table. Skips copying non-assistant JSON blobs and avoids unnecessary sorting. */
function readMessageRows(db, tables) {
  if (tables.has('session_message')) {
    const rows = db.prepare(
      "SELECT id, session_id, type, time_created, CASE WHEN type = 'assistant' THEN data ELSE NULL END AS data FROM session_message",
    ).all();
    if (rows.length > 0 || !tables.has('message')) return rows;
  }
  return db.prepare('SELECT id, session_id, time_created, data FROM message').all();
}

const MISSING_SESSION_FOLDERS = 'OpenCode: session directories are unavailable in this schema; using paths recorded on individual messages';

function readSessionFolders(db, tables) {
  if (tables.has('session')) {
    const columns = new Set(db.prepare('PRAGMA table_info(session)').all().map((column) => column.name));
    if (columns.has('directory') && columns.has('id')) {
      return new Map(db.prepare('SELECT id, directory FROM session').all()
        .filter((row) => typeof row.directory === 'string' && row.directory !== '')
        .map((row) => [String(row.id), row.directory]));
    }
  }
  return undefined;
}

/** Cache the contribution with the exact overlap it was computed against. */
async function scanDatabase(ctx, dbPath, fingerprint, seenMessageIds) {
  const { cache, utils } = ctx;
  const previous = cache.peek?.(dbPath);
  const state = previous?.state;
  if (previous?.fp === fingerprint && Array.isArray(state?.messageIds) && Array.isArray(state?.skippedMessageIds)) {
    const skipped = state.messageIds.filter((id) => seenMessageIds.has(id));
    if (skipped.length === state.skippedMessageIds.length && skipped.every((id, index) => id === state.skippedMessageIds[index])) {
      for (const id of state.messageIds) seenMessageIds.add(id);
      if (state.missingSessionFolders) ctx.warn(MISSING_SESSION_FOLDERS);
      return { cells: previous.cells, rowCount: state.messageIds.length - skipped.length };
    }
  }

  const bundle = await readUsageDatabase(utils, dbPath, (db) => {
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name));
    const rows = readMessageRows(db, tables);
    const folders = rows.length === 0 ? new Map() : readSessionFolders(db, tables);
    return { rows, folders };
  }, { timeout: 5000 });
  const missingSessionFolders = bundle.folders === undefined;
  if (missingSessionFolders) ctx.warn(MISSING_SESSION_FOLDERS);
  const messageIds = [];
  const skippedMessageIds = [];
  /** @type {Map<string, import('../scanner-types.js').Cell>} */
  const byKey = new Map();
  for (const row of bundle.rows) {
    ctx.signal.throwIfAborted();
    const id = String(row.id);
    messageIds.push(id);
    if (seenMessageIds.has(id)) {
      skippedMessageIds.push(id);
      continue;
    }
    const data = typeof row.data === 'string' ? utils.safeJsonParse(row.data) : row.data;
    const folder = bundle.folders?.get(String(row.session_id)) || '';
    addOpenCodeMessage(byKey, data, row.time_created, utils, row.type, folder);
  }
  for (const id of messageIds) seenMessageIds.add(id);
  const cells = finalizeCells([...byKey.values()]);
  cache.set(dbPath, fingerprint, cells, { messageIds, skippedMessageIds, missingSessionFolders });
  return { cells, rowCount: messageIds.length - skippedMessageIds.length };
}

/**
 * @param {import('../scanner-types.js').ScanContext} ctx
 */
export async function scan(ctx) {
  const { utils, cache, env } = ctx;
  /** @type {import('../scanner-types.js').Source[]} */
  const sources = [];
  /** @type {import('../scanner-types.js').Cell[]} */
  const allCells = [];
  const roots = dataDirs(ctx);
  let foundRoot = false;

  for (const root of roots) {
    const rootStat = await utils.statSafe(root);
    if (rootStat === null || !rootStat.isDirectory) continue;
    foundRoot = true;

    /** @type {Set<string>} ids counted from any store, used to skip migrated legacy copies */
    const seenMessageIds = new Set();

    // ---- SQLite databases -------------------------------------------------
    const entries = await utils.readdirSafe(root);
    const dbFiles = entries
      .filter((entry) => entry.isFile() && /^opencode.*\.db$/i.test(entry.name) && !/-(wal|shm)$/i.test(entry.name))
      .map((entry) => join(root, entry.name))
      .sort();

    for (const dbPath of dbFiles) {
      const info = await sqliteInfo(utils, dbPath);
      if (info === null) throw new Error(`OpenCode: database disappeared during the scan (${dbPath})`);
      const { cells, rowCount } = await scanDatabase(ctx, dbPath, info.fingerprint, seenMessageIds);
      if (cells.length > 0) allCells.push(...cells);
      sources.push({
        label: 'OpenCode SQLite database',
        path: dbPath,
        exists: true,
        files: cells.reduce((sum, cell) => sum + (cell.messages || 0), 0) || rowCount,
        bytes: info.bytes,
        note: 'message table: one assistant row per model response; tokens and cost stored by OpenCode',
      });
    }

    // ---- Legacy JSON storage ---------------------------------------------
    const storageDir = join(root, 'storage', 'message');
    const storageStat = await utils.statSafe(storageDir);
    if (storageStat !== null && storageStat.isDirectory) {
      let skippedMigrated = 0;
      // Filter migrated message IDs BEFORE statSafe (eliminates up to 50,000 NTFS stats on Windows).
      const files = await utils.listFilesRecursive(storageDir, {
        exts: ['.json'],
        nameFilter: (name) => {
          const messageId = name.replace(/\.json$/i, '');
          if (seenMessageIds.has(messageId)) {
            skippedMigrated += 1;
            return false;
          }
          return true;
        },
        maxDepth: 4,
        maxFiles: 50000,
        signal: ctx.signal,
      });
      let bytes = 0;
      let contributedFiles = 0;
      for (const file of files) {
        bytes += file.size;
        const messageId = utils.basenameOf(file.path).replace(/\.json$/i, '');
        if (seenMessageIds.has(messageId)) {
          skippedMigrated += 1;
          continue;
        }
        const fingerprint = `${file.size}:${Math.round(file.mtimeMs)}`;
        let fileCells = cache.get(file.path, fingerprint);
        if (!fileCells) {
          const raw = await utils.readText(file.path);
          const data = utils.safeJsonParse(raw || '');
          /** @type {Map<string, import('../scanner-types.js').Cell>} */
          const byKey = new Map();
          const contributed = addOpenCodeMessage(byKey, data, file.mtimeMs, utils);
          fileCells = finalizeCells([...byKey.values()]);
          cache.set(file.path, fingerprint, fileCells);
          if (contributed) contributedFiles += 1;
        } else if (fileCells.length > 0) {
          contributedFiles += 1;
        }
        if (fileCells.length > 0) allCells.push(...fileCells);
      }
      sources.push({
        label: 'OpenCode legacy JSON storage',
        path: storageDir,
        exists: true,
        files: files.length + skippedMigrated,
        bytes,
        note:
          contributedFiles > 0
            ? 'legacy message JSON (pre-SQLite sessions)'
            : `legacy message JSON; ${skippedMigrated} message(s) were already counted from SQLite`,
      });
    }

    if (dbFiles.length === 0 && (storageStat === null || !storageStat.isDirectory)) {
      sources.push({
        label: 'OpenCode data directory',
        path: root,
        exists: true,
        files: 0,
        bytes: 0,
        note: 'directory exists but contains no opencode*.db and no storage/message',
      });
    }
  }

  if (!foundRoot) {
    sources.push({
      label: 'OpenCode data directory',
      path: roots[0] || join(env.home, '.local', 'share', 'opencode'),
      exists: false,
      files: 0,
      bytes: 0,
      note: 'OpenCode is not installed on this machine (or OPENCODE_DATA_DIR points elsewhere)',
    });
  }

  return { sources, cells: mergeCells(allCells) };
}
