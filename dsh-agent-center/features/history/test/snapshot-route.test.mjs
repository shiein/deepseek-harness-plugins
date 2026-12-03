import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { apply } from '../index.js';
import { snapshotSignature } from '../host/model.js';

test('the snapshot route skips the body when the Client holds the same content', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'ah-snap-'));
  try {
    const saved = { format: 1, scannedAt: 5, durationMs: 1, agents: [], sessions: [{ id: 'a:1', updatedAt: 2, messages: 3, title: 't' }], totals: {}, signature: 'legacy' };
    await writeFile(join(dataDir, 'last-scan.json'), JSON.stringify(saved));
    const routes = new Map();
    apply({ webServer: { register: (route) => { routes.set(route.path, route.handler); return () => {}; } }, effect: (fn) => { fn(); } }, { dataDir });
    const get = async (query) => {
      const request = { method: 'GET', url: `/api/dsh-agent-history/snapshot${query}`, socket: { remoteAddress: '127.0.0.1' }, headers: { host: '127.0.0.1:3080' } };
      let body = '';
      const response = new EventEmitter();
      response.writeHead = () => {};
      response.end = (text) => { body = text; };
      await routes.get('/api/dsh-agent-history/snapshot')(request, response);
      return JSON.parse(body);
    };
    const [first, concurrent] = await Promise.all([get(''), get('')]);
    assert.deepEqual(first, concurrent, 'both callers load the saved snapshot');
    assert.equal(first.snapshot.signature, snapshotSignature(saved), 'an older signature is refreshed');
    const again = await get(`?since=${encodeURIComponent(first.snapshot.signature)}`);
    assert.deepEqual(again, { ok: true, scanning: false, dataDir, unchanged: true, signature: first.snapshot.signature, scannedAt: 5, durationMs: 1 });
    assert.ok((await get('?since=other')).snapshot, 'a different signature gets the full snapshot');
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('the signature changes with visible session or agent metadata and ignores timing', () => {
  const session = { id: 'a:1', title: 'Draft', updatedAt: 2, messages: 3, projectPath: '/old', preview: 'Before' };
  const agent = { id: 'a', status: 'ok', sessions: 1, warnings: [], durationMs: 15 };
  const snapshot = { scannedAt: 5, durationMs: 17, sessions: [session], agents: [agent] };
  const original = snapshotSignature(snapshot);
  for (const updated of [{ projectPath: '/new' }, { preview: 'After' }, { sourcePath: '/other-log' }]) {
    assert.notEqual(snapshotSignature({ ...snapshot, sessions: [{ ...session, ...updated }] }), original);
  }
  assert.notEqual(snapshotSignature({ ...snapshot, agents: [{ ...agent, warnings: ['Unreadable source'] }] }), original);
  assert.equal(snapshotSignature({ ...snapshot, scannedAt: 6, durationMs: 2, agents: [{ ...agent, durationMs: 1 }] }), original);
});
