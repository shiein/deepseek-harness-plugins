/** 面板纯逻辑（方案 §10）：Remote 绑定、行投影与可停止判定；不依赖 React，可独立单测。 */
import type { RemoteResult, RemoteStreamHandle } from '@deepseek-ai/dsh-typert-protocol'
import { DiagnosticCode } from '../shared/errors.ts'
import type {
  Catalog,
  PanelChooseRequest,
  PanelOpenReply,
  PanelPreview,
  PanelRefreshReply,
  PanelRefreshRequest,
  PanelSnapshot,
  PanelStopReply,
  PanelSuggestionOpen,
} from './protocol.ts'

export interface PanelRemote {
  catalog(sessionId: string): Promise<RemoteResult<Catalog>>
  follow(sessionId: string, signal: AbortSignal): RemoteStreamHandle<PanelSnapshot, never>
  stop(sessionId: string, previewId: string): Promise<RemoteResult<PanelStopReply>>
  open(sessionId: string, request: PanelSuggestionOpen, signal?: AbortSignal): Promise<RemoteResult<PanelOpenReply>>
  refresh(sessionId: string, request: PanelRefreshRequest): Promise<RemoteResult<PanelRefreshReply>>
  /** R7 歧义候选选择（§4.3）：仅传 requestId/candidateId；旧版 Host 可缺省。 */
  choose?(sessionId: string, request: PanelChooseRequest, signal?: AbortSignal): Promise<RemoteResult<PanelOpenReply>>
}

/** slots inject 返回给 body 的实例：所有 Remote 调用在此绑定面板所在会话。 */
export interface PanelController {
  readonly sessionId: string
  readonly catalog: () => Promise<RemoteResult<Catalog>>
  readonly follow: (signal: AbortSignal) => PanelStream
  readonly stop: (previewId: string) => Promise<RemoteResult<PanelStopReply>>
  /** R5-6：建议候选一键打开；点击即授权意图，执行指纹审批仍在 Host 走官方接缝。 */
  readonly open: (request: PanelSuggestionOpen, signal?: AbortSignal) => Promise<RemoteResult<PanelOpenReply>>
  /** R7：点击歧义候选仅回传 requestId/candidateId；Host 未暴露该 RPC 时安全返回 unsupported。 */
  readonly choose: (request: PanelChooseRequest, signal?: AbortSignal) => Promise<RemoteResult<PanelOpenReply>>
  readonly refresh: (request: PanelRefreshRequest) => Promise<RemoteResult<PanelRefreshReply>>
  /** 在 DSH Browser 页签中打开预览地址（Client UI 动作，不经 Host Remote）。 */
  readonly openInBrowser: (url: string) => void
}

export function createPanelController(remote: PanelRemote, sessionId: string,
  openInBrowser: (url: string) => void,
  follow: (sessionId: string, signal: AbortSignal) => PanelStream = (id, signal) => remote.follow(id, signal),
): PanelController {
  return {
    sessionId,
    catalog: () => remote.catalog(sessionId),
    follow: signal => follow(sessionId, signal),
    stop: previewId => remote.stop(sessionId, previewId),
    open: (request, signal) => remote.open(sessionId, request, signal),
    choose: (request, signal) => typeof remote.choose === 'function'
      ? remote.choose(sessionId, request, signal)
      : Promise.resolve({
          ok: true,
          value: {
            status: 'unsupported',
            diagnostics: [{
              code: DiagnosticCode.unsupportedCapability,
              phase: 'resolve',
              message: 'Host does not support pagePreview/choose',
            }],
          },
        }),
    refresh: request => remote.refresh(sessionId, request),
    openInBrowser,
  }
}

/** 三层就绪证据的概括文案；不合并成 ready 以外的假状态。 */
export function readinessLabel(preview: PanelPreview): string {
  const parts = [preview.readiness.serviceReachable.status, preview.readiness.documentLoaded.status, preview.readiness.targetMounted.status]
  if (parts.every(value => value === 'proven')) return 'proven'
  if (parts.some(value => value === 'failed')) return 'failed'
  return 'unverified'
}

/**
 * 状态/新鲜度徽标文案：词典有 `<kind>.<value>` 时用译文，否则原样显示枚举值（新增状态不会显示成空白）。
 */
export function badgeLabel(t: (key: string) => string, kind: 'state' | 'freshness', value: string): string {
  const key = kind + '.' + value
  const text = t(key)
  return text === key || text === '' ? value : text
}

export function stoppable(state: string): boolean {
  return !['stopped', 'failed'].includes(state)
}

type PanelStream = AsyncIterable<PanelSnapshot> & { dispose(): void }

/** 自动打开和面板共用一个 Remote 流。每个订阅独立取消，最后一人离开时释放传输。 */
export function shareFollow(remote: Pick<PanelRemote, 'follow'>) {
  interface Feed {
    listeners: Set<() => void>
    current?: PanelSnapshot
    done: boolean
    error?: unknown
    abort: AbortController
  }
  const feeds = new Map<string, Feed>()
  const pump = async (id: string, feed: Feed) => {
    let stream: PanelStream | undefined
    const dispose = () => stream?.dispose()
    try {
      stream = remote.follow(id, feed.abort.signal)
      feed.abort.signal.addEventListener('abort', dispose, { once: true })
      for await (const snapshot of stream) {
        if (feed.abort.signal.aborted) break
        feed.current = snapshot
        for (const wake of feed.listeners) wake()
      }
    } catch (error) { feed.error = error }
    finally {
      feed.done = true
      if (feeds.get(id) === feed) feeds.delete(id)
      for (const wake of feed.listeners) wake()
      feed.abort.signal.removeEventListener('abort', dispose)
      if (!feed.abort.signal.aborted) dispose()
    }
  }
  return (id: string, signal: AbortSignal): PanelStream => {
    const feed: Feed = feeds.get(id) ?? { listeners: new Set(), done: false, abort: new AbortController() }
    let disposed = false
    let wake: (() => void) | undefined
    const notify = () => wake?.()
    const dispose = () => {
      if (disposed) return
      disposed = true
      signal.removeEventListener('abort', dispose)
      feed.listeners.delete(notify)
      notify()
      if (!feed.listeners.size) {
        if (feeds.get(id) === feed) feeds.delete(id)
        feed.abort.abort()
      }
    }
    feed.listeners.add(notify)
    signal.addEventListener('abort', dispose, { once: true })
    if (signal.aborted) dispose()
    else if (!feeds.has(id)) {
      feeds.set(id, feed)
      void pump(id, feed)
    }
    return { dispose, async *[Symbol.asyncIterator]() {
      let last: PanelSnapshot | undefined
      try {
        while (!disposed) {
          if (feed.current && last !== feed.current) {
            last = feed.current
            yield last
          } else if (feed.done) {
            if ('error' in feed) throw feed.error
            break
          } else await new Promise<void>(resolve => { wake = resolve })
        }
      } finally { dispose() }
    } }
  }
}
