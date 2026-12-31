/** §6.2、§7.2、§7.4 离线目标识别、样例优先级和临时配置的边界。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { inferProfile, offlineProfile } from '../../src/core/plan/offline.ts'
import { accessChoices, simulatedUser } from '../../src/shared/offline.ts'
import { interactiveLists, offlineScene } from '../../src/scenario/offline.ts'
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

test('AST offline inference preserves nested props and finds request({ url }) and 1-hop API reads', async t => {
  const vue = `<script setup lang="ts">
  interface DialogProps { title: string; open: boolean; permissions: string[] }
  defineProps({
    config: { type: Object, default: () => ({ a: 1 }) },
    visible: { type: Boolean, default: false },
    readOnly: { type: Boolean, default: true },
  })
  const open2 = defineModel('open')
  request({ url: '/api/orders', method: 'GET' })
  request({ url: '/api/orders/create', method: 'POST' })
  router.push('/orders/detail')
  </script><template><div v-permission="'order.edit'" /></template>`
  const parsed = inferProfile(vue, 'OrderDialog.vue', false)
  assert.ok(parsed.props.includes('visible'))
  assert.ok(parsed.props.includes('readOnly'))
  assert.ok(parsed.props.includes('open'))
  assert.equal(parsed.overlay, true)
  assert.deepEqual(parsed.reads, ['/api/orders'])

  const typed = inferProfile(`<script setup lang="ts">
  interface DrawerProps { modelValue: boolean; roles: string[] }
  withDefaults(defineProps<DrawerProps>(), { modelValue: false })
  </script>`, 'UserDrawer.vue', false)
  assert.ok(typed.props.includes('modelValue'))
  assert.ok(typed.props.includes('roles'))
  assert.equal(typed.overlay, true)

  const react = inferProfile(`export function EditModal({ style = { width: 400 }, open, permissions }) {
    axios({ url: '/api/items' })
    return null
  }`, 'EditModal.tsx', false)
  assert.ok(react.props.includes('open'))
  assert.ok(react.props.includes('permissions'))
  assert.equal(react.overlay, true)
  assert.deepEqual(react.reads, ['/api/items'])

  const root = await mkdtemp(join(tmpdir(), 'page-preview-offline-hop-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'src/api'), { recursive: true })
  await mkdir(join(root, 'src/views'), { recursive: true })
  await writeFile(join(root, 'tsconfig.json'), JSON.stringify({
    compilerOptions: { baseUrl: '.', paths: { '@/*': ['src/*'] } },
  }))
  await writeFile(join(root, 'src/api/orders.ts'), `
    export function listOrders() { return request({ url: '/api/orders/list' }) }
    export function deleteOrder() { return request({ url: '/api/orders/delete', method: 'DELETE' }) }
    export function unusedGet() { return request.get('/api/unused') }
  `)
  await writeFile(join(root, 'src/views/Orders.vue'), `<script setup lang="ts">
    import { listOrders, deleteOrder } from '@/api/orders'
    listOrders()
    deleteOrder()
  </script><template><main /></template>`)
  const plan = { selector: { kind: 'file', path: 'src/views/Orders.vue' } } as never
  const project = { id: 'web', root: '.', runtime: {} } as never
  const profile = await offlineProfile(root, project, plan)
  assert.deepEqual(profile.reads, ['/api/orders/list'])
})

test('offline identity obeys explicit envelope and interactive lists support wrapped rows', async t => {
  const root = await mkdtemp(join(tmpdir(), 'page-preview-offline-env-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const profile = inferProfile("fetch('/api/me')", 'Home.vue', false)
  const scene = await offlineScene(root, profile, {
    envelope: { template: { code: 0, data: '$DATA' } },
  }, false)
  const me = scene?.http?.find(item => item.path === '/api/me')
  assert.ok(me)
  assert.equal(me.envelope, undefined)

  const fixtures = [{
    method: 'GET', path: '/api/orders',
    response: { status: 200, body: { data: { list: [{ id: 1, name: 'A' }], total: 1 } } },
  }]
  const { handlers } = interactiveLists(fixtures, 'http://127.0.0.1:4000')
  assert.equal(handlers.length, 1)
  const created = await handlers[0]!({
    origin: 'http://127.0.0.1:4000', method: 'POST', path: '/api/orders', query: { page: '1' }, body: { name: 'B' },
  }, {} as never)
  assert.equal(created?.status, 201)
  assert.equal(fixtures[0]!.response.body.data.list.length, 2)
  assert.equal(fixtures[0]!.response.body.data.total, 2)
})

test('temporary supports HTTP methods, :param paths, query, status and envelope with strict guards', () => {
  const base: ScenarioUpdate = { name: '@offline', fingerprint: 'old', scenario: {
    http: [{ method: 'GET', path: '/api/fixed', response: { status: 200, body: { fixed: true } } }],
  } }
  const snapshot = structuredClone(base)
  // 拒绝覆盖配置路径（双向 :param）、重复参数名、非法 status/body、占位标记、坏包装与超限。
  const invalidPayloads = [
    { http: [{ path: '/api/:id', body: [] }] },
    { http: [{ path: '/api/:id/:id', body: [] }] },
    { http: [{ path: '/api/a', status: 200 }] },
    { http: [{ path: '/api/a', status: 204, body: { x: 1 } }] },
    { http: [{ path: '/api/a', body: '__DSH_PREVIEW_FILL_RESPONSE__' }] },
    { envelope: { template: { code: 200 } }, http: [{ path: '/api/a', body: [] }] },
    { http: [{ method: 'POST', path: '/api/dup', body: 1 }, { method: 'post', path: '/api/dup', body: 2 }] },
    { http: [{ method: 'TRACE', path: '/api/a', body: 1 }] },
  ]
  for (const payload of invalidPayloads) {
    assert.equal(applyTemporary(base, JSON.stringify(payload)), false, JSON.stringify(payload))
  }
  assert.equal(applyTemporary(base, JSON.stringify({ http: [{ path: '/api/big', body: 'x'.repeat(70000) }] })), false)
  assert.deepEqual(base, snapshot)

  const ok = applyTemporary(base, JSON.stringify({
    envelope: { template: { code: 200, msg: 'ok', data: '__DSH_PREVIEW_DATA__' } },
    http: [
      { method: 'get', path: '/system/user/deptTree', body: [{ id: 1, label: '总部' }] },
      { method: 'post', path: '/vms/camera/listAll', body: [{ cameraId: 10, name: '北门' }] },
      { method: 'GET', path: '/system/dict', query: { type: 'status' }, body: [{ label: '在线', value: '1' }] },
      { method: 'GET', path: '/system/dict', query: { type: 'proto' }, body: [{ label: 'GB', value: 'gb' }] },
      { method: 'GET', path: '/vms/camera/:id', body: { cameraId: 10 } },
      { method: 'DELETE', path: '/vms/camera/:id', status: 204 },
      { method: 'POST', path: '/raw/ping', envelope: false, body: { pong: true } },
    ],
  }))
  assert.equal(ok, true)
  const added = base.scenario.http!.slice(1)
  assert.equal(added.length, 7)
  assert.deepEqual(added[0]!.response.body, { code: 200, msg: 'ok', data: [{ id: 1, label: '总部' }] })
  assert.equal(added[1]!.method, 'POST')
  assert.deepEqual(added[1]!.response.body, { code: 200, msg: 'ok', data: [{ cameraId: 10, name: '北门' }] })
  assert.deepEqual(added[2]!.query, { type: 'status' })
  assert.deepEqual(added[3]!.query, { type: 'proto' })
  assert.equal(added[5]!.response.status, 204)
  assert.equal(added[5]!.response.body, undefined)
  assert.deepEqual(added[6]!.response.body, { pong: true })
  assert.ok(base.scenario.businessPaths?.includes('/vms/camera/*'))
  assert.ok(base.scenario.businessPaths?.includes('/vms/camera/listAll'))
})
