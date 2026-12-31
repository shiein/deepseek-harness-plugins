/** 原生命令经 DSH command runtime 调度预览；只使用临时源码、模拟轮次驱动与 SDK 审批。 */
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { agentEvents } from '@deepseek-ai/dsh-agent'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { LlmAdapter, ToolCallId, createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { default as CommandRuntime } from '@deepseek-ai/dsh-commands'
import { installSessions, liveSession } from '../support/dsh.ts'
import { resolveTarget } from '../../src/core/target/resolve.ts'
import { registerPageReviewCommand, resolvePageReviewTarget } from '../../src/host/page-review.ts'
import { registerTools } from '../../src/host/tools/index.ts'
import { loadWorkspaceProjects } from '../../src/shared/config/projects.ts'
import { installApproval } from '../support/execute-tool.ts'

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-review-command-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const put = async (path, content) => {
    const file = join(root, path)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, content)
  }
  await put('page-preview.config.json', JSON.stringify({ schemaVersion: 1, projects: [
    { id: 'web', root: 'web', runtime: { entry: 'src/main.ts' }, targets: [
      { id: 'app-center', selector: { kind: 'file', path: 'src/Apps.vue' } },
    ] },
  ] }))
  await put('web/package.json', JSON.stringify({ dependencies: { vue: '3.4.27', 'vue-router': '4.5.0' } }))
  await put('web/src/main.ts', `import './router.ts'`)
  await put('web/src/router.ts', `import { createRouter } from 'vue-router'
    createRouter({ routes: [
      { path: '/apps', component: () => import('./Apps.vue') },
      { path: '/archive', component: () => import('./Apps.vue') },
      { path: '/apps/:id', component: () => import('./Apps.vue') },
      { path: '/title-only', meta: { title: '应用中心' }, component: () => import('/@/Apps.vue') },
    ] })`)
  await put('web/tsconfig.json', JSON.stringify({ compilerOptions: {
    paths: { '/@/Apps.vue': true, '/@/*': ['src/*'] },
  } }))
  await put('web/src/Apps.vue', '<template><h1>应用中心</h1></template>')
  return { root, put }
}

test('review resolves Vue route titles and declared paths, IDs, and explicit file paths', async t => {
  const { root } = await setup(t)
  const target = { projectId: 'web', target: { kind: 'file', path: 'src/Apps.vue' } }
  assert.deepEqual(await resolvePageReviewTarget('预览应用中心界面', root), target)
  assert.deepEqual(await resolvePageReviewTarget('预览应用中心界面', root, undefined, true), target)
  const route = { projectId: 'web', target: { kind: 'route', path: '/apps' } }
  assert.deepEqual(await resolvePageReviewTarget('/apps', root), route)
  assert.deepEqual(await resolvePageReviewTarget('web:app-center', root), {
    projectId: 'web', target: { kind: 'registered', id: 'app-center' },
  })
  assert.deepEqual(await resolvePageReviewTarget('预览应用中心界面 --scenario ops', root), { ...target, scenario: 'ops' })
  for (const options of [
    '--scenario ops --verify',
    '--verify --scenario ops',
    '--scenario=ops --verify',
  ]) {
    assert.deepEqual(await resolvePageReviewTarget(`预览应用中心界面 ${options}`, root), {
      ...target, scenario: 'ops', waitFor: 'assertions',
    })
  }
  assert.deepEqual(await resolvePageReviewTarget('--verify --scenario=ops /apps', root), {
    ...route, scenario: 'ops', waitFor: 'assertions',
  })
  assert.match(await resolvePageReviewTarget('/apps --scenario', root), /缺少 --scenario/)
  assert.match(await resolvePageReviewTarget('--scenario= /apps', root), /缺少 --scenario/)
  assert.deepEqual(await resolvePageReviewTarget('web/src/Apps.vue', root), {
    target: { kind: 'file', path: 'web/src/Apps.vue' },
  })
  assert.equal((await resolvePageReviewTarget('任意未知页面', root)).kind, 'analyze')
})

test('review keeps shared-component paths, concrete params, query and fragment through target resolution', async t => {
  const { root } = await setup(t)
  const projects = (await loadWorkspaceProjects(root)).map(entry => entry.config)
  const paths = ['/apps', '/archive', '/apps/42?tab=access#details']
  for (const path of paths) {
    const command = await resolvePageReviewTarget(`web:${path}`, root)
    assert.deepEqual(command, { projectId: 'web', target: { kind: 'route', path } })
    const result = await resolveTarget(command.target, projects, root, command.projectId)
    assert.equal(result.kind, 'resolved')
    assert.deepEqual(result.target.selector, { kind: 'route', path })
  }
  assert.match(await resolvePageReviewTarget('/apps/:id', root), /具体参数/)
  assert.equal((await resolvePageReviewTarget('/apps/missing/route', root)).kind, 'analyze')
})

test('review resolves React router routes and skips missing scenario value cleanly', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-review-react-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const put = async (path, content) => {
    const file = join(root, path)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, content)
  }
  await put('package.json', JSON.stringify({ dependencies: { react: '18.2.0', 'react-router-dom': '6.22.0' } }))
  await put('src/main.tsx', `import './router'`)
  await put('src/router.tsx', `import { createBrowserRouter } from 'react-router-dom'
import Dashboard from './pages/Dashboard'
export const router = createBrowserRouter([{ path: '/dashboard', element: <Dashboard /> }])`)
  await put('src/pages/Dashboard.tsx', 'export default function Dashboard() { return <main /> }')
  const resolved = await resolvePageReviewTarget('/dashboard --verify', root)
  assert.equal(resolved.waitFor, 'assertions')
  assert.deepEqual(resolved.target, { kind: 'route', path: '/dashboard' })
})

test('review matches a dynamic Vue page by its unique view header and preserves the scenario', async t => {
  const { root, put } = await setup(t)
  const rolePage = '<!--\r\n  * 角色 管理\r\n  *\r\n-->\r\n<template><RoleList /></template>'
  await put('web/src/views/system/role/index.vue', rolePage)
  await put('web/src/views/system/role/components/role-list/index.vue', rolePage)
  await put('web/src/views/other/Apps.vue', '<!-- 应用中心 --><template><main/></template>')
  assert.deepEqual(await resolvePageReviewTarget('预览角色管理界面 --scenario role', root), {
    projectId: 'web', scenario: 'role', target: { kind: 'file', path: 'src/views/system/role/index.vue' },
  })
  assert.deepEqual(await resolvePageReviewTarget('预览应用中心界面', root), {
    projectId: 'web', target: { kind: 'file', path: 'src/Apps.vue' },
  })
  await put('web/src/views/other/Role.vue', rolePage)
  const ambiguous = await resolvePageReviewTarget('预览角色管理界面', root)
  assert.equal(ambiguous.kind, 'analyze')
  assert.deepEqual(ambiguous.candidates.sort(), ['web:src/views/other/Role.vue', 'web:src/views/system/role/index.vue'])
})

test('empty, scoped, prose and missing-file reviews ask for analysis, invalid input stays local', async t => {
  const { root } = await setup(t)
  for (const input of [
    '', '  ', '--verify', '--scenario=ops', 'web: --verify', '刚改的权限管理页',
    '帮我看看刚改的 Apps.vue', 'Apps.vue', 'src/Apps.vue',
  ]) {
    const resolved = await resolvePageReviewTarget(input, root)
    assert.equal(resolved.kind, 'analyze', input)
    assert.deepEqual(resolved.projects, [{ id: 'web', root: 'web' }], input)
  }
  const proseColon = await resolvePageReviewTarget('todo: 刚改的权限管理页', root)
  assert.equal(proseColon.kind, 'analyze')
  assert.equal(proseColon.selection, 'todo: 刚改的权限管理页')
  assert.equal(proseColon.options.projectId, undefined)
  assert.deepEqual(await resolvePageReviewTarget('web:src/Apps.vue', root), {
    projectId: 'web', target: { kind: 'file', path: 'src/Apps.vue' },
  })
  for (const input of [
    '--scenario', '--scenar', 'web://example.org', 'web:http://example.org',
    'web:../../outside.vue', '/users/:id', 'a\nb', 'a'.repeat(1025),
  ]) {
    assert.equal(typeof await resolvePageReviewTarget(input, root), 'string', input)
  }
})

test('real AgentLoop analyzes an implicit page and uses the scoped offline tool only in that turn', async t => {
  const { root } = await setup(t)
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx)
  const commands = new CommandRuntime(ctx)
  const opens = []
  const requests = []
  const registry = { async open(args, exec, offline) {
    opens.push({ args, session: exec.agent.session.id, offline })
    return { status: 'ok', diagnostics: [] }
  } }
  registerTools(ctx, registry)
  registerPageReviewCommand(ctx, registry)
  const driver = await mountAgentLoopTestHarness(ctx)
  const target = { kind: 'file', path: 'src/Apps.vue' }
  class ReviewModel extends LlmAdapter {
    providerInfo(id) { return { id, name: id } }
    async listModels(provider) { return [{ provider, id: 'local', name: 'Local' }] }
    async *stream(request) {
      requests.push(request)
      if (requests.length === 1 || requests.length === 3) {
        const block = { type: 'tool-call', id: ToolCallId('preview-' + requests.length),
          name: 'page_preview_open', arguments: JSON.stringify({ target }) }
        yield { type: 'block-start', index: 0, blockType: 'tool-call' }
        yield { type: 'tool-call-delta', index: 0, id: block.id, name: block.name, argumentsDelta: block.arguments }
        yield { type: 'block-end', index: 0, block }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
        return
      }
      yield { type: 'text-delta', index: 0, text: '已检查工具结果' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }
  ctx.effect(() => ctx.llm.registerAdapter(['fixture'], new ReviewModel()))
  const agent = await driver.create(SessionId('preview-ai'), { provider: 'fixture', model: 'local' }, { cwd: root })
  const execute = line => commands.execute(agent, line, [], new AbortController().signal)
  const outcome = await execute('/page-review web:刚调整的应用列表 --scenario ops --verify')
  await agent.whenIdle()
  assert.equal(outcome.result.kind, 'success')
  assert.match(outcome.result.text, /Agent/)
  assert.doesNotMatch(outcome.result.text, /已打开|已挂载/)
  assert.equal(requests.length, 2)
  const { messages, tools } = requests[0]
  assert.ok(tools.some(tool => tool.name === 'page_preview_open'))
  const prompts = messages.filter(m => m.source.kind === 'dsh-page-review-analysis')
  assert.equal(prompts.length, 1)
  assert.doesNotMatch(JSON.stringify(messages), /dsh-page-review-command/)
  for (const term of ['刚调整的应用列表', 'page_preview_open', 'offline', 'web', 'ops', 'assertions']) {
    assert.ok(prompts[0].content[0].text.includes(term), term)
  }
  assert.deepEqual(opens, [{ session: agent.id, offline: true,
    args: { projectId: 'web', target, scenario: 'ops', waitFor: 'assertions' } }])
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '其他请求' }] }))
  await agent.whenIdle()
  assert.deepEqual(opens[1], { session: agent.id, offline: false, args: { target } })
  assert.equal((await execute('/page-review /apps')).result.kind, 'success')
  await agent.whenIdle()
  assert.equal(requests.length, 4)
  assert.equal(opens.length, 3)
  assert.equal(opens[2].args.target.kind, 'route')
  const empty = await execute('/page-review')
  await agent.whenIdle()
  assert.equal(empty.result.kind, 'success')
  assert.equal(requests.length, 5)
  assert.match(requests[4].messages.at(-1).content[0].text, /最近|改动/)
  assert.equal(opens.length, 3)
})

test('active /page-review rejects conflicting open arguments and isolates other sessions', async t => {
  const { root } = await setup(t)
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx)
  const commands = new CommandRuntime(ctx)
  const opens = []
  const toolResults = []
  const registry = { async open(args, exec, offline) {
    opens.push({ args, session: exec.agent.session.id, offline })
    return { status: 'ok', diagnostics: [] }
  } }
  registerTools(ctx, registry)
  registerPageReviewCommand(ctx, registry)
  ctx.on('tools/result', (exec, result) => {
    if (exec.name === 'page_preview_open') toolResults.push(result.value)
    return undefined
  })
  const driver = await mountAgentLoopTestHarness(ctx)
  const target = { kind: 'file', path: 'src/Apps.vue' }
  const badCalls = [
    { target, offline: false },
    { target, strategy: 'project' },
    { target, strategy: 'attach' },
    { target, projectId: 'other' },
    { target, scenario: 'other' },
    { target, waitFor: 'mount' },
    { target, writeSetupTo: 'preview/setup.js' },
  ]
  let turnSteps = 0
  class ConflictModel extends LlmAdapter {
    providerInfo(id) { return { id, name: id } }
    async listModels(provider) { return [{ provider, id: 'local', name: 'Local' }] }
    async *stream(request) {
      const isOther = request.messages.some(m => m.content.some(b => b.type === 'text' && b.text === '普通会话'))
      if (isOther) {
        if (request.messages.some(m => m.role === 'tool')) {
          yield { type: 'text-delta', index: 0, text: 'done' }
          yield { type: 'finish', reason: { kind: 'stop' } }
          return
        }
        const block = { type: 'tool-call', id: ToolCallId('other-open'),
          name: 'page_preview_open', arguments: JSON.stringify({ target }) }
        yield { type: 'block-start', index: 0, blockType: 'tool-call' }
        yield { type: 'tool-call-delta', index: 0, id: block.id, name: block.name, argumentsDelta: block.arguments }
        yield { type: 'block-end', index: 0, block }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
        return
      }
      turnSteps += 1
      if (turnSteps <= badCalls.length) {
        const block = { type: 'tool-call', id: ToolCallId('bad-' + turnSteps),
          name: 'page_preview_open', arguments: JSON.stringify(badCalls[turnSteps - 1]) }
        yield { type: 'block-start', index: 0, blockType: 'tool-call' }
        yield { type: 'tool-call-delta', index: 0, id: block.id, name: block.name, argumentsDelta: block.arguments }
        yield { type: 'block-end', index: 0, block }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
        return
      }
      if (turnSteps === badCalls.length + 1) {
        const block = { type: 'tool-call', id: ToolCallId('good-open'),
          name: 'page_preview_open', arguments: JSON.stringify({ target, offline: true }) }
        yield { type: 'block-start', index: 0, blockType: 'tool-call' }
        yield { type: 'tool-call-delta', index: 0, id: block.id, name: block.name, argumentsDelta: block.arguments }
        yield { type: 'block-end', index: 0, block }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
        return
      }
      yield { type: 'text-delta', index: 0, text: '已离线打开' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }
  ctx.effect(() => ctx.llm.registerAdapter(['fixture'], new ConflictModel()))
  const reviewAgent = await driver.create(SessionId('review-a'), { provider: 'fixture', model: 'local' }, { cwd: root })
  const otherAgent = await driver.create(SessionId('other-b'), { provider: 'fixture', model: 'local' }, { cwd: root })
  const outcome = await commands.execute(
    reviewAgent, '/page-review web:登录页 --scenario ops --verify', [], new AbortController().signal,
  )
  otherAgent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '普通会话' }] }))
  await Promise.all([reviewAgent.whenIdle(), otherAgent.whenIdle()])
  assert.equal(outcome.result.kind, 'success')
  const rejected = toolResults.filter(v => v?.status === 'error')
  assert.equal(rejected.length, badCalls.length)
  for (const item of rejected) assert.equal(item.diagnostics[0].code, 'config_invalid')
  assert.deepEqual(opens.find(item => item.session === reviewAgent.id), {
    session: reviewAgent.id, offline: true,
    args: { projectId: 'web', target, scenario: 'ops', waitFor: 'assertions' },
  })
  assert.deepEqual(opens.find(item => item.session === otherAgent.id), {
    session: otherAgent.id, offline: false, args: { target },
  })
})

test('analysis command drops stray runtime-context on late abort and settles cleanly on pre-step reject', async t => {
  const { root } = await setup(t)
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  const commands = new CommandRuntime(ctx)
  installSessions(ctx)
  const session = await liveSession(ctx, 'page-review-late-abort', root)
  registerPageReviewCommand(ctx, { async open() { return { status: 'ok', diagnostics: [] } } })
  const ac = new AbortController()
  let queued
  const agent = { id: session.id, ctx, session, whenIdle: () => new Promise(() => {}),
    followup(message) { queued = message } }
  const runtimeContext = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'ctx' }] })
  const pending = commands.execute(agent, '/page-review 未知页面', [], ac.signal)
  const decision = await agentEvents(ctx, agent).waterfall('agent/pre-step', {
    messages: [queued], turn: 1, step: 1,
    modelSelection: { provider: 'fixture', model: 'unused' }, signal: new AbortController().signal,
  }, async () => {
    ac.abort()
    return { kind: 'enter', messages: [queued, runtimeContext] }
  })
  assert.deepEqual(decision, { kind: 'enter', messages: [] })
  await assert.rejects(pending, { name: 'AbortError' })

  const pendingReject = commands.execute(agent, '/page-review 未知页面', [], new AbortController().signal)
  const rejected = await agentEvents(ctx, agent).waterfall('agent/pre-step', {
    messages: [queued], turn: 2, step: 1,
    modelSelection: { provider: 'fixture', model: 'unused' }, signal: new AbortController().signal,
  }, async () => ({ kind: 'reject' }))
  assert.deepEqual(rejected, { kind: 'reject' })
  assert.equal((await pendingReject)?.result.kind, 'error')
})

for (const r7 of [false, true]) test('native review opens once without a model call, r7=' + r7, async t => {
  const { root } = await setup(t)
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  const commands = new CommandRuntime(ctx)
  installSessions(ctx)
  const session = await liveSession(ctx, 'page-review-command-test', root)
  await installApproval(ctx, {})
  ctx.on('approval/request', async () => 'allowed-once')
  let idle = Promise.resolve()
  const agent = { id: session.id, ctx, session, whenIdle: () => idle, followup(message) {
    idle = (async () => {
      session.append('turn/start', { turn: 1 })
      const decision = await agentEvents(ctx, agent).waterfall('agent/pre-step', {
        messages: [message], turn: 1, step: 1,
        modelSelection: { provider: 'fixture', model: 'unused' }, signal: new AbortController().signal,
      }, async () => ({ kind: 'enter', messages: [message] }))
      assert.deepEqual(decision, { kind: 'enter', messages: [] })
      session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    })()
  } }
  const calls = []
  registerPageReviewCommand(ctx, { r7, async open(args, exec) {
    calls.push(args)
    assert.equal(exec.agent, agent)
    assert.equal(await ctx.approval.request({
      agent, callId: exec.callId, toolName: exec.name, signal: exec.signal,
    }), 'allowed-once')
    return {
      status: 'ok', diagnostics: [{ code: 'preview_shown_in_sidebar' }], availableScenarios: ['ops'],
      preview: { strategy: 'isolated', ...(r7 ? { presentation: 'blocked' } : {}),
        readiness: { targetMounted: { mountSignal: 'observed' } },
        verification: 'pending', startupTiming: { serviceReadyMs: 10, mountFeedbackMs: 20 } },
      timing: { totalMs: 25, preflightMs: 4, runnerRequestMs: 5, readinessWaitMs: 16 },
    }
  } })
  assert.ok(commands.list(agent).some(command => command.name === 'page-review'))
  const outcome = await commands.execute(agent, '/page-review 预览应用中心界面', [], new AbortController().signal)
  assert.equal(outcome?.result.kind, 'success')
  assert.match(outcome.result.text, /页面已在侧边栏挂载/)
  assert.match(outcome.result.text, /Mock 场景 未选择[\s\S]*可用 --scenario[^\n]*ops/)
  assert.match(outcome.result.text, /页面断言验证中/)
  assert.match(outcome.result.text, /预检 4 ms[^\n]*等待反馈 16 ms/)
  assert.match(outcome.result.text, /服务可达 10 ms[^\n]*挂载反馈 20 ms/)
  await idle
  if (r7) {
    assert.match(outcome.result.text, /正文 受阻/)
    assert.deepEqual(calls, [{ intent: '预览应用中心界面', waitFor: 'mount' }])
  } else {
    assert.deepEqual(calls, [{ projectId: 'web', target: { kind: 'file', path: 'src/Apps.vue' }, waitFor: 'mount' }])
  }
})

test('native review surfaces diagnostic hint and setupDraft snippet on needs_configuration', async t => {
  const { root } = await setup(t)
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  const commands = new CommandRuntime(ctx)
  installSessions(ctx)
  const session = await liveSession(ctx, 'page-review-draft-test', root)
  let idle = Promise.resolve()
  const agent = { id: session.id, ctx, session, whenIdle: () => idle, followup(message) {
    idle = (async () => {
      const decision = await agentEvents(ctx, agent).waterfall('agent/pre-step', {
        messages: [message], turn: 1, step: 1,
        modelSelection: { provider: 'fixture', model: 'unused' }, signal: new AbortController().signal,
      }, async () => ({ kind: 'enter', messages: [message] }))
      assert.deepEqual(decision, { kind: 'enter', messages: [] })
    })()
  } }
  registerPageReviewCommand(ctx, { async open() {
    return {
      status: 'needs_configuration',
      diagnostics: [{ code: 'config_invalid', phase: 'plan', message: 'Missing setup', hint: 'Add runtime.setup' }],
      setupDraft: { path: '/tmp/preview-setup.ts', configSnippet: 'setup: "preview/setup.ts"',
        thirdParty: [], business: [], unresolved: [] },
    }
  } })
  const outcome = await commands.execute(agent, '/page-review /apps', [], new AbortController().signal)
  assert.equal(outcome?.result.kind, 'error')
  assert.match(outcome.result.text, /建议：Add runtime\.setup/)
  assert.match(outcome.result.text, /Setup 草稿：\/tmp\/preview-setup\.ts/)
  assert.match(outcome.result.text, /配置片段：\nsetup: "preview\/setup\.ts"/)
  await idle
})

test('native review aborts cleanly while waiting in queue without invoking open', async t => {
  const { root } = await setup(t)
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  const commands = new CommandRuntime(ctx)
  installSessions(ctx)
  const session = await liveSession(ctx, 'page-review-abort-test', root)
  let queued
  const agent = { id: session.id, ctx, session, whenIdle: () => new Promise(() => {}),
    followup(message) { queued = message } }
  let openCalled = false
  registerPageReviewCommand(ctx, { async open() { openCalled = true; return { status: 'ok', diagnostics: [] } } })
  const ac = new AbortController()
  const pendingRun = commands.execute(agent, '/page-review /apps', [], ac.signal)
  assert.ok(queued)
  ac.abort()
  await assert.rejects(pendingRun, { name: 'AbortError' })
  const decision = await agentEvents(ctx, agent).waterfall('agent/pre-step', {
    messages: [queued], turn: 1, step: 1,
    modelSelection: { provider: 'fixture', model: 'unused' }, signal: new AbortController().signal,
  }, async () => ({ kind: 'enter', messages: [queued] }))
  assert.deepEqual(decision, { kind: 'enter', messages: [] })
  assert.equal(openCalled, false)
})

test('directory preserves registered IDs, route titles and dynamic parameters', async t => {
  const { root, put } = await setup(t)
  const { pageCatalog } = await import('../../src/host/page-review.ts')
  await put('web/src/views/Hidden.vue', '<!-- 隐藏页面 -->\n<template>hidden</template>')
  const { apps } = await pageCatalog(root)
  const { pages } = apps.find(app => app.id === 'web')
  assert.ok(pages.some(page => page.registered === 'app-center'))
  assert.ok(pages.some(page => page.route === '/apps/:id'))
  assert.ok(pages.some(page => page.title === '应用中心'))
  assert.ok(pages.some(page => page.title === '隐藏页面'))
})

test('R7 local title discovery never treats partial coverage as a unique match', async t => {
  const { root, put } = await setup(t)
  await put('web/src/views/000.vue', '<template><h1>本地清单</h1></template>')
  for (let i = 1; i < 258; i++) await put('web/src/views/page' + i + '.vue', '<template>Other</template>')
  const result = await resolvePageReviewTarget('本地清单', root, undefined, true)
  assert.equal(result.kind, 'analyze')
  assert.equal(result.incomplete, true)
})

test('R7 keeps --verify and --scenario when an ambiguous title is resolved by a click', async t => {
  const { root, put } = await setup(t)
  for (const file of ['First', 'Second']) {
    await put('web/src/views/' + file + '.vue', '<template><h1>报表</h1></template>')
  }
  const { SessionRegistry } = await import('../../src/host/session-registry.ts')
  const session = { id: 'test' }
  const { realpath } = await import('node:fs/promises')
  const caller = { workspaceRoot: await realpath(root), ownerSessionId: session.id }
  const registry = new SessionRegistry({ onMessage() {}, channelSecrets: () => [] }, async () => caller, { r7: true })
  const attempt = t.mock.method(registry, 'openAttempt', async () => ({ status: 'ok', diagnostics: [] }))
  const result = await registry.open({ intent: '报表 --scenario ops --verify', waitFor: 'mount' },
    { signal: AbortSignal.timeout(5000) })
  assert.equal(result.status, 'needs_selection', JSON.stringify(result))
  assert.equal(attempt.mock.callCount(), 0)
  const { requestId, candidates } = registry.pendingRequest(session.id)
  assert.equal(candidates.length, 2)
  const chosen = await registry.chooseCandidate(session, caller, { requestId, candidateId: candidates[1].candidateId })
  assert.equal(chosen.status, 'ok', JSON.stringify(chosen))
  const [request] = attempt.mock.calls[0].arguments
  assert.equal(request.waitFor, 'assertions')
  assert.equal(request.scenario, 'ops')
  assert.equal(request.target.path, candidates[1].label)
})

test('direct /page-review hands off offline unmatched requests to Agent for temporary mock fill', async t => {
  const { root } = await setup(t)
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx)
  const commands = new CommandRuntime(ctx)
  const requests = []
  const refreshed = []
  const registry = {
    async open(args) {
      return {
        status: 'ok', diagnostics: [{ code: 'preview_shown_in_sidebar', phase: 'ready', message: 'loaded' }],
        preview: {
          previewId: 'p-mock-1', projectId: 'web', targetId: 'src/Apps.vue',
          scope: 'page', strategy: 'isolated', state: 'reachable', freshness: 'current',
          readiness: {
            serviceReachable: { status: 'proven' },
            documentLoaded: { status: 'proven' },
            targetMounted: { status: 'unverified', mountSignal: 'observed' },
          },
          capabilityGaps: [],
          ...(args.scenario ? { scenario: args.scenario } : {}),
          offline: { access: 'all', sample: 'normal', reveal: false, choices: [], login: false, overlay: false },
          unmatchedCount: 2,
        },
      }
    },
    async status() { return { status: 'ok', diagnostics: [] } },
    async refresh(args) { refreshed.push(args); return { status: 'ok', diagnostics: [] } },
  }
  registerTools(ctx, registry)
  registerPageReviewCommand(ctx, registry)
  const driver = await mountAgentLoopTestHarness(ctx)
  class MockFillModel extends LlmAdapter {
    providerInfo(id) { return { id, name: id } }
    async listModels(provider) { return [{ provider, id: 'local', name: 'Local' }] }
    async *stream(request) {
      requests.push(request)
      if (requests.length === 1) {
        const block = {
          type: 'tool-call', id: ToolCallId('fill-refresh'),
          name: 'page_preview_refresh',
          arguments: JSON.stringify({
            previewId: 'p-mock-1',
            temporary: JSON.stringify({ http: [{ method: 'POST', path: '/vms/camera/listAll', body: [] }] }),
          }),
        }
        yield { type: 'block-start', index: 0, blockType: 'tool-call' }
        yield { type: 'tool-call-delta', index: 0, id: block.id, name: block.name, argumentsDelta: block.arguments }
        yield { type: 'block-end', index: 0, block }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
        return
      }
      yield { type: 'text-delta', index: 0, text: '已补齐内存临时 Mock' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }
  ctx.effect(() => ctx.llm.registerAdapter(['fixture'], new MockFillModel()))
  const agent = await driver.create(SessionId('preview-fill'), { provider: 'fixture', model: 'local' }, { cwd: root })
  const outcome = await commands.execute(agent, '/page-review /apps', [], new AbortController().signal)
  await agent.whenIdle()
  assert.equal(outcome.result.kind, 'success')
  assert.match(outcome.result.text, /检测到 2 个未命中接口/)
  assert.equal(requests.length, 2)
  const mockMsgs = requests[0].messages.filter(m => m.source.kind === 'dsh-page-review-mock')
  assert.equal(mockMsgs.length, 1)
  assert.match(mockMsgs[0].content[0].text, /p-mock-1/)
  assert.match(mockMsgs[0].content[0].text, /temporary/)
  assert.equal(refreshed.length, 1)
  assert.equal(refreshed[0].previewId, 'p-mock-1')

  // 显式传 --scenario 时不交由 Agent 自动补临时 Mock。
  const before = requests.length
  const withScene = await commands.execute(agent, '/page-review /apps --scenario ops', [], new AbortController().signal)
  await agent.whenIdle()
  assert.equal(withScene.result.kind, 'success')
  assert.equal(requests.length, before)
})
