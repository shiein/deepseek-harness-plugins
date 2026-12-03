/**
 * A provider whose read fails this scan must not erase the numbers its last successful scan showed:
 * the scanner falls back to the cached cells and reports the agent as `stale`.
 *
 *   node --test test/
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';

import { ScanCache } from '../host/scan-cache.js';
import { makeScanContext } from '../host/context.js';
import { loadProviders } from '../host/providers/index.js';
import { meta as openCode, scan as scanOpenCode } from '../host/providers/opencode.js';
import { runScan } from '../host/scanner.js';

/** Provider roots are read from the environment, so every test gets its own fake user profile. */
const ENV_KEYS = [
  'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'XDG_DATA_HOME', 'DSH_HOME',
  'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'PI_CODING_AGENT_DIR', 'PI_CODING_AGENT_SESSION_DIR',
  'GEMINI_DIR', 'WORKBUDDY_HOME', 'GROK_HOME', 'OPENCODE_DATA_DIR', 'DEVIN_DATA_DIR',
];
const root = mkdtempSync(join(tmpdir(), 'agent-usage-stale-'));
const savedEnv = new Map(ENV_KEYS.map((key) => [key, process.env[key]]));
after(() => {
  for (const [key, value] of savedEnv) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(root, { recursive: true, force: true });
});

/** Isolate the process from this machine's real agent data and return the fake roots. */
function isolatedProfile(name) {
  const base = join(root, name);
  const home = join(base, 'home');
  const appData = join(base, 'appdata');
  const localAppData = join(base, 'localappdata');
  mkdirSync(home, { recursive: true });
  mkdirSync(appData, { recursive: true });
  mkdirSync(localAppData, { recursive: true });
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.APPDATA = appData;
  process.env.LOCALAPPDATA = localAppData;
  process.env.XDG_DATA_HOME = join(home, '.local', 'share');
  process.env.DSH_HOME = join(home, '.dsh');
  for (const key of ENV_KEYS) {
    if (key !== 'HOME' && key !== 'USERPROFILE' && key !== 'APPDATA' && key !== 'LOCALAPPDATA' && key !== 'XDG_DATA_HOME' && key !== 'DSH_HOME') delete process.env[key];
  }
  return { base, home, appData, localAppData };
}

/** Where the Devin provider looks for the CLI database on this platform. */
function devinDatabasePath(roots) {
  if (process.platform === 'win32') return join(roots.appData, 'devin', 'cli', 'sessions.db');
  if (process.platform === 'darwin') return join(roots.home, '.local', 'share', 'devin', 'cli', 'sessions.db');
  return join(roots.home, '.local', 'share', 'devin', 'cli', 'sessions.db');
}

/** A store that cannot be opened: an existing file whose bytes are not a SQLite database. */
function writeUnreadableDatabase(path) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, 'this is not a SQLite database, just bytes the reader cannot parse\n');
}

async function seedCache(dataDir, providerId, filePath, cells) {
  const providers = await loadProviders();
  const providerVersions = Object.fromEntries(providers.map((provider) => [provider.meta.id, provider.meta.cacheVersion ?? 1]));
  const file = join(dataDir, 'scan-cache.json');
  const cache = new ScanCache({ filePath: file, providerVersions });
  cache.set(providerId, filePath, 'fingerprint-of-an-older-scan', cells);
  await cache.save();
  return file;
}

test('a provider whose store cannot be read is served from the cache, marked stale', async () => {
  const roots = isolatedProfile('stale');
  const dataDir = join(roots.base, 'data');
  const dbPath = devinDatabasePath(roots);
  writeUnreadableDatabase(dbPath);
  const cacheFile = await seedCache(dataDir, 'devin', dbPath, [
    { model: 'swe-2', day: '2026-06-01', input: 100, output: 50, cacheRead: 0, cacheWrite: 10, messages: 1 },
  ]);

  const snapshot = await runScan({ dataDir });
  const agent = snapshot.agents.find((entry) => entry.id === 'devin');
  assert.equal(agent.status, 'stale', JSON.stringify(agent));
  assert.equal(agent.tokens, 160, JSON.stringify(agent));
  assert.equal(agent.cells, 1);
  assert.match(agent.error, /sessions\.db/, 'the error names the failing store');
  assert.ok(agent.sources.some((source) => source.exists && source.path === dbPath), JSON.stringify(agent.sources));
  assert.ok(snapshot.cells.some((tuple) => tuple[0] === 'devin' && tuple[3] === 100 && tuple[4] === 50), JSON.stringify(snapshot.cells));

  // The fallback cells themselves must survive the scan: the next transient failure reuses them.
  const saved = JSON.parse(readFileSync(cacheFile, 'utf8'));
  assert.ok(saved.providers.devin.files[dbPath], 'cache entry for the failed provider is kept');
});

test('a provider that never succeeded still reports an error, not stale data', async () => {
  const roots = isolatedProfile('error');
  const dataDir = join(roots.base, 'data');
  writeUnreadableDatabase(devinDatabasePath(roots));

  const snapshot = await runScan({ dataDir });
  const agent = snapshot.agents.find((entry) => entry.id === 'devin');
  assert.equal(agent.status, 'error', JSON.stringify(agent));
  assert.equal(agent.cells, 0);
  assert.equal(agent.tokens, 0);
  assert.ok(agent.error);
  assert.ok(!snapshot.cells.some((tuple) => tuple[0] === 'devin'), 'no invented rows');
});

test('a required Qoder query retries without overwriting the last good result', async () => {
  const roots = isolatedProfile('qoder');
  const appData = process.platform === 'win32' ? roots.appData
    : process.platform === 'darwin' ? join(roots.home, 'Library', 'Application Support') : join(roots.home, '.config');
  const dbPath = join(appData, 'Qoder', 'SharedClientCache', 'cache', 'db', 'local.db');
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`CREATE TABLE chat_message (id TEXT, session_id TEXT, request_id TEXT, token_info TEXT,
    model_info TEXT, gmt_create INTEGER, role TEXT);
    CREATE TABLE chat_record (request_id TEXT, extra TEXT);
    CREATE TABLE chat_session (session_id TEXT, preferred_model_info TEXT, project_uri TEXT);`);
  db.prepare('INSERT INTO chat_message VALUES (?, ?, ?, ?, ?, ?, ?)').run(
    'm1', 's1', 'r1', JSON.stringify({ prompt_tokens: 100, completion_tokens: 20 }), '{}', 1_700_000_000_000, 'assistant',
  );
  db.close();
  const dataDir = join(roots.base, 'data');
  const scan = async () => (await runScan({ dataDir })).agents.find((entry) => entry.id === 'qoder');
  assert.equal((await scan()).tokens, 120);
  const cachePath = join(dataDir, 'scan-cache.json');
  const cachedEntry = () => JSON.parse(readFileSync(cachePath, 'utf8')).providers.qoder.files[dbPath];
  const original = cachedEntry();

  function alterSchema(sql, time) {
    const handle = new DatabaseSync(dbPath);
    handle.exec(sql);
    handle.close();
    utimesSync(dbPath, time, time);
  }
  alterSchema('ALTER TABLE chat_record RENAME COLUMN extra TO extra_v2', new Date('2026-01-01T00:00:00Z'));
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const agent = await scan();
    assert.equal(agent.status, 'stale');
    assert.equal(agent.tokens, 120);
    assert.match(agent.error, /SQLite query failed/);
    assert.deepEqual(cachedEntry(), original);
  }
  alterSchema('ALTER TABLE chat_record RENAME COLUMN extra_v2 TO extra', new Date('2026-01-02T00:00:00Z'));
  const recovered = await scan();
  assert.equal(recovered.status, 'ok');
  assert.equal(recovered.tokens, 120);
  assert.equal(recovered.error, undefined);
});

test('OpenCode reopens no unchanged DBs and keeps deduplication when overlap changes', async () => {
  const roots = isolatedProfile('opencode');
  const dbDir = join(roots.base, 'opencode');
  process.env.OPENCODE_DATA_DIR = dbDir;
  const legacy = join(dbDir, 'storage', 'message', 's1');
  mkdirSync(legacy, { recursive: true });
  const older = join(dbDir, 'opencode-a.db');
  const newer = join(dbDir, 'opencode-b.db');
  const ts = 1_700_000_000_000;
  const message = (input) => JSON.stringify({ role: 'assistant', modelID: 'test-model', tokens: { input }, time: { created: ts } });
  const first = new DatabaseSync(older);
  first.exec("CREATE TABLE session (id TEXT, directory TEXT); INSERT INTO session VALUES ('s1', '/project');");
  first.exec('CREATE TABLE message (id TEXT, session_id TEXT, time_created INTEGER, data TEXT)');
  first.prepare('INSERT INTO message VALUES (?, ?, ?, ?)').run('shared', 's1', ts, message(10));
  first.close();
  const second = new DatabaseSync(newer);
  second.exec("CREATE TABLE session (id TEXT, directory TEXT); INSERT INTO session VALUES ('s1', '/project');");
  second.exec('CREATE TABLE session_message (id TEXT, session_id TEXT, type TEXT, time_created INTEGER, data TEXT)');
  const insert = second.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?)');
  insert.run('shared', 's1', 'assistant', ts, message(30));
  insert.run('modern', 's1', 'assistant', ts, message(20));
  second.close();
  writeFileSync(join(legacy, 'modern.json'), message(40));
  writeFileSync(join(legacy, 'legacy.json'), message(40));

  const cachePath = join(roots.base, 'scan-cache.json');
  async function scan() {
    const cache = new ScanCache({ filePath: cachePath, providerVersions: { [openCode.id]: openCode.cacheVersion } });
    await cache.load();
    const ctx = makeScanContext({ providerId: openCode.id, cache: {
      get: (...args) => cache.get(openCode.id, ...args),
      set: (...args) => cache.set(openCode.id, ...args),
      peek: (...args) => cache.peek(openCode.id, ...args),
    } });
    const opened = [];
    const open = ctx.utils.openSqliteDatabase;
    ctx.utils.openSqliteDatabase = (path, options) => { opened.push(path); return open(path, options); };
    const { cells } = await scanOpenCode(ctx);
    await cache.save();
    return { cells, opened, tokens: cells.reduce((sum, cell) => sum + cell.input, 0) };
  }

  const cold = await scan();
  assert.deepEqual(cold.opened, [older, newer]);
  assert.equal(cold.tokens, 70);
  const warm = await scan();
  assert.deepEqual(warm.opened, []);
  assert.deepEqual(warm.cells, cold.cells);

  const updated = new DatabaseSync(older);
  updated.prepare('DELETE FROM message WHERE id = ?').run('shared');
  updated.close();
  const mtime = new Date('2026-01-01T00:00:00Z');
  utimesSync(older, mtime, mtime);
  const changed = await scan();
  assert.deepEqual(changed.opened, [older, newer]);
  assert.equal(changed.tokens, 90);
  assert.deepEqual((await scan()).opened, []);
});
