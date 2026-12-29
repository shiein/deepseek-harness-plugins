/**
 * DSH 0.4 的 tools.execute 自建执行管线。测试使用官方批处理入口并按单次调用断言（方案 §4.1）。
 */
import type { Context } from '@deepseek-ai/cordis'
import { Service } from '@deepseek-ai/cordis'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection'
import type { ToolBatchInput, ToolRuntime } from '@deepseek-ai/dsh-tools'
import { ApprovalService } from '@deepseek-ai/dsh-user-approval'

export interface SingleToolCall {
  callId: ToolCallId
  name: string
  arguments: unknown
  signal: AbortSignal
  agent?: ToolBatchInput['agent']
}

export async function executeTool(tools: ToolRuntime, call: SingleToolCall) {
  const batch = await tools.execute({
    calls: [{ type: 'tool-call', id: call.callId, name: call.name, arguments: JSON.stringify(call.arguments) }],
    signal: call.signal,
    ...(call.agent === undefined ? {} : { agent: call.agent }),
  })
  const first = batch.results[0]
  if (first === undefined) throw new Error('The tool pipeline returned no result for the call')
  return first.result
}

/** 官方审批服务及其依赖的会话投影；根 Context 上直接构造，需要显式完成初始化。 */
export async function installApproval(
  ctx: Context,
  config: { policy?: 'ask' | 'never' } = {},
): Promise<ApprovalService> {
  const projections = new SessionProjectionRegistry(ctx)
  await (projections as unknown as Record<symbol, () => Promise<void>>)[Service.init]?.()
  const approval = new ApprovalService(ctx, config as never)
  await (approval as unknown as Record<symbol, () => Promise<void>>)[Service.init]?.()
  return approval
}
