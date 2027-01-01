/** §4.3 模块地图只预览当前项目中未变化的明确文件。使用真实 DSH 轮次，替换模型与最终 Runner 请求。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { PanelService } from '../../src/host/panel-service.ts'
import { mappedPageSchema } from '../../src/client/protocol.ts'

test('mapped page rejects stale or foreign evidence and uses an idle, followed turn without model calls', async t => {
  const ctx = new Context()
  const root = await realpath(await mkdtemp(join(tmpdir(), 'mapped-page-')))
  t.after(async () => {
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  })
  await mountAgentLoopTestDependencies(ctx)
  const driver = await mountAgentLoopTestHarness(ctx)
  let calls = 0
  class Adapter extends LlmAdapter {
    providerInfo(id) { return { id, name: id } }
    async listModels(provider) { return [{ provider, id: 'test', name: 'Test' }] }
    async *stream() { calls++; yield { type: 'finish', reason: { kind: 'stop' } } }
  }
  ctx.effect(() => ctx.llm.registerAdapter(['fixture'], new Adapter()))
  const agent = await driver.create(SessionId('user'), { provider: 'fixture', model: 'test' }, { cwd: root })
  const file = 'Target.vue'
  await writeFile(join(root, file), 'hello')
  const request = { expectedRealRoot: root, file, sha256: createHash('sha256').update('hello').digest('hex') }
  assert.equal(mappedPageSchema.safeParse({ ...request, strategy: 'project' }).success, false)
  const pages = [{ file, title: 'Example' }]
  let opens = 0
  const panel = new PanelService(ctx, {
    hasFollower: id => id === agent.id,
    catalog: async () => ({ apps: [{ root: '.', pages, id: 'app' }], limited: false }),
    async panelOpen(session, selected, owner, signal, preserve) {
      assert.equal(session, agent.session)
      assert.equal(agent.status, 'running')
      assert.equal(owner, agent)
      assert.equal(preserve, 'mapped')
      assert.equal(selected.catalog, true)
      assert.deepEqual(JSON.parse(selected.target), { kind: 'file', path: file })
      signal.throwIfAborted()
      opens++
      return { status: 'ok', diagnostics: [] }
    },
  })
  // DSH RC.2's time-context middleware appends a reminder even to an empty decision.
  ctx.on('agent/pre-step', async (_, next) => {
    const result = await next()
    if (result.kind === 'reject' || result.messages.length) return result
    const { createUserMessage } = await import('@deepseek-ai/dsh-llm')
    return { ...result, messages: [createUserMessage({
      content: [{ type: 'text', text: 'context reminder' }], source: { kind: 'user' },
    })] }
  }, { prepend: true })
  const check = async (overrides, status) => {
    const result = await panel.openMappedPage(agent.id, { ...request, ...overrides }, AbortSignal.timeout(5000))
    assert.equal(result.status, status)
    await agent.whenIdle()
  }
  await check({ expectedRealRoot: tmpdir() }, 'root_mismatch')
  await check({ file: '../Target.vue' }, 'not_found')
  await check({ sha256: 'a'.repeat(64) }, 'stale_page')
  pages.push({ file, route: '/items/:id' })
  await check({}, 'needs_selection')
  pages.pop()
  await assert.rejects(panel.openMappedPage(agent.id, request, AbortSignal.abort()), { name: 'AbortError' })
  assert.equal(opens, 0)
  await check({}, 'ok')
  assert.equal(opens, 1)
  assert.equal(calls, 0)
})
