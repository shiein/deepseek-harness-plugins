// Regression tests for the actual scanner, model boundary, scoped merge and atomic publication.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, realpath, readFile, writeFile, rename, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createModuleMapEngine } from '../host/module-map-engine.js';
import { createModuleMapStore } from '../host/module-map-store.js';
import { createModuleMapScanner } from '../host/module-map-scanner.js';
import { instructionHash } from '../host/module-map-schema.js';

async function project(t, maxBatches = 4) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'bf-engine-')));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const root = join(dir, 'app');
  await mkdir(join(root, 'views'), { recursive: true });
  const put = (path, value) => writeFile(join(root, path), value);
  await put('views/Live.vue', '<template>Live</template>');
  const calls = [];
  const fixture = {
    response: ({ id, file, previous }) => ({
      id, outcome: 'changed', items: [{
        name: file, module: 'Video', kind: 'page', role: 'page_entry',
        line: 1, symbol: 'Live', nodeId: previous[0]?.id,
      }],
    }),
    finish: 'stop', model: 'tiny', writes: true,
  };
  const services = {
    agentDefaultModel: { currentSelection: () => ({ provider: 'local', model: fixture.model }) },
    llm: {
      async prepareCall(config) {
        return {
          config,
          async *stream({ messages, tools, purpose, signal }) {
            assert.equal(purpose, 'business-module-map');
            assert.equal(messages.length, 1);
            assert.deepEqual(tools, []);
            signal.throwIfAborted();
            const request = JSON.parse(messages[0].content[0].text.split('\n').at(-1));
            calls.push(request);
            await fixture.during?.();
            const results = request.candidates.map(fixture.response);
            yield { type: 'text-delta', index: 0, text: JSON.stringify({ results }) };
            yield { type: 'finish', reason: { kind: fixture.finish } };
          },
        };
      },
    },
  };
  const store = createModuleMapStore({ baseDir: join(dir, 'data'), fs: {
    async rename(from, to) {
      if (!fixture.writes) throw new Error('disk full');
      await rename(from, to);
    },
  } });
  const scanner = createModuleMapScanner({ execReadonly: async () => { throw new Error('no cli'); } });
  const engine = createModuleMapEngine({ ctx: { get: name => services[name] }, store, scanner, maxBatches });
  const id = instructionHash('');
  const read = () => store.readSnapshot(root, id);
  const check = async () => scanner.checkChanges(root, (await read()).baseline);
  const build = async () => {
    const plan = await engine.planBuild(root, '');
    return engine.generateMap(root, '', { confirmedScope: plan.scope });
  };
  const update = async () => {
    const { version } = await read();
    const plan = await engine.planUpdate(root, id, version);
    return engine.applyIncrementalUpdate(root, id, version, plan.scope);
  };
  return { dir, root, id, put, read, check, build, update, store, engine, fixture, calls, services };
}

test('cache and checks are free, incremental sends only the added page, renames and deletes stay local', async t => {
  const f = await project(t);
  await f.build();
  const first = await f.read();
  const page = first.nodes.find(n => n.kind === 'page');
  assert.equal(page.previewTarget.file, 'views/Live.vue');
  assert.match(page.previewTarget.sha256, /^[0-9a-f]{64}$/);
  assert.equal((await f.store.listMaps(f.root)).maps.length, 1);
  assert.deepEqual((await f.check()).added, []);
  await f.put('views/New.vue', '<template>Live replay</template>');
  assert.deepEqual((await f.check()).added, ['views/New.vue']);
  assert.equal(f.calls.length, 1);
  const { snapshot } = await f.update();
  assert.deepEqual(f.calls[1].candidates.map(c => c.file), ['views/New.vue']);
  assert.equal(snapshot.nodes.find(n => n.id === page.id).name, page.name);
  await rename(join(f.root, 'views/Live.vue'), join(f.root, 'views/Renamed.vue'));
  f.services.llm = undefined;
  assert.equal((await f.update()).snapshot.nodes.find(n => n.id === page.id).previewTarget.file, 'views/Renamed.vue');
  await rm(join(f.root, 'views/Renamed.vue'));
  assert.ok(!(await f.update()).snapshot.nodes.some(n => n.id === page.id));
  assert.equal(f.calls.length, 2);
  const restored = await f.store.undoSnapshot(f.root, f.id, { expectedVersion: 4 });
  assert.equal(restored.version, 5);
  assert.equal(restored.canUndo, false);
  assert.deepEqual((await f.check()).deleted, ['views/Renamed.vue']);
});

test('no_op advances the baseline, unresolved stays pending, omission cannot clear old evidence', async t => {
  const f = await project(t);
  await f.build();
  await f.put('views/Live.vue', '\n<template>Live</template>');
  f.fixture.response = ({ id }) => ({ id, outcome: 'unresolved' });
  await f.update();
  assert.deepEqual((await f.check()).modified, ['views/Live.vue']);
  f.fixture.response = ({ id }) => ({ id, outcome: 'changed', items: [
    { kind: 'feature', name: 'Other', module: 'Other', role: 'other' },
  ] });
  await assert.rejects(f.update(), { code: 'invalid_patch' });
  assert.equal((await f.read()).version, 2);
  f.fixture.response = ({ id }) => ({ id, outcome: 'no_op' });
  assert.equal((await f.update()).snapshot.evidence[0].line, 2);
  assert.deepEqual((await f.check()).modified, []);
});

test('scope binds model, instruction, version and content, including edits during streaming', async t => {
  const f = await project(t);
  const first = await f.engine.planBuild(f.root, '');
  const generate = (instruction = '') => f.engine.generateMap(f.root, instruction, { confirmedScope: first.scope });
  await assert.rejects(generate('different'), { code: 'version_conflict' });
  f.fixture.model = 'changed';
  await assert.rejects(generate(), { code: 'version_conflict' });
  f.fixture.model = 'tiny';
  assert.equal(f.calls.length, 0);
  f.fixture.during = () => f.put('views/Live.vue', 'changed');
  await assert.rejects(generate(), { code: 'version_conflict' });
  assert.equal(await f.read(), null);
  f.fixture.during = undefined;
  f.fixture.finish = 'length';
  await assert.rejects(f.build(), { code: 'invalid_patch' });
  assert.equal(await f.read(), null);
});

test('a paused generation resumes remaining candidates without publishing a partial tree', async t => {
  const f = await project(t, 1);
  for (let i = 0; i < 20; i++) await f.put('views/Page' + i + '.vue', '<template>Live</template>');
  const first = await f.build();
  assert.equal(first.status, 'paused_budget');
  assert.equal(await f.read(), null);
  assert.ok((await f.store.listMaps(f.root)).maps[0].hasDraft);
  const stored = f.store.resolveStoragePaths(f.root).snapshotFile;
  assert.doesNotMatch(await readFile(stored, 'utf8'), /<template>|excerpt/);
  const { snapshot } = await f.build();
  assert.equal(snapshot.evidence.length, 21);
  assert.equal(await f.store.readDraft(f.root, f.id), null);
  assert.equal(new Set(f.calls.flatMap(call => call.candidates.map(c => c.file))).size, 21);
  assert.equal(f.calls.length, 2);
});

test('failed publication preserves current, undo, and the default map when deleting a different map', async t => {
  const f = await project(t);
  await f.build();
  await f.build();
  f.fixture.writes = false;
  await assert.rejects(f.build(), /disk full/);
  assert.equal((await f.read()).version, 2);
  assert.equal((await f.store.readBackup(f.root, f.id)).version, 1);
  await assert.rejects(f.store.deleteMap(f.root, '..'), { code: 'invalid_request' });
  await f.store.deleteMap(f.root, instructionHash('custom'));
  assert.equal((await f.read()).version, 2);
  const path = f.store.resolveStoragePaths(f.root).snapshotFile;
  await writeFile(path, 'invalid json');
  await assert.rejects(f.build(), { code: 'corrupt_snapshot' });
  assert.equal(await readFile(path, 'utf8'), 'invalid json');
});

test('secret files and config literals stay private and a replacement link is never classified as deletion', async t => {
  const f = await project(t);
  await f.put('secret.pem', 'private value');
  await f.put('settings.json', '{"password": "private value"}');
  await f.put('package-lock.json', 'private value');
  await f.put('.env', 'private value');
  f.fixture.response = ({ id, file }) => file.endsWith('.vue')
    ? { id, outcome: 'changed', items: [{ module: 'Video', kind: 'page', role: 'page_entry', name: 'Live' }] }
    : { id, outcome: 'no_op' };
  await f.build();
  assert.doesNotMatch(JSON.stringify(f.calls), /private value|secret.pem|package-lock|\.env/);
  await rm(join(f.root, 'views/Live.vue'));
  await symlink(join(f.root, '.env'), join(f.root, 'views/Live.vue'));
  assert.deepEqual((await f.check()).deleted, []);
});

test('backend API is aggregated once across services and frontend callers cannot invent a backend', async t => {
  const f = await project(t);
  const caller = ({ id }) => ({ id, outcome: 'changed', items: [
    { kind: 'api_summary', role: 'api', module: 'Video', name: 'Live service' },
  ] });
  f.fixture.response = caller;
  await assert.rejects(f.build(), { code: 'invalid_patch' });
  await f.put('PlaybackController.java', '@RestController class PlaybackController {}');
  await f.put('LiveController.java', '@RestController class LiveController {}');
  f.fixture.response = c => c.backend ? caller(c) : { id: c.id, outcome: 'no_op' };
  const { snapshot } = await f.build();
  assert.equal(snapshot.nodes.filter(n => n.kind === 'api_summary').length, 1);
  assert.equal(snapshot.evidence.length, 2);
});

test('cancelled generation and a competing writer cannot replace a published version', async t => {
  const f = await project(t);
  const { snapshot } = await f.build();
  const plan = await f.engine.planBuild(f.root, '');
  const control = new AbortController();
  f.fixture.during = async () => {
    await assert.rejects(f.engine.generateMap(f.root, '', { confirmedScope: plan.scope }), { code: 'lock_busy' });
    control.abort();
  };
  await assert.rejects(f.engine.generateMap(f.root, '', { confirmedScope: plan.scope }, control.signal),
    { name: 'AbortError' });
  assert.equal(f.engine.isBusy(f.root), false);
  assert.deepEqual(await f.read(), snapshot);
  await assert.rejects(f.store.deleteMap(f.root, f.id, { expectedVersion: 2 }), { code: 'version_conflict' });
  assert.deepEqual(await f.read(), snapshot);
});

test('no automatic fallback when a provider refuses auxiliary calls', async t => {
  const f = await project(t);
  f.fixture.during = () => { throw Object.assign(new Error('private adapter detail'), { code: 'ACP_AUXILIARY_CALL' }); };
  await assert.rejects(f.build(), error => {
    assert.equal(error.code, 'model_incompatible');
    assert.doesNotMatch(error.message, /private adapter detail/);
    return true;
  });
  assert.equal(f.calls.length, 1);
  assert.equal(await f.read(), null);
});
