import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { makeScanContext } from '../host/context.js';
import { finalizeSession } from '../host/model.js';
import { scan } from '../host/providers/antigravity.js';
import { readSessionViaProvider } from '../host/scanner.js';
import { buildTimeline, TranscriptReader } from '../host/transcript.js';

const timestamp = '2026-11-07T08:00:00.000Z';

async function makeStore(home, variant, summaries, fragments) {
  const root = join(home, '.gemini', variant);
  await mkdir(root, { recursive: true });
  const path = join(root, 'conversation_summaries.db');
  const db = new DatabaseSync(path);
  try {
    db.exec(`
      CREATE TABLE conversation_summaries (
        conversation_id TEXT PRIMARY KEY, title TEXT, preview TEXT, step_count INTEGER,
        last_modified_time TEXT, workspace_uris TEXT, last_user_input_time TEXT,
        parent_conversation_id TEXT, nesting_depth INTEGER
      );
      CREATE TABLE conversations_fts_content (c0 TEXT, c1 INTEGER, c13 TEXT, c14 TEXT)
    `);
    const summary = db.prepare(`INSERT INTO conversation_summaries (
      conversation_id, title, preview, step_count, last_modified_time, workspace_uris,
      last_user_input_time, parent_conversation_id, nesting_depth
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const { id, parent = null, depth = 0 } of summaries) {
      summary.run(id, `Title for ${id}`, 'Saved preview', 12, timestamp,
        JSON.stringify([pathToFileURL(home).href]), timestamp, parent, depth);
    }
    const chunk = db.prepare('INSERT INTO conversations_fts_content (c0, c1, c13, c14) VALUES (?, ?, ?, ?)');
    for (const row of fragments) chunk.run(...row);
  } finally {
    db.close();
  }
  return { root, path };
}

async function writeTranscript(root, id) {
  const directory = join(root, 'brain', id, '.system_generated', 'logs');
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, 'transcript.jsonl'), [
    { type: 'USER_INPUT', created_at: timestamp, content: '<USER_REQUEST>Full user message</USER_REQUEST>' },
    { type: 'PLANNER_RESPONSE', created_at: timestamp, content: 'Full assistant response' },
  ].map((record) => JSON.stringify(record)).join('\n') + '\n');
}

test('Antigravity recovers main conversations from the index and prefers the complete log across roots', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'ah-antigravity-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const main = await makeStore(home, 'antigravity', [
    { id: 'index-only' }, { id: 'metadata-only' }, { id: 'duplicate' }, { id: 'log-only' },
    { id: 'child-by-parent', parent: 'index-only' }, { id: 'child-by-depth', depth: 1 },
  ], [
    ['duplicate', 0, 'Incomplete duplicate', ''],
    ['index-only', 2, 'Second indexed prompt', ''],
    ['index-only', 1, 'First indexed prompt', 'Indexed reply'],
    ['index-only', 3, ' \t\n ', '\u3000'],
    ['child-by-parent', 0, 'Subagent text', ''],
  ]);
  const cli = await makeStore(home, 'antigravity-cli', [{ id: 'duplicate' }, { id: 'metadata-only' }], []);
  await mkdir(join(cli.root, 'conversations'));
  const fullPath = join(cli.root, 'conversations', 'duplicate.db');
  new DatabaseSync(fullPath).close();
  await writeTranscript(cli.root, 'duplicate');
  await writeTranscript(main.root, 'log-only');

  const entries = new Map();
  const ctx = makeScanContext({ providerId: 'antigravity', cache: {
    get(path, fingerprint) { return entries.get(path)?.fingerprint === fingerprint ? entries.get(path).rows : undefined; },
    set(path, fingerprint, rows) { entries.set(path, { fingerprint, rows }); },
  } });
  ctx.env.home = home;
  const rows = new Map((await scan(ctx)).sessions.map((row) => [row.nativeId, finalizeSession('antigravity', row)]));
  assert.deepEqual([...rows.keys()].sort(), ['duplicate', 'index-only', 'log-only', 'metadata-only']);
  assert.equal(rows.get('duplicate').sourcePath, fullPath);
  assert.equal(rows.get('metadata-only').messages, 0);
  assert.equal(rows.get('log-only').sourcePath.endsWith('transcript.jsonl'), true);

  const recovered = rows.get('index-only');
  assert.equal(recovered.sourcePath, main.path);
  assert.equal(recovered.title, 'Title for index-only');
  assert.equal(recovered.projectPath, home);
  assert.equal(recovered.updatedAt, Date.parse(timestamp));
  assert.equal(recovered.messages, 3);
  assert.equal(recovered.userMessages, 2);

  const signal = new AbortController().signal;
  const reader = new TranscriptReader({ read: (session) => readSessionViaProvider(home, {}, session, signal) });
  const { messages } = await reader.get(recovered, signal);
  assert.deepEqual(messages.map(({ role, ts, source, text }) => [role, ts, source, text]), [
    ['user', 0, 'search-index', 'First indexed prompt'],
    ['assistant', 0, 'search-index', 'Indexed reply'],
    ['user', 0, 'search-index', 'Second indexed prompt'],
  ]);
  const { events } = buildTimeline([{ session: recovered, messages }]);
  assert.ok(events.every((event) => event.source === 'search-index'));
  const full = await reader.get(rows.get('duplicate'), signal);
  assert.equal(full.messages[0].text, 'Full user message');
  assert.equal(full.messages[0].source, undefined);
  assert.deepEqual((await reader.get(rows.get('metadata-only'), signal)).messages, []);
  assert.deepEqual(ctx.queryFailures, []);

  // The next scan observes updated fragments even if the summary's modification time is unchanged.
  const db = new DatabaseSync(main.path);
  try {
    db.prepare('INSERT INTO conversations_fts_content (c0, c1, c13, c14) VALUES (?, ?, ?, ?)')
      .run('index-only', 3, '', 'New indexed reply');
  } finally {
    db.close();
  }
  await utimes(main.path, new Date(timestamp), new Date(timestamp));
  const changed = (await scan(ctx)).sessions.find((session) => session.nativeId === 'index-only');
  assert.equal(changed.updatedAt, recovered.updatedAt);
  assert.notEqual(changed.ref.summariesFingerprint, recovered.ref.summariesFingerprint);
  assert.equal(changed.messages, 4);
});
