/** Client 面板 Host 服务（方案 §4.3、§10）：同一 owner/workspace 的 status/stop 投影；异属会话无可见性。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, cp, readFile, writeFile, rm, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session'
import { installSessions, liveSession } from '../support/dsh.ts'
import { RunnerClient } from '../../src/host/runner-client.ts'
import { SessionRegistry } from '../../src/host/session-registry.ts'
import type { SessionRegistryOptions } from '../../src/host/session-registry.ts'
import { PanelService } from '../../src/host/panel-service.ts'
import type { PanelSnapshot } from '../../src/client/protocol.ts'
import type { PreviewCaller } from '../../src/host/caller.ts'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { PreviewPlan } from '../../src/shared/contracts.ts'
import { fingerprintJson } from '../../src/shared/fingerprint.ts'

const options = { timeout: 60000 }

async function setup(t: { after(callback: () => Promise<void>): void }, extra: SessionRegistryOptions = {}) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'dsh-panel-')))
  const workspace = join(dir, 'workspace')
  await mkdir(workspace)
  await cp(new URL('../fixtures/static-multipage/', import.meta.url), join(workspace, 'public'), { recursive: true })
  const project = { id: 'site', root: '.', runtime: { strategy: 'static', adapter: 'static', publicRoot: 'public' }, targets: [{ id: 'index', selector: { kind: 'file', path: 'public/index.html' } }] }
  await writeFile(join(workspace, 'page-preview.config.json'), JSON.stringify({ schemaVersion: 1, projects: [project] }))
  const dataDir = join(dir, 'plugin')
  const ctx = new Context()
  const sessions = installSessions(ctx)
  const client = new RunnerClient({ dataDir })
  const registry = new SessionRegistry(client, undefined, { dataDir, ...extra })
  const service = new PanelService(ctx, registry, sessions)
  await liveSession(ctx, 'owner-A', workspace)
  await liveSession(ctx, 'owner-B', workspace)
  t.after(async () => {
    assert.deepEqual(await client.dispose(), { residual: [] })
    ctx.fiber.dispose()
    await rm(dir, { recursive: true, force: true })
  })
  const unknown = { status: 'unknown' as const, source: 'none' as const, reason: 'test' }
  const plan: PreviewPlan = { projectId: 'site', targetId: 'index', selector: { kind: 'file', path: 'public/index.html' }, scope: 'page', strategy: 'static', adapter: { id: 'static', version: '0.0.0' }, toolchain: {}, requirements: ['mock-only'], process: { kind: 'in-runner' }, readiness: { serviceDeadlineMs: 3000, targetDeadlineMs: 3000 }, capabilities: { scopes: {}, isolatedRender: unknown, scenarioApply: unknown, scenarioReset: unknown, refresh: unknown, captureCurrentView: unknown, runtimeErrors: unknown, readinessAssertion: unknown, network: [] }, fingerprints: { config: fingerprintJson(project) }, missing: [], knownDifferences: [] }
  return { ctx, sessions, client, registry, service, plan, workspace }
}

async function nextMatching(iterator: AsyncIterator<PanelSnapshot>, predicate: (snapshot: PanelSnapshot) => boolean, rounds = 50): Promise<PanelSnapshot> {
  for (let index = 0; index < rounds; index++) {
    const { value, done } = await iterator.next()
    if (done) throw new Error('Panel stream ended before the expected snapshot')
    if (predicate(value)) return value
  }
  throw new Error('Panel stream did not produce the expected snapshot')
}

test('panel follow streams the same owner projection and stop shares the owned cleanup path', options, async t => {
  const f = await setup(t)
  const control = new AbortController()
  const stream = f.service.follow('owner-A', control.signal)
  const iterator = stream[Symbol.asyncIterator]()
  t.after(() => { control.abort(); void iterator.return?.(undefined) })
  const initial = (await iterator.next()).value
  assert.deepEqual(initial, { previews: [], diagnostics: [] })
  const started = await f.client.start('first', f.plan, f.workspace, { ownerSessionId: 'owner-A' })
  assert.ok(started.previewId)
  const ready = await nextMatching(iterator, snapshot => snapshot.previews.some(value => value.previewId === 'first' && value.state === 'reachable' && value.url !== undefined))
  const row = ready.previews.find(value => value.previewId === 'first')!
  assert.equal(row.projectId, 'site')
  assert.equal(row.readiness.serviceReachable.status, 'proven')
  const foreign = await f.service.stop('owner-B', 'first')
  assert.equal(foreign.status, 'not_found')
  assert.ok((await f.client.status(f.workspace, 'owner-A', 'first')).previews?.[0]?.state !== 'stopped', 'Foreign stop must not stop the owned preview')
  const reply = await f.service.stop('owner-A', 'first')
  assert.equal(reply.status, 'ok')
  assert.equal(reply.previewId, 'first')
  assert.equal(reply.state, 'stopped')
  await nextMatching(iterator, snapshot => snapshot.previews.every(value => value.previewId !== 'first' || value.state === 'stopped'))
})

test('panel snapshots and change waits are owner-scoped and abort cleanly', options, async t => {
  const f = await setup(t)
  assert.deepEqual(await f.registry.panelSnapshot({ ownerSessionId: 'owner-A', workspaceRoot: f.workspace }), { previews: [], diagnostics: [] })
  await f.client.start('first', f.plan, f.workspace, { ownerSessionId: 'owner-A' })
  for (let index = 0; index < 200; index++) {
    if ((await f.client.status(f.workspace, 'owner-A', 'first')).previews?.[0]?.state === 'reachable') break
    await delay(10)
  }
  const own = await f.registry.panelSnapshot({ ownerSessionId: 'owner-A', workspaceRoot: f.workspace })
  assert.equal(own.previews.length, 1)
  assert.equal(own.previews[0]?.previewId, 'first')
  assert.equal(own.previews[0]?.state, 'reachable')
  assert.deepEqual(await f.registry.panelSnapshot({ ownerSessionId: 'owner-B', workspaceRoot: f.workspace }), { previews: [], diagnostics: [] })
  assert.equal((await f.registry.stopForOwner({ ownerSessionId: 'owner-B', workspaceRoot: f.workspace }, 'first')).status, 'not_found')
  const version = await f.registry.panelChanges(0, AbortSignal.timeout(1000))
  assert.equal(await f.registry.panelChanges(version!, AbortSignal.timeout(25)), undefined)
  assert.equal((await f.service.stop('owner-A', 'first')).status, 'ok')
  await assert.rejects(async () => { for await (const _ of f.service.follow('missing-session', AbortSignal.timeout(2000))) { void _ } })
})

test('panel suggestion open shares the tool open path: payload validation, ownership and takeover',
  options, async t => {
  const f = await setup(t)
  const file = JSON.stringify({ kind: 'file', path: 'public/index.html' })
  const malformed = await f.service.open('owner-A', { projectId: 'site', target: '{broken' })
  assert.equal(malformed.status, 'error')
  assert.equal(malformed.diagnostics[0]?.code, 'config_invalid')
  const invalid = await f.service.open('owner-A', { projectId: 'site', target: JSON.stringify({ kind: 'file' }) })
  assert.equal(invalid.status, 'error')
  assert.equal(invalid.diagnostics[0]?.code, 'config_invalid')
  const missing = await f.service.open('owner-A', { projectId: 'unknown', target: file })
  assert.equal(missing.status, 'not_found')
  const opened = await f.service.open('owner-A', { projectId: 'site', target: file })
  assert.equal(opened.status, 'ok')
  assert.ok(opened.previewId && opened.url)
  // 面板打开与工具 open 同一条链路：就绪、owner 投影与接管诊断一致。
  const snapshot = await f.registry.panelSnapshot({ ownerSessionId: 'owner-A', workspaceRoot: f.workspace })
  assert.equal(snapshot.previews[0]?.previewId, opened.previewId)
  const page = await (await fetch(opened.url!)).text()
  assert.ok(page.includes('<h1>真实静态样本</h1>'))
  const taken = await f.service.open('owner-B', { projectId: 'site', target: file })
  assert.equal(taken.status, 'ok')
  assert.ok(taken.diagnostics.some(value => value.code === 'preview_taken_over'))
  const afterTakeover = await f.registry.panelSnapshot({ ownerSessionId: 'owner-A', workspaceRoot: f.workspace })
  assert.ok(afterTakeover.previews.every(value => value.state === 'stopped'),
    'A 被接管后只应看到已停止的旧预览，不应看到 B 的新预览')
  assert.equal((await f.registry.panelSnapshot({ ownerSessionId: 'owner-B', workspaceRoot: f.workspace }))
    .previews[0]?.previewId, taken.previewId)
  assert.equal((await f.service.stop('owner-B', taken.previewId!)).status, 'ok')
  await assert.rejects(f.service.open('missing-session', { projectId: 'site', target: file }))
  })

test('panel snapshots include availableScenarios and unmatchedItems, and refresh stays owner-scoped',
  options, async t => {
  const f = await setup(t)
  const sceneProject = {
    id: 'site', root: '.',
    runtime: { strategy: 'static', adapter: 'static', publicRoot: 'public' },
    targets: [{ id: 'index', selector: { kind: 'file', path: 'public/index.html' } }],
    scenarios: { empty: { businessPaths: ['/api/**'], http: [] }, loaded: { businessPaths: ['/api/**'], http: [] } },
  }
  await writeFile(join(f.workspace, 'page-preview.config.json'), JSON.stringify({
    schemaVersion: 1, projects: [sceneProject],
  }))
  const target = JSON.stringify({ kind: 'file', path: 'public/index.html' })
  const opened = await f.registry.open({ projectId: 'site', target: JSON.parse(target), scenario: 'empty' }, {
    agent: { id: 'owner-A', session: f.sessions.get(SessionId('owner-A'))! },
    callId: 'c1', rootCallId: 'c1', name: 'open', arguments: {},
    signal: AbortSignal.timeout(5000), token: Symbol('t'), deferContext() {}, concludeTurn() {},
  } as never)
  assert.equal(opened.status, 'ok')
  const previewId = opened.preview!.previewId
  await fetch(new URL('/api/missing-from-panel', opened.preview!.url!))
  const snapshot = await f.registry.panelSnapshot({ ownerSessionId: 'owner-A', workspaceRoot: f.workspace })
  assert.deepEqual(snapshot.previews[0]?.availableScenarios, ['empty', 'loaded'])
  assert.deepEqual(snapshot.previews[0]?.unmatchedItems, [{ method: 'GET', path: '/api/missing-from-panel', count: 1 }])
  assert.equal((await f.service.refresh('owner-B', { previewId })).status, 'not_found')
  const ownRefresh = await f.service.refresh('owner-A', { previewId })
  assert.equal(ownRefresh.status, 'unsupported')
  assert.equal((await f.service.stop('owner-A', previewId)).status, 'ok')
})


test('R7 progress is owner scoped before a preview exists, cancellation removes it', options, async t => {
  const f = await setup(t, { r7: true })
  const control = new AbortController()
  const stream = f.service.followV2('owner-A', control.signal)[Symbol.asyncIterator]()
  t.after(async () => { control.abort(); await stream.return?.() })
  await stream.next()
  const request = new AbortController()
  const next = nextMatching(stream, snapshot => !!snapshot.pendingRequest)
  const opening = f.service.open('owner-A', { projectId: 'site',
    target: JSON.stringify({ kind: 'file', path: 'public/index.html' }) }, request.signal)
  const progress = await next
  assert.ok(progress.pendingRequest?.requestId)
  assert.ok(progress.pendingRequest.startedAt <= Date.now())
  assert.equal(f.registry.pendingRequest('owner-B'), undefined)
  request.abort()
  await opening
  assert.equal(f.registry.pendingRequest('owner-A'), undefined)
})

function execFor(session: { id: string }, signal = AbortSignal.timeout(5000)) {
  return {
    agent: { id: session.id, session }, callId: 'panel-test-' + Math.random(), rootCallId: 'root',
    name: 'page_preview_open', arguments: {}, signal, token: Symbol('panel-test'),
    deferContext() {}, concludeTurn() {},
  } as never
}

async function writeAmbiguousProjects(workspace: string, selector: Record<string, unknown> = {
  kind: 'file', path: 'public/index.html',
}, targetId = 'index', additional: Array<readonly [string, string]> = []) {
  for (const [id, root] of [['other', 'other'], ...additional] as Array<readonly [string, string]>) {
    await mkdir(join(workspace, root, 'public'), { recursive: true })
    await writeFile(join(workspace, root, 'public/index.html'),
      '<!doctype html><html><body><h1>' + id + '</h1></body></html>')
  }
  const project = (id: string, root: string) => ({
    id, root,
    runtime: { strategy: 'static', adapter: 'static', publicRoot: 'public' },
    targets: [{ id: targetId, selector }],
    scenarios: { empty: { businessPaths: ['/api/**'], http: [] } },
  })
  await writeFile(join(workspace, 'page-preview.config.json'), JSON.stringify({
    schemaVersion: 1,
    projects: [project('site', '.'), project('other', 'other'),
      ...additional.map(([id, root]) => project(id, root))],
  }))
}

async function writeAmbiguousVueProjects(workspace: string) {
  for (const root of ['.', 'other']) {
    const base = join(workspace, root)
    await mkdir(join(base, 'src'), { recursive: true })
    await mkdir(join(base, 'node_modules/vue'), { recursive: true })
    await mkdir(join(base, 'node_modules/vite'), { recursive: true })
    await mkdir(join(base, 'node_modules/@vitejs/plugin-vue'), { recursive: true })
    await writeFile(join(base, 'package.json'), JSON.stringify({
      dependencies: { vue: '^3', vite: '^5', '@vitejs/plugin-vue': '^5' },
    }))
    await writeFile(join(base, 'node_modules/vue/package.json'), JSON.stringify({ name: 'vue', version: '3.4.27' }))
    await writeFile(join(base, 'node_modules/vite/package.json'), JSON.stringify({ name: 'vite', version: '5.2.12' }))
    await writeFile(join(base, 'node_modules/@vitejs/plugin-vue/package.json'),
      JSON.stringify({ name: '@vitejs/plugin-vue', version: '5.1.4' }))
    await writeFile(join(base, 'index.html'), '<script type="module" src="/src/main.js"></script>')
    await writeFile(join(base, 'src/router.js'), 'export default { install() {} }')
    await writeFile(join(base, 'src/main.js'), "import { createApp } from 'vue'; import App from './Target.vue'; "
      + "import router from './router.js'; createApp(App).use(router).mount('#app')")
    await writeFile(join(base, 'src/Target.vue'), '<template><h1>ambiguous vue</h1></template>')
  }
  const project = (id: string, root: string) => ({
    id, root,
    runtime: { adapter: 'vue-vite', strategy: 'isolated', requirements: [] },
    targets: [{ id: 'index', selector: { kind: 'file', path: 'src/Target.vue' } }],
  })
  await writeFile(join(workspace, 'page-preview.config.json'), JSON.stringify({
    schemaVersion: 1, projects: [project('main', '.'), project('other', 'other')],
  }))
}

async function prepareAmbiguous(t: { after(callback: () => Promise<void>): void },
  extra: SessionRegistryOptions = {}, openArgs: Record<string, unknown> = {}) {
  const f = await setup(t, { r7: true, ...extra })
  await writeAmbiguousProjects(f.workspace)
  const session = f.sessions.get(SessionId('owner-A'))!
  const result = await f.registry.open({
    intent: 'index', scope: 'page', strategy: 'static', requirements: ['mock-only'],
    scenario: 'empty', waitFor: 'mount', ...openArgs,
  }, execFor(session))
  const pending = f.registry.pendingRequest('owner-A')
  return { ...f, session, result, pending }
}

test('R7 pending candidates are capped at three on tool and panel projections', options, async t => {
  const f = await setup(t, { r7: true })
  await writeAmbiguousProjects(f.workspace, { kind: 'file', path: 'public/index.html' }, 'index', [
    ['third', 'third'], ['fourth', 'fourth'],
  ])
  const session = f.sessions.get(SessionId('owner-A'))!
  const result = await f.registry.open({ intent: 'index' }, execFor(session))
  assert.equal(result.status, 'needs_selection', JSON.stringify(result))
  assert.equal(result.candidates?.length, 3)
  assert.equal(f.registry.pendingRequest('owner-A')?.candidates?.length, 3)
})

test('R7 followV2 candidates are clickable once and preserve the original offline open request',
  options, async t => {
  const f = await prepareAmbiguous(t)
  assert.equal(f.result.status, 'needs_selection', JSON.stringify(f.result))
  assert.equal(f.result.candidates?.length, 2)
  assert.equal(f.pending?.stage, 'choose')
  assert.equal(f.pending?.candidates?.length, 2)
  assert.ok(f.pending.expiresAt! > Date.now())
  assert.equal(f.registry.pendingRequest('owner-B'), undefined)

  const control = new AbortController()
  const stream = f.service.followV2('owner-A', control.signal)[Symbol.asyncIterator]()
  t.after(async () => { control.abort(); await stream.return?.() })
  const snapshot: PanelSnapshot | undefined = (await stream.next()).value
  assert.equal(snapshot?.pendingRequest?.requestId, f.pending.requestId)
  assert.equal(snapshot?.pendingRequest?.stage, 'choose')
  const streamedCandidates = snapshot?.pendingRequest?.candidates ?? []
  assert.deepEqual(streamedCandidates.map(candidate => candidate.projectId).sort(), ['other', 'site'])
  assert.ok(streamedCandidates.every(candidate => !('target' in candidate)))
  const legacyControl = new AbortController()
  const legacyStream = f.service.follow('owner-A', legacyControl.signal)[Symbol.asyncIterator]()
  const legacyInitial = (await legacyStream.next()).value
  assert.ok(!('pendingRequest' in legacyInitial))
  legacyControl.abort()
  await legacyStream.return?.()
  control.abort()
  await stream.return?.()

  const candidate = f.pending.candidates!.find(value => value.projectId === 'site')!
  const request = { requestId: f.pending.requestId, candidateId: candidate.candidateId }
  const [first, second] = await Promise.all([
    f.service.choose('owner-A', request), f.service.choose('owner-A', request),
  ])
  assert.equal(first.status, 'ok', JSON.stringify(first))
  assert.equal(second.status, 'ok', JSON.stringify(second))
  assert.equal(second.previewId, first.previewId)
  const repeated = await f.service.choose('owner-A', request)
  assert.equal(repeated.previewId, first.previewId)

  const inspection = await f.client.inspect(f.workspace, 'owner-A', first.previewId)
  const plan = inspection.previews[0]?.plan
  assert.equal(plan?.scenario, 'empty')
  assert.equal(plan?.strategy, 'static')
  assert.equal(plan?.scope, 'page')
  assert.equal(plan?.viewport, undefined)
  assert.deepEqual(plan?.requirements, ['mock-only'])
  const foreign = await f.service.choose('owner-B', request)
  assert.notEqual(foreign.status, 'ok')
  assert.equal((await f.client.inspect(f.workspace, 'owner-B')).previews.length, 0)
  const movedWorkspace = await f.registry.chooseCandidate(f.session, {
    ownerSessionId: 'owner-A', workspaceRoot: join(f.workspace, 'moved'),
  }, request)
  assert.notEqual(movedWorkspace.status, 'ok')
  assert.match(movedWorkspace.diagnostics[0]?.message ?? '', /no longer active/)
  assert.equal((await f.service.stop('owner-A', first.previewId!)).status, 'ok')
})

test('R7 candidate choose rejects expiry, source changes, replacement, cancellation and missing params',
  options, async t => {
  let now = Date.now()
  const expired = await prepareAmbiguous(t, { now: () => now })
  assert.equal(expired.result.status, 'needs_selection', JSON.stringify(expired.result))
  const expiredRequest = {
    requestId: expired.pending!.requestId,
    candidateId: expired.pending!.candidates![0]!.candidateId,
  }
  now += 121_000
  const expiredReply = await expired.service.choose('owner-A', expiredRequest)
  assert.equal(expiredReply.status, 'error')
  assert.match(expiredReply.diagnostics[0]?.message ?? '', /expired/)
  assert.equal(expired.registry.pendingRequest('owner-A'), undefined)

  const changed = await prepareAmbiguous(t)
  const changedRequest = {
    requestId: changed.pending!.requestId,
    candidateId: changed.pending!.candidates!.find(value => value.projectId === 'site')!.candidateId,
  }
  await writeFile(join(changed.workspace, 'public/index.html'),
    '<!doctype html><html><body><h1>changed</h1></body></html>')
  const changedReply = await changed.service.choose('owner-A', changedRequest)
  assert.equal(changedReply.status, 'error')
  assert.match(changedReply.diagnostics[0]?.message ?? '', /source changed/)
  assert.equal(changedReply.previewId, undefined)

  const replaced = await prepareAmbiguous(t)
  const replacedRequest = {
    requestId: replaced.pending!.requestId,
    candidateId: replaced.pending!.candidates![0]!.candidateId,
  }
  await replaced.registry.open({ intent: 'no such local page' }, execFor(replaced.session))
  const replacedReply = await replaced.service.choose('owner-A', replacedRequest)
  assert.equal(replacedReply.status, 'error')
  assert.equal(replacedReply.previewId, undefined)

  const cancelled = await prepareAmbiguous(t)
  const control = new AbortController()
  control.abort()
  const cancelledReply = await cancelled.service.choose('owner-A', {
    requestId: cancelled.pending!.requestId,
    candidateId: cancelled.pending!.candidates![0]!.candidateId,
  }, control.signal)
  assert.equal(cancelledReply.status, 'error')
  assert.equal(cancelledReply.diagnostics[0]?.code, 'preview_cancelled')

  const viewportCase = await prepareAmbiguous(t, {}, { viewport: { width: 801, height: 602 } })
  const viewportReply = await viewportCase.service.choose('owner-A', {
    requestId: viewportCase.pending!.requestId,
    candidateId: viewportCase.pending!.candidates![0]!.candidateId,
  })
  assert.equal(viewportReply.status, 'unsupported')
  assert.match(viewportReply.diagnostics[0]?.message ?? '', /viewport/i)

  const approvalNames: string[] = []
  const approvalCase = await setup(t, {
    r7: true,
    requestApproval: async (_caller, _config, exec) => {
      approvalNames.push(exec.name)
      return { outcome: 'rejected' }
    },
  })
  await writeAmbiguousVueProjects(approvalCase.workspace)
  const approvalSession = approvalCase.sessions.get(SessionId('owner-A'))
  assert.ok(approvalSession)
  await approvalCase.registry.open({ intent: 'index' }, execFor(approvalSession))
  const approvalPending = approvalCase.registry.pendingRequest('owner-A')
  assert.ok(approvalPending?.candidates?.length)
  const approvalReply = await approvalCase.service.choose('owner-A', {
    requestId: approvalPending.requestId,
    candidateId: approvalPending.candidates![0]!.candidateId,
  })
  assert.equal(approvalReply.status, 'needs_configuration')
  assert.equal(approvalReply.diagnostics[0]?.code, 'config_changed_needs_approval')
  assert.deepEqual(approvalNames, ['pagePreview/choose'])
  assert.equal((await approvalCase.client.inspect(approvalCase.workspace, 'owner-A')).previews.length, 0)

  const dynamic = await setup(t, { r7: true })
  await writeAmbiguousProjects(dynamic.workspace, { kind: 'route', path: '/orders/:id' })
  const dynamicSession = dynamic.sessions.get(SessionId('owner-A'))!
  const missingParams = await dynamic.registry.open({ intent: 'index' }, execFor(dynamicSession))
  assert.notEqual(missingParams.status, 'ok')
  assert.equal(dynamic.registry.pendingRequest('owner-A'), undefined)

  const raced = await prepareAmbiguous(t)
  type Resolver = (exec: ToolRunContext) => Promise<PreviewCaller>
  // 测试需要卡住私有 caller resolver 来制造「验证完成后、登记 opening 前」的真实竞态。
  const internals = raced.registry as unknown as { resolveCaller: Resolver }
  const originalResolver = internals.resolveCaller
  let enterGate!: () => void
  let releaseGate!: () => void
  const enteredGate = new Promise<void>(resolve => { enterGate = resolve })
  const gate = new Promise<void>(resolve => { releaseGate = resolve })
  internals.resolveCaller = async exec => {
    if (exec.name === 'pagePreview/choose') {
      enterGate()
      await gate
    }
    return originalResolver(exec)
  }
  const racedRequest = {
    requestId: raced.pending!.requestId,
    candidateId: raced.pending!.candidates![0]!.candidateId,
  }
  const chosen = raced.registry.chooseCandidate(raced.session, {
    ownerSessionId: 'owner-A', workspaceRoot: raced.workspace,
  }, racedRequest)
  await enteredGate
  await raced.registry.open({ intent: 'replacement request' }, execFor(raced.session))
  releaseGate()
  const racedReply = await chosen
  assert.equal(racedReply.status, 'error')
  assert.match(racedReply.diagnostics[0]?.message ?? '', /replaced/)
  assert.equal((await raced.client.inspect(raced.workspace, 'owner-A')).previews.length, 0)

  const disabled = await setup(t)
  const disabledReply = await disabled.service.choose('owner-A', {
    requestId: '8b4f6a02-6c28-4f29-a9e2-c3d3a1a60442', candidateId: 'candidate-1',
  })
  assert.equal(disabledReply.status, 'unsupported')
  assert.equal(disabledReply.diagnostics[0]?.code, 'unsupported_capability')
})

test('R7 idle choose uses the official approval turn and never sends a model message', options, async t => {
  const { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } =
    await import('@deepseek-ai/dsh-agent-loop-testkit')
  const { default: CommandRuntime } = await import('@deepseek-ai/dsh-commands')
  const { LlmAdapter } = await import('@deepseek-ai/dsh-llm')
  const { ApprovalService } = await import('@deepseek-ai/dsh-user-approval')
  const { apply } = await import('../../src/host/plugin.ts')
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-r7-approval-')))
  const ctx = new Context()
  t.after(async () => {
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  })
  await writeAmbiguousVueProjects(root)
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(ApprovalService, { policy: 'ask' })
  const commands = new CommandRuntime(ctx)
  const driver = await mountAgentLoopTestHarness(ctx)
  let calls = 0
  class Adapter extends LlmAdapter {
    override async listModels(provider: string) { return [{ provider, id: 'test', name: 'Test' }] }
    async *stream() {
      calls++
      yield { type: 'finish', reason: { kind: 'stop' } } as const
    }
  }
  ctx.effect(() => ctx.llm.registerAdapter(['fixture'], new Adapter()))
  apply(ctx, { r7: true, dataDir: join(root, 'plugin'), trigger: 'off' })
  const agent = await driver.create(SessionId('review'), { provider: 'fixture', model: 'test' }, { cwd: root })
  const events: string[] = []
  ctx.on('session/event', (_, event) => {
    if (/^(turn|approval)\//.test(event.type)) events.push(event.type)
  })
  let answer: 'allowed-once' | 'rejected' | 'cancelled' = 'rejected'
  ctx.on('approval/request', async () => {
    if (answer === 'allowed-once') await writeFile(join(root, 'src/Target.vue'), '<template>changed</template>')
    return answer
  })
  const signal = AbortSignal.timeout(10000)
  const panel = ctx.get('pagePreview')
  assert.ok(panel instanceof PanelService)
  const choose = async () => {
    const outcome = await commands.execute(agent, '/page-review index --verify', [], signal)
    assert.equal(outcome?.result.kind, 'success')
    assert.match(outcome.result.text ?? '', /侧栏.*选择.*尚未启动预览/)
    assert.doesNotMatch(outcome.result.text ?? '', /已挂载|已打开/)
    await agent.whenIdle()
    const stream = panel.followV2(agent.id, signal)[Symbol.asyncIterator]()
    const snapshot = await nextMatching(stream, value => value.pendingRequest?.stage === 'choose')
    await stream.return?.()
    const pending = snapshot.pendingRequest!
    events.length = 0
    const result = await panel.choose(agent.id, {
      requestId: pending.requestId, candidateId: pending.candidates!.find(c => c.projectId === 'main')!.candidateId,
    }, signal)
    await agent.whenIdle()
    assert.deepEqual(events, ['turn/start', 'approval/asked', 'approval/decided', 'turn/end'])
    assert.equal(result.previewId, undefined)
    return result
  }
  const rejected = await choose()
  assert.equal(rejected.status, 'needs_configuration', JSON.stringify(rejected))
  assert.match(rejected.diagnostics[0]!.message, /rejected/)
  answer = 'cancelled'
  assert.equal((await choose()).diagnostics[0]?.code, 'preview_cancelled')
  answer = 'allowed-once'
  const changed = await choose()
  assert.equal(changed.status, 'error', JSON.stringify(changed))
  assert.match(changed.diagnostics[0]!.message, /source changed/)
  assert.equal(calls, 0)
})

test('R7 keeps explicit choices ahead of automatic follow and rejects a second target', options, async t => {
  const f = await prepareAmbiguous(t)
  const pending = f.pending!
  const automatic = await f.registry.open({ intent: 'no match' }, execFor(f.session), true, true)
  assert.equal(automatic.status, 'busy')
  assert.equal(f.registry.pendingRequest('owner-A')?.requestId, pending.requestId)
  const [first, second] = await Promise.all(pending.candidates!.map(({ candidateId }) =>
    f.service.choose('owner-A', { requestId: pending.requestId, candidateId })))
  assert.deepEqual([first?.status, second?.status].sort(), ['error', 'ok'])
})

test('R7 refuses registered files with an incomplete navigation binding', options, async t => {
  const f = await setup(t, { r7: true })
  await writeAmbiguousProjects(f.workspace)
  const path = join(f.workspace, 'page-preview.config.json')
  const config = JSON.parse(await readFile(path, 'utf8'))
  config.projects[0].targets[0].route = { path: '/orders/:id' }
  await writeFile(path, JSON.stringify(config))
  const session = f.sessions.get(SessionId('owner-A'))!
  const result = await f.registry.open({ intent: 'index' }, execFor(session))
  assert.equal(result.status, 'needs_selection')
  assert.deepEqual(f.registry.pendingRequest('owner-A')?.candidates?.map(c => c.projectId), ['other'])
})

test('R7 rechecks registered route sources and strips query secrets from both candidate projections',
  options, async t => {
  const f = await setup(t, { r7: true })
  await writeAmbiguousVueProjects(f.workspace)
  const file = join(f.workspace, 'page-preview.config.json')
  const config = JSON.parse(await readFile(file, 'utf8'))
  for (const project of config.projects) {
    project.targets[0].selector = { kind: 'route', path: '/orders' }
    project.runtime.entry = 'src/main.js'
    await writeFile(join(f.workspace, project.root, 'src/router.js'),
      "import { createRouter } from 'vue-router'; export default createRouter({routes: ["
      + "{path:'/orders', component: () => import('./Target.vue')},"
      + "{path:'/orders/:id', meta:{title:'订单详情'}, component: () => import('./Target.vue')}]})")
  }
  await writeFile(file, JSON.stringify(config))
  const session = f.sessions.get(SessionId('owner-A'))!
  const open = (intent: string) => f.registry.open({ intent }, execFor(session))
  assert.equal((await open('订单详情')).status, 'needs_selection')
  assert.equal(f.registry.pendingRequest('owner-A'), undefined)
  const result = await open('/orders?token=private-value#private-fragment')
  const query = f.registry.pendingRequest('owner-A')
  assert.equal(query?.candidates?.length, 2, JSON.stringify(result))
  assert.doesNotMatch(JSON.stringify({ result, query }), /private-value|private-fragment/)
  await open('index')
  const pending = f.registry.pendingRequest('owner-A')!
  await writeFile(join(f.workspace, 'src/Target.vue'), '<template>changed</template>')
  const reply = await f.service.choose('owner-A', {
    requestId: pending.requestId, candidateId: pending.candidates!.find(c => c.projectId === 'main')!.candidateId,
  })
  assert.match(reply.diagnostics[0]?.message ?? '', /source changed/)
  assert.equal(reply.previewId, undefined)
})

test('R7 cancellation during registration, invalid requirements and changed config cannot start a choice',
  options, async t => {
  const f = await setup(t, { r7: true })
  await writeAmbiguousProjects(f.workspace)
  const session = f.sessions.get(SessionId('owner-A'))!
  const control = new AbortController()
  const secrets = t.mock.method(f.client, 'channelSecrets', () => {
    control.abort()
    return []
  })
  const cancelled = await f.registry.open({ intent: 'index' }, execFor(session, control.signal))
  secrets.mock.restore()
  assert.equal(cancelled.diagnostics[0]?.code, 'preview_cancelled')
  assert.equal(f.registry.pendingRequest('owner-A'), undefined)
  const invalid = await f.registry.open({ intent: 'index', requirements: ['invalid'] }, execFor(session))
  assert.equal(invalid.diagnostics[0]?.code, 'config_invalid')
  assert.equal(f.registry.pendingRequest('owner-A'), undefined)
  for (const file of ['page-preview.config.json', 'vite.config.js']) {
    await f.registry.open({ intent: 'index' }, execFor(session))
    const pending = f.registry.pendingRequest('owner-A')!
    const path = join(f.workspace, file)
    if (file === 'page-preview.config.json') {
      const config = JSON.parse(await readFile(path, 'utf8'))
      config.projects[0].targets[0].defaultScenario = 'empty'
      await writeFile(path, JSON.stringify(config))
    } else await writeFile(path, 'throw Error("must not load")')
    const result = await f.service.choose('owner-A', {
      requestId: pending.requestId, candidateId: pending.candidates![0]!.candidateId,
    })
    assert.match(result.diagnostics[0]?.message ?? '', /source changed/)
  }
  assert.equal((await f.client.inspect(f.workspace, 'owner-A')).previews.length, 0)
})
