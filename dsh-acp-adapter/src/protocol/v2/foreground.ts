import { randomUUID } from 'node:crypto'
import type { ClientConnection, SessionUpdate } from '@agentclientprotocol/sdk/experimental/v2'
import { AcpClientError } from '../v1/errors.ts'

interface Dispatch {
  sessionId: string
  idempotencyKey: string
}
interface Accepted extends Dispatch {
  messageId: string
}
export interface ForegroundJournal {
  begin: (dispatch: Dispatch) => Promise<void>
  accepted: (receipt: Accepted) => Promise<void>
  /** Flush output and Host feedback before allowing another prompt. */
  idle: (receipt: Accepted, snapshot: SessionUpdate) => Promise<void>
}

function uncertain() {
  return new AcpClientError(
    'protocol-error',
    'ACP foreground outcome is uncertain. Reconcile before sending another prompt.',
  )
}

class Attempt {
  readonly changed = Promise.withResolvers<void>()
  sent = false
  active = false
  ambiguous = false
  cancelling = false
  echo?: string
  terminal?: SessionUpdate

  receive(update: SessionUpdate) {
    switch (update.sessionUpdate) {
      case 'user_message':
      case 'user_message_chunk':
        if (typeof update.messageId !== 'string' || (this.echo !== undefined && this.echo !== update.messageId))
          this.ambiguous = true
        else this.echo = update.messageId
        break
      case 'state_update':
        if (update.state === 'running' || update.state === 'requires_action') {
          if (this.terminal) this.ambiguous = true
          this.active = true
        } else if (update.state === 'idle' && this.active && !this.terminal) {
          this.terminal = structuredClone(update)
        }
        break
    }
    if (this.ambiguous || (this.terminal && this.echo !== undefined)) this.changed.resolve()
  }
}

/** One foreground submission on an otherwise idle root. Failure is sticky:
 * transport loss or missing evidence must never cause an implicit resend. */
export class Foreground {
  private idle = true
  private pending?: Attempt
  private blocked = false

  constructor(
    private readonly connection: ClientConnection,
    private readonly sessionId: string,
    private readonly current: () => boolean,
    private readonly lifetime: AbortSignal,
  ) {}

  receive(update: SessionUpdate) {
    if (update.sessionUpdate === 'state_update') this.idle = update.state === 'idle'
    if (this.pending?.sent) this.pending.receive(update)
  }

  async prompt(text: string, journal: ForegroundJournal, signal: AbortSignal) {
    const lease = AbortSignal.any([this.lifetime, signal])
    const check = () => {
      if (lease.aborted || !this.current()) throw new AcpClientError('aborted', 'ACP foreground access expired')
    }
    check()
    if (!this.idle || this.pending || this.blocked) throw uncertain()
    const attempt = new Attempt()
    this.pending = attempt
    const dispatch = { sessionId: this.sessionId, idempotencyKey: randomUUID() }
    const wake = () => attempt.changed.resolve()
    lease.addEventListener('abort', wake, { once: true })
    try {
      await journal.begin({ ...dispatch })
      check()
      if (!this.idle) throw uncertain()
      attempt.sent = true
      const { messageId } = await this.connection.agent.request(
        'session/prompt',
        {
          ...dispatch,
          prompt: [{ type: 'text', text }],
        },
        { cancellationSignal: lease, stopWaitingOnCancel: true },
      )
      const receipt = { ...dispatch, messageId }
      await journal.accepted({ ...receipt })
      check()
      if (attempt.echo !== undefined && attempt.echo !== messageId) throw uncertain()
      await attempt.changed.promise
      check()
      if (attempt.ambiguous || attempt.echo !== messageId || !attempt.terminal || !this.idle) throw uncertain()
      await journal.idle({ ...receipt }, attempt.terminal)
      return receipt
    } catch (error) {
      this.blocked = true
      throw error
    } finally {
      lease.removeEventListener('abort', wake)
      delete this.pending
    }
  }

  async cancel() {
    const attempt = this.pending
    if (!attempt?.sent || attempt.terminal || attempt.cancelling || !this.current() || this.lifetime.aborted)
      return false
    attempt.cancelling = true
    await this.connection.agent.notify('session/cancel', { sessionId: this.sessionId })
    return true
  }
}
