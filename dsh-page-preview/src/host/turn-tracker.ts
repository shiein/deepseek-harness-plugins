/**
 * 轮次与变更来源跟踪（方案 §5.3、§9.1）。
 *
 * 已在 @deepseek-ai/dsh-session@0.2.1-rc.5 类型中确认：SessionEventMap 含
 * 'turn/start' { turn } 与 'turn/end' { turn, reason }；事件结构为 { type, seq, time, data }；
 * seed/恢复事件不发布到 session/event（firstLiveSeq 注释：seed events never publish），
 * 因此此处理的都是 live 追加，重放历史不会重建基线或重复触发。
 * 正常/取消/失败已用真实 loop + 本地脚本模型验证，见 docs/phase0-verification.md。
 * 持久化恢复（R5-9 结论）：seed/恢复事件按 firstLiveSeq 不发布到 session/event，恢复后的
 * 历史 turn 不会重放通知——tracker 只见 live turn，无双基线/重复触发；插件内存态在下一个
 * turn/start 重建。真实持久化 resume 运行的端到端证据列入实机清单。
 *
 * R3-4 接线：
 *   - turn/start → ImpactService.beginTurn（建立元数据基线）
 *   - tools/result → core/change/agent-writes.ts 提取路径 → recordAgentWrites
 *   - turn/end → ImpactService.analyzeNow → registry.onTurnAnalyzed（异步，不阻塞事件分发；失败只记诊断）
 *   - session/disposed → ImpactService.forget
 */

import { isAbsolute } from 'node:path'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import type { ToolExecution, ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import type { SessionRegistry } from './session-registry.ts'
import type { ImpactService } from './impact-service.ts'
import { extractWrittenPaths } from '../core/change/agent-writes.ts'
import { DEFAULT_TRIGGER_MODE } from './trigger.ts'
import type { TriggerMode } from './trigger.ts'

export interface TurnTrackerOptions {
  triggerMode?: TriggerMode
  agentOf?: (session: Session) => { id: string; session: Session } | undefined
}

export class TurnTracker {
  private readonly turns = new Map<string, { control: AbortController; writes: Promise<void>[] }>()
  private readonly agentOf: TurnTrackerOptions['agentOf']
  private readonly registry: SessionRegistry
  private readonly impact: ImpactService
  private readonly triggerMode: TriggerMode
  /** exec → 调用时的有效工作目录（plugin 注入 ctx.workingDirectory.get）。 */
  private readonly workingDirectoryOf: (exec: Readonly<ToolExecution>) => string | undefined

  constructor(registry: SessionRegistry, impact: ImpactService,
    workingDirectoryOf: (exec: Readonly<ToolExecution>) => string | undefined,
    options: TurnTrackerOptions = {}) {
    this.agentOf = options.agentOf
    this.registry = registry
    this.impact = impact
    this.workingDirectoryOf = workingDirectoryOf
    this.triggerMode = options.triggerMode ?? DEFAULT_TRIGGER_MODE
  }

  forget(id: string): void {
    this.turns.get(id)?.control.abort()
    this.turns.delete(id)
  }

  onSessionEvent(session: Session, event: SessionEvent): void {
    if (this.triggerMode === 'off') return
    switch (event.type) {
      case 'turn/start': {
        this.forget(session.id)
        this.turns.set(session.id, { control: new AbortController(), writes: [] })
        const cwd = session.header.cwd
        // 无工作区会话（cwd 缺省/非字符串/相对）不建基线；open/status 路径如实 degraded。
        if (typeof cwd !== 'string' || !isAbsolute(cwd)) break
        void this.impact.beginTurn(session.id, cwd)
        break
      }
      case 'turn/end': {
        const turn = this.turns.get(session.id)
        const complete = event.data.reason?.kind === 'completed'
        void Promise.all(turn?.writes ?? []).then(async () => {
          if (turn?.control.signal.aborted) return
          const impact = await this.impact.analyzeNow(session.id)
          if (turn?.control.signal.aborted) return
          const context = complete && turn
            ? { session, signal: turn.control.signal, agent: this.agentOf?.(session) } : undefined
          await this.registry.onTurnAnalyzed(session.id, impact, context)
        }).catch(() => this.registry.reportTriggerFailure(session.id))
        break
      }
      default:
        break
    }
  }

  onToolResult(exec: Readonly<ToolExecution>, result: Readonly<ToolExecutionResult>): void {
    if (this.triggerMode === 'off') return
    const session = exec.agent?.session
    const cwd = session === undefined ? undefined : this.workingDirectoryOf(exec)
    if (!session?.id || typeof session.header.cwd !== 'string'
      || cwd === undefined || !isAbsolute(cwd)) return
    const turn = this.turns.get(session.id)
    const write = extractWrittenPaths({
      toolName: exec.name, args: exec.arguments, meta: result.meta, ok: !result.isError, cwd,
    }, session.header.cwd)
      .then(paths => {
        if (!turn?.control.signal.aborted) this.impact.recordAgentWrites(session.id, paths)
      })
      .catch(() => this.registry.reportTriggerFailure(session.id))
    turn?.writes.push(write)
  }
}
