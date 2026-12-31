/** Host↔Client 面板协议的 wire 契约（方案 §4.3）：schema 即两端边界，多余或越界字段拒绝。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import remoteInfo, {
  TYPERT,
  panelChooseRequestSchema,
  panelPreviewSchema,
  panelRefreshReplySchema,
  panelSnapshotSchema,
  panelStopSchema,
} from '../../src/client/protocol.ts'

test('wire descriptors expose catalog/followV2/stop/open/choose/refresh under the pagePreview namespace', () => {
  const ids = remoteInfo.descriptors.map(value => value.id)
  assert.deepEqual(ids.sort(), [
    'dsh-page-preview#pagePreview/catalog', 'dsh-page-preview#pagePreview/choose',
    'dsh-page-preview#pagePreview/follow', 'dsh-page-preview#pagePreview/followV2',
    'dsh-page-preview#pagePreview/open', 'dsh-page-preview#pagePreview/openMappedPage',
    'dsh-page-preview#pagePreview/refresh', 'dsh-page-preview#pagePreview/stop',
  ])
  const follow = remoteInfo.descriptors.find(value => value.method === 'follow')
  assert.equal(follow?.mode, 'stream')
  assert.equal(follow?.cancellation?.parameter, 'signal')
  assert.deepEqual(follow?.parameters.map(value => value.wire ?? value.name), ['sessionId'])
  const stop = remoteInfo.descriptors.find(value => value.method === 'stop')
  assert.equal(stop?.mode, undefined)
  assert.deepEqual(stop?.parameters.map(value => value.wire ?? value.name), ['sessionId', 'previewId'])
  const open = remoteInfo.descriptors.find(value => value.method === 'open')
  assert.equal(open?.mode, undefined)
  assert.deepEqual(open?.parameters.map(value => value.wire ?? value.name), ['sessionId', 'request'])
  const mapped = remoteInfo.descriptors.find(value => value.method === 'openMappedPage')
  assert.equal(mapped?.cancellation?.parameter, 'signal')
  assert.deepEqual(mapped?.parameters.map(value => value.wire ?? value.name), ['sessionId', 'request'])
  const choose = remoteInfo.descriptors.find(value => value.method === 'choose')
  assert.equal(choose?.mode, undefined)
  assert.equal(choose?.cancellation?.parameter, 'signal')
  assert.deepEqual(choose?.parameters.map(value => value.wire ?? value.name), ['sessionId', 'request'])
  assert.equal(TYPERT.invocations, remoteInfo.descriptors)
  assert.equal(remoteInfo.package, 'dsh-page-preview')
})

const preview = {
  previewId: 'p1', projectId: 'site', targetId: 'index', scope: 'page', strategy: 'static',
  state: 'reachable', freshness: 'unverified', url: 'http://127.0.0.1:8080/index.html',
  capabilityGaps: [{ name: 'refresh', status: 'conditional' }],
  readiness: {
    serviceReachable: { status: 'proven', at: '2026-11-02T00:00:00.000Z' },
    documentLoaded: { status: 'unverified' },
    targetMounted: { status: 'unverified' },
  },
}

test('panel snapshot accepts the registry projection and rejects extra or malformed fields', () => {
  const ok = panelSnapshotSchema.safeParse({ previews: [preview], diagnostics: [{ code: 'preview_busy', phase: 'start', message: 'busy', location: { file: 'a.ts', line: 3 } }], diagnosticsTruncated: 2 })
  assert.ok(ok.success)
  assert.equal(panelSnapshotSchema.safeParse({ previews: [{ ...preview, env: { SECRET: 'x' } }], diagnostics: [] }).success, false)
  assert.equal(panelSnapshotSchema.safeParse({ previews: [{ ...preview, url: 'not a url' }], diagnostics: [] }).success, false)
  assert.equal(panelSnapshotSchema.safeParse({ previews: Array.from({ length: 65 }, () => preview), diagnostics: [] }).success, false)
  assert.equal(panelSnapshotSchema.safeParse({ previews: [], diagnostics: [] }).success, true)
})

test('pending choose state and choose requests are strict, bounded and target-free on the wire', () => {
  const requestId = '8b4f6a02-6c28-4f29-a9e2-c3d3a1a60442'
  const candidate = { candidateId: 'candidate-1', projectId: 'site',
    label: 'src/pages/Orders.vue', reason: 'Local page match · file' }
  const pendingRequest = { requestId, startedAt: 1, stage: 'choose', targetLabel: '订单', expiresAt: 2,
    candidates: [candidate] }
  assert.equal(panelSnapshotSchema.safeParse({ pendingRequest, previews: [], diagnostics: [] }).success, true)
  assert.equal(panelSnapshotSchema.safeParse({ previews: [], diagnostics: [],
    pendingRequest: { ...pendingRequest, candidates: [{ ...candidate, target: { kind: 'file', path: 'x' } }] },
  }).success, false)
  assert.equal(panelSnapshotSchema.safeParse({ previews: [], diagnostics: [],
    pendingRequest: { ...pendingRequest, candidates: Array.from({ length: 4 }, () => candidate) },
  }).success, false)
  assert.equal(panelSnapshotSchema.safeParse({ previews: [], diagnostics: [],
    pendingRequest: { ...pendingRequest, requestId: 'not-a-uuid' },
  }).success, false)
  assert.equal(panelChooseRequestSchema.safeParse({ requestId, candidateId: 'candidate-1' }).success, true)
  const foreignTarget = panelChooseRequestSchema.safeParse({ requestId, candidateId: 'candidate-1', target: 'x' })
  assert.equal(foreignTarget.success, false)
  const badRequestId = panelChooseRequestSchema.safeParse({ requestId: 'not-a-uuid', candidateId: 'candidate-1' })
  assert.equal(badRequestId.success, false)
})

test('panel preview and stop replies stay bounded and enum-checked', () => {
  const mounting = { ...preview, verification: 'pending', scenario: 'ops', readiness: {
    ...preview.readiness, targetMounted: { status: 'unverified', mountSignal: 'observed' },
  } }
  assert.equal(panelPreviewSchema.safeParse(mounting).success, true)
  assert.equal(panelPreviewSchema.safeParse({ ...mounting, verification: 'unknown' }).success, false)
  assert.equal(panelPreviewSchema.safeParse({ ...preview, state: '' }).success, false)
  assert.equal(panelStopSchema.safeParse({ status: 'ok', previewId: 'p1', state: 'stopped', diagnostics: [] }).success, true)
  assert.equal(panelStopSchema.safeParse({ status: 'ready', previewId: 'p1', diagnostics: [] }).success, false)
  assert.equal(panelStopSchema.safeParse({ status: 'ok', previewId: 'p1', diagnostics: Array.from({ length: 17 }, () => ({ code: 'x', phase: 'stop', message: 'm' })) }).success, false)
  assert.equal(panelPreviewSchema.safeParse({
    ...preview,
    availableScenarios: ['empty', 'full'],
    unmatchedItems: [{ method: 'GET', path: '/api/users', count: 2 }],
  }).success, true)
  assert.equal(panelRefreshReplySchema.safeParse({
    status: 'ok', previewId: 'p1', state: 'ready', scenario: 'empty', diagnostics: [],
  }).success, true)
  assert.equal(panelRefreshReplySchema.safeParse({
    status: 'bad', previewId: 'p1', diagnostics: [],
  }).success, false)
})
