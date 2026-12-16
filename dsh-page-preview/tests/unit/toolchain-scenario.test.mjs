/** 真实工具链全链路（方案 §9.1、§9.2、R3-1~R3-5、R6-3）：Vite worker 上
 * 草稿→填表→refresh→merge+applyTo→切场景→影响分析→inputs-changed。 */
import { executeTool, installApproval } from '../support/execute-tool.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Context } from '@deepseek-ai/cordis'
import { ToolRuntime } from '@deepseek-ai/dsh-tools'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
import { SessionId, SessionStore } from '@deepseek-ai/dsh-session'
import { ApprovalService } from '@deepseek-ai/dsh-user-approval'
import { RunnerClient } from '../../src/host/runner-client.ts'
import { SessionRegistry } from '../../src/host/session-registry.ts'
import { ImpactService } from '../../src/host/impact-service.ts'
import { requestExecutionApproval } from '../../src/host/execution-approval.ts'
import { registerTools } from '../../src/host/tools/index.ts'
import { createVueViteFixture } from '../helpers/vue-vite-fixture.ts'
import { testModules as modules, integrationSkip } from '../helpers/test-gate.ts'

const options = { skip: integrationSkip, timeout: 60000 }
const openArgs = { projectId: 'vue-app', target: { kind: 'file', path: 'src/Target.vue' },
  scope: 'component', requirements: ['isolated-target'] }

async function setup(t) {
  if (!modules) throw new Error('Explicit existing DSH_PREVIEW_TEST_MODULES is required')
  const fixture = await createVueViteFixture(modules)
  const dataDir = join(fixture.root, 'plugin')
  const project = structuredClone(fixture.input.config.project)
  const save = async () => writeFile(join(fixture.root, 'page-preview.config.json'),
    JSON.stringify({ schemaVersion: 1, projects: [project] }))
  await save()
  const ctx = new Context()
  new SystemPrompt(ctx, {})
  const tools = new ToolRuntime(ctx)
  const sessions = new SessionStore(ctx)
  await installApproval(ctx, {})
  const session = sessions.create(SessionId('toolchain-e2e'), { meta: { cwd: fixture.root } })
  session.append('turn/start', { turn: 1 })
  const agent = { id: session.id, session, ctx, options: {} }
  const impact = new ImpactService({ dataDir })
  const client = new RunnerClient({ dataDir, nodeExecutable: process.execPath })
  const registry = new SessionRegistry(client, undefined, { dataDir, impact, triggerMode: 'smart',
    requestApproval: (caller, config, exec, previous, generated) =>
      requestExecutionApproval(ctx.get('approval'), dataDir, caller, config, exec, previous, generated),
    requestConfigWrite: async () => 'approved' })
  registerTools(ctx, registry)
  let call = 0
  const invoke = async (name, args = {}) => {
    const result = await executeTool(tools, {
      callId: ToolCallId('toolchain-' + ++call), name: 'page_preview_' + name,
      arguments: args, signal: AbortSignal.timeout(20000), agent,
    })
    assert.equal(result.isError, false, 'Actual SDK must return a domain result')
    return result.value
  }
  t.after(async () => {
    impact.forget(session.id)
    assert.deepEqual(await client.dispose(), { residual: [] })
    ctx.fiber.dispose()
    await fixture.cleanup()
  })
  return { ...fixture, dataDir, project, save, ctx, client, registry, impact, session, invoke }
}

const api = (preview, path) => fetch(new URL(path, preview.url)).then(response => response)

const title = 'toolchain E2E: unmatched draft → filled fixture via refresh → merge+applyTo → scenario switch → impact → inputs-changed'
test(title, options, async t => {
  const f = await setup(t)
  f.project.scenarios = {
    own: { businessPaths: ['/api/**'], http: [] },
    alt: { businessPaths: ['/api/**'], http: [
      { method: 'GET', path: '/api/orders', response: { status: 200, body: { value: 'alt-orders' } } },
    ] },
  }
  await f.save()
  f.ctx.on('approval/request', async () => 'allowed-once')
  const opened = await f.invoke('open', { ...openArgs, scenario: 'own' })
  assert.equal(opened.status, 'ok', JSON.stringify(opened))
  assert.equal(opened.preview.state, 'reachable')
  const id = opened.preview.previewId

  // R3-1：未命中请求记入 unmatched 与 fixture 草稿（占位 body），不把 404 当成数据。
  assert.equal((await api(opened.preview, '/api/orders?n=1')).status, 404)
  const detail = await f.invoke('status', { previewId: id, detail: true })
  assert.ok(detail.unmatched?.entries?.some(value => value.path === '/api/orders'),
    'status must surface the unmatched request')
  assert.ok(detail.fixtureDraft?.fixtures?.some(value => value.path === '/api/orders'),
    'status must surface a fillable fixture draft')

  // R3-2：把草稿对应的 fixture 填进配置后 refresh 即生效，不需要 reopen。
  f.project.scenarios.own.http = [
    { method: 'GET', path: '/api/orders', response: { status: 200, body: { value: 'filled-orders' } } },
  ]
  await f.save()
  await f.invoke('refresh', { previewId: id })
  assert.deepEqual(await api(opened.preview, '/api/orders').then(r => r.json()), { value: 'filled-orders' })
  assert.equal((await api(opened.preview, '/api/other')).status, 404, 'Other paths stay honestly unmatched')

  // R6-3：未命中 → write_scenario(mode:'merge', applyTo) 一轮补数据；就地生效、未命中列表清空。
  assert.equal((await api(opened.preview, '/api/extra')).status, 404)
  const merged = await f.invoke('write_scenario', { projectId: 'vue-app', scenario: 'own',
    mode: 'merge', applyTo: id, definition: {
      businessPaths: ['/api/**'],
      http: [{ method: 'GET', path: '/api/extra', response: { status: 200, body: { value: 'merged-extra' } } }],
    } })
  assert.equal(merged.status, 'ok', JSON.stringify(merged))
  assert.equal(merged.mode, 'merged')
  assert.equal(merged.applied?.previewId, id)
  assert.equal(merged.applied?.status, 'ok', JSON.stringify(merged.applied))
  assert.deepEqual(await api(opened.preview, '/api/extra').then(r => r.json()), { value: 'merged-extra' })
  assert.deepEqual(await api(opened.preview, '/api/orders').then(r => r.json()), { value: 'filled-orders' },
    'Merge must not overwrite the fixture already in the file')
  const stable = await f.invoke('status', { previewId: id, detail: true })
  assert.equal(stable.unmatched?.entries?.length ?? 0, 0, 'Applying the merged scenario clears the unmatched list')
  assert.equal(stable.preview?.scenario, 'own')

  // 切换场景：refresh 带 scenario，数据换绑后旧 fixture 不再服务。
  await f.invoke('refresh', { previewId: id, scenario: 'alt' })
  assert.deepEqual(await api(opened.preview, '/api/orders').then(r => r.json()), { value: 'alt-orders' })
  const afterSwitch = await f.invoke('status', { previewId: id })
  assert.equal(afterSwitch.preview.scenario, 'alt')
  assert.equal(afterSwitch.preview.freshness, 'unverified')
  assert.equal((await api(opened.preview, '/api/orders')).status, 200)

  // R3-4/R3-5：改应用内源文件 → 真实影响分析产生本预览候选 → smart 触发 → Runner inputs-changed 就地更新。
  const before = await f.invoke('status', { previewId: id })
  assert.equal(before.preview.state, 'reachable')
  await f.impact.beginTurn(f.session.id, f.root)
  const source = await readFile(join(f.appRoot, 'src/Target.vue'), 'utf8')
  await f.put('src/Target.vue', source.replace('adapter-revision-1', 'edited-marker'))
  const impact = await f.impact.analyzeNow(f.session.id)
  const candidate = impact.candidates.find(value =>
    value.selector.kind === 'file' && value.selector.path === 'src/Target.vue')
  assert.ok(candidate, 'Editing the previewed source must yield this preview as an impact candidate')
  await f.registry.onTurnAnalyzed(f.session.id, impact)
  // inputs-changed 经 IPC 到 Runner 是 fire-and-forget：轮询 freshness 迁移与更新后仍服务。
  let seen = before.preview
  for (let i = 0; i < 120; i++) {
    await delay(50)
    const current = (await f.invoke('status', { previewId: id })).preview
    if (current.freshness === 'stale' || current.state === 'updating' ||
        (await api(current, '/src/Target.vue').then(r => r.text())).includes('edited-marker')) { seen = current; break }
    seen = current
  }
  const served = await api(seen, '/src/Target.vue').then(r => r.text())
  assert.ok(served.includes('edited-marker'), 'Vite worker must serve the edited source after inputs-changed refresh')
  assert.ok(['reachable', 'ready', 'degraded'].includes(seen.state), 'Preview must return to a serving state')
})

import { chromeAvailable, launchChrome } from '../helpers/headless-chrome.ts'

test('role × data: real Vue document, store reset, route, mock and fresh assertion after each switch',
  { ...options, skip: integrationSkip || !chromeAvailable() }, async t => {
    const f = await setup(t)
    const chrome = await launchChrome(t)
    t.after(() => chrome.close())
    f.ctx.on('approval/request', async () => 'allowed-once')
    f.project.runtime.setup = 'src/setup.js'
    f.project.runtime.requirements = ['isolated-target']
    f.project.roles = {
      editor: { identity: { id: 'E' }, permissions: ['edit'] },
      viewer: { identity: { id: 'V' }, permissions: [] },
    }
    f.project.targets = [{ id: 'orders', selector: openArgs.target,
      assertions: [{ kind: 'text-present', text: 'Order' }] }]
    const scene = id => ({ route: { path: '/orders/:id', params: { id } }, businessPaths: ['/api/**'],
      http: [{ method: 'GET', path: '/api/name', response: { status: 200, body: { id } } }] })
    f.project.scenarios = { one: scene('1'), two: scene('2') }
    await f.put('src/setup.js', `export default {
      resetRole(){ sessionStorage.removeItem('fixture') },
      applyScenario({scenario}){
        if (sessionStorage.getItem('fixture')) throw Error('leaked role')
        sessionStorage.setItem('fixture',scenario.identity.id)
        window.mode = scenario.permissions.includes('edit') ? 'Edit' : 'View'
      },
      navigate({href}){window.order = href; return href}
    }`)
    await f.put('src/Target.vue', `<script setup>
      import {ref} from 'vue'
      const message=ref('')
      fetch('/api/name').then(r=>r.json()).then(data=>{
        message.value=['Order',window.mode,window.order,data.id].join(' ')
      })
    </script><template><main>{{message}}</main></template>`)
    await f.save()
    const opened = await f.registry.panelOpen(f.session, {
      projectId: 'vue-app', target: JSON.stringify({ kind: 'registered', id: 'orders' }),
      scenario: '@role:editor:one', catalog: true,
    })
    assert.equal(opened.status, 'ok', JSON.stringify(opened))
    const previewId = opened.previewId
    await chrome.navigate(opened.url)
    const check = async expected => {
      for (let i = 0; i < 80; i++) {
        const status = await f.invoke('status', { previewId, detail: true })
        if (status.preview?.verification === 'passed') {
          assert.equal(await chrome.evaluate('document.body.innerText.trim()'), expected)
          return status
        }
        await delay(100)
      }
      assert.fail('no fresh assertion: ' + JSON.stringify(chrome.events()))
    }
    const initial = await check('Order Edit /orders/1 1')
    assert.deepEqual([...initial.plan.requirements].sort(), ['isolated-target', 'mock-only'])
    const refused = await f.invoke('refresh', { previewId, scenario: '@role:missing:one' })
    assert.notEqual(refused.status, 'ok')
    assert.equal((await check('Order Edit /orders/1 1')).plan.scenario, '@role:editor:one')
    for (const [scenario, expected] of [
      ['@role:viewer:one', 'Order View /orders/1 1'],
      ['@role:viewer:two', 'Order View /orders/2 2'],
      ['@role:editor:one', 'Order Edit /orders/1 1'],
    ]) {
      const change = await f.invoke('refresh', { previewId, scenario })
      assert.equal(change.preview?.scenario, scenario, JSON.stringify(change))
      assert.equal(change.preview.verification, 'pending')
      const status = await check(expected)
      assert.equal(status.plan.scenario, scenario)
      assert.equal(status.plan.route.params.id, expected.at(-1))
    }
    assert.equal((await api(opened, '/api/extra')).status, 404)
    const detail = await f.invoke('status', { previewId, detail: true })
    assert.deepEqual(Object.keys(JSON.parse(detail.fixtureDraft.configSnippet)), ['one'])
    const saved = await f.invoke('write_scenario', { projectId: 'vue-app', scenario: 'one',
      mode: 'merge', applyTo: previewId, definition: {
        businessPaths: ['/api/**'],
        http: [{ method: 'GET', path: '/api/extra', response: { status: 200, body: { filled: true } } }],
      } })
    assert.equal(saved.applied?.status, 'ok', JSON.stringify(saved))
    assert.equal((await check('Order Edit /orders/1 1')).plan.scenario, '@role:editor:one')
    assert.deepEqual(await api(opened, '/api/extra').then(r => r.json()), { filled: true })
  })

test('smart preview opens the edited Vue page through the offline runner with no manual open', options, async t => {
  const f = await setup(t)
  f.ctx.on('approval/request', async () => 'allowed-once')
  f.project.targets = [{ id: 'edited', selector: openArgs.target }]
  await f.save()
  t.after(f.registry.trackFollower(f.session.id))
  await f.impact.beginTurn(f.session.id, f.root)
  await f.put('src/Target.vue', '<template><main>Edited page</main></template>')
  f.impact.recordAgentWrites(f.session.id, [join(f.appRoot, 'src/Target.vue')])
  const impact = await f.impact.analyzeNow(f.session.id)
  assert.equal(impact.candidates[0]?.origin, 'agent-confirmed', JSON.stringify(impact))
  await f.registry.onTurnAnalyzed(f.session.id, impact, {
    session: f.session, agent: undefined, signal: AbortSignal.timeout(20000),
  })
  const state = await f.invoke('status')
  assert.equal(state.previews?.length, 1, JSON.stringify(state).slice(0, 900))
  const preview = state.previews[0]
  assert.equal(preview.targetId, 'edited')
  assert.equal(preview.strategy, 'isolated')
  assert.equal((await fetch(preview.url)).status, 200)
})

test('offline: permission tabs, modal, mock variants, temporary data and reset in real Vue',
  { ...options, skip: integrationSkip || !chromeAvailable() }, async t => {
    const f = await setup(t)
    const chrome = await launchChrome(t)
    t.after(() => chrome.close())
    f.ctx.on('approval/request', async () => 'allowed-once')
    await f.put('mock/api/orders.get.json', JSON.stringify([{ id: 1, name: 'Local' }]))
    await f.put('src/OrderDialog.vue', `<script setup>
      import {ref} from 'vue'
      defineProps({ visible:Boolean, orderId:Number })
      const orders=ref([])
      fetch('/api/orders').then(r=>r.json()).then(data=>orders.value=data)
    </script><template><main>{{visible ? 'Shown' : 'Closed'}} {{orderId || 0}}
      <button v-permission="['order:edit']">Edit</button>
      <span>{{orders.length}}:{{orders[0]?.name}}</span></main></template>`)
    const opened = await f.invoke('open', { ...openArgs, offline: true,
      target: { kind: 'file', path: 'src/OrderDialog.vue' } })
    assert.equal(opened.status, 'ok', JSON.stringify(opened))
    const preview = opened.preview
    const { previewId } = preview
    assert.deepEqual(preview.offline?.choices, ['all', 'viewer', 'none'], JSON.stringify(preview))
    const refresh = async args => {
      const result = await f.invoke('refresh', { previewId, ...args })
      assert.equal(result.status, 'ok', JSON.stringify(result))
      return result
    }
    const check = async expected => {
      let actual
      for (let i = 0; i < 80; i++) {
        actual = await chrome.evaluate('document.body.innerText.replace(/\\s+/g,"")')
        if (actual === expected) return
        await delay(100)
      }
      assert.equal(actual, expected, JSON.stringify(chrome.events()).slice(-900))
    }
    await chrome.navigate(preview.url)
    await check('Shown0Edit1:Local')
    const orders = () => api(preview, '/api/orders').then(r => r.json())
    assert.equal((await api(preview, '/api/missing')).status, 404)
    await refresh({ access: 'viewer', sample: 'empty', reveal: false })
    await check('Closed00:')
    const temporary = JSON.stringify({ props: { orderId: 42 }, http: [{ path: '/api/missing', body: { ok: true } }] })
    await refresh({ sample: 'interactive', temporary })
    await check('Closed421:Local')
    assert.deepEqual(await (await api(preview, '/api/missing')).json(), { ok: true })
    const write = (path, method, body) => fetch(new URL('/api/orders' + path, preview.url), {
      method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    assert.equal((await write('', 'POST', { id: 2, name: 'Added' })).status, 201)
    assert.equal((await write('/2', 'PATCH', { name: 'Updated' })).status, 200)
    assert.deepEqual((await orders())[1], { id: 2, name: 'Updated' })
    assert.equal((await write('/1', 'DELETE')).status, 204)
    assert.equal((await orders()).length, 1)
    await refresh({})
    assert.deepEqual(await orders(), [{ id: 1, name: 'Local' }])
    await refresh({ access: 'all', sample: 'many', reveal: true })
    await check('Shown0Edit100:Local')
    assert.equal((await api(preview, '/api/missing')).status, 404)
    assert.notEqual((await f.invoke('refresh', { previewId, access: 'role:unknown' })).status, 'ok')
    await refresh({ sample: 'error' })
    assert.equal((await api(preview, '/api/orders')).status, 503)
    await refresh({ sample: 'normal' })
    await check('Shown0Edit1:Local')
    await chrome.navigate(new URL('/__dsh_preview/display', preview.url).href)
    const inner = "document.querySelector('iframe').contentDocument.body.innerText"
    for (let i = 0; i < 60; i++) {
      if (String(await chrome.evaluate(inner)).includes('Local')) break
      await delay(100)
    }
    assert.match(await chrome.evaluate(inner), /Local/)
    await chrome.evaluate("document.getElementById('freeze').click()")
    assert.equal(await chrome.evaluate("document.getElementById('before').hidden"), false)
    await chrome.evaluate("var el=document.getElementById('size');el.value='768';el.onchange()")
    assert.equal(await chrome.evaluate("document.querySelector('iframe').contentWindow.innerWidth"), 768)
    assert.equal(await chrome.evaluate("document.getElementById('copy').offsetWidth"), 390)
    await chrome.evaluate("document.getElementById('clear').click()")
    assert.equal(await chrome.evaluate("document.getElementById('before').hidden"), true)
  })
