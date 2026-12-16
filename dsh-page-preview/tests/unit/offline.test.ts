/** §6.2、§7.2、§7.4 离线目标识别、样例优先级和临时配置的边界。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { inferProfile } from '../../src/core/plan/offline.ts'
import { accessChoices, simulatedUser } from '../../src/shared/offline.ts'
import { offlineScene } from '../../src/scenario/offline.ts'
import { applyTemporary } from '../../src/runner/temporary.ts'
import type { ScenarioUpdate } from '../../src/shared/scenario-update.ts'
import type { FixtureCache } from '../../src/scenario/fixture-sources.ts'

test('limited target bindings do not claim project stores, inherit credentials or assign role permissions', () => {
  const profile = inferProfile(`function OrderModal({open,roles,permissions}) {
    fetch('/api/me?key=secret')
    fetch('/api/password')
    fetch('//outside/api')
    return roles.includes('staff') && permissions.includes('order.read') && permissions.includes('order.edit')
  }`, 'OrderModal.tsx', false)
  assert.deepEqual(profile.reads, ['/api/me'])
  assert.equal(profile.variant.reveal, true)
  assert.deepEqual(accessChoices(profile), ['all', 'viewer', 'none', 'role:staff'])
  profile.variant.access = 'viewer'
  assert.deepEqual(simulatedUser(profile).permissions, ['order.read'])
  profile.variant.access = 'role:staff'
  assert.deepEqual(simulatedUser(profile).roles, ['staff'])
  assert.deepEqual(simulatedUser(profile).permissions, [])
  assert.deepEqual(accessChoices({ ...profile, managed: true }), [])
  const store = inferProfile('useUserStore(); defineProps({modelValue:String})', 'Order.vue', false)
  assert.equal(store.login, true)
  assert.equal(store.overlay, false)
  assert.deepEqual(accessChoices(store), [])
})

test('offline sources are explicit, unique and disposable with cache invalidation on edit', async t => {
  const root = await mkdtemp(join(tmpdir(), 'page-preview-offline-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const profile = inferProfile("fetch('/api/orders')", 'Order.vue', false)
  const cache: FixtureCache = new Map()
  const read = async () => (await offlineScene(root, profile, undefined, false, cache))?.http?.[0]?.response
  const schema = { type: 'object', properties: { title: { type: 'string', example: 'Sample' } } }
  const api = (media: object) => writeFile(join(root, 'openapi.json'), JSON.stringify({
    paths: { '/api/orders': { get: { responses: { 200: { content: { 'application/json': media } } } } } },
  }))
  await api({ schema })
  assert.equal(await read(), undefined)
  profile.variant.sample = 'schema'
  assert.ok((await read())?.body)
  profile.variant.sample = 'normal'
  await api({ example: [{ id: 5 }] })
  assert.deepEqual((await read())?.body, [{ id: 5 }])
  await mkdir(join(root, 'mock/api'), { recursive: true })
  const path = join(root, 'mock/api/orders.get.json')
  await writeFile(path, JSON.stringify([{ id: 6, token: 'omitted' }]))
  assert.deepEqual((await read())?.body, [{ id: 6 }])
  await writeFile(path, JSON.stringify([{ id: 8, name: 'Local' }]))
  profile.variant.sample = 'long'
  assert.match(JSON.stringify((await read())?.body), /Local · 预览长文本/)
  profile.variant.sample = 'loading'
  assert.equal((await read())?.delay, 8000)
  await mkdir(join(root, 'mocks/api'), { recursive: true })
  await writeFile(join(root, 'mocks/api/orders.get.json'), '[{"id":7}]')
  assert.equal(await read(), undefined)
  assert.equal((await offlineScene(root, profile, {}, true))?.http?.length, 0)
})

test('temporary fixtures reject unsafe and overlapping inputs before altering the active scene', () => {
  const update: ScenarioUpdate = { name: 'test', fingerprint: 'old', scenario: {
    props: { title: 'configured' },
    http: [{ method: 'GET', path: '/api/:id', response: { status: 200, body: [] } }],
  } }
  const original = structuredClone(update)
  for (const path of ['/api/orders', '//remote', '/__dsh_preview/build', '/api/a/../b', '/orders?token=a']) {
    assert.equal(applyTemporary(update, JSON.stringify({ http: [{ path, body: [] }] })), false)
  }
  for (const value of ['{"props":{"token":"bad"}}', '{"props":{"__proto__":{}}}', '{"handlers":"x"}', '{']) {
    assert.equal(applyTemporary(update, value), false)
  }
  assert.deepEqual(update, original)
  assert.equal(applyTemporary(update, '{"props":{"title":"custom","id":42}}'), true)
  assert.deepEqual(update.scenario.props, { title: 'configured', id: 42 })
  assert.notEqual(update.fingerprint, 'old')
})
