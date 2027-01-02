// Regression tests for the actual scanner, model boundary, scoped merge and atomic publication.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, realpath, readFile, writeFile, rename, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildGlobalSummary, createModuleMapEngine } from '../host/module-map-engine.js';
import { createModuleMapStore } from '../host/module-map-store.js';
import { createModuleMapScanner } from '../host/module-map-scanner.js';
import { instructionHash, MODULE_MAP_RULES_VERSION, toCompactTree, validateMapSnapshot } from '../host/module-map-schema.js';

async function project(t, maxBatches, requestTimeoutMs) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'bf-engine-')));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const root = join(dir, 'app');
  await mkdir(join(root, 'views'), { recursive: true });
  const put = (path, value) => writeFile(join(root, path), value);
  await put('views/Live.vue', '<template>Live</template>');
  const calls = [];
  const fixture = {
    skeleton: (request) => ({
      nodes: [
        { key: 'video', kind: 'module', name: 'Video', parentKey: null, summary: 'Video business' },
        { key: 'live', kind: 'page', name: 'Live', parentKey: 'video', summary: 'Main video page' },
      ],
      apiDomains: request.keyEntries.some((entry) => entry.backend)
        ? [{ domain: 'Video', service: 'Video service', summary: 'Video backend APIs' }]
        : [],
    }),
    response: ({ id, role }, request) => {
      const target = request.skeleton.nodes.find((node) => node.kind === 'page')
        ?? request.skeleton.nodes.find((node) => node.kind === 'feature');
      return {
        id, outcome: 'changed', targetKey: target.key, role,
        line: 1, symbol: 'Live',
      };
    },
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
            await fixture.during?.(request);
            if (request.keyEntries) {
              const skeleton = typeof fixture.skeleton === 'function' ? fixture.skeleton(request) : fixture.skeleton;
              yield { type: 'text-delta', index: 0, text: JSON.stringify(skeleton) };
            } else {
              const results = request.candidates.map((candidate) => fixture.response(candidate, request));
              yield { type: 'text-delta', index: 0, text: JSON.stringify({ results }) };
            }
            yield { type: 'finish', reason: { kind: fixture.finish }, usage: fixture.usage };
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
  const engine = createModuleMapEngine({
    ctx: { get: name => services[name] }, store, scanner, requestTimeoutMs,
    ...(maxBatches === undefined ? {} : { maxBatches }),
  });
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
  assert.equal(f.calls.length, 2);
  f.fixture.response = ({ id }, request) => ({
    id, outcome: 'changed', role: 'page_entry',
    newNode: {
      parentKey: request.skeleton.nodes.find(n => n.kind === 'module').key,
      kind: 'page', name: 'New page', summary: 'Added page',
    },
  });
  const { snapshot } = await f.update();
  assert.deepEqual(f.calls[2].candidates.map(c => c.file), ['views/New.vue']);
  assert.equal(snapshot.nodes.find(n => n.id === page.id).name, page.name);
  await rename(join(f.root, 'views/Live.vue'), join(f.root, 'views/Renamed.vue'));
  f.services.llm = undefined;
  assert.equal((await f.update()).snapshot.nodes.find(n => n.id === page.id).previewTarget.file, 'views/Renamed.vue');
  await rm(join(f.root, 'views/Renamed.vue'));
  assert.ok(!(await f.update()).snapshot.nodes.some(n => n.id === page.id));
  assert.equal(f.calls.length, 3);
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
  f.fixture.response = ({ id }) => ({ id, outcome: 'no_op' });
  assert.equal((await f.update()).snapshot.evidence[0].line, 2);
  assert.deepEqual((await f.check()).modified, []);
  await f.put('views/Live.vue', '\n\n<template>Live again</template>');
  const beforeReclassification = await f.read();
  const originalPage = beforeReclassification.nodes.find(n => n.kind === 'page');
  const originalEvidenceId = originalPage.evidenceIds[0];
  f.fixture.response = ({ id }) => ({ id, outcome: 'changed', items: [
    { kind: 'feature', name: 'Other', module: 'Other', role: 'other' },
  ] });
  await f.update();
  const reclassified = await f.read();
  assert.equal(reclassified.version, beforeReclassification.version + 1);
  assert.ok(reclassified.evidence.some(item => item.id === originalEvidenceId));
  assert.ok(reclassified.nodes.find(n => n.id === originalPage.id).evidenceIds.includes(originalEvidenceId));
  await f.put('views/Live.vue', '\n\n\n<template>Live retired</template>');
  f.fixture.response = ({ id }) => ({
    id, outcome: 'changed', retire: [originalPage.id], items: [
      { kind: 'feature', name: 'Other', module: 'Other', role: 'other' },
    ],
  });
  await f.update();
  const retired = await f.read();
  assert.ok(!retired.evidence.some(item => item.id === originalEvidenceId));
  assert.ok(!retired.nodes.find(n => n.id === originalPage.id)?.evidenceIds.includes(originalEvidenceId));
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

test('noise-only edits neither invalidate a confirmed scope nor enter the model payload', async t => {
  const f = await project(t);
  const plan = await f.engine.planBuild(f.root, '');
  await mkdir(join(f.root, 'tests'), { recursive: true });
  await f.put('tests/live.spec.js', 'test("live")');
  const { snapshot } = await f.engine.generateMap(f.root, '', { confirmedScope: plan.scope });
  assert.equal(validateMapSnapshot(snapshot).valid, true);
  assert.equal(snapshot.baseline.files['tests/live.spec.js'], undefined);
  assert.equal(snapshot.coverage.filteredStats.tests, 1);
  assert.doesNotMatch(JSON.stringify(f.calls), /tests\/live\.spec\.js/);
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
  assert.equal(new Set(f.calls.flatMap(call => (call.candidates ?? []).map(c => c.file))).size, 21);
  assert.equal(f.calls.length, 2);
});

test('a finite budget pauses after skeleton plus one assignment batch and resumes the rest once', async t => {
  const f = await project(t, 2);
  for (let i = 0; i < 76; i++) await f.put('views/Page' + i + '.vue', '<template>Live</template>');
  const first = await f.build();
  assert.equal(first.status, 'paused_budget');
  assert.equal(first.draft.remaining, 1);
  const draft = await f.store.readDraft(f.root, f.id);
  assert.equal(draft.next, 1);
  assert.equal(draft.rows.length, 72);
  assert.equal(draft.phase, 'assign');
  assert.ok(draft.skeleton.nodes.length > 0);
  const skeletonCalls = f.calls.filter(call => Array.isArray(call.keyEntries)).length;
  const resumed = await f.build();
  assert.equal(resumed.status, 'completed');
  assert.equal(resumed.snapshot.evidence.length, 77);
  assert.equal(f.calls.filter(call => Array.isArray(call.keyEntries)).length, skeletonCalls);
  assert.equal(f.calls.length, 3);
  assert.equal(await f.store.readDraft(f.root, f.id), null);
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
  const caller = ({ id }) => ({
    id, outcome: 'changed',
    api: { domain: 'Video', service: 'Live service', summary: 'Live backend capability' },
  });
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

test('tolerates real-LLM prose, string ids, kind/role aliases, URL mentions, and broader backend files', async t => {
  const f = await project(t);
  await mkdir(join(f.root, 'src/api'), { recursive: true });
  await mkdir(join(f.root, 'backend/controllers'), { recursive: true });
  await mkdir(join(f.root, 'gateway'), { recursive: true });
  await f.put('src/api/camera.js', 'export const listCameras = () => axios.get("/api/cameras");');
  await f.put('backend/controllers/CameraController.java',
    `${'// license header\n'.repeat(25)}package demo;\npublic class CameraController {}\n`);
  await f.put('gateway/rtsp.go', 'package gateway\nfunc Start() {}\n');
  let configuredControls = null;
  f.services.llm = {
    async prepareCall(config, _signal, configure) {
      const next = configure
        ? configure(
          { maxTokens: config.maxTokens },
          { defaultMaxTokens: 8192, reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] } },
        )
        : config;
      configuredControls = next;
      return {
        config: { ...config, ...next },
        async *stream({ messages }) {
          const request = JSON.parse(messages[0].content[0].text.split('\n').at(-1));
          f.calls.push(request);
          if (request.keyEntries) {
            yield {
              type: 'text-delta', index: 0,
              text: JSON.stringify({
                nodes: [
                  { key: 'root', kind: 'module', name: '视频系统', parentKey: null, summary: '视频业务' },
                  { key: 'home', kind: 'page', name: '首页', parentKey: 'root', summary: '入口页面' },
                ],
                apiDomains: [{ domain: '设备管理', service: '设备接口服务', summary: '提供设备管理接口' }],
              }),
            };
            yield { type: 'finish', reason: { kind: 'stop' } };
            return;
          }
          const results = request.candidates.map(c => {
            if (c.file === 'views/Live.vue') {
              return {
                id: String(c.id), outcome: 'changed',
                items: [{ module: '实时预览', kind: 'view', name: '实时监看', role: 'component', line: '1', summary: '通过 rtsp://10.0.0.1/live\n拉取视频流' }],
              };
            }
            if (c.file === 'backend/controllers/CameraController.java') {
              assert.equal(c.backend, true);
              return {
                id: c.id, outcome: 'changed',
                items: [{ module: '设备管理', kind: 'api_summary', name: '设备接口服务', role: 'service', summary: '提供设备管理接口' }],
              };
            }
            if (c.file === 'gateway/rtsp.go') {
              return {
                id: c.id, outcome: 'changed',
                items: { module: '视频网关', kind: 'middleware', name: '码流转发', role: 'proxy', summary: '转发视频流' },
              };
            }
            assert.equal(c.backend, false);
            return { id: c.id, outcome: 'noop' };
          });
          yield { type: 'text-delta', index: 0, text: `分析完成 {注意}：\n\`\`\`json\n${JSON.stringify({ results })}\n\`\`\`\n以上。` };
          yield { type: 'finish', reason: { kind: 'stop' } };
        },
      };
    },
  };
  const { snapshot } = await f.build();
  assert.equal(configuredControls.maxTokens, 8192);
  assert.equal(configuredControls.reasoningEffort, 'low');
  assert.equal(snapshot.nodes.some(n => n.kind === 'page' && n.name === '实时监看'), true);
  assert.equal(snapshot.nodes.some(n => n.kind === 'module' && n.tags.includes('middleware') && n.name === '视频网关'), true);
  assert.equal(snapshot.nodes.filter(n => n.kind === 'api_summary').length, 1);
  const pageNode = snapshot.nodes.find(n => n.kind === 'page');
  assert.doesNotMatch(pageNode.summary, /:\/\//);
  assert.match(pageNode.summary, /rtsp/);
});

test('splits truncated multi-file batch, retries once on format error, and preserves secret rejection', async t => {
  const f = await project(t);
  await f.put('views/Replay.vue', '<template>Replay</template>');
  await f.put('views/Device.vue', '<template>Device</template>');
  await f.put('views/Alarm.vue', '<template>Alarm</template>');
  f.services.llm = {
    async prepareCall(config) {
      return {
        config,
        async *stream({ messages }) {
          const text = messages[0].content[0].text;
          const request = JSON.parse(text.split('\n').at(-1));
          f.calls.push(request);
          if (request.keyEntries) {
            yield {
              type: 'text-delta', index: 0,
              text: JSON.stringify({
                nodes: [
                  { key: 'video', kind: 'module', name: '视频', parentKey: null, summary: '视频业务' },
                  { key: 'page', kind: 'page', name: '视频页', parentKey: 'video', summary: '视频页面' },
                ],
                apiDomains: [],
              }),
            };
            yield { type: 'finish', reason: { kind: 'stop' } };
            return;
          }
          if (request.candidates.length > 2) {
            yield { type: 'text-delta', index: 0, text: '{"results":[{"id":1' };
            yield { type: 'finish', reason: { kind: 'max-tokens' } };
            return;
          }
          // First attempt on a 2-file sub-batch omits id 2; corrective retry completes it.
          if (request.candidates.length === 2 && !text.includes('上次返回未通过校验')) {
            const first = request.candidates[0];
            yield {
              type: 'text-delta', index: 0,
              text: JSON.stringify({ results: [{ id: first.id, outcome: 'changed', items: [{ module: '视频', kind: 'page', name: first.file, role: 'page_entry' }] }] }),
            };
            yield { type: 'finish', reason: { kind: 'stop' } };
            return;
          }
          const results = request.candidates.map(c => ({
            id: c.id, outcome: 'changed',
            items: [{ module: '视频', kind: 'page', name: c.file, role: 'page_entry' }],
          }));
          yield { type: 'text-delta', index: 0, text: JSON.stringify({ results }) };
          yield { type: 'finish', reason: { kind: 'stop' } };
        },
      };
    },
  };
  const { snapshot } = await f.build();
  assert.equal(snapshot.nodes.filter(n => n.kind === 'page').length, 4);

  // Credential-bearing URL in summary must still be rejected with a clear diagnostic reason.
  f.services.llm = {
    async prepareCall(config) {
      return {
        config,
        async *stream({ messages }) {
          const request = JSON.parse(messages[0].content[0].text.split('\n').at(-1));
          if (request.keyEntries) {
            yield {
              type: 'text-delta', index: 0,
              text: JSON.stringify({
                nodes: [
                  { key: 'video', kind: 'module', name: '视频', parentKey: null, summary: '视频业务' },
                  { key: 'page', kind: 'page', name: '视频页', parentKey: 'video', summary: '视频页面' },
                ],
                apiDomains: [],
              }),
            };
            yield { type: 'finish', reason: { kind: 'stop' } };
            return;
          }
          const results = request.candidates.map(c => ({
            id: c.id, outcome: 'changed',
            items: [{ module: '视频', kind: 'page', name: c.file, role: 'page_entry', summary: 'rtsp://admin:supersecret@10.0.0.1/live' }],
          }));
          yield { type: 'text-delta', index: 0, text: JSON.stringify({ results }) };
          yield { type: 'finish', reason: { kind: 'stop' } };
        },
      };
    },
  };
  await assert.rejects(f.build(), error => {
    assert.equal(error.code, 'invalid_patch');
    assert.match(error.message, /敏感凭据/);
    assert.doesNotMatch(error.message, /supersecret/);
    return true;
  });

  // Stream error finish must report model_error rather than blaming output format.
  f.services.llm = {
    async prepareCall(config) {
      return {
        config,
        async *stream() {
          yield { type: 'finish', reason: { kind: 'error', failure: { code: 'SERVER' } } };
        },
      };
    },
  };
  await assert.rejects(f.build(), { code: 'model_error' });
});


test('two-phase generation keeps a three-level tree, aggregates files, and sends only compact clues', async t => {
  const f = await project(t);
  await mkdir(join(f.root, 'backend/controllers'), { recursive: true });
  await f.put('views/dashboard-utils.js', 'export const formatDashboard = value => value');
  await f.put('views/DashboardPanel.vue', '<template><h2>看板面板</h2></template>');
  await f.put('backend/controllers/DashboardController.java', '@RestController public class DashboardController {}');
  f.fixture.skeleton = () => ({
    nodes: [
      { key: 'ops', kind: 'module', name: '运营控制台', parentKey: null, summary: '运营业务能力' },
      { key: 'dashboard', kind: 'module', name: '数据看板', parentKey: 'ops', summary: '看板子模块' },
      { key: 'dashboard-page', kind: 'page', name: '看板主页', parentKey: 'dashboard', summary: '看板主体页面' },
    ],
    apiDomains: [{ domain: '数据看板', service: '看板服务', summary: '看板后端服务' }],
  });
  f.fixture.response = (candidate, request) => {
    if (candidate.backend) {
      return {
        id: candidate.id, outcome: 'changed',
        api: { domain: '数据看板', service: '看板服务', summary: '看板后端服务' },
      };
    }
    return {
      id: candidate.id, outcome: 'changed',
      targetKey: request.skeleton.nodes.find(node => node.key === 'dashboard-page')?.key
        ?? request.skeleton.nodes.find(node => node.kind === 'page').key,
      role: candidate.role,
    };
  };
  const plan = await f.engine.planBuild(f.root, '');
  assert.deepEqual(plan.phases, ['skeleton', 'assign']);
  assert.equal(plan.estimatedBatches, 2);
  assert.equal(plan.remainingBatches, 0);
  const { snapshot } = await f.engine.generateMap(f.root, '', { confirmedScope: plan.scope });
  assert.equal(validateMapSnapshot(snapshot).valid, true);
  const top = snapshot.nodes.find(n => n.name === '运营控制台');
  const sub = snapshot.nodes.find(n => n.name === '数据看板' && n.kind === 'module');
  const page = snapshot.nodes.find(n => n.name === '看板主页');
  assert.equal(sub.parentId, top.id);
  assert.equal(page.parentId, sub.id);
  assert.equal(page.evidenceIds.length, 3);
  assert.equal(snapshot.nodes.filter(n => n.kind === 'api_summary').length, 1);
  assert.equal(snapshot.evidence.filter(e => e.role === 'api').length, 1);
  const compact = toCompactTree(snapshot);
  assert.equal(compact.nodes.find(n => n.id === page.id).fileCount, 3);
  assert.equal(compact.nodes.find(n => n.id === top.id).fileCount, 3);
  assert.equal(compact.nodes.find(n => n.kind === 'api_summary').fileCount, 1);
  assert.equal(compact.needsUpgrade, false);
  const assignmentCalls = f.calls.filter(call => Array.isArray(call.candidates));
  assert.equal(assignmentCalls.length, 1);
  assert.equal(assignmentCalls[0].skeleton.nodes.some(node => node.key === 'dashboard-page'), true);
  const clues = assignmentCalls[0].candidates;
  assert.ok(clues.some(c => c.shortClue?.includes('formatDashboard')));
  assert.ok(clues.some(c => !c.shortClue), 'omit a clue that only repeats the file and role');
  for (const candidate of clues) {
    assert.equal('excerpt' in candidate, false);
    assert.ok(candidate.file && candidate.role);
    if (candidate.shortClue) {
      assert.ok(candidate.shortClue.length <= 112);
      assert.doesNotMatch(candidate.shortClue, /角色:|^文件:/);
    }
  }
});

test('skeleton JSON correction retries once without repeating assignment work', async t => {
  const f = await project(t);
  let skeletonAttempts = 0;
  const originalPrepare = f.services.llm.prepareCall.bind(f.services.llm);
  f.services.llm = {
    async prepareCall(config, signal, configure) {
      const prepared = await originalPrepare(config, signal, configure);
      return {
        ...prepared,
        async *stream(input) {
          const request = JSON.parse(input.messages[0].content[0].text.split('\n').at(-1));
          if (request.keyEntries) {
            skeletonAttempts += 1;
            if (skeletonAttempts === 1) {
              yield { type: 'text-delta', index: 0, text: 'not json at all' };
              yield { type: 'finish', reason: { kind: 'stop' } };
              return;
            }
          }
          yield* prepared.stream(input);
        },
      };
    },
  };
  const { snapshot } = await f.build();
  assert.equal(validateMapSnapshot(snapshot).valid, true);
  assert.equal(skeletonAttempts, 2);
  assert.equal(f.calls.filter(call => Array.isArray(call.keyEntries)).length, 1);
  assert.equal(f.calls.filter(call => Array.isArray(call.candidates)).length, 1);
});

test('continuous generation runs multiple assignment batches once and exposes live sanitized progress', async t => {
  const f = await project(t);
  for (let i = 0; i < 76; i++) await f.put('views/Page' + i + '.vue', '<template>Live</template>');
  const progressSeen = [];
  f.fixture.during = (request) => {
    if (request.candidates) progressSeen.push(f.engine.getProgress(f.root));
  };
  const plan = await f.engine.planBuild(f.root, '');
  assert.equal(plan.estimatedBatches, 3);
  assert.equal(plan.remainingBatches, 0);
  const result = await f.engine.generateMap(f.root, '', { confirmedScope: plan.scope });
  assert.equal(result.status, 'completed');
  const assignmentCalls = f.calls.filter(call => Array.isArray(call.candidates));
  assert.equal(f.calls.length, 3);
  assert.equal(assignmentCalls.length, 2);
  assert.equal(assignmentCalls[0].candidates.length, 72);
  assert.equal(assignmentCalls[1].candidates.length, 5);
  assert.equal(result.snapshot.nodes.filter(n => n.kind === 'page').length, 1);
  assert.equal(result.snapshot.evidence.length, 77);
  assert.equal(progressSeen.length, 2);
  assert.equal(progressSeen[0].active, true);
  assert.equal(progressSeen[0].stage, 'assigning');
  assert.equal(progressSeen[0].totalStages, 4);
  assert.equal(progressSeen[0].totalBatches, 3);
  assert.equal(progressSeen[0].totalFiles, 77);
  assert.equal(progressSeen[0].processedFiles, 0);
  assert.equal(progressSeen[1].processedFiles, 72);
  assert.equal(progressSeen[1].completedBatches, 2);
  assert.equal(typeof progressSeen[1].inputChars, 'number');
  assert.equal(typeof progressSeen[1].message, 'string');
  assert.equal(f.engine.getProgress(f.root), null);
});

test('cancellation saves a source-free skeleton draft and resume does not repeat the skeleton call', async t => {
  const f = await project(t);
  const control = new AbortController();
  f.fixture.during = (request) => {
    if (request.candidates) control.abort();
  };
  const plan = await f.engine.planBuild(f.root, '');
  await assert.rejects(f.engine.generateMap(f.root, '', { confirmedScope: plan.scope }, control.signal), { name: 'AbortError' });
  assert.equal(f.engine.isBusy(f.root), false);
  assert.equal(f.engine.getProgress(f.root), null);
  const draft = await f.store.readDraft(f.root, f.id);
  assert.ok(draft?.skeleton, 'skeleton progress is preserved');
  assert.equal(draft.phase, 'assign');
  assert.equal(draft.next, 0);
  assert.equal(draft.rows.length, 0);
  assert.doesNotMatch(JSON.stringify(draft), /excerpt|<template>|rawResponse/);
  f.fixture.during = undefined;
  const skeletonCallsBefore = f.calls.filter(call => Array.isArray(call.keyEntries)).length;
  const resumed = await f.build();
  assert.equal(resumed.status, 'completed');
  assert.equal(f.calls.filter(call => Array.isArray(call.keyEntries)).length, skeletonCallsBefore);
  assert.equal(await f.store.readDraft(f.root, f.id), null);
});

test('cancellation after a completed assignment batch preserves those rows for resume', async t => {
  const f = await project(t);
  for (let i = 0; i < 76; i++) await f.put('views/Page' + i + '.vue', '<template>Live</template>');
  f.fixture.response = ({ id }, request) => ({
    id, outcome: 'changed',
    newNode: {
      parentKey: request.skeleton.nodes.find(node => node.kind === 'module').key,
      kind: 'feature', name: 'Resumed capability', summary: 'Created before cancellation',
    },
  });
  const control = new AbortController();
  let assignmentCalls = 0;
  f.fixture.during = (request) => {
    if (!request.candidates) return;
    assignmentCalls += 1;
    if (assignmentCalls === 2) control.abort();
  };
  const plan = await f.engine.planBuild(f.root, '');
  await assert.rejects(f.engine.generateMap(f.root, '', { confirmedScope: plan.scope }, control.signal), { name: 'AbortError' });
  const draft = await f.store.readDraft(f.root, f.id);
  assert.equal(draft.next, 1);
  assert.equal(draft.rows.length, 72);
  assert.equal(draft.phase, 'assign');
  assert.ok(draft.skeleton.nodes.some(node => node.name === 'Resumed capability'));
  assert.ok(draft.rows.some(row => row.items?.[0]?.targetKey), 'completed rows keep their new-node target');
  assert.doesNotMatch(JSON.stringify(draft), /excerpt|changeExcerpt|rawResponse|<template>/);
  f.fixture.during = undefined;
  const skeletonCalls = f.calls.filter(call => Array.isArray(call.keyEntries)).length;
  const resumed = await f.build();
  assert.equal(resumed.status, 'completed');
  assert.equal(resumed.snapshot.evidence.length, 77);
  const resumedNode = resumed.snapshot.nodes.find(node => node.name === 'Resumed capability');
  assert.ok(resumedNode, 'new node created before cancellation survives resume');
  assert.equal(resumedNode.evidenceIds.length, 77);
  assert.equal(f.calls.filter(call => Array.isArray(call.keyEntries)).length, skeletonCalls);
  assert.equal(await f.store.readDraft(f.root, f.id), null);
});

test('v1 snapshots remain readable as upgradeable and incremental updates reuse their tree without a skeleton call', async t => {
  const f = await project(t);
  await f.build();
  const current = await f.read();
  const { canUndo, ...published } = current;
  const v1 = {
    ...published,
    rulesVersion: 1,
    version: current.version + 1,
    generatedAt: new Date().toISOString(),
  };
  await f.store.commitSnapshot(f.root, f.id, v1, { expectedVersion: current.version });
  const downgraded = await f.read();
  assert.equal(downgraded.rulesVersion, 1);
  assert.equal(toCompactTree(downgraded).needsUpgrade, true);
  assert.equal((await f.store.listMaps(f.root)).maps[0].needsUpgrade, true);
  await f.put('views/Added.vue', '<template><h1>新增页面</h1></template>');
  const callsBefore = f.calls.length;
  const { snapshot } = await f.update();
  assert.equal(snapshot.rulesVersion, MODULE_MAP_RULES_VERSION);
  assert.equal(f.calls.length, callsBefore + 1);
  assert.equal(Array.isArray(f.calls.at(-1).keyEntries), false);
  assert.equal(toCompactTree(snapshot).needsUpgrade, false);
});

test('modified files carry only a 400-character change clue during incremental assignment', async t => {
  const f = await project(t);
  await f.build();
  await f.put('views/Live.vue', `${'// stable\n'.repeat(70)}\n<template>Live replay</template>`);
  await f.update();
  const candidate = f.calls.at(-1).candidates[0];
  assert.equal(typeof candidate.changeExcerpt, 'string');
  assert.ok(candidate.changeExcerpt.length <= 400);
  assert.equal('excerpt' in candidate, false);
});

test('repeated compact newNode output is deduplicated so several files share one capability', async t => {
  const f = await project(t);
  for (let i = 0; i < 3; i++) await f.put('views/Shared' + i + '.vue', '<template>Shared</template>');
  f.fixture.response = ({ id }, request) => ({
    id, outcome: 'changed',
    newNode: {
      parentKey: request.skeleton.nodes.find(node => node.kind === 'module').key,
      kind: 'feature', name: 'Shared capability', summary: 'Files cooperating in one capability',
    },
  });
  const { snapshot } = await f.build();
  const nodes = snapshot.nodes.filter(node => node.name === 'Shared capability');
  assert.equal(nodes.length, 1);
  assert.equal(nodes[0].evidenceIds.length, 4);
  assert.equal(snapshot.evidence.length, 4);
});

test('incremental updates allow evidenced new top-level modules and reject unsupported ones', async t => {
  const f = await project(t);
  await f.build();
  await f.put('views/BillingCenter.vue', '<template><h1>Billing center</h1></template>');
  f.fixture.response = ({ id }) => ({
    id, outcome: 'changed', role: 'page_entry',
    newNode: { kind: 'module', parentKey: null, name: 'Billing', summary: 'Billing business capability' },
  });
  const { snapshot } = await f.update();
  const addedModule = snapshot.nodes.find(node => node.kind === 'module' && node.name === 'Billing');
  assert.ok(addedModule, 'evidenced new business can become a first-level module');
  assert.equal(addedModule.parentId, null);
  assert.ok(addedModule.evidenceIds.length > 0);

  await mkdir(join(f.root, 'src/components'), { recursive: true });
  await f.put('src/components/DownloadCard.tsx', 'export function DownloadCard() { return null }');
  await assert.rejects(f.update(), { code: 'invalid_patch' });
});

test('more than three explicit new nodes in one batch are rejected instead of fragmenting the tree', async t => {
  const f = await project(t);
  for (let i = 0; i < 3; i++) await f.put('views/Extra' + i + '.vue', '<template>Extra</template>');
  f.fixture.response = ({ id }, request) => ({
    id, outcome: 'changed',
    newNode: {
      parentKey: request.skeleton.nodes.find(node => node.kind === 'module').key,
      kind: 'feature', name: 'Fragment ' + id, summary: 'Should not be accepted in bulk',
    },
  });
  await assert.rejects(f.build(), { code: 'invalid_patch' });
  assert.equal(await f.read(), null);
});

test('supporting non-page files can attach to pages and modules without gaining previewTarget', async t => {
  const f = await project(t);
  await f.put('views/live-config.json', '{"name":"live","routes":[]}');
  await f.put('views/common.go', 'package views\nfunc SharedHelper() {}\n');
  f.fixture.skeleton = () => ({
    nodes: [
      { key: 'm1', kind: 'module', name: '视频模块', parentKey: null, summary: '视频核心模块' },
      { key: 'p1', kind: 'page', name: '实时预览页', parentKey: '视频模块', summary: '实时监看页面' },
    ],
    apiDomains: [],
  });
  f.fixture.response = (candidate) => {
    if (candidate.file === 'views/common.go') {
      return { id: candidate.id, outcome: 'changed', targetKey: 'm1', role: 'page_entry' };
    }
    return { id: candidate.id, outcome: 'changed', targetKey: 'p1', role: 'page_entry' };
  };
  const { snapshot } = await f.build();
  assert.equal(validateMapSnapshot(snapshot).valid, true);
  const page = snapshot.nodes.find(n => n.kind === 'page');
  assert.equal(page.evidenceIds.length, 2);
  assert.equal(page.previewTarget.file, 'views/Live.vue');
  const configEv = snapshot.evidence.find(e => e.file === 'views/live-config.json');
  assert.notEqual(configEv.role, 'page_entry');
  const mod = snapshot.nodes.find(n => n.kind === 'module');
  assert.equal(mod.evidenceIds.length, 1);
  assert.equal(toCompactTree(snapshot).nodes.find(n => n.id === mod.id).fileCount, 3);
});

test('incremental aliases restore only the selected retire target, report usage once, and leave other bindings intact', async t => {
  const f = await project(t);
  f.fixture.usage = { inputTokens: 120, outputTokens: 30 };
  f.fixture.response = ({ id }) => ({ id, outcome: 'changed', items: [
    { targetKey: 'video', role: 'other' }, { targetKey: 'live', role: 'page_entry' },
  ] });
  const first = await f.build();
  assert.equal(first.audit.requests, 2);
  assert.equal(first.audit.totalTokens, 300);
  const original = first.snapshot.nodes.find(n => n.name === 'Video');
  assert.equal(toCompactTree(first.snapshot).totalFileCount, 1);
  await f.put('views/Live.vue', '<template>Panel</template>');
  f.fixture.response = ({ id, previous }) => {
    const leaf = previous.find(p => p.kind === 'page');
    assert.ok(leaf.id.length < 10);
    return { id, outcome: 'changed', retire: [leaf.id] };
  };
  const plan = await f.engine.planUpdate(f.root, f.id, first.snapshot.version);
  const result = await f.update();
  assert.equal(plan.estimatedChars, result.audit.inputChars);
  assert.ok(result.audit.inputChars < 3000);
  assert.equal(result.snapshot.nodes.length, 1);
  assert.equal(result.snapshot.nodes[0].id, original.id);
  assert.equal(result.snapshot.evidence.length, 1);
});

test('cancelled incremental classification resumes its added node and can be undone', async t => {
  const f = await project(t);
  const { snapshot } = await f.build();
  for (let i = 0; i < 37; i++) await f.put('views/New' + i + '.vue', '<template>Live</template>');
  const controller = new AbortController();
  let step = 0;
  f.fixture.during = () => { if (++step === 2) controller.abort(); };
  f.fixture.response = ({ id }, req) => step === 1 && id === 1
    ? { id, outcome: 'changed', role: 'page_entry', newNode: {
      parentKey: req.skeleton.nodes.find(n => n.kind === 'module').key, kind: 'page', name: 'New page',
    } } : { id, outcome: 'no_op' };
  const plan = await f.engine.planUpdate(f.root, f.id, snapshot.version);
  await assert.rejects(f.engine.applyIncrementalUpdate(f.root, f.id, snapshot.version, plan.scope, {}, controller.signal),
    { name: 'AbortError' });
  assert.equal((await f.read()).version, 1);
  assert.equal((await f.store.readDraft(f.root, f.id)).next, 1);
  const resumed = await f.update();
  assert.equal(step, 3);
  assert.ok(resumed.snapshot.nodes.some(n => n.name === 'New page'));
  const restored = await f.store.undoSnapshot(f.root, f.id, { expectedVersion: 2 });
  assert.ok(!restored.nodes.some(n => n.name === 'New page'));
});

test('renderer facts override model page guesses and dynamic and ambiguous entries never produce direct preview', async t => {
  const f = await project(t);
  await f.put('router.ts', "export default [{path:'/live/:id', component:()=>import('./views/Live.vue')}]");
  await f.put('main.ts', "import {app} from 'electron'; app.whenReady().then(boot)");
  await f.put('service.go', 'package main\nfunc main(){ http.ListenAndServe(":80", nil) }');
  await f.put('DownloadCard.tsx', 'export const DownloadCard = () => <button>save</button>');
  f.fixture.response = ({ id }) => ({ id, outcome: 'changed', role: 'page_entry', targetKey: 'live' });
  const { snapshot } = await f.build();
  const tree = toCompactTree(snapshot);
  const page = tree.nodes.find(n => n.name === 'Live');
  assert.equal(page.previewTarget, undefined);
  assert.equal(page.ui.pageCount, 1);
  assert.equal(page.ui.previewState, 'dynamic_params');
  assert.deepEqual(page.ui.dynamicRouteCandidates[0].dynamicParams, ['id']);
  assert.equal(tree.nodes.find(n => n.name === 'Video').ui.pageCount, 1);
  await f.put('router.ts', "export default [{path:'/live', component:()=>import('./views/Live.vue')}]");
  const changed = await f.check();
  assert.ok(changed.modified.includes('views/Live.vue'));
  f.fixture.response = ({ id }, req) => ({ id, outcome: 'changed', role: 'page_entry',
    targetKey: req.skeleton.nodes.find(n => n.kind === 'page').key });
  const updated = await f.update();
  assert.equal(updated.snapshot.nodes.find(n => n.name === 'Live').previewTarget.file, 'views/Live.vue');
});

test('quick checks reuse unchanged fingerprints but an edited source still requires classification', async t => {
  const f = await project(t);
  const { snapshot } = await f.build();
  const scanner = createModuleMapScanner({ execReadonly: async () => { throw Error('no cli'); } });
  const same = await scanner.checkChanges(f.root, snapshot.baseline, { mode: 'quick' });
  assert.equal(same.reusedFiles, 1);
  assert.deepEqual(same.modified, []);
  await f.put('views/Live.vue', '<template>View</template>');
  const edited = await scanner.checkChanges(f.root, snapshot.baseline, { mode: 'quick' });
  assert.deepEqual(edited.modified, ['views/Live.vue']);
  assert.equal(edited.reusedFiles, 0);
  assert.equal(f.calls.length, 2);
});

test('explicit Go registrations share one API summary and pure server files do not imply a page', async t => {
  const f = await project(t);
  await f.put('worker.go', 'package main\nfunc main(){ http.ListenAndServe(":80",nil) }');
  await f.put('server.go', 'package admin\nfunc bind(){ mux.HandleFunc("GET /orders", list) }');
  f.fixture.response = ({ id, file }) => file.endsWith('.go')
    ? { id, outcome: 'changed', targetKey: 'live', role: 'page_entry' } : { id, outcome: 'no_op' };
  const { snapshot } = await f.build();
  const tree = toCompactTree(snapshot);
  assert.equal(tree.nodes.filter(n => n.kind === 'api_summary').length, 1);
  assert.equal(tree.nodes.find(n => n.kind === 'api_summary').api.endpointCount, 1);
  assert.equal(tree.nodes.find(n => n.name === 'Video').ui, undefined);
  assert.equal(tree.nodes.find(n => n.name === 'Live').kind, 'feature');
  assert.equal(tree.totalFileCount, 2);
  assert.deepEqual(tree.coverage.unassignedPages.map(page => page.file), ['views/Live.vue']);
  await rm(join(f.root, 'server.go'));
  assert.ok(!(await f.update()).snapshot.nodes.some(n => n.kind === 'api_summary'));
});

test('a thousand pages retain distinct entry directories and leave room for backend evidence', t => {
  const sample = {
    apps: [{ id: 'demo', root: '.', kind: 'frontend' }],
    entries: Array.from({ length: 1000 }, (_, i) => ({
      file: 'frontend/src/pages/area-' + String(Math.floor(i / 5)).padStart(4, '0') + '/Example' + i + '.tsx',
      appRoot: '.', role: 'page_entry', title: '示例页面' + i, route: '/example/' + i, exports: ['Example' + i],
    })),
  };
  // Record local timings for comparison without tying correctness to machine speed.
  const elapsed = [];
  let summary;
  for (let i = 0; i < 5; i++) {
    const start = performance.now();
    summary = buildGlobalSummary(sample);
    elapsed.push(performance.now() - start);
  }
  const median = elapsed.sort((a, b) => a - b)[2];
  t.diagnostic('1000 pages, median ' + median.toFixed(3) + ' ms, ' + summary.keyEntries.length + ' entries');
  assert.ok(summary.keyEntries.length > 0);
  assert.equal(new Set(summary.keyEntries.map(item => item.file.split('/').at(-2))).size, summary.keyEntries.length);
  sample.entries.push({ file: 'server/payments.go', appRoot: '.', role: 'service', serviceImplementation: true });
  const mixed = buildGlobalSummary(sample);
  assert.ok(JSON.stringify(mixed).length <= 18000);
  assert.ok(mixed.keyEntries.some(row => row.backend && row.file === 'server/payments.go'));
  assert.ok(mixed.keyEntries.some(row => row.role === 'page_entry'));
});

test('other edits do not resend unchanged unresolved inputs or advance their baseline', async t => {
  const f = await project(t);
  await f.build();
  const before = (await f.read()).baseline.files['views/Live.vue'];
  await f.put('views/Live.vue', '<template>Pending</template>');
  await f.put('views/Added.vue', '<template>New</template>');
  f.fixture.response = ({ id }) => ({ id, outcome: 'unresolved' });
  await f.update();
  await f.put('views/Playback.vue', '<template>Playback</template>');
  f.fixture.response = ({ id }) => ({ id, outcome: 'no_op' });
  const { snapshot } = await f.update();
  assert.deepEqual(f.calls.at(-1).candidates.map(c => c.file), ['views/Playback.vue']);
  assert.equal(snapshot.coverage.uncovered.filter(u => u.reason === 'unresolved').length, 2);
  assert.equal(snapshot.baseline.files['views/Added.vue'], undefined);
  assert.deepEqual(snapshot.baseline.files['views/Live.vue'], before);
  await f.put('views/Live.vue', '<template>Fixed</template>');
  await f.update();
  assert.deepEqual(f.calls.at(-1).candidates.map(c => c.file), ['views/Live.vue']);
  await f.update();
  assert.deepEqual(f.calls.at(-1).candidates.map(c => c.file), ['views/Added.vue']);
  assert.deepEqual((await f.check()).added, []);
});

test('persist only actual last-run counters, never an incomplete token total', async t => {
  const f = await project(t);
  f.fixture.during = request => {
    f.fixture.usage = request.keyEntries ? { inputTokens: 20, outputTokens: 10 } : { inputTokens: 50 };
  };
  const first = await f.build();
  const { current: snapshot } = await f.store.readPublication(f.root, first.snapshot.mapId);
  assert.equal(first.audit.requests, 2);
  assert.equal(first.audit.totalTokens, undefined);
  assert.deepEqual(toCompactTree(snapshot).lastRun, { requests: 2, inputChars: first.audit.inputChars });
  assert.equal(toCompactTree({ ...snapshot, lastRun: { ...snapshot.lastRun, totalTokens: 100 } }).lastRun.totalTokens, 100);
});

test('provider errors, unsupported auxiliary calls and request deadlines remain distinct', async t => {
  const f = await project(t);
  for (const [part, code, status] of [
    [{ type: 'error', error: { message: 'private upstream detail' } }, 'model_error', 502],
    [{ type: 'error', error: { code: 'ACP_AUXILIARY_CALL' } }, 'model_incompatible', 422],
    [{ type: 'tool-call' }, 'model_incompatible', 422],
  ]) {
    f.services.llm.prepareCall = async () => ({ async *stream() { yield part; } });
    await assert.rejects(f.build(), error => {
      assert.equal(error.code, code);
      assert.equal(error.status, status);
      assert.doesNotMatch(error.message, /private upstream/);
      return true;
    });
  }
  f.services.llm.prepareCall = async () => { throw new Error('private upstream detail'); };
  await assert.rejects(f.build(), { code: 'model_error', status: 502 });
  assert.equal(f.engine.isBusy(f.root), false);
  assert.equal(await f.read(), null);
  const slow = await project(t, undefined, 5);
  slow.services.llm.prepareCall = (_, signal) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('missing cancellation')), 1000);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(signal.reason);
    }, { once: true });
  });
  await assert.rejects(slow.build(), { code: 'model_timeout', status: 504 });
  assert.equal(slow.engine.isBusy(slow.root), false);
  assert.equal(await slow.read(), null);
});
