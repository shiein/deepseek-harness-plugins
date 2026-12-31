import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { currentAssist, inferProfile, offlineProfile } from '../../src/core/plan/offline.ts'
import { renderOpen, truncateDiagnostics } from '../../src/host/output.ts'
import { inferRecipes } from '../../src/core/plan/recipes.ts'
import { offlineScene, lateReadFor } from '../../src/scenario/offline.ts'
import { createRealTraitsFixture } from '../helpers/real-traits-fixture.ts'
import { integrationSkip, testModules } from '../helpers/test-gate.ts'

test('one late local GET binding per scene, explicit configuration and withdrawal win', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-r7-mock-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'mock/item'), { recursive: true })
  for (const id of [1, 2]) await writeFile(join(root, 'mock/item/' + id + '.json'), JSON.stringify({ id }))
  const profile = inferProfile('', 'Page.vue', false)
  profile.assist = { version: 1, recipes: [], dynamicReads: ['/item/'] }
  const scene = await offlineScene(root, profile, undefined, false)
  const bind = lateReadFor(scene!)!
  assert.equal(bind('/item/../item/1'), undefined)
  assert.deepEqual(bind('/item/1')?.response.body, { id: 1 })
  assert.equal(bind('/item/2'), undefined)
  assert.equal(lateReadFor((await offlineScene(root, profile, {}, false))!), undefined)
  profile.variant.sample = 'original'
  assert.equal(await offlineScene(root, profile, undefined, false), undefined)
})

test('R7 refuses event login, RPC keys, token reads and managed setup', { skip: integrationSkip }, async t => {
  const fixture = await createRealTraitsFixture(testModules!)
  t.after(fixture.cleanup)
  const { appRoot, config, plan } = fixture.input
  const entry = 'src/main.ts'
  const file = join(appRoot, entry)
  const run = async (statement: string) => {
    await writeFile(file, "import { getLoginInfo } from '/@/api/user.js'\n" + statement)
    return inferRecipes(appRoot, file, '', entry)
  }
  assert.equal((await run("await getLoginInfo({ user: 'x' })")).length, 1)
  assert.deepEqual(await run("async function submit() { await getLoginInfo({ user: 'x' }) }"), [])
  assert.deepEqual(await run("await getLoginInfo({ action: 'save' })"), [])
  assert.deepEqual(await run("const token = await getLoginInfo({ user: 'x' })"), [])
  assert.deepEqual(await run('await getLoginInfo({})'), [])
  const query = "await getLoginInfo({ user: 'x' })"
  const request = join(appRoot, 'src/request.ts')
  const transport = await readFile(request, 'utf8')
  const user = join(appRoot, 'src/api/user.ts')
  const api = await readFile(user, 'utf8')
  for (const verb of ['cancel', 'pay', 'revoke', 'close', 'sync']) {
    await writeFile(user, api.replace('/api/login', '/api/login/' + verb))
    assert.deepEqual(await run(query), [])
  }
  await writeFile(user, api + "\nexport function save(data) { return postRequest('/api/login', data) }")
  assert.deepEqual(await run(query), [])
  await writeFile(user, api)
  await writeFile(join(appRoot, 'src/api/edit.ts'), "export function edit() { return send('/api/login', {}) }")
  assert.deepEqual(await run("import { edit } from '/@/api/edit.js'\nedit()\n" + query), [])
  for (const access of ['localStorage.getItem("t")', 'sessionStorage.clear()', 'document.cookie']) {
    await writeFile(request, transport.replace('const response =', access + '\n  const response ='))
    assert.deepEqual(await run(query), [])
  }
  await writeFile(request, transport)
  plan.offline = await offlineProfile(appRoot, config.project, plan, true)
  assert.ok(plan.offline.assist?.recipes.length)
  assert.equal(await currentAssist(appRoot, config.project, plan), true)
  await writeFile(request, transport.replace('body.code !== 0', 'body.code !== 200'))
  assert.equal(await currentAssist(appRoot, config.project, plan), false)
  config.project.runtime.setup = 'setup.js'
  assert.deepEqual((await offlineProfile(appRoot, config.project, plan, true)).assist?.recipes, [])
})

test('R7 infers paged POST queries inside direct vue onMounted initializers only',
  { skip: integrationSkip }, async t => {
  const fixture = await createRealTraitsFixture(testModules!)
  t.after(fixture.cleanup)
  const { appRoot } = fixture.input
  const apiFile = join(appRoot, 'src/api/user.ts')
  const viewFile = join(appRoot, 'src/views/HomeView.vue')
  const api = await readFile(apiFile, 'utf8')
  const appendedApi = api + "\nexport function queryOrders(params) {\n"
    + "  return postRequest('/api/orders/search', params)\n}\n"
  await writeFile(apiFile, appendedApi)
  const view = (body: string, setup = true,
    lifecycle = "import { onMounted as mounted } from 'vue'") => `<script${setup ? ' setup' : ''}>
${lifecycle}
import { ref } from 'vue'
import { queryOrders } from '/@/api/user.js'
const rows = ref([])
${body}
</script>
<template><ul><li v-for="item in rows" :key="item.id">{{ item.title }}</li></ul></template>
`
  const infer = async (source: string) => {
    await writeFile(viewFile, source)
    return inferRecipes(appRoot, viewFile, source)
  }
  for (const body of [
    'mounted(async () => {\n  const data = await queryOrders({ page: 1 })\n  rows.value = data.records\n})',
    'mounted(() => {\n  queryOrders({ page: 1 }).then(data => { rows.value = data.records })\n})',
    'mounted(() => queryOrders({ page: 1 }).then(data => { rows.value = data.records }))',
  ]) {
    const recipes = await infer(view(body))
    assert.equal(recipes.length, 1, body)
    assert.equal(recipes[0]?.method, 'POST')
    assert.equal(recipes[0]?.path, '/api/orders/search')
    assert.equal(recipes[0]?.kind, 'list')
    assert.equal(recipes[0]?.listKey, 'records')
    assert.deepEqual(recipes[0]?.bodyKeys, ['page'])
    assert.deepEqual(recipes[0]?.fields, ['id', 'title'])
  }

  const then = 'queryOrders({ page: 1 }).then(data => { rows.value = data.records })'
  const mounted = view('mounted(() => ' + then + ')')
  const table = view('mounted(() => ' + then + '.catch(reportError))')
    .replace(/<ul>.*<\/ul>/, '<data-grid :data="rows"><grid-column prop="title"/></data-grid>')
  assert.deepEqual((await infer(table))[0]?.fields, ['title'])
  const get = mounted.replaceAll('queryOrders', 'getMenuList').replace('{ page: 1 }', '')
  assert.equal((await infer(get))[0]?.method, 'GET')
  const negatives = [
    get.replace('mounted(() =>', 'button.addEventListener("click", () =>'),
    get.replace('script setup', 'script'),
    get.replace('from \'vue\'', 'from \'./plugin\''),
    view('mounted(() => { const rows = ref([]); ' + then + ' })'),
    view('mounted(() => { if (false) ' + then + ' })'),
    mounted.replace('data => {', 'data => () => {'),
    mounted.replace('rows.value =', 'const secret = data.accessToken; rows.value ='),
    mounted.replace('rows.value =', 'if (data.token) rows.value ='),
    mounted.replace('page: 1', 'user: "someone"'),
    mounted.replace('<ul>', '<!-- <ul>').replace('</ul>', '</ul> -->'),
    mounted.replace(':key="item.id">{{ item.title }}', '@click="edit(item.id)">'),
    mounted.replace(':key="item.id">{{ item.title }}', '></li><li v-for="item in other">{{ item.title }}'),
    mounted.replace('rows.value = data.records', 'const rows = {}; rows.value = data'),
    mounted.replace('queryOrders }', 'queryOrders as saveOrder }').replace('queryOrders(', 'saveOrder('),
    mounted.replace('rows.value = data.records', '{ const data = other; rows.value = data.records }'),
    view('mounted(async () => {\n  const data = await queryOrders({ page: 1 })\n  rows.value = data.records\n})',
      true, "import { onMounted as mounted } from './local-vue.js'"),
    view('mounted(async () => {\n  const data = await queryOrders({ page: 1 })\n'
      + '  rows.value = data.records\n})', false),
    view('mounted(() => {\n  const save = () => queryOrders({ page: 1 })\n'
      + '  save.then(data => { rows.value = data.records })\n})'),
    view('mounted(() => {\n  const queryOrders = () => Promise.resolve({ records: [] })\n'
      + '  queryOrders({ page: 1 }).then(data => { rows.value = data.records })\n})'),
    view('mounted(() => {\n  queryOrders({ page: 1 }).then(data => { console.log(data.records) })\n})'),
    view('mounted(async () => {\n  const data = await queryOrders({ page: 1 })\n'
      + '  const show = () => { rows.value = data.records }\n'
      + '  document.querySelector("button")?.addEventListener("click", show)\n})'),
  ]
  for (const source of negatives) assert.deepEqual(await infer(source), [], source)
  for (const path of ['/api/orders/confirm', '/api/orders/edit', '/api/orders/add', '/api/login']) {
    await writeFile(apiFile, appendedApi.replace('/api/orders/search', path))
    assert.deepEqual(await infer(mounted), [], path)
  }
  await writeFile(apiFile, appendedApi)
  const request = join(appRoot, 'src/request.ts')
  const transport = await readFile(request, 'utf8')
  for (const mutation of ['body.action = "delete"', 'const token = getToken()']) {
    await writeFile(request, transport.replace('return send<T>(url, {', mutation + '\n  return send<T>(url, {'))
    assert.deepEqual(await infer(mounted), [], mutation)
  }
  await writeFile(request, transport)
  await writeFile(apiFile, appendedApi.replace('/api/orders/search', '/api/orders/save'))
  assert.deepEqual(await infer(view('mounted(async () => {\n  const data = await queryOrders({ page: 1 })\n'
    + '  rows.value = data.records\n})')), [])
})

test('R7 POST query respects project data, pagination, wrapper and explicit failure scenarios', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-r7-page-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const profile = inferProfile('', 'Page.vue', false)
  const path = '/orders/search'
  profile.assist = { version: 1, dynamicReads: [], recipes: [{
    path, method: 'POST', kind: 'list', fields: ['id', 'price'], listKey: 'records', bodyKeys: ['page'],
    wrapper: { key: 'status', success: 200, payload: 'payload' },
  }] }
  const load = async () => (await offlineScene(root, profile, undefined, false))!.http![0]!.response
  profile.variant.sample = 'empty'
  assert.deepEqual((await load()).body, { status: 200, payload: { records: [], total: 0 } })
  profile.variant.sample = 'error'
  assert.equal((await load()).status, 503)
  profile.variant.sample = 'normal'
  assert.deepEqual((await offlineScene(root, profile, {}, false))?.http, [])
  profile.variant.sample = 'many'
  profile.assist.recipes[0]!.fields = Array.from({ length: 20 }, (_, i) => 'field' + i)
  const large = await load()
  const { records, total } = (large.body as { payload: { records: unknown[]; total: number } }).payload
  assert.ok(total > 5 && total < 100)
  assert.equal(records.length, total)
  assert.ok(Buffer.byteLength(JSON.stringify(large.body)) <= 16384)
  assert.equal(large.headers?.['X-DSH-Preview-Mock'], 'reduced')
  profile.variant.sample = 'normal'
  const http = [{ method: 'POST', path, response: { status: 403 } }]
  assert.deepEqual((await offlineScene(root, profile, { http }, false))?.http, http)
  await mkdir(join(root, 'mock/orders'), { recursive: true })
  await writeFile(join(root, 'mock/orders/search.post.json'),
    '{"status":200,"payload":{"records":[{"id":1}],"total":1}}')
  profile.variant.sample = 'empty'
  assert.deepEqual((await load()).body, { status: 200, payload: { records: [], total: 0 } })
  profile.variant.sample = 'normal'
  await writeFile(join(root, 'mock/orders/search.post.json'), '{"status":201,"password":"omitted"}')
  assert.deepEqual((await load()).body, { status: 201 })
  await mkdir(join(root, 'mocks/orders'), { recursive: true })
  await writeFile(join(root, 'mocks/orders/search.post.json'), '{"status":202}')
  assert.deepEqual((await offlineScene(root, profile, undefined, false))?.http, [])
})

test('R7 prioritizes errors and omits large drafts and page text even on failure', () => {
  const info = { code: 'page_text_pending', phase: 'ready', message: 'waiting' } as const
  const result = truncateDiagnostics({ status: 'error', diagnostics: [
    ...Array.from({ length: 8 }, () => info),
    { code: 'compile_error', phase: 'start', message: 'broken' },
  ] }, true)
  const large = 'hidden'.repeat(3000)
  const text = renderOpen({ ...result, setupDraft: { configSnippet: large }, pageText: { text: large } })[0]!.text
  assert.match(text, /compile_error/)
  assert.doesNotMatch(text, /hidden/)
  assert.ok(text.length < 800)
})
