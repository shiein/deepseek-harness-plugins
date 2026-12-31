/** R7-0 普通聊天的 SDK 请求对照。脚本驱动一次成功打开，不连接供应商，也不读取或运行目标项目。 */
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { LlmAdapter, ToolCallId, createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { registerTools } from '../../src/host/tools/index.ts'

const bytes = value => Buffer.byteLength(JSON.stringify(value))
const target = { kind: 'file', path: 'src/Orders.vue' }
for (const r7 of [false, true]) {
  const ctx = new Context()
  try {
    await mountAgentLoopTestDependencies(ctx)
    const requests = []
    let opens = 0
    registerTools(ctx, { r7, async open(args) {
      assert.deepEqual(args.target, target)
      opens++
      return { status: 'ok', diagnostics: [], preview: {
        previewId: 'orders-preview', projectId: 'app', targetId: 'orders', state: 'ready',
        scope: 'page', strategy: 'isolated', verification: 'pending', freshness: 'current',
        ...(r7 ? { presentation: 'visible' } : {}),
        readiness: { targetMounted: { mountSignal: 'observed', status: 'unverified' } },
      } }
    } })
    const driver = await mountAgentLoopTestHarness(ctx)
    class Probe extends LlmAdapter {
      providerInfo(id) { return { id, name: id } }
      async listModels(provider) { return [{ provider, id: 'local', name: 'Local' }] }
      async *stream({ tools, messages }) {
        requests.push({ tools: tools.length, toolBytes: bytes(tools), messageBytes: bytes(messages) })
        if (requests.length === 1) {
          const block = { type: 'tool-call', id: ToolCallId('preview-1'), name: 'page_preview_open',
            arguments: JSON.stringify({ target, offline: true }) }
          yield { type: 'block-start', index: 0, blockType: 'tool-call' }
          yield { type: 'tool-call-delta', index: 0, id: block.id, name: block.name, argumentsDelta: block.arguments }
          yield { type: 'block-end', index: 0, block }
          yield { type: 'finish', reason: { kind: 'tool-calls' } }
          return
        }
        yield { type: 'text-delta', index: 0, text: '工具已返回。' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      }
    }
    ctx.effect(() => ctx.llm.registerAdapter(['fixture'], new Probe()))
    const agent = await driver.create(SessionId('preview-probe'), { provider: 'fixture', model: 'local' })
    agent.followup(createUserMessage({ source: { kind: 'user' },
      content: [{ type: 'text', text: '预览订单管理页面' }] }))
    await agent.whenIdle()
    assert.equal(opens, 1)
    console.log(JSON.stringify({ r7, opens, requests }))
  } finally { ctx.fiber.dispose() }
}
