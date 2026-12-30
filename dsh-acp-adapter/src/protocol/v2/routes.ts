import type {
  ClientApp,
  ClientConnection,
  McpServer,
  RequestPermissionRequest,
  RequestPermissionResponse,
  UpdateSessionNotification,
} from '@agentclientprotocol/sdk/experimental/v2'
import { Foreground, type ForegroundJournal } from './foreground.ts'
import { setupSession, snapshot, type Setup, type SetupSnapshot } from './setup.ts'
import { AcpClientError } from '../v1/errors.ts'

export interface SessionOwner {
  /** Tied to the original principal, workspace and connection generation. */
  signal: AbortSignal
  allowed: (sessionId: string, parentId: string | undefined) => boolean
  update: (notification: UpdateSessionNotification) => void
  /** Only a fresh explicit choice from the original list. No v1 permission cache. */
  choose?: (request: RequestPermissionRequest, signal: AbortSignal) => Promise<string | undefined>
}

const cancelled = (): RequestPermissionResponse => ({ outcome: { outcome: 'cancelled' } })
const kinds = new Set(['allow_once', 'allow_always', 'reject_once', 'reject_always'])

/** Exactly one root per preview connection. A child announcement establishes
 * attribution, never authority. Rebinding an old connection is forbidden. */
export class SessionRoutes {
  private foreground?: Foreground
  private connection?: ClientConnection
  private pending: UpdateSessionNotification[] | undefined
  private readonly parents = new Map<string, string | undefined>()
  private readonly closed = new AbortController()
  private owner?: SessionOwner
  private root?: string

  constructor(
    app: ClientApp,
    private readonly admitted: () => boolean,
    private readonly cwd: string,
  ) {
    app
      .onConnect((connection) => {
        if (this.connection) throw new AcpClientError('protocol-error', 'Cannot reuse ACP v2 client routes')
        this.connection = connection
        connection.signal.addEventListener('abort', () => this.close(), { once: true })
      })
      .onNotification('session/update', ({ params }) => this.receive(params))
      .onRequest('session/request_permission', ({ params, signal }) => this.permission(params, signal))
  }

  async start(
    setup: Setup,
    owner: SessionOwner,
    restore: (view: SetupSnapshot) => void,
    approvedMcp: () => McpServer[] = () => [],
  ) {
    if (!this.connection || this.root || this.pending || this.closed.signal.aborted)
      throw new AcpClientError('protocol-error', 'ACP v2 needs a fresh initialized connection')
    this.pending = []
    const request = { ...setup }
    const granted = () => this.admitted() && (request.kind === 'new' || owner.allowed(request.sessionId, undefined))
    const signal = AbortSignal.any([this.closed.signal, owner.signal])
    try {
      const response = await setupSession(this.connection, this.cwd, request, signal, granted, approvedMcp)
      if (signal.aborted || !granted()) throw new AcpClientError('aborted', 'ACP session setup no longer authorized')
      const { parents, ...view } = snapshot(response.sessionId, request, this.pending)
      this.attach(response.sessionId, owner)
      for (const [id, parent] of parents) {
        this.parents.set(id, parent)
        if (!this.authorized(id)) throw new AcpClientError('aborted', 'ACP session setup no longer authorized')
      }
      const root = response.sessionId
      const foreground = new Foreground(this.connection, root, () => this.authorized(root), signal)
      for (const frame of view.current) if (frame.sessionId === root) foreground.receive(frame.update)
      restore(view)
      this.foreground = foreground
      return response
    } catch (error) {
      this.close()
      throw error
    } finally {
      this.pending = undefined
    }
  }

  async prompt(text: string, journal: ForegroundJournal, signal: AbortSignal) {
    if (!this.foreground) throw new AcpClientError('protocol-error', 'ACP session is not active')
    return this.foreground.prompt(text, journal, signal)
  }

  async cancel() {
    return this.foreground?.cancel() ?? false
  }

  private attach(root: string, owner: SessionOwner) {
    if (!root || this.root || this.closed.signal.aborted)
      throw new AcpClientError('protocol-error', 'Invalid ACP v2 root binding')
    this.root = root
    this.parents.set(root, undefined)
    this.owner = owner
    if (!this.authorized(root)) {
      this.close()
      throw new AcpClientError('aborted', 'ACP v2 session no longer authorized')
    }
  }

  close() {
    this.closed.abort()
    this.parents.clear()
  }

  private authorized(id: string): boolean {
    if (!this.owner || !this.root || this.closed.signal.aborted || this.owner.signal.aborted || !this.admitted())
      return false
    let current: string | undefined = id
    while (current !== undefined) {
      if (!this.parents.has(current)) return false
      const parent: string | undefined = this.parents.get(current)
      if (!this.owner.allowed(current, parent)) return false
      current = parent
    }
    return true
  }

  receive(notification: UpdateSessionNotification) {
    if (this.pending) {
      this.pending.push(notification)
      return
    }
    const { sessionId, update } = notification
    if (!this.authorized(sessionId)) return
    if (update.sessionUpdate === 'subagent_update') {
      const child = update.sessionId
      if (typeof child !== 'string' || !child || (this.parents.has(child) && this.parents.get(child) !== sessionId)) {
        this.close()
        throw new AcpClientError('protocol-error', 'Conflicting ACP v2 subagent ownership')
      }
      this.parents.set(child, sessionId)
    }
    try {
      this.owner!.update(notification)
      if (sessionId === this.root) this.foreground?.receive(update)
    } catch (error) {
      this.close()
      throw error
    }
  }

  async permission(request: RequestPermissionRequest, signal: AbortSignal): Promise<RequestPermissionResponse> {
    const { sessionId, subject, options } = request
    const owner = this.owner
    if (this.pending || !owner?.choose || signal.aborted || !this.authorized(sessionId)) return cancelled()
    if (subject?.type !== 'command' && subject?.type !== 'tool_call') return cancelled()
    const ids = new Set(options.map((o) => o.optionId))
    if (!ids.size || ids.size !== options.length || options.some((o) => !o.optionId || !kinds.has(o.kind)))
      return cancelled()
    const pending = AbortSignal.any([signal, this.closed.signal, owner.signal])
    const stop = Promise.withResolvers<undefined>()
    const abort = () => stop.resolve(undefined)
    pending.addEventListener('abort', abort, { once: true })
    try {
      const choice = await Promise.race([owner.choose(structuredClone(request), pending), stop.promise])
      if (!choice || pending.aborted || !ids.has(choice) || !this.authorized(sessionId)) return cancelled()
      return { outcome: { outcome: 'selected', optionId: choice } }
    } finally {
      pending.removeEventListener('abort', abort)
    }
  }
}
