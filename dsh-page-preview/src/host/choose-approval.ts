/** §4.1、§4.3 候选点击可能晚于原轮次。仅需要审批时，借用同一 Agent 的正式轮次记录决定。 */
import type { Context } from '@deepseek-ai/cordis'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { ExecutionApprovalResult } from './execution-approval.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'dsh-preview-choice': { kind: 'dsh-preview-choice' }
  }
}

type Approve = (exec: ToolRunContext) => Promise<ExecutionApprovalResult>

export function chooseApprovalTurn(ctx: Context) {
  const pending = new Map<string, {
    exec: ToolRunContext
    approve: Approve
    resolve: (result: ExecutionApprovalResult) => void
    reject: (error: unknown) => void
  }>()
  // Install at submission time, after the Host's own prepended reminder hooks.
  const intercept = (id: string) => ctx.on('agent/pre-step', async ({ agent, messages, signal }, next) => {
    if (!messages.some(message => message.id === id)) return next()
    const choices = messages.filter(message => message.source.kind === 'dsh-preview-choice')
    if (!choices.length) return next()
    for (const message of choices) {
      const task = pending.get(message.id)
      if (!task || task.exec.agent !== agent) continue
      pending.delete(message.id)
      try {
        const combined = AbortSignal.any([signal, task.exec.signal])
        task.resolve(await task.approve({ ...task.exec, signal: combined }))
      } catch (error) { task.reject(error) }
    }
    if (choices.length === messages.length) return { kind: 'enter', messages: [] }
    const result = await next()
    if (result.kind === 'reject') return result
    return { ...result, messages: result.messages.filter(message => message.source.kind !== 'dsh-preview-choice') }
  }, { prepend: true })

  return async (exec: ToolRunContext, approve: Approve): Promise<ExecutionApprovalResult> => {
    const { agent, signal } = exec
    if (!agent || typeof agent.followup !== 'function') return { outcome: 'unavailable' }
    if (signal.aborted) return { outcome: 'cancelled' }
    const message = createUserMessage({ source: { kind: 'dsh-preview-choice' }, content: [] })
    return new Promise((resolve, reject) => {
      const abort = () => {
        if (!pending.delete(message.id)) return
        try { agent.inbox.remove(message.id) }
        catch (error) { reject(error); return }
        resolve({ outcome: 'cancelled' })
      }
      signal.addEventListener('abort', abort, { once: true })
      pending.set(message.id, { exec, approve, resolve, reject })
      const off = intercept(message.id)
      try { agent.followup(message) }
      catch (error) {
        off()
        pending.delete(message.id)
        signal.removeEventListener('abort', abort)
        reject(error)
        return
      }
      void agent.whenIdle().then(() => {
        if (pending.delete(message.id)) resolve({ outcome: 'unavailable' })
      }, error => { pending.delete(message.id); reject(error) })
        .finally(() => { off(); signal.removeEventListener('abort', abort) })
    })
  }
}
