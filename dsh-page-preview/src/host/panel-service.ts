/**
 * Client 面板的 Host Remote 服务（方案 §4.3、§10）。
 * sessionId 由面板所在会话显式给出，与工具调用使用同一 owner/workspace 解析；
 * 只回传该 owner 经 status/stop 即可看到的投影，不建第二份事实源。
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-session'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { Session, SessionStore } from '@deepseek-ai/dsh-session'
import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type {
  Catalog,
  PanelChooseRequest,
  PanelOpenReply,
  PanelRefreshReply,
  PanelRefreshRequest,
  PanelSnapshot,
  PanelStopReply,
  PanelSuggestionOpen,
} from '../client/protocol.ts'
import { mappedPageOpener } from './mapped-page.ts'
import type { MappedPage, MappedReply } from '../client/protocol.ts'
import { resolvePreviewCaller } from './caller.ts'
import type { PreviewCaller } from './caller.ts'
import type { SessionRegistry } from './session-registry.ts'

export class PanelService extends TypertRemoteService {
  private readonly openMapped: ReturnType<typeof mappedPageOpener>
  private readonly registry: SessionRegistry
  private readonly sessions: Pick<SessionStore, 'get'>

  constructor(ctx: Context, registry: SessionRegistry, sessions?: Pick<SessionStore, 'get'>) {
    super(ctx, 'pagePreview')
    this.registry = registry
    this.openMapped = mappedPageOpener(ctx, registry)
    this.sessions = sessions ?? ctx.sessions
  }

  /** 面板状态流：初始快照后仅在 Runner 会话事实前进时再次投影；不轮询、不伪造状态。 */
  async *follow(sessionId: string, signal: AbortSignal): AsyncIterable<PanelSnapshot> {
    for await (const snapshot of this.followV2(sessionId, signal)) {
      const { pendingRequest, ...legacy } = snapshot
      yield { ...legacy, previews: snapshot.previews.map(({ presentation, ...preview }) => {
        if (preview.offline?.variant.sample === 'original') delete preview.offline
        else if (preview.offline?.assist) {
          const { assist, ...profile } = preview.offline
          preview.offline = profile
        }
        return preview
      }) }
    }
  }

  async *followV2(sessionId: string, signal: AbortSignal): AsyncIterable<PanelSnapshot> {
    const caller = await this.caller(sessionId)
    // 跟随期间登记：open 据此知道侧边栏 Browser 会自动加载新预览，可等待真实挂载证据。
    const release = this.registry.trackFollower(caller.ownerSessionId)
    try {
      let version = this.registry.currentPanelVersion()
      let previous: PanelSnapshot = { previews: [], diagnostics: [] }
      let dataVersion = -1
      let pending: PanelSnapshot['pendingRequest']
      while (!signal.aborted) {
        const current = this.registry.pendingRequest(caller.ownerSessionId)
        const data = this.registry.currentDataVersion()
        if (data !== dataVersion) {
          if (current && current !== pending) yield { ...previous, pendingRequest: current }
          previous = await this.registry.panelSnapshot(caller)
          dataVersion = data
        }
        pending = current
        const active = this.registry.pendingRequest(caller.ownerSessionId)
        yield active ? { ...previous, pendingRequest: active } : previous
        const next = await this.registry.panelChanges(version, signal, caller.ownerSessionId)
        if (next === undefined) return
        version = next
      }
    } finally { release() }
  }

  async openMappedPage(sessionId: string, request: MappedPage, signal?: AbortSignal): Promise<MappedReply> {
    const session = this.sessions.get(SessionId(sessionId))
    if (!session) return { status: 'not_found', diagnostics: [] }
    return this.openMapped(session, request, signal)
  }

  async catalog(sessionId: string): Promise<Catalog> {
    return this.registry.catalog(await this.caller(sessionId))
  }

  /** 面板停止：复用同一 owner 核对；异属会话只能得到 not_found，看不到对方预览。 */
  async stop(sessionId: string, previewId: string): Promise<PanelStopReply> {
    return this.registry.stopForOwner(await this.caller(sessionId), previewId)
  }

  /** 面板刷新与场景切换：复用同一 owner 核对与 Runner 刷新路径。 */
  async refresh(sessionId: string, request: PanelRefreshRequest): Promise<PanelRefreshReply> {
    return this.registry.refreshForOwner(await this.caller(sessionId), request)
  }

  /**
   * 面板一键打开（R5-6、R5-F5）：先经 resolvePreviewCaller 校验「已知会话+显式工作区」，
   * 再交给共享打开路径。cancellation signal 由 transport 注入（协议声明参数不进 wire），
   * 面板侧取消会终止审批等待与启动；活动 Agent 如实传入以保留审批 scope 语义。
   */
  async open(sessionId: string, request: PanelSuggestionOpen,
    signal?: AbortSignal): Promise<PanelOpenReply> {
    const session: Session | undefined = this.sessions.get(SessionId(sessionId))
    if (!session) throw new Error('Preview panel requires a known session with an explicit workspace directory')
    await resolvePreviewCaller(session)
    return this.registry.panelOpen(session, request, this.agentOf(session), signal)
  }

  /**
   * R7 歧义候选选择（§4.3）：仅接收 requestId/candidateId；先核对已知会话与工作区，
   * 再由 SessionRegistry 复核 owner、工作区、有效期、来源变化、请求代次与防重放。
   */
  async choose(sessionId: string, request: PanelChooseRequest,
    signal?: AbortSignal): Promise<PanelOpenReply> {
    const session: Session | undefined = this.sessions.get(SessionId(sessionId))
    if (!session) throw new Error('Preview panel requires a known session with an explicit workspace directory')
    const caller = await resolvePreviewCaller(session)
    return this.registry.chooseCandidate(session, caller, request, this.agentOf(session), signal)
  }

  /**
   * 活动 Agent 由 DSH 的 agents 服务按会话提供（官方 scope 载体）。
   * dsh-agent 不是本插件的声明依赖：经 ctx.get 结构化读取，服务缺失时返回 undefined，
   * 由 panelOpen 退回 {id, session} 最小身份（审批仍按 session 核对，语义不变）。
   */
  agentOf(session: Session): { id: string; session: Session } | undefined {
    try {
      const agents = this.ctx.get('agents') as
        { get?: (id: SessionId) => { id: string; session: Session } | undefined } | undefined
      const agent = agents?.get?.(session.id)
      return agent?.session === session ? agent : undefined
    } catch { return undefined }
  }

  private async caller(sessionId: string): Promise<PreviewCaller> {
    const session: Session | undefined = this.sessions.get(SessionId(sessionId))
    if (!session) throw new Error('Preview panel requires a known session with an explicit workspace directory')
    return resolvePreviewCaller(session)
  }
}
