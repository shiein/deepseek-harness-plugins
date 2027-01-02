/**
 * Focused tests for System Module Map local scanning, fingerprints, evidence verification,
 * and node-file pagination. Uses only temporary fixture projects; no VCS mutation and no LLM calls.
 *
 *   node --test test/module-map-scanner.test.mjs
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm, stat, symlink, unlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { createModuleMapScanner } from '../host/module-map-scanner.js';

const tmpRoot = mkdtempSync(join(tmpdir(), 'bf-mm-scan-'));
after(() => rmSync(tmpRoot, { recursive: true, force: true }));

let fixtureSeq = 0;
async function makeProject() {
  fixtureSeq += 1;
  const root = join(tmpRoot, `project-${fixtureSeq}`);
  await mkdir(join(root, 'src/views'), { recursive: true });
  await mkdir(join(root, 'src/router'), { recursive: true });
  await mkdir(join(root, 'src/services'), { recursive: true });
  await mkdir(join(root, 'gateway'), { recursive: true });
  await mkdir(join(root, 'server/src'), { recursive: true });
  await writeFile(join(root, 'package.json'), JSON.stringify({
    name: 'video-web', dependencies: { vue: '^3.0.0' },
  }), 'utf8');
  await writeFile(join(root, 'src/views/PlaybackSearch.vue'), `<template><h1>回放检索</h1></template>
<script>
export default { name: 'PlaybackSearch' }
const token = "visible-not-a-secret-shape"
</script>
`, 'utf8');
  await writeFile(join(root, 'src/router/index.ts'), `import { createRouter } from 'vue-router'
export const router = createRouter({
  routes: [{ path: '/playback/search', name: 'playback-search', component: () => import('../views/PlaybackSearch.vue') }],
})
`, 'utf8');
  await writeFile(join(root, 'src/services/RecordingService.ts'), `export class RecordingService {
  search() { return fetch('/api/recordings') }
}
`, 'utf8');
  await writeFile(join(root, 'gateway/proxy.conf'), `upstream video_backend { server 127.0.0.1:8080; }
`, 'utf8');
  await writeFile(join(root, 'server/package.json'), JSON.stringify({
    name: 'video-server', dependencies: { express: '^4.0.0' },
  }), 'utf8');
  await writeFile(join(root, 'server/src/recording.controller.ts'), `import { Router } from 'express'
export const recordingRouter = Router()
recordingRouter.get('/recordings', (req, res) => res.json([]))
`, 'utf8');
  await writeFile(join(root, '.env'), 'SECRET_TOKEN=must-not-be-read\n', 'utf8');
  return root;
}

test('discover partitions apps, fingerprints content, redacts in-memory excerpts, and keeps secrets out of baseline', async () => {
  const root = await makeProject();
  await writeFile(join(root, 'src/views/SecretTitle.vue'), '<template><h1>api_key=supersecretvalue12345</h1></template>\nexport default { name: "SecretTitle" }\n', 'utf8');
  const scanner = createModuleMapScanner({
    execReadonly: async () => { throw new Error('no cli in test'); },
    now: () => 1_000,
  });
  const discovery = await scanner.discover(root);

  assert.equal(discovery.scanState, 'complete');
  assert.equal(discovery.repoIdentity.vcs, 'none');
  assert.ok(discovery.apps.some((app) => app.root === '.' && app.kind === 'frontend'));
  assert.ok(discovery.apps.some((app) => app.root === 'server' && app.kind === 'backend'));
  const playback = discovery.baseline.files['src/views/PlaybackSearch.vue'];
  assert.ok(playback, 'page file is fingerprinted');
  assert.equal(playback.appRoot, '.');
  assert.equal(playback.role, 'page_entry');
  assert.match(playback.sha256, /^[0-9a-f]{64}$/);
  assert.equal('excerpt' in playback, false);
  assert.equal(discovery.baseline.files['.env'], undefined);
  assert.ok(discovery.uncovered.some((item) => item.path === '.env' && item.reason === 'secret_file_excluded'));

  const pageEntry = discovery.entries.find((item) => item.file === 'src/views/PlaybackSearch.vue');
  assert.ok(pageEntry, 'page entry clue is present in memory');
  assert.match(pageEntry.excerpt, /^1\| /);
  assert.ok(!pageEntry.excerpt.includes('visible-not-a-secret-shape'), 'secret-looking literals are redacted from excerpts');
  assert.equal(pageEntry.title, '回放检索');
  assert.ok(pageEntry.exports.includes('PlaybackSearch'));
  assert.equal(typeof pageEntry.shortClue, 'string');
  assert.ok(pageEntry.shortClue.length <= 160);
  assert.match(pageEntry.shortClue, /回放检索/);
  const secretTitle = discovery.entries.find((item) => item.file === 'src/views/SecretTitle.vue');
  assert.equal(secretTitle.title, undefined);
  assert.doesNotMatch(JSON.stringify({
    title: secretTitle.title,
    exports: secretTitle.exports,
    shortClue: secretTitle.shortClue,
  }), /supersecretvalue12345/);
  assert.equal('excerpt' in discovery.baseline.files[pageEntry.file], false);
  const routeEntry = discovery.entries.find((item) => item.file === 'src/router/index.ts');
  assert.equal(routeEntry.role, 'route');
  assert.equal(routeEntry.route, '/playback/search');
  assert.equal(routeEntry.registered, 'playback-search');
  const gateway = discovery.entries.find((item) => item.file === 'gateway/proxy.conf');
  assert.equal(gateway.role, 'gateway');
  const api = discovery.entries.find((item) => item.file === 'server/src/recording.controller.ts');
  assert.equal(api.role, 'api');
  assert.deepEqual(api.apiEndpoints?.map((item) => [item.method, item.path, item.line]), [['GET', '/recordings', 3]]);
  assert.equal(api.serviceImplementation, true);
  assert.equal(pageEntry.uiEntries?.[0]?.kind, 'page');
  assert.equal(pageEntry.uiEntries?.[0]?.route, '/playback/search');
  assert.equal(pageEntry.uiEntries?.[0]?.lazy, true);
  assert.deepEqual(pageEntry.uiEntries?.[0]?.dynamicParams, undefined);
  assert.equal(pageEntry.uiEntries?.some((item) => item.kind === 'page' && item.realEntry), true);
});

test('static entry index separates real pages, panels, dialogs, components, bootstrap, embeds, and backend endpoints', async () => {
  const root = await makeProject();
  await mkdir(join(root, 'src/pages'), { recursive: true });
  await mkdir(join(root, 'src/components'), { recursive: true });
  await mkdir(join(root, 'cmd/web'), { recursive: true });
  await writeFile(join(root, 'src/pages/Console.jsx'), `import React, { lazy } from 'react'
const AuditPage = lazy(() => import('./AuditPage'))
export default function Console({ showAudit, showShare }) {
  return <main>{showAudit && <AuditPage />}{showShare ? <ShareDialog /> : null}<DownloadCard /></main>
}
function ShareDialog() { return null }
function DownloadCard() { return null }
`, 'utf8');
  await writeFile(join(root, 'src/pages/AuditPage.jsx'), `export default function AuditPage() { return <h1>Audit</h1> }
`, 'utf8');
  await writeFile(join(root, 'src/pages/routes.jsx'), `import { Route } from 'react-router-dom'
import Console from './Console'
export const routes = <Route path="/console/:tenant" element={<Console />} />
`, 'utf8');
  await writeFile(join(root, 'src/main.tsx'), `import { createRoot } from 'react-dom/client'
createRoot(document.getElementById('root')).render(<App />)
`, 'utf8');
  await writeFile(join(root, 'public.html'), '<!doctype html><html><head><title>Standalone</title></head><body></body></html>', 'utf8');
  await mkdir(join(root, 'cmd/web/dist'), { recursive: true });
  await writeFile(join(root, 'cmd/web/dist/index.html'), '<!doctype html><main>Example</main>');
  await writeFile(join(root, 'cmd/web/main.go'), `package main
import "embed"
//go:embed dist/*
var assets embed.FS
func main() { http.ListenAndServe(":8080", http.FileServer(http.FS(assets))) }
`, 'utf8');
  await mkdir(join(root, 'server/src'), { recursive: true });
  await writeFile(join(root, 'server/src/mux.go'), `package api
func register(mux *http.ServeMux) { mux.HandleFunc("/api/audits", listAudits) }
`, 'utf8');
  const scanner = createModuleMapScanner({ execReadonly: async () => { throw new Error('no cli'); } });
  const discovery = await scanner.discover(root);
  const byFile = new Map(discovery.entries.map((item) => [item.file, item]));

  const consoleFacts = byFile.get('src/pages/Console.jsx')?.uiEntries ?? [];
  const audit = byFile.get('src/pages/AuditPage.jsx')?.uiEntries ?? [];
  assert.ok(audit.some((item) => item.kind === 'page' && item.name === 'AuditPage' && item.lazy));
  assert.ok(audit.some((item) => item.name === 'AuditPage' && item.conditional));
  assert.ok(consoleFacts.some((item) => item.kind === 'dialog' && item.name === 'ShareDialog'));
  assert.ok(consoleFacts.some((item) => item.kind === 'component' && item.name === 'DownloadCard'));
  assert.ok(!consoleFacts.some((item) => item.name === 'DownloadCard' && item.kind === 'page'));

  const routeFact = consoleFacts.find(item => item.name === 'Console');
  assert.ok(!byFile.get('src/pages/routes.jsx')?.uiEntries?.some(x => x.kind === 'page'));
  assert.equal(routeFact.kind, 'page');
  assert.equal(routeFact.route, '/console/:tenant');
  assert.deepEqual(routeFact.dynamicParams, ['tenant']);
  assert.equal(routeFact.realEntry, true);

  const mainFacts = byFile.get('src/main.tsx')?.uiEntries ?? [];
  assert.ok(mainFacts.some((item) => item.kind === 'app_bootstrap'));
  assert.ok(!mainFacts.some((item) => item.kind === 'page' && item.name === 'main'));
  assert.equal(byFile.get('public.html')?.uiEntries?.[0]?.kind, 'page');

  const goMain = byFile.get('cmd/web/main.go')?.uiEntries ?? [];
  assert.ok(goMain.some((item) => item.kind === 'embedded_ui' && item.realEntry));
  assert.ok(goMain.some((item) => item.kind === 'service' && item.name === 'main'));
  const mux = byFile.get('server/src/mux.go');
  assert.ok(mux.apiEndpoints.some((item) => item.path === '/api/audits' && ['go_net_http', 'go_mux'].includes(item.framework)));
  assert.equal(mux.serviceImplementation, true);
});

test('tests, tooling, scripts, declarations, and manifests are filtered locally with aggregate statistics', async () => {
  const root = await makeProject();
  await mkdir(join(root, 'src/__tests__'), { recursive: true });
  await mkdir(join(root, 'e2e'), { recursive: true });
  await mkdir(join(root, 'scripts'), { recursive: true });
  await writeFile(join(root, 'src/__tests__/Playback.spec.js'), 'test("playback")');
  await writeFile(join(root, 'e2e/playback.e2e.ts'), 'test("e2e")');
  await writeFile(join(root, 'src/views/Playback.test.js'), 'test("view")');
  await writeFile(join(root, 'src/services/test_playback.py'), 'def test_playback(): pass');
  await writeFile(join(root, 'vite.config.ts'), 'export default {}');
  await writeFile(join(root, 'tsconfig.json'), '{}');
  await writeFile(join(root, 'go.sum'), 'module example.com/demo');
  await writeFile(join(root, 'scripts/deploy.sh'), 'echo deploy');
  await writeFile(join(root, 'scripts/build.ps1'), 'Write-Host build');
  await writeFile(join(root, 'src/types.d.ts'), 'export type Playback = string');
  await writeFile(join(root, 'doc.go'), 'package docs');
  const scanner = createModuleMapScanner({
    execReadonly: async () => { throw new Error('no cli in test'); },
  });
  const discovery = await scanner.discover(root);

  assert.deepEqual(discovery.filteredStats, {
    tests: 4,
    tooling: 3,
    scripts: 2,
    declarations: 2,
    manifests: 2,
    total: 13,
  });
  const entryFiles = new Set(discovery.entries.map((item) => item.file));
  for (const filtered of [
    'src/__tests__/Playback.spec.js',
    'e2e/playback.e2e.ts',
    'src/views/Playback.test.js',
    'src/services/test_playback.py',
    'vite.config.ts',
    'tsconfig.json',
    'go.sum',
    'scripts/deploy.sh',
    'scripts/build.ps1',
    'src/types.d.ts',
    'doc.go',
    'package.json',
    'server/package.json',
  ]) {
    assert.equal(entryFiles.has(filtered), false, `${filtered} must not become an LLM entry`);
  }
  for (const noise of [
    'src/__tests__/Playback.spec.js',
    'vite.config.ts',
    'scripts/deploy.sh',
    'src/types.d.ts',
  ]) {
    assert.equal(discovery.baseline.files[noise], undefined, `${noise} stays outside the business baseline`);
  }
  assert.ok(discovery.baseline.files['package.json'], 'manifests remain local app-structure evidence');
  assert.ok(discovery.entries.some((item) => item.file === 'src/views/PlaybackSearch.vue'));
  const excluded = new Map(discovery.excluded.map((item) => [item.reason, item]));
  assert.equal(excluded.get('filtered_tests').count, 4);
  assert.equal(excluded.get('filtered_tooling').count, 3);
  assert.equal(excluded.get('filtered_manifests').count, 2);
  assert.equal(excluded.get('filtered_tests').path, '<tests>');
  assert.doesNotMatch(JSON.stringify(discovery.excluded), /Playback\.spec|vite\.config|deploy\.sh/);

  // Config files keep only structural keys in shortClue, never comment/host literals.
  await writeFile(join(root, 'gateway/proxy.conf'), '# internal-db-host-10.9.8.7\nupstream video_backend { server 127.0.0.1:8080; }\n', 'utf8');
  const rediscovered = await scanner.discover(root);
  const proxyEntry = rediscovered.entries.find((item) => item.file === 'gateway/proxy.conf');
  assert.doesNotMatch(JSON.stringify(proxyEntry), /internal-db-host-10\.9\.8\.7|127\.0\.0\.1/);

  // Manifest edits and deleted v1 test files do not surface as phantom business changes.
  const v1Baseline = {
    ...rediscovered.baseline,
    files: {
      ...rediscovered.baseline.files,
      'src/__tests__/OldV1.spec.js': { sha256: 'a'.repeat(64), size: 12, mtimeMs: 1, appRoot: '.', role: 'other' },
    },
  };
  await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'video-web', version: '1.0.1', dependencies: { vue: '^3.0.0' } }), 'utf8');
  const report = await scanner.checkChanges(root, v1Baseline, { mode: 'full' });
  assert.deepEqual(report.added, []);
  assert.deepEqual(report.modified, []);
  assert.deepEqual(report.deleted, []);
});

test('checkChanges uses full content fingerprints, detects same-size same-mtime edits, safe deletions, new directories, and unique renames', async () => {
  const root = await makeProject();
  const scanner = createModuleMapScanner({ execReadonly: async () => { throw new Error('no cli'); } });
  const first = await scanner.discover(root);
  const servicePath = join(root, 'src/services/RecordingService.ts');
  const beforeStat = await stat(servicePath);
  const serviceText = await readFile(servicePath, 'utf8');
  await writeFile(servicePath, serviceText.replace('search()', 'lookup()'), 'utf8');
  await utimes(servicePath, beforeStat.atime, beforeStat.mtime);
  await rename(join(root, 'src/views/PlaybackSearch.vue'), join(root, 'src/views/PlaybackSearchRenamed.vue'));
  await mkdir(join(root, 'newcap'), { recursive: true });
  await writeFile(join(root, 'newcap/NewFeature.vue'), '<template>New</template>\n', 'utf8');
  await unlink(join(root, 'server/src/recording.controller.ts'));

  const snapshot = {
    nodes: [
      { id: 'mod_video', parentId: null, evidenceIds: [] },
      { id: 'page_playback', parentId: 'mod_video', evidenceIds: ['ev_page'] },
      { id: 'feature_recording', parentId: 'mod_video', evidenceIds: ['ev_service'] },
      { id: 'api_summary', parentId: null, evidenceIds: ['ev_api'] },
    ],
    evidence: [
      { id: 'ev_page', file: 'src/views/PlaybackSearch.vue' },
      { id: 'ev_service', file: 'src/services/RecordingService.ts' },
      { id: 'ev_api', file: 'server/src/recording.controller.ts' },
    ],
  };
  const report = await scanner.checkChanges(root, first.baseline, { mode: 'full', snapshot });

  assert.deepEqual(report.renamed, [{ from: 'src/views/PlaybackSearch.vue', to: 'src/views/PlaybackSearchRenamed.vue' }]);
  assert.ok(report.modified.includes('src/services/RecordingService.ts'), 'same size and mtime do not hide content edits');
  assert.ok(report.deleted.includes('server/src/recording.controller.ts'));
  assert.ok(report.added.includes('newcap/NewFeature.vue'));
  assert.ok(report.addedDirectories.includes('newcap'));
  assert.equal(report.scanState, 'complete');
  assert.equal(report.deletionSafety, 'complete');
  assert.equal(report.identityConflict, false);
  for (const id of ['page_playback', 'feature_recording', 'api_summary', 'mod_video']) {
    assert.ok(report.affectedNodeIds.includes(id), `expected affected node ${id}`);
  }
  assert.equal(typeof report.discovery, 'object');
  assert.ok(report.discovery.entries.length > 0, 'host-internal discovery carries in-memory entries');
});

test('quick checks use metadata as a preliminary pass while full checks keep content fingerprint validation', async () => {
  const root = await makeProject();
  const scanner = createModuleMapScanner({ execReadonly: async () => { throw new Error('no cli'); } });
  const first = await scanner.discover(root);
  const cleanQuick = await scanner.checkChanges(root, first.baseline, { mode: 'quick' });
  assert.equal(cleanQuick.mode, 'quick');
  assert.equal(cleanQuick.fingerprintVerified, false);
  assert.equal(cleanQuick.identityVerified, false);
  assert.deepEqual(cleanQuick.added, []);
  assert.deepEqual(cleanQuick.modified, []);
  assert.deepEqual(cleanQuick.deleted, []);
  assert.equal('discovery' in cleanQuick, false);

  const servicePath = join(root, 'src/services/RecordingService.ts');
  const serviceText = await readFile(servicePath, 'utf8');
  await writeFile(servicePath, serviceText.replace('search()', 'lookup()'));
  const quick = await scanner.checkChanges(root, first.baseline, { mode: 'quick' });
  assert.deepEqual(quick.modified, ['src/services/RecordingService.ts']);
  assert.equal(quick.fingerprintVerified, false);

  const beforeStat = await stat(servicePath);
  await utimes(servicePath, beforeStat.atime, beforeStat.mtime);
  const full = await scanner.checkChanges(root, first.baseline, { mode: 'full' });
  assert.equal(full.mode, 'full');
  assert.deepEqual(full.modified, ['src/services/RecordingService.ts']);
  assert.equal(typeof full.discovery, 'object');
});

test('verifyEvidenceBatch verifies more than 60 items, corrects moved symbol lines, and never reads secret or outside-root files', async () => {
  const root = await makeProject();
  const scanner = createModuleMapScanner({ now: () => 2_000 });
  const base = { appRoot: '.', role: 'service' };
  const items = [
    { ...base, id: 'exact', file: 'src/services/RecordingService.ts', line: 1, symbol: 'RecordingService', status: 'inferred' },
    { ...base, id: 'moved', file: 'src/services/RecordingService.ts', line: 99, symbol: 'RecordingService', status: 'unchecked' },
    { ...base, id: 'file-only', file: 'src/services/RecordingService.ts', status: 'unchecked' },
    { ...base, id: 'missing', file: 'src/services/DeletedService.ts', status: 'located' },
    { ...base, id: 'secret', file: '.env', status: 'located' },
    { ...base, id: 'outside', file: '../outside.ts', status: 'located' },
  ];
  for (let index = 0; index < 65; index += 1) {
    items.push({ ...base, id: `bulk_${index}`, file: 'src/services/RecordingService.ts', symbol: 'RecordingService', status: 'unchecked' });
  }
  const verified = await scanner.verifyEvidenceBatch(root, items, { batchSize: 17 });
  assert.equal(verified.length, items.length);
  const byId = new Map(verified.map((item) => [item.id, item]));
  assert.equal(byId.get('exact').status, 'located');
  assert.equal(byId.get('exact').verification.symbolMatched, true);
  assert.equal(byId.get('moved').status, 'located');
  assert.equal(byId.get('moved').line, 1);
  assert.equal(byId.get('moved').lineCorrected, true);
  assert.equal(byId.get('file-only').status, 'located');
  assert.equal(byId.get('missing').status, 'missing');
  assert.equal(byId.get('secret').status, 'unchecked');
  assert.equal(byId.get('secret').verification.secretExcluded, true);
  assert.equal(byId.get('outside').status, 'unchecked');
  assert.equal(byId.get('outside').verification.outsideRoot, true);
  assert.equal(byId.get('bulk_64').status, 'located');
  assert.equal(byId.get('bulk_64').verification.checkedAt, new Date(2_000).toISOString());
});

test('getNodeFiles aggregates module descendants, deduplicates repeated file evidence, and paginates deterministically', async () => {
  const scanner = createModuleMapScanner();
  const snapshot = {
    nodes: [
      { id: 'mod', parentId: null, kind: 'module', evidenceIds: ['ev_mod'] },
      { id: 'page', parentId: 'mod', kind: 'page', evidenceIds: ['ev_page', 'ev_page_dup'] },
      { id: 'feature', parentId: 'mod', kind: 'feature', evidenceIds: ['ev_feature'] },
    ],
    evidence: [
      { id: 'ev_mod', file: 'z/ModuleService.ts', role: 'service', line: 2, status: 'located' },
      { id: 'ev_page', file: 'a/Search.vue', role: 'page_entry', line: 1, status: 'located' },
      { id: 'ev_page_dup', file: 'a/Search.vue', role: 'page_entry', line: 1, status: 'located' },
      { id: 'ev_feature', file: 'b/export.ts', role: 'service', line: 4, status: 'inferred' },
    ],
  };
  const first = await scanner.getNodeFiles(snapshot, 'mod', { offset: 0, limit: 2 });
  assert.equal(first.total, 3);
  assert.equal(first.items.length, 2);
  assert.equal(first.hasMore, true);
  assert.deepEqual(first.items.map((item) => item.file), ['a/Search.vue', 'b/export.ts']);
  assert.deepEqual(first.items[0].evidenceIds.sort(), ['ev_page', 'ev_page_dup']);
  const second = await scanner.getNodeFiles(snapshot, 'mod', { offset: 2, limit: 2 });
  assert.equal(second.total, 3);
  assert.equal(second.items.length, 1);
  assert.equal(second.hasMore, false);
  assert.equal(second.items[0].file, 'z/ModuleService.ts');
  const leaf = await scanner.getNodeFiles(snapshot, 'page', { offset: 0, limit: 50 });
  assert.equal(leaf.total, 1);
  await assert.rejects(() => scanner.getNodeFiles(snapshot, 'missing', {}), /not found/);
});

test('real roots must resolve and symlinked evidence cannot escape the project root', async () => {
  const root = await makeProject();
  const scanner = createModuleMapScanner();
  await assert.rejects(() => scanner.discover(join(root, 'does-not-exist')), (error) => {
    assert.equal(error.code, 'invalid_project');
    return true;
  });
  const outside = join(tmpRoot, 'outside-evidence.ts');
  await writeFile(outside, 'export const outside = true\n', 'utf8');
  await symlink(outside, join(root, 'linked-outside.ts'));
  const [verified] = await scanner.verifyEvidenceBatch(root, [{
    id: 'symlink', appRoot: '.', file: 'linked-outside.ts', role: 'service', status: 'located',
  }]);
  assert.equal(verified.status, 'unchecked');
  assert.equal(verified.verification.outsideRoot, true);
});

test('truncated enumeration suppresses deletion claims instead of treating unscanned paths as deleted', async () => {
  const root = await makeProject();
  const scanner = createModuleMapScanner({ execReadonly: async () => { throw new Error('no cli'); } });
  const first = await scanner.discover(root);
  const report = await scanner.checkChanges(root, first.baseline, {
    mode: 'full',
    discovery: { maxFiles: 2 },
  });
  assert.equal(report.scanState, 'truncated');
  assert.equal(report.deletionSafety, 'deletions_suppressed_incomplete_scan');
  assert.deepEqual(report.deleted, []);
  assert.ok(report.uncovered.some((item) => item.reason === 'max_files_exceeded'));
});

test('ambiguous duplicate content is reported as add/delete rather than guessed as a rename', async () => {
  const root = await makeProject();
  const scanner = createModuleMapScanner({ execReadonly: async () => { throw new Error('no cli'); } });
  const first = await scanner.discover(root);
  const source = await readFile(join(root, 'src/views/PlaybackSearch.vue'), 'utf8');
  await writeFile(join(root, 'src/views/PlaybackCopyA.vue'), source, 'utf8');
  await writeFile(join(root, 'src/views/PlaybackCopyB.vue'), source, 'utf8');
  await unlink(join(root, 'src/views/PlaybackSearch.vue'));
  const report = await scanner.checkChanges(root, first.baseline, { mode: 'full' });
  assert.deepEqual(report.renamed, []);
  assert.ok(report.deleted.includes('src/views/PlaybackSearch.vue'));
  assert.ok(report.added.includes('src/views/PlaybackCopyA.vue'));
  assert.ok(report.added.includes('src/views/PlaybackCopyB.vue'));
});

test('a changed route below the first excerpt is included without persisting source or resending unchanged entries', async () => {
  const root = await makeProject();
  const scanner = createModuleMapScanner({ execReadonly: async () => { throw new Error('absent'); } });
  const file = join(root, 'src/router/index.ts');
  const routes = Array.from({ length: 95 }, (_, i) => "add({ path: '/item" + i + "' })").join('\n');
  await writeFile(file, routes);
  const { baseline } = await scanner.discover(root);
  assert.doesNotMatch(JSON.stringify(baseline), /\/item94/);
  await writeFile(file, routes + "\nadd({ path: '/replay' })");
  const report = await scanner.checkChanges(root, baseline);
  assert.equal(report.discovery.entries.length, 1);
  assert.match(report.discovery.entries[0].excerpt, /96\| .*replay/);
  assert.doesNotMatch(report.discovery.entries[0].excerpt, /item12/);
});

test('local SVN revision metadata is advisory and a different repository UUID blocks incremental reuse', async () => {
  const root = await makeProject();
  let revision = '101';
  let uuid = 'aaa';
  const scanner = createModuleMapScanner({ execReadonly: async (cmd, args) => {
    if (cmd !== 'svn') throw new Error('no git');
    assert.equal(args[0], 'info');
    return args[2] === 'repos-uuid' ? uuid : revision;
  } });
  const original = await scanner.discover(root);
  assert.equal(original.repoIdentity.label, 'r101');
  revision = '102';
  await writeFile(join(root, 'src/views/AfterUpdate.vue'), '<template>New</template>');
  const changes = await scanner.checkChanges(root, original.baseline, { snapshot: original });
  assert.equal(changes.identityConflict, false);
  assert.equal(changes.discovery.repoIdentity.label, 'r102');
  assert.deepEqual(changes.added, ['src/views/AfterUpdate.vue']);
  uuid = 'bbb';
  assert.equal((await scanner.checkChanges(root, original.baseline, { snapshot: original })).identityConflict, true);
});

test('skip fingerprinted dist outputs without false deletions while retaining source and deep packages', async () => {
  const root = await makeProject();
  const scanner = createModuleMapScanner();
  const deep = 'backend/src/main/java/com/example/product/modules/payroll/services/impl/daily/status/Payroll.java';
  await mkdir(join(root, deep, '..'), { recursive: true });
  await writeFile(join(root, deep), 'class Payroll {}');
  for (const dir of ['web/preview-dist', 'client-dist']) {
    await mkdir(join(root, dir, 'assets'), { recursive: true });
    await writeFile(join(root, dir, 'index.html'), '<html></html>');
  }
  const before = await scanner.discover(root);
  assert.ok(before.entries.some(e => e.file === deep));
  assert.equal(before.scanState, 'complete');
  await writeFile(join(root, 'client-dist/Source.vue'), '<template>Source</template>');
  for (const dir of ['web/preview-dist', 'client-dist']) {
    await writeFile(join(root, dir, 'assets/chunk-abC_1234.js'), '/* bundle */');
  }
  const report = await scanner.checkChanges(root, before.baseline);
  assert.equal(report.discovery.filteredStats.generated, 2);
  assert.deepEqual(report.deleted, []);
  assert.ok(report.added.includes('client-dist/Source.vue'));
  assert.ok(!report.discovery.entries.some(e => e.file.startsWith('web/preview-dist/')));
  const limited = await scanner.discover(root, { maxDepth: 12 });
  assert.ok(limited.uncovered.some(x => x.reason === 'max_depth_exceeded'));
});

test('byte cap selects the same sorted prefix for full scans and mixed quick reuse', async t => {
  const root = await mkdtemp(join(tmpdir(), 'bf-scan-order-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const files = Array.from({ length: 12 }, (_, i) => String(i).padStart(2, '0') + '.ts');
  for (const file of files) await writeFile(join(root, file), 'a'.repeat(4096));
  const scanner = createModuleMapScanner({ execReadonly: async () => '' });
  const previous = (await scanner.discover(root)).baseline.files;
  delete previous[files[0]];
  for (const quick of [true, false]) {
    const result = await scanner.discover(root, { maxTotalBytes: 4 * 4096, quick, previous });
    assert.deepEqual(Object.keys(result.baseline.files).sort(), files.slice(0, 4));
    assert.equal(result.scanState, 'truncated');
    assert.equal(result.uncovered.filter(x => x.reason === 'max_bytes_exceeded').length, 8);
  }
});

test('route evidence links mixed imports and lazy comments within a route and detects app pages', async t => {
  const root = await mkdtemp(join(tmpdir(), 'bf-routes-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'src/app/feed'), { recursive: true });
  await writeFile(join(root, 'src/app/feed/page.tsx'), 'export default function Feed(){return <em/>}');
  await writeFile(join(root, 'src/router.ts'), `import home, { helper } from './Home.vue'
    const routes = [{path:'/home', meta:{title:'Home'}, component:home},
      {path:'/skip',redirect:'/home'}, {path:'/lazy',component:()=>import(/* webpackChunkName: 'C' */ './Lazy.vue')}]`);
  for (const file of ['Lazy.vue', 'Home.vue']) await writeFile(join(root, 'src', file), '<template><p>app</p></template>');
  const { entries } = await createModuleMapScanner({ execReadonly: async () => '' }).discover(root);
  const pages = file => entries.find(item => item.file === file)?.uiEntries?.filter(x => x.kind === 'page') ?? [];
  assert.deepEqual(pages('src/Home.vue').map(x => x.route), ['/home']);
  assert.deepEqual(pages('src/Lazy.vue').map(x => x.route), ['/lazy']);
  assert.equal(pages('src/app/feed/page.tsx').length, 1);
});
