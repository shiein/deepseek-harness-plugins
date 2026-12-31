/**
 * R6-0 真实特征样本基线（`docs/r6-plan.md` §3 R6-0）：在没有任何 Mock/OpenAPI/响应类型的
 * 样本项目上跑通「无数据 → 报 unmatched」链路——登录与页面接口全部进入未命中清单，
 * 页面落到拦截器错误分支，不伪造任何成功响应。
 * 基线同时为 R6-1/R6-2/R6-3 的样本提供「先请求登录再初始化」的确定性顺序。
 * 需要 headless Chrome + vue3-self-contained 工具链；重量级测试登记在 scripts/test.mjs。
 */
import { executeTool, installApproval } from '../support/execute-tool.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { access } from 'node:fs/promises'
import { join } from 'node:path'
import { createRealTraitsFixture } from '../helpers/real-traits-fixture.ts'
import { testModules as modules, integrationSkip } from '../helpers/test-gate.ts'
import { chromeAvailable, launchChrome } from '../helpers/headless-chrome.ts'
import { vueViteAdapter } from '../../src/adapters/vue/vite/index.ts'
import type { RunningHandle } from '../../src/adapters/types.ts'

const skip = integrationSkip || !chromeAvailable()

const waitFor = async <T>(probe: () => Promise<T | undefined>, label: string): Promise<T> => {
  const start = Date.now()
  while (Date.now() - start < 45000) {
    const value = await probe()
    if (value !== undefined) return value
    await new Promise(resolve => setTimeout(resolve, 400))
  }
  throw new Error(label + ' never appeared in the preview page')
}

test('real-traits baseline: login + page APIs hit unmatched and the page takes the error branch',
  { skip, timeout: 120000 }, async t => {
  const f = await createRealTraitsFixture(modules ?? '')
  let running: RunningHandle | undefined
  t.after(async () => { await running?.stop(); await f.cleanup() })
  running = await vueViteAdapter.start(f.input)
  const chrome = await launchChrome(t)
  await chrome.navigate(running.url)
  await waitFor(async () => {
    const text = await chrome.evaluate(
      'document.querySelector(".load-error") && document.querySelector(".load-error").textContent')
    return typeof text === 'string' && text.includes('load-failed') ? text : undefined
  }, 'the interceptor error branch')

  // 未命中清单包含登录信息接口与页面接口；三元组如实上报。
  const unmatched = f.events
    .filter(value => value.type === 'unmatched')
    .map(value => value.type === 'unmatched' ? value.request.method + ' ' + value.request.path : '')
  assert.ok(unmatched.includes('POST /api/login'), 'login request must be unmatched, got ' + JSON.stringify(unmatched))
  assert.ok(unmatched.includes('GET /api/user/info'), 'user info must be unmatched, got ' + JSON.stringify(unmatched))
  assert.ok(unmatched.includes('GET /api/menu/list'), 'menu list must be unmatched, got ' + JSON.stringify(unmatched))

  // 内联经典脚本保留在预览壳中并已执行。
  assert.equal(await chrome.evaluate('window.__APP_INLINE__ === true'), true,
    'the inline classic script must be kept and executed; console: ' + f.events.length + ' run events')
})

// R6-1e：场景声明 envelope 后 fixture 只写 data，Runner 物化展开为完整包装体，
// 页面越过 `code !== 0` 拦截器进入成功分支；同一批接口在 R6-0 基线上全部 unmatched。
test('real-traits envelope: data-only fixtures cross the interceptor into the success branch',
  { skip, timeout: 120000 }, async t => {
  const f = await createRealTraitsFixture(modules ?? '')
  let running: RunningHandle | undefined
  t.after(async () => { await running?.stop(); await f.cleanup() })
  const project = { ...f.input.config.project, scenarios: { data: {
    businessPaths: ['/api/**'],
    envelope: { template: { code: 0, msg: 'ok', data: '__DSH_PREVIEW_DATA__' } },
    http: [
      { method: 'POST', path: '/api/login', response: { status: 200, body: { token: 'preview' } } },
      { method: 'GET', path: '/api/user/info', response: { status: 200, body: { name: 'Ada', roles: ['admin'] } } },
      { method: 'GET', path: '/api/menu/list', response: { status: 200, body: [{ id: 1, title: '概览' }] } },
    ],
  } } }
  const context = { workspaceRoot: f.input.workspaceRoot, appRoot: f.input.appRoot,
    profile: f.input.profile, config: { ...f.input.config, project } }
  const target = { projectId: 'real-traits-app', targetId: 'page', scope: 'page',
    selector: { kind: 'file', path: 'src/views/HomeView.vue' } } as const
  const outcome = await vueViteAdapter.plan(context, target, 'data')
  if (outcome.kind !== 'plan') throw new Error('Envelope plan failed')
  running = await vueViteAdapter.start({ ...f.input, config: context.config, plan: outcome.plan })
  const chrome = await launchChrome(t)
  await chrome.navigate(running.url)
  const heading = await waitFor(async () => {
    const text = await chrome.evaluate('document.querySelector("h1") && document.querySelector("h1").textContent')
    return typeof text === 'string' && text.includes('real-traits Ada') ? text : undefined
  }, 'the success branch heading')
  assert.match(heading, /real-traits Ada/)
  const menu = await chrome.evaluate('document.querySelector("li") && document.querySelector("li").textContent')
  assert.equal(menu, '概览')
  for (const path of ['/api/login', '/api/user/info', '/api/menu/list']) {
    assert.ok(!f.events.some(value => value.type === 'unmatched' && value.request.path === path),
      'a fixture-answered request must not be unmatched: ' + path)
  }
})

// R6-F2 / R6-3c：一轮补数据的端到端证据，走公开工具链（SDK ToolRuntime + SessionRegistry +
// 合成审批答复），不是适配器直连。open → status detail（未命中清单、contexts 指向 API 模块、
// envelopeHint 给出 code:0 建议）→ write_scenario create → write_scenario {merge, applyTo}
// → headless Chrome 进入成功分支显示 fixture 数据，未命中列表清空。证据为 headless Chrome，
// 非 DSH 载体。
for (const mode of ['baseline', 'optional', 'strict', 'renamed', 'on-mounted']) test(mode === 'baseline'
  ? 'real-traits one-round fill: status draft, apply fixtures and render the success branch in Chrome'
  : 'R7 real-traits with ' + mode + ' startup login',
  { skip, timeout: 180000 }, async t => {
  const { Context } = await import('@deepseek-ai/cordis')
  const { ToolCallId } = await import('@deepseek-ai/dsh-llm')
  const { installSessions, liveSession, installTools } = await import('../support/dsh.ts')
  const { ApprovalService } = await import('@deepseek-ai/dsh-user-approval')
  const { RunnerClient } = await import('../../src/host/runner-client.ts')
  const { SessionRegistry } = await import('../../src/host/session-registry.ts')
  const { requestExecutionApproval } = await import('../../src/host/execution-approval.ts')
  const { registerTools } = await import('../../src/host/tools/index.ts')
  const { writeFile, readFile } = await import('node:fs/promises')
  const r7 = mode !== 'baseline'
  type OpenResult = import('../../src/shared/contracts.ts').OpenResult
  type StatusResult = import('../../src/shared/contracts.ts').StatusResult
  type WriteScenarioResult = import('../../src/shared/contracts.ts').WriteScenarioResult
  type Agent = import('@deepseek-ai/dsh-agent').Agent

  const f = await createRealTraitsFixture(modules ?? '')
  const dataDir = join(f.root, 'plugin')
  const ctx = new Context()
  const tools = installTools(ctx)
  installSessions(ctx)
  await installApproval(ctx, {})
  const session = await liveSession(ctx, 'real-traits-e2e', f.root)
  session.append('turn/start', { turn: 1 })
  const agent = { id: session.id, session, ctx, options: {} }
  const client = new RunnerClient({ dataDir, nodeExecutable: process.execPath })
  const registry = new SessionRegistry(client, undefined, { dataDir, r7,
    requestApproval: (caller, config, exec, previous, generated) =>
      requestExecutionApproval(ctx.get('approval'), dataDir, caller, config, exec, previous, generated),
    requestConfigWrite: async () => 'approved' })
  registerTools(ctx, registry)
  let call = 0
  let rendered = ''
  const invoke = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await executeTool(tools, {
      callId: ToolCallId('real-traits-' + ++call), name: 'page_preview_' + name,
      arguments: args, signal: AbortSignal.timeout(30000), agent: agent as unknown as Agent,
    })
    assert.equal(result.isError, false, 'SDK must return a domain result')
    rendered = result.content.map(block => 'text' in block ? block.text : '').join('\n')
    return result.value
  }
  t.after(async () => {
    assert.deepEqual(await client.dispose(), { residual: [] })
    ctx.fiber.dispose()
    await f.cleanup()
  })

  if (!r7) await writeFile(join(f.root, 'page-preview.config.json'),
    JSON.stringify({ schemaVersion: 1, projects: [f.input.config.project] }))
  ctx.on('approval/request', async () => 'allowed-once')
  if (r7) {
    const path = join(f.input.appRoot, 'src/main.ts')
    const original = await readFile(path, 'utf8')
    let entry = mode === 'optional' ? original : original.replace('// 登录信息缺失不阻断页面初始化', 'throw error')
    if (mode === 'renamed') {
      const rename = (text: string) => text.replaceAll('getLoginInfo', 'readSession')
        .replaceAll('getUserInfo', 'loadAccount').replaceAll('getMenuList', 'queryCatalog')
        .replaceAll('/api/login', '/session/read').replaceAll('/api/user/info', '/account/current')
        .replace("getRequest('/api/menu/list')", "postRequest('/catalog/search', params)")
        .replace('function queryCatalog()', 'function queryCatalog(params)')
        .replace('queryCatalog().then', 'queryCatalog({page: 1}).then')
        .replace('body.code !== 0', 'body.status !== 200').replace('return body.data', 'return body.payload')
      entry = rename(entry)
      for (const file of ['src/api/user.ts', 'src/views/HomeView.vue', 'src/request.ts']) {
        const target = join(f.input.appRoot, file)
        await writeFile(target, rename(await readFile(target, 'utf8')))
      }
    }
    if (mode === 'on-mounted') {
      const apiPath = join(f.input.appRoot, 'src/api/user.ts')
      const api = await readFile(apiPath, 'utf8')
      await writeFile(apiPath, api.replace("export function getMenuList() {\n  return getRequest('/api/menu/list')\n}",
        "export function queryCatalog(params) {\n  return postRequest('/catalog/search', params)\n}\n"
        + "export function querySecondary(params) {\n  return postRequest('/catalog/secondary', params)\n}"))
      await writeFile(join(f.input.appRoot, 'src/views/HomeView.vue'), `<script setup lang="ts">
import { ref, onMounted as mounted } from 'vue'
import { getUserInfo, queryCatalog, querySecondary } from '/@/api/user.js'
const userName = ref('')
const roles = ref([])
const menus = ref([])
const secondary = ref([])
const loadError = ref('')
getUserInfo().then((data) => {
  userName.value = data.name
  roles.value = data.roles
}).catch(() => { loadError.value = 'load-failed' })
mounted(async () => {
  const data = await queryCatalog({ page: 1 })
  menus.value = data.records
})
mounted(() => {
  querySecondary({ page: 1 }).then(data => { secondary.value = data.records })
})
</script>
<template>
  <article>
    <p v-if="loadError" class="load-error">{{ loadError }}</p>
    <template v-else>
      <h1>real-traits {{ userName }}</h1>
      <p class="roles">{{ roles.join(',') }}</p>
      <ul><li v-for="item in menus" :key="item.id">{{ item.title }}</li></ul>
      <ul class="secondary"><li v-for="item in secondary" :key="item.id">{{ item.title }}</li></ul>
    </template>
  </article>
</template>
`)
    }
    await writeFile(path, entry)
    const release = registry.trackFollower(session.id)
    const chrome = await launchChrome(t)
    t.after(async () => { release(); await chrome.close() })
    let navigated = false
    client.onMessage(message => {
      if (message.type !== 'state' || navigated || !message.url || message.state !== 'reachable') return
      navigated = true
      void chrome.navigate(message.url)
    })
    const opened = await invoke('open', { intent: '预览 real-traits 页面' }) as unknown as OpenResult
    t.diagnostic('open ms ' + opened.timing?.totalMs + ', rendered chars ' + rendered.length)
    assert.equal(opened.status, 'ok', JSON.stringify(opened))
    assert.ok(rendered.length < 800, rendered)
    assert.equal(opened.preview?.presentation, 'visible', JSON.stringify(opened))
    const previewId = opened.preview!.previewId
    const body = String(await chrome.evaluate('document.body.innerText'))
    assert.match(body, /real-traits Preview/)
    assert.match(body, /preview/)
    assert.match(body, /示例 5/)
    assert.doesNotMatch(body, /load-failed/)
    if (mode === 'on-mounted') {
      assert.equal(await chrome.evaluate('document.querySelectorAll("li").length'), 10)
    }
    const info = await invoke('status', { previewId, detail: true }) as unknown as StatusResult
    assert.deepEqual(info.unmatched?.entries.filter(item => item.path !== '/favicon.ico') ?? [], [])
    assert.equal((await readFile(path, 'utf8')), entry)
    await assert.rejects(access(join(f.root, 'page-preview.config.json')), { code: 'ENOENT' })
    if (mode === 'renamed') {
      const unexpected = await chrome.evaluate(`fetch('/catalog/search', { method: 'POST',
        headers: { 'content-type': 'application/json' }, body: '{"action":"remove"}' }).then(r => r.ok)`)
      assert.equal(unexpected, false)
    }
    if (mode === 'optional') {
      const transport = join(f.input.appRoot, 'src/request.ts')
      const source = await readFile(transport, 'utf8')
      await writeFile(transport, source.replace('body.code !== 0', 'body.code !== 200'))
      const stale = await invoke('refresh', { previewId, sample: 'empty' }) as unknown as OpenResult
      assert.notEqual(stale.status, 'ok')
      assert.ok(stale.diagnostics.some(d => d.code === 'preview_needs_restart'), JSON.stringify(stale))
    }
    const refreshed = await invoke('refresh', { previewId, sample: 'original' }) as unknown as OpenResult
    assert.equal(refreshed.status, 'ok', JSON.stringify(refreshed))
    await waitFor(async () => {
      const result = await invoke('status', { previewId }) as unknown as StatusResult
      return result.preview?.presentation === 'blocked' ? true : undefined
    }, 'withdrawal reports blocked mount or load-error')
    return
  }
  const opened = await invoke('open', { projectId: 'real-traits-app',
    target: { kind: 'file', path: 'src/views/HomeView.vue' }, scope: 'page',
    requirements: ['isolated-target'] }) as unknown as OpenResult
  assert.equal(opened.status, 'ok', JSON.stringify(opened))
  const id = opened.preview!.previewId
  const url = opened.preview!.url!

  // 无场景：登录与页面接口全部未命中，页面走拦截器错误分支。
  const chrome = await launchChrome(t)
  await chrome.navigate(url)
  await waitFor(async () => {
    const text = await chrome.evaluate(
      'document.querySelector(".load-error") && document.querySelector(".load-error").textContent')
    return typeof text === 'string' && text.includes('load-failed') ? text : undefined
  }, 'the interceptor error branch')

  const detail = await invoke('status', { previewId: id, detail: true }) as unknown as StatusResult
  assert.match(rendered, /scenario: none selected/)
  assert.ok(rendered.includes(`unmatched: observed=${detail.unmatched!.entries.length}`))
  assert.match(rendered, /fixtureDraft\.configSnippet:\n\{/)
  assert.match(rendered, /page_preview_write_scenario.*mode 'create'/)
  assert.match(rendered, /GET \/api\/user\/info: src\/api\/user\.ts:\d+/)
  const paths = (detail.unmatched?.entries ?? []).map(e => e.method + ' ' + e.path)
  for (const api of ['POST /api/login', 'GET /api/user/info', 'GET /api/menu/list']) {
    assert.ok(paths.includes(api), 'unmatched must list ' + api + ': ' + JSON.stringify(paths))
  }
  // contexts 指到 API 模块；envelopeHint 给出 code:0 包装建议。
  const userCtx = (detail.fixtureDraft?.contexts ?? [])
    .find(c => c.method === 'GET' && c.path === '/api/user/info')
  assert.ok(userCtx?.requestSites.some(s => s.file === 'src/api/user.ts'),
    'contexts must point at the API module: ' + JSON.stringify(detail.fixtureDraft?.contexts))
  const hint = detail.fixtureDraft?.envelopeHint?.template as { code?: number | string } | undefined
  assert.equal(hint?.code, 0,
    'envelopeHint must suggest code:0: ' + JSON.stringify(detail.fixtureDraft?.envelopeHint))
  const envelope = detail.fixtureDraft!.envelopeHint!.template

  // 新场景可一次创建并应用，随后用 merge 补齐另一个接口。
  const scene = detail.fixtureDraft!.scenario
  assert.equal(scene, 'default')
  const created = await invoke('write_scenario', { projectId: 'real-traits-app', scenario: scene,
    mode: 'create', applyTo: id,
    definition: {
      businessPaths: ['/api/**'], envelope: { template: envelope },
      http: [
        { method: 'POST', path: '/api/login', response: { status: 200, body: { token: 'preview' } } },
        { method: 'GET', path: '/api/user/info', response: { status: 200, body: { name: 'Ada', roles: ['admin'] } } },
      ],
    } }) as unknown as WriteScenarioResult
  assert.equal(created.status, 'ok', JSON.stringify(created))
  assert.equal(created.applied?.status, 'ok', JSON.stringify(created.applied))
  assert.match(rendered, /scenario apply: previewId=.* status=ok/)
  const merged = await invoke('write_scenario', { projectId: 'real-traits-app', scenario: scene,
    mode: 'merge', applyTo: id, definition: {
      http: [{ method: 'GET', path: '/api/menu/list',
        response: { status: 200, body: [{ id: 1, title: '概览' }] } }],
    } }) as unknown as WriteScenarioResult
  assert.equal(merged.status, 'ok', JSON.stringify(merged))
  assert.equal(merged.mode, 'merged')
  assert.equal(merged.applied?.status, 'ok', JSON.stringify(merged.applied))
  assert.match(rendered, /scenario saved: file=page-preview\.config\.json projectId=real-traits-app scenario=default/)
  assert.match(rendered, /scenario apply: previewId=.* status=ok/)

  // 页面重载后越过 code!==0 拦截器进入成功分支，显示 fixture 数据。
  await chrome.navigate(url)
  const heading = await waitFor(async () => {
    const text = await chrome.evaluate('document.querySelector("h1") && document.querySelector("h1").textContent')
    return typeof text === 'string' && text.includes('real-traits Ada') ? text : undefined
  }, 'the success branch heading after merge+applyTo')
  assert.match(heading, /real-traits Ada/)
  const menu = await chrome.evaluate('document.querySelector("li") && document.querySelector("li").textContent')
  assert.equal(menu, '概览')

  const after = await invoke('status', { previewId: id, detail: true }) as unknown as StatusResult
  assert.match(rendered, /scenario=default/)
  assert.equal(after.unmatched?.entries?.length ?? 0, 0,
    'applying the merged scenario clears the unmatched list: ' + JSON.stringify(after.unmatched))
})

test('real-traits fixture file layout follows the trait toggles', { skip: integrationSkip }, async t => {
  const off = await createRealTraitsFixture(modules ?? '', {
    tsEntry: false, regexAlias: false, jsSuffixToTs: false,
    loginBeforeInit: false, inlineScript: false, envelopeInterceptor: false, untypedApi: false,
  })
  t.after(() => off.cleanup())
  await access(join(off.appRoot, 'src/main.js'))
  await access(join(off.appRoot, 'src/request.js'))
  await access(join(off.appRoot, 'src/api/user.js'))
})

test('zero-config offline preview fills GET+POST tree/list via status detail and temporary refresh',
  { skip, timeout: 180000 }, async t => {
  const { Context } = await import('@deepseek-ai/cordis')
  const { ToolCallId } = await import('@deepseek-ai/dsh-llm')
  const { installSessions, liveSession, installTools } = await import('../support/dsh.ts')
  const { RunnerClient } = await import('../../src/host/runner-client.ts')
  const { SessionRegistry } = await import('../../src/host/session-registry.ts')
  const { requestExecutionApproval } = await import('../../src/host/execution-approval.ts')
  const { registerTools } = await import('../../src/host/tools/index.ts')
  const { mkdir, writeFile } = await import('node:fs/promises')
  type OpenResult = import('../../src/shared/contracts.ts').OpenResult
  type StatusResult = import('../../src/shared/contracts.ts').StatusResult
  type RefreshResult = import('../../src/shared/contracts.ts').RefreshResult
  type Agent = import('@deepseek-ai/dsh-agent').Agent

  const f = await createRealTraitsFixture(modules ?? '', {
    loginBeforeInit: false, tsEntry: false, jsSuffixToTs: false,
  })
  const dataDir = join(f.root, 'plugin')
  await mkdir(join(f.appRoot, 'src/api'), { recursive: true })
  await mkdir(join(f.appRoot, 'src/views'), { recursive: true })
  await writeFile(join(f.appRoot, 'src/request.js'), [
    'export async function request({ url, method = "get" }) {',
    '  const resp = await fetch(url, { method: method.toUpperCase() })',
    '  const body = await resp.json().catch(() => ({ code: resp.status, msg: "http" }))',
    '  const res = { data: body }',
    '  const code = res.data.code || 200',
    '  const msg = res.data.msg || "error"',
    '  if (code !== 200) return Promise.reject(new Error(msg))',
    '  return Promise.resolve(res.data)',
    '}',
    '',
  ].join('\n'))
  await writeFile(join(f.appRoot, 'src/api/monitor.js'), [
    "import { request } from '../request.js'",
    "export function deptTree() { return request({ url: '/system/user/deptTree', method: 'get' }) }",
    "export function listAllCamera() { return request({ url: '/vms/camera/listAll', method: 'post' }) }",
    '',
  ].join('\n'))
  await writeFile(join(f.appRoot, 'src/views/Monitor.vue'), [
    '<template>',
    '  <section>',
    '    <ul class="dept-tree" :data="deptOptions" node-key="id" :props="defaultProps">',
    '      <li v-for="dept in deptOptions" :key="dept.id">{{ dept.label }}</li>',
    '    </ul>',
    '    <ul class="cam-list">',
    '      <li v-for="cam in cameraList" :key="cam.cameraId">{{ cam.cameraName }}:{{ cam.online }}</li>',
    '    </ul>',
    '  </section>',
    '</template>',
    '<script setup>',
    "import { onMounted, ref } from 'vue'",
    "import { deptTree, listAllCamera } from '../api/monitor.js'",
    "const defaultProps = { label: 'label', children: 'children' }",
    'const deptOptions = ref([])',
    'const cameraList = ref([])',
    'onMounted(async () => {',
    '  try {',
    '    const { data } = await deptTree()',
    '    deptOptions.value = data || []',
    '  } catch {}',
    '  try {',
    '    const cam = await listAllCamera()',
    '    cameraList.value = cam.data || []',
    '  } catch {}',
    '})',
    '</script>',
    '',
  ].join('\n'))

  const ctx = new Context()
  const tools = installTools(ctx)
  installSessions(ctx)
  await installApproval(ctx, {})
  const session = await liveSession(ctx, 'offline-auto-mock-e2e', f.root)
  session.append('turn/start', { turn: 1 })
  const agent = { id: session.id, session, ctx, options: {} }
  const client = new RunnerClient({ dataDir, nodeExecutable: process.execPath })
  const registry = new SessionRegistry(client, undefined, {
    dataDir,
    requestApproval: (caller, config, exec, previous, generated) =>
      requestExecutionApproval(ctx.get('approval'), dataDir, caller, config, exec, previous, generated),
  })
  registerTools(ctx, registry)
  const chrome = await launchChrome(t)
  const release = registry.trackFollower(session.id)
  let navigated = false
  client.onMessage(message => {
    if (message.type !== 'state' || navigated || !message.url || message.state !== 'reachable') return
    navigated = true
    void chrome.navigate(message.url)
  })
  t.after(async () => {
    release()
    assert.deepEqual(await client.dispose(), { residual: [] })
    ctx.fiber.dispose()
    await f.cleanup()
  })

  let call = 0
  const invoke = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await executeTool(tools, {
      callId: ToolCallId('offline-e2e-' + ++call), name: 'page_preview_' + name,
      arguments: args, signal: AbortSignal.timeout(60000), agent: agent as unknown as Agent,
    })
    assert.equal(result.isError, false, 'SDK must return a domain result')
    return result.value
  }
  ctx.on('approval/request', async () => 'allowed-once')
  const opened = await invoke('open', {
    offline: true, waitFor: 'mount',
    target: { kind: 'file', path: 'app/src/views/Monitor.vue' },
  }) as unknown as OpenResult
  assert.equal(opened.status, 'ok', JSON.stringify(opened))
  const id = opened.preview!.previewId

  let detail: StatusResult | undefined
  for (let i = 0; i < 60; i++) {
    detail = await invoke('status', { previewId: id, detail: true }) as unknown as StatusResult
    if ((detail.unmatched?.entries.length ?? 0) >= 2) break
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  const missed = (detail?.unmatched?.entries ?? []).map(entry => entry.method + ' ' + entry.path)
  assert.ok(missed.includes('GET /system/user/deptTree'), JSON.stringify(missed))
  assert.ok(missed.includes('POST /vms/camera/listAll'), JSON.stringify(missed))
  assert.match(detail?.unmatched?.hint ?? '', /page_preview_refresh.*temporary/)
  const envelope = detail?.fixtureDraft?.envelopeHint?.template as { code?: number; msg?: string } | undefined
  assert.equal(envelope?.code, 200, JSON.stringify(detail?.fixtureDraft?.envelopeHint))
  const deptCtx = (detail?.fixtureDraft?.contexts ?? []).find(c => c.path === '/system/user/deptTree')
  const camCtx = (detail?.fixtureDraft?.contexts ?? []).find(c => c.path === '/vms/camera/listAll')
  assert.ok(deptCtx?.consumers[0]?.fields.includes('data[].label'), JSON.stringify(deptCtx))
  assert.ok(camCtx?.consumers[0]?.fields.includes('data[].cameraName'), JSON.stringify(camCtx))

  const refreshed = await invoke('refresh', {
    previewId: id,
    temporary: JSON.stringify({
      envelope: { template: envelope },
      http: [
        { method: 'GET', path: '/system/user/deptTree', body: [{ id: 1, label: '研发部', children: [] }] },
        { method: 'POST', path: '/vms/camera/listAll', body: [{ cameraId: 101, cameraName: '北门枪机', online: 1 }] },
      ],
    }),
  }) as unknown as RefreshResult
  assert.equal(refreshed.status, 'ok', JSON.stringify(refreshed))

  const rendered = await waitFor(async () => {
    const text = await chrome.evaluate('document.body.innerText')
    return typeof text === 'string' && text.includes('研发部') && text.includes('北门枪机:1') ? text : undefined
  }, 'temporary dept tree and camera list')
  assert.match(rendered, /研发部/)
  assert.match(rendered, /北门枪机:1/)
  const after = await invoke('status', { previewId: id, detail: true }) as unknown as StatusResult
  assert.equal(after.unmatched?.entries?.length ?? 0, 0, JSON.stringify(after.unmatched))
  // 零项目配置：工作区未生成 page-preview.config.json。
  await assert.rejects(() => access(join(f.root, 'page-preview.config.json')))
})
