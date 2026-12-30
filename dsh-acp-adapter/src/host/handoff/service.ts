import { acpAgentIdFromRoute } from '../../contract/agent-config.ts'
import { handoffExcerpt, prependDeltas } from './excerpt.ts'
import { sessionAudience } from '../composition/session-audience.ts'
import { observedLength, readObservedEvents } from '../composition/observation-events.ts'
import { randomUUID } from 'node:crypto'
import { hasLocalToolHost, observeColdSources, transferHostError } from './execution-host.ts'
import { Service, type Context } from '@deepseek-ai/cordis'
import { createUserMessage, HarnessError } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { RemoteError, type Principal } from '@deepseek-ai/dsh-typert-protocol'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { AcpHandoffCommand, AcpHandoffTarget, AcpHandoffView } from '../../contract/handoff.ts'
import { deliveryPrompt, sameTransferLocation } from '../../contract/handoff.ts'
import type { AcpSidecar } from '../../persistence/sidecar.ts'
import type { HandoffRecord } from '../../persistence/handoff.ts'
import {
  mainAgent,
  handoffInboxReady,
  HandoffWorktreeChanged,
  UnlistedHandoffModel,
  checkHandoffModel,
  changedSession,
  createHandoffDestination,
  currentHandoffAgent,
  handoffWorkspaces,
  observeHandoffSession,
  observedWorkingDirectory,
  handoffSessions,
  transferLocation,
  transferPlacement,
  executionLocation,
  handoffPlacement,
  matchesTransferSource,
  observedEnvironment,
  observedLocation,
} from './destination.ts'
import { handoffInputBudget, handoffReceipt, ownsHandoffMessage, summaryPrompt } from './messages.ts'

declare module '@deepseek-ai/cordis' {
  interface Events {
    'dsh-acp/handoff-delivered'(agent: Agent, signal: AbortSignal): Promise<void>
  }
  interface Context {
    acpHandoffs: AcpHandoffs
  }
}

function view(record: HandoffRecord): AcpHandoffView {
  const { provider, model, reasoningEffort } = record.target
  return {
    ...(record.inline && { inline: true as const }),
    ...(record.excerpt && {
      excerpt: { included: record.excerpt.included, omitted: record.excerpt.omitted, clipped: record.excerpt.clipped },
    }),
    ...(record.returnOf &&
      record.phase === 'draft' &&
      !record.destinationSessionId &&
      !record.creationAttempted && { canReturn: true as const }),
    id: record.id,
    revision: record.revision,
    sourceSessionId: record.sourceSessionId,
    phase: record.phase,
    destinationSessionId: record.destinationUnavailable ? null : record.destinationSessionId,
    target: { provider, model, ...(reasoningEffort ? { reasoningEffort } : {}) },
    document: record.document,
    allowHistory: record.phase !== 'draft' && record.allowHistory,
    instruction: record.instruction,
  }
}

// Titles are the only asynchronous metadata allowed past a confirmed cut.
// Never ignore selection, workspace, inbox, or conversation events.
async function unchangedExcerpt(cut: Awaited<ReturnType<typeof observeHandoffSession>>, length: number) {
  const end = observedLength(cut)
  return (
    end >= length &&
    (end === length || (await readObservedEvents(cut, length)).every((e) => e.type === 'session/title')) &&
    Number(cut.data.seq) === end
  )
}

function pending(agent: Agent, id: string, part: 'summary' | 'delivery') {
  return [...agent.inbox.nextTurn, ...agent.inbox.nextStep].find((m) => ownsHandoffMessage(m, id, part))
}
function invalid() {
  return new RemoteError('gateway/bad-request', 'Invalid session handoff request.', {})
}
function staleDraft() {
  return new RemoteError('session/agent-busy', 'The handoff draft changed in another window.', {
    reason: 'HANDOFF_STALE_DRAFT',
  })
}

export class AcpHandoffs extends Service {
  private closed = false
  private readonly requests = new Map<string, Promise<unknown>>()
  constructor(
    ctx: Context,
    private readonly store: Pick<AcpSidecar, 'readHandoff' | 'writeHandoff'>,
    private readonly profileIdentity: (provider: string) => string | null,
    private readonly historyEnabled: () => boolean = () => true,
  ) {
    super(ctx, 'acpHandoffs')
    // DSH exposes topology notifications but no durable native adapter ID.
    // Do not reuse a native selection across a registry replacement or restart.
    ctx.on('llm/adapters-updated', () => {
      this.nativeGeneration = randomUUID()
    })
    // A picker in another window can change the route after the user clicks Send.
    // Recheck the selection that the host actually captured for the step.
    ctx.on(
      'agent/pre-step',
      async ({ agent, modelSelection, signal }, next) => {
        const decision = await next()
        if (decision.kind !== 'enter' || !decision.messages.some((m) => m.source.kind === 'acp-handoff'))
          return decision
        const deliveries = decision.messages.flatMap(({ source }) => {
          if (source.kind !== 'acp-handoff' || source.part !== 'delivery') return []
          const record = this.store.readHandoff(agent.id, source.operationId)
          return record?.phase === 'queued' && record.destinationSessionId === agent.id ? [record] : []
        })
        using hosts = await observeColdSources(
          ctx,
          deliveries.map((r) => r.sourceSessionId),
          signal,
        )
        for (const record of deliveries) {
          if (record.excerpt) {
            const source = record.sourceSessionId
            await this.verifySwitch(record)
            await this.privateAudience(source, agent.id)
            using original = await observeHandoffSession(ctx, SessionId(source), signal)
            if (!(await unchangedExcerpt(original, record.excerpt.sourceLength))) return { kind: 'reject' }
          }
        }
        const messages = decision.messages.flatMap<(typeof decision.messages)[number]>((m) => {
          if (m.source.kind !== 'acp-handoff') return [m]
          const record = this.store.readHandoff(agent.id, m.source.operationId)
          if (!record || record.automatic || this.closed || !this.sameProfiles(record)) return []
          if (
            m.source.launchScope &&
            !sameTransferLocation(transferLocation(ctx, agent.session, 'execution'), m.source.launchScope)
          )
            return []
          const matches =
            m.source.part === 'summary'
              ? record.phase === 'summarizing' &&
                record.sourceSessionId === agent.id &&
                record.sourceProvider === modelSelection.provider &&
                record.sourceModel === modelSelection.model
              : record.phase === 'queued' &&
                record.destinationSessionId === agent.id &&
                record.target.provider === modelSelection.provider &&
                record.target.model === modelSelection.model &&
                record.target.reasoningEffort === modelSelection.reasoningEffort
          if (!matches) return []
          if (m.source.part === 'delivery') {
            if (
              !matchesTransferSource(
                ctx,
                record.sourceSessionId,
                handoffPlacement(record),
                record.sourceExecutionCwd ?? record.sourceCwd,
              )
            )
              return []
            hosts.check(record.sourceSessionId, agent.session)
          }
          // Settings may have changed since delivery was queued. Leave the committed transcript intact.
          if (m.source.part === 'delivery' && record.allowHistory && !this.historyEnabled())
            return [{ ...m, content: [{ type: 'text', text: deliveryPrompt({ ...record, allowHistory: false }) }] }]
          return [m]
        })
        return messages.length ? { ...decision, messages } : { kind: 'reject' }
      },
      { prepend: true },
    )
  }

  private nativeGeneration = randomUUID()

  private selectionIdentity(provider: string, inline = false) {
    const identity = this.profileIdentity(provider)
    if (identity || !inline || acpAgentIdFromRoute(provider)) return identity
    return this.ctx
      .get('llm', false)
      ?.listProviders()
      .some((row) => row.id === provider)
      ? `native:${this.nativeGeneration}:${provider}`
      : null
  }

  private sameProfiles(record: HandoffRecord) {
    return (
      this.selectionIdentity(record.sourceProvider, record.inline) === record.sourceIdentity &&
      this.selectionIdentity(record.target.provider, record.inline) === record.targetIdentity
    )
  }

  private expiredNativeRegistration(record: HandoffRecord) {
    return [record.sourceIdentity, record.targetIdentity].some(
      (identity) => identity?.startsWith('native:') && !identity.startsWith(`native:${this.nativeGeneration}:`),
    )
  }

  private sourceLocation(id: string, observedCwd: string | undefined, observedEnvironmentId: string | undefined) {
    const session = handoffSessions(this.ctx).get(SessionId(id))
    const execution = (session && this.ctx.get('workingDirectory', false)?.get(session)) ?? observedCwd
    if (!execution) return undefined
    const placement = transferPlacement(this.ctx, SessionId(id), execution, observedEnvironmentId)
    if (!placement) return undefined
    return {
      workspaceId: placement.workspaceId,
      sourceCwd: placement.cwd,
      ...(placement.environmentKey && { environmentKey: placement.environmentKey }),
      ...(placement.cwd !== execution && { sourceExecutionCwd: execution }),
    }
  }

  private sourceStillLocated(record: HandoffRecord, cwd: string | undefined, environmentId: string | undefined) {
    const current = this.sourceLocation(record.sourceSessionId, cwd, environmentId)
    return (
      current?.workspaceId === record.workspaceId &&
      current.sourceCwd === record.sourceCwd &&
      current.environmentKey === record.environmentKey &&
      current.sourceExecutionCwd === record.sourceExecutionCwd
    )
  }

  async close(): Promise<void> {
    this.closed = true
    await Promise.allSettled(this.requests.values())
  }

  // Local excerpts may contain verbatim user text. Never expose them to a
  // different principal, a shared destination or an unverified directory.
  private async privateAudience(source: string, destination?: string | null) {
    const checks = [sessionAudience(this.ctx, source)]
    if (destination) checks.push(sessionAudience(this.ctx, destination))
    for (const check of checks) if (!(await check.canRead())) throw changedSession()
    if (checks.some((check) => !check.current())) throw changedSession()
  }

  async action(
    sessionId: string,
    command: AcpHandoffCommand,
    authorize: (id: string) => void,
    principal?: Principal,
  ): Promise<AcpHandoffView | null> {
    authorize(sessionId)
    if (this.closed) throw changedSession()
    // Reject older picker clients before a model request or a transfer record can be created.
    if (command.kind === 'begin' && command.automatic) throw invalid()
    if (command.id !== undefined && !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(command.id)) throw invalid()
    if (
      (command.kind === 'save' || command.kind === 'send' || command.kind === 'return') &&
      (command.document.length > 65536 || command.instruction.length > 32768)
    )
      throw invalid()
    const known = this.store.readHandoff(sessionId, command.id)
    if (!known && command.kind === 'status' && !command.id) return null
    const key = known?.sourceSessionId ?? sessionId
    const operation = (this.requests.get(key) ?? Promise.resolve())
      .catch(() => undefined)
      .then(async () => {
        const allowed = (session: string) => {
          if (this.closed) throw changedSession()
          authorize(session)
        }
        allowed(sessionId)
        const current = this.store.readHandoff(sessionId, command.id)
        if (!current) {
          if (command.kind === 'status') return null
          if (command.kind !== 'begin' && command.kind !== 'excerpt') throw changedSession()
          if (command.kind === 'excerpt' && principal && principal.kind !== 'owner') throw invalid()
          return this.begin(sessionId, command, allowed, principal)
        }
        allowed(current.sourceSessionId)
        if (current.destinationSessionId) allowed(current.destinationSessionId)
        if (current.excerpt) {
          if (principal && principal.kind !== 'owner') throw invalid()
          if (command.kind !== 'cancel')
            await this.privateAudience(current.sourceSessionId, current.destinationSessionId)
          allowed(current.sourceSessionId)
          if (current.destinationSessionId) allowed(current.destinationSessionId)
        }
        if (
          (command.kind === 'begin' || command.kind === 'excerpt') &&
          ((command.kind === 'excerpt') !== !!current.excerpt ||
            (command.kind === 'excerpt' && !!command.inline !== !!current.inline) ||
            current.sourceSessionId !== sessionId ||
            current.target.provider !== command.target.provider ||
            current.target.model !== command.target.model ||
            current.target.reasoningEffort !== command.target.reasoningEffort)
        )
          throw invalid()
        if (current.automatic && (current.phase === 'summarizing' || current.phase === 'draft'))
          return this.interruptLegacyHandoff(current)
        if (command.kind === 'cancel') {
          if (current.phase === 'draft' && command.revision !== current.revision) throw staleDraft()
          return this.cancel(current, allowed)
        }
        if (command.kind === 'save' || command.kind === 'send' || command.kind === 'return') {
          if (
            command.kind === 'return' &&
            (command.allowHistory || current.sourceSessionId !== sessionId || !current.returnOf || !current.excerpt)
          )
            throw invalid()
          if (
            current.inline &&
            (command.allowHistory ||
              command.document !== current.document ||
              (command.kind !== 'save' &&
                (!command.instruction.trim() || (command.kind === 'return') !== !!current.returnOf)))
          )
            throw invalid()
          if (current.phase !== 'draft') return current
          // Consent belongs to this delivery, never to a draft restored in another window.
          const allowHistory = command.kind === 'send' && this.historyEnabled() && command.allowHistory
          if (current.revision !== command.revision) {
            if (
              command.kind === 'save' &&
              current.document === command.document &&
              current.allowHistory === allowHistory &&
              current.instruction === command.instruction
            )
              return current
            throw staleDraft()
          }
          const edited = {
            ...current,
            document: command.document,
            instruction: command.instruction,
            allowHistory,
          }
          return command.kind === 'save'
            ? this.store.writeHandoff(edited)
            : this.send(edited, allowed, principal, command.kind === 'return')
        }
        return this.refresh(current, allowed)
      })
    this.requests.set(key, operation)
    try {
      const record = await operation
      if (!record) return null
      // A late cancel may find an already queued record with its document intact.
      if (record.excerpt && record.phase !== 'cancelled') {
        await this.verifySwitch(record, authorize)
        await this.privateAudience(record.sourceSessionId, record.destinationSessionId)
      }
      authorize(record.sourceSessionId)
      // An edited draft can contain private input from the destination even after it disappears.
      if (record.destinationSessionId) authorize(record.destinationSessionId)
      const result = view(record)
      return this.historyEnabled() ? result : { ...result, allowHistory: false, historyToolDisabled: true }
    } finally {
      if (this.requests.get(key) === operation) this.requests.delete(key)
    }
  }

  // A checkpoint is an actual completed inbound delivery. Follow immutable
  // operation IDs, never a client-supplied session or a provider-wide cache.
  private async switchPath(
    source: string,
    previous: string,
    target: AcpHandoffTarget | undefined,
    authorize?: (id: string) => void,
    preview = false,
  ) {
    const legs: HandoffRecord[] = []
    let next: string | undefined = previous
    let destination = source
    let checkpoint: HandoffRecord | undefined
    const seen = new Set<string>()
    while (next && legs.length < 64) {
      if (seen.has(next)) throw changedSession()
      seen.add(next)
      const leg = this.store.readHandoff(destination, next)
      if (
        !leg?.inline ||
        !leg.excerpt ||
        leg.destinationSessionId !== destination ||
        leg.phase !== 'completed' ||
        leg.allowHistory ||
        !leg.targetIdentity ||
        !leg.sourceIdentity
      )
        throw changedSession()
      authorize?.(leg.sourceSessionId)
      // A new picker action may start a fresh chain from this chat's visible
      // messages. Never follow an expired native link or retarget a pending send.
      if (preview && this.expiredNativeRegistration(leg)) return { fresh: true, checkpoint: undefined, preceding: [] }
      legs.push(leg)
      if (target && leg.sourceProvider === target.provider && leg.sourceModel === target.model) {
        checkpoint = leg
        break
      }
      destination = leg.sourceSessionId
      next = leg.previousSwitch
    }
    const audiences = Array.from(new Set(legs.map((l) => l.sourceSessionId)), (id) => sessionAudience(this.ctx, id))
    for (const audience of audiences) if (!(await audience.canRead())) throw changedSession()
    if (audiences.some((a) => !a.current())) throw changedSession()
    for (const leg of legs) {
      authorize?.(leg.sourceSessionId)
      if (
        !this.sameProfiles(leg) ||
        !matchesTransferSource(
          this.ctx,
          leg.sourceSessionId,
          handoffPlacement(leg),
          leg.sourceExecutionCwd ?? leg.sourceCwd,
        ) ||
        this.store.readHandoff(leg.sourceSessionId, leg.id)?.revision !== leg.revision
      )
        throw changedSession()
    }
    return { fresh: false, checkpoint, preceding: checkpoint ? legs.slice(0, -1) : legs }
  }

  private async verifySwitch(record: HandoffRecord, authorize?: (id: string) => void) {
    if (!record.previousSwitch) return
    const path = await this.switchPath(
      record.sourceSessionId,
      record.previousSwitch,
      record.returnOf ? view(record).target : undefined,
      authorize,
    )
    if (path.checkpoint?.id !== record.returnOf) throw changedSession()
    return path.checkpoint
  }

  /** Repeated returns are allowed only between completed private switches.
   * A manual history grant always keeps exclusive ownership of its destination. */
  private async eligibleReturn(parent: HandoffRecord, target: AcpHandoffTarget) {
    const original = this.ctx.get('agents', false)?.get(SessionId(parent.sourceSessionId))
    if (!original || !parent.excerpt) return
    if (Number(original.session.seq) === parent.excerpt.sourceLength) return this.returnSource(parent, target)
    using cut = await observeHandoffSession(this.ctx, original.id)
    if (await unchangedExcerpt(cut, parent.excerpt.sourceLength))
      return this.returnSource(parent, target, observedLength(cut))
  }

  private returnSource(parent: HandoffRecord, target: AcpHandoffTarget, verifiedLength = parent.excerpt?.sourceLength) {
    const latest = this.store.readHandoff(parent.sourceSessionId)
    const inbound = this.store.readHandoff(parent.sourceSessionId, undefined, true)
    if (
      !parent.excerpt ||
      parent.phase !== 'completed' ||
      parent.automatic ||
      !parent.sourceIdentity ||
      !parent.targetIdentity ||
      !this.sameProfiles(parent) ||
      parent.sourceProvider !== target.provider ||
      parent.sourceModel !== target.model ||
      (latest?.id !== parent.id && latest?.id !== inbound?.id) ||
      (inbound && (!parent.inline || !inbound.inline || inbound.phase !== 'completed' || inbound.allowHistory))
    )
      return
    const original = this.ctx.get('agents', false)?.get(SessionId(parent.sourceSessionId))
    const selection = original?.model.current()
    if (
      !original ||
      original.status !== 'idle' ||
      !currentHandoffAgent(this.ctx, original) ||
      original.session.header.origin === 'subagent' ||
      Number(original.session.seq) !== verifiedLength ||
      !handoffInboxReady(original) ||
      !hasLocalToolHost(this.ctx, original.session) ||
      selection?.provider !== target.provider ||
      selection.model !== target.model ||
      selection.reasoningEffort !== target.reasoningEffort ||
      !sameTransferLocation(
        transferLocation(this.ctx, original.session, 'execution'),
        executionLocation(handoffPlacement(parent), parent.sourceExecutionCwd),
      )
    )
      return
    return original
  }

  private async begin(
    sessionId: string,
    command: Extract<AcpHandoffCommand, { kind: 'begin' | 'excerpt' }>,
    authorize: (id: string) => void,
    principal?: Principal,
  ) {
    let previous = this.store.readHandoff(sessionId)
    if (
      previous?.sourceSessionId === sessionId &&
      (previous.phase === 'draft' || (previous.automatic && previous.phase === 'summarizing'))
    ) {
      if (previous.inline && principal && principal.kind !== 'owner') throw invalid()
      if (previous.destinationSessionId) authorize(previous.destinationSessionId)
      previous = await this.refresh(previous, authorize)
    }
    if (previous?.sourceSessionId === sessionId && ['summarizing', 'draft'].includes(previous.phase))
      throw changedSession()
    let parent = command.kind === 'excerpt' ? this.store.readHandoff(sessionId, undefined, true) : undefined
    if (
      parent?.phase === 'queued' &&
      parent.excerpt &&
      (parent.inline || parent.sourceProvider === command.target.provider)
    ) {
      authorize(parent.sourceSessionId)
      parent = await this.refresh(parent, authorize)
    }
    const local = command.kind === 'excerpt'
    const inline = local && command.inline === true
    const targetIdentity = this.selectionIdentity(command.target.provider, inline)
    const agent = await mainAgent(this.ctx, sessionId)
    const initialProvider = agent.session.requestHeader()?.config.provider
    const sourceIdentity = initialProvider === undefined ? null : this.selectionIdentity(initialProvider, inline)
    const initialScope = transferLocation(this.ctx, agent.session, 'execution')
    if (agent.status !== 'idle' || !initialScope) throw changedSession()
    let inputBudget: number | undefined
    const target = await checkHandoffModel(this.ctx, command.target, (window) => {
      inputBudget = handoffInputBudget(window)
    })
    if (inline && (!sourceIdentity || !targetIdentity)) throw changedSession()
    const result = await agent.runMaintenance(async (signal) => {
      using observed = await observeHandoffSession(this.ctx, agent.id, signal)
      const events = await readObservedEvents(observed)
      const source = agent.session.requestHeader()?.config
      const active = agent.model.current() ?? source
      const through = events.findLast((e) => e.type === 'turn/end' && e.data.reason.kind === 'completed')?.seq
      if (
        !currentHandoffAgent(this.ctx, agent, observed) ||
        !handoffInboxReady(agent, true) ||
        !source ||
        !active ||
        through === undefined ||
        active.provider !== source.provider ||
        (!local && active.model !== source.model) ||
        (source.provider === target.provider &&
          (!inline || source.model === target.model || active.model === target.model)) ||
        source.provider !== initialProvider ||
        (!this.profileIdentity(source.provider) && !this.profileIdentity(target.provider)) ||
        this.selectionIdentity(source.provider, inline) !== sourceIdentity ||
        this.selectionIdentity(target.provider, inline) !== targetIdentity
      )
        throw changedSession()
      signal.throwIfAborted()
      authorize(sessionId)
      const location = this.sourceLocation(
        sessionId,
        observedWorkingDirectory(observed.header, events),
        observedEnvironment(events),
      )
      const launchScope = transferLocation(this.ctx, agent.session, 'execution')
      if (!location || !sameTransferLocation(launchScope, initialScope)) throw changedSession()
      let returnOf: string | undefined
      let previousSwitch: string | undefined
      let localPart: HandoffRecord['localPart']
      let preceding: HandoffRecord[] = []
      let afterDelivery: number | undefined
      let excerpt: ReturnType<typeof handoffExcerpt>
      if (local) {
        await this.privateAudience(sessionId)
        authorize(sessionId)
        signal.throwIfAborted()
        if (!currentHandoffAgent(this.ctx, agent, observed) || !hasLocalToolHost(this.ctx, agent.session))
          throw changedSession()
        if (inline && parent?.inline && parent.phase === 'interrupted') {
          // Do not follow a failed link or copy a steered/uncertain delivery.
          // Only later completed local turns may start another chain.
          const operation = parent.id
          const delivery = events.find(
            (e) => e.type === 'user/message' && ownsHandoffMessage(e.data, operation, 'delivery'),
          )
          if (delivery) {
            const end = events.find((e) => e.type === 'turn/end' && e.seq > delivery.seq)
            if (!end || end.seq >= through) throw changedSession()
            afterDelivery = end.seq
          }
        } else if (inline && parent?.inline) {
          if (
            parent.target.provider !== source.provider ||
            !sameTransferLocation(launchScope, executionLocation(handoffPlacement(parent), parent.destinationWorktree))
          )
            throw changedSession()
          const operation = parent.id
          const delivered = events.find(
            (e) => e.type === 'user/message' && ownsHandoffMessage(e.data, operation, 'delivery'),
          )
          if (!delivered || !handoffReceipt(events, parent.id, 'delivery').ok) throw changedSession()
          let path = await this.switchPath(sessionId, parent.id, command.target, authorize, true)
          // Only at preview time: a cold or diverged native session is not
          // a valid delta target. Revalidate the whole chain for a new chat.
          if (path.checkpoint && !(await this.eligibleReturn(path.checkpoint, command.target)))
            path = await this.switchPath(sessionId, parent.id, undefined, authorize, true)
          signal.throwIfAborted()
          if (!currentHandoffAgent(this.ctx, agent, observed)) throw changedSession()
          if (!path.fresh) {
            previousSwitch = parent.id
            returnOf = path.checkpoint?.id
            preceding = path.preceding
            afterDelivery = delivered.seq
          }
        } else if (
          parent &&
          parent.destinationSessionId === sessionId &&
          parent.target.provider === source.provider &&
          parent.target.model === source.model &&
          (inline || !this.store.readHandoff(parent.sourceSessionId, undefined, true)) &&
          (await this.eligibleReturn(parent, command.target)) &&
          sameTransferLocation(launchScope, executionLocation(handoffPlacement(parent), parent.sourceExecutionCwd))
        ) {
          authorize(parent.sourceSessionId)
          await this.privateAudience(sessionId, parent.sourceSessionId)
          authorize(sessionId)
          authorize(parent.sourceSessionId)
          signal.throwIfAborted()
          if (!currentHandoffAgent(this.ctx, agent, observed) || !(await this.eligibleReturn(parent, command.target)))
            throw changedSession()
          const operation = parent.id
          const delivered = events.find(
            (e) => e.type === 'user/message' && ownsHandoffMessage(e.data, operation, 'delivery'),
          )
          if (delivered && handoffReceipt(events, operation, 'delivery').ok) {
            returnOf = operation
            afterDelivery = delivered.seq
          }
        }
        // The inline excerpt is read-only. Leave space for the actual user turn.
        const excerptBudget =
          inline && inputBudget !== undefined ? inputBudget - Math.min(2048, Math.floor(inputBudget / 4)) : inputBudget
        excerpt = handoffExcerpt(
          events,
          through,
          this.ctx.get('sessions', false)?.messageProjections ?? [],
          command.locale,
          excerptBudget,
          afterDelivery,
          parent?.inline && parent.phase === 'completed' ? parent.instruction : undefined,
        )
        if (!excerpt) throw new RemoteError('gateway/bad-request', 'No completed text fits this handoff.', {})
        if (preceding.length) {
          const combined = prependDeltas(excerpt, preceding, command.locale, excerptBudget)
          localPart = {
            start: combined.document.length - excerpt.document.length,
            included: excerpt.included,
            omitted: excerpt.omitted,
            clipped: excerpt.clipped,
          }
          excerpt = combined
        }
      }
      const record = this.store.writeHandoff({
        ...(inline && { inline: true as const }),
        ...(previousSwitch && { previousSwitch }),
        ...(localPart && { localPart }),
        ...(returnOf && { returnOf }),
        ...(excerpt && {
          excerpt: {
            included: excerpt.included,
            omitted: excerpt.omitted,
            clipped: excerpt.clipped,
            sourceLength: observedLength(observed),
          },
        }),
        id: command.id,
        sourceSessionId: sessionId,
        sourceProvider: source.provider,
        sourceModel: local ? active.model : source.model,
        sourceIdentity,
        targetIdentity,
        ...location,
        // Changing the environment's first directory never moves an existing
        // session. Only carry over an actual working-directory override.
        ...(location.sourceExecutionCwd &&
          (inline || location.sourceExecutionCwd !== agent.session.header.cwd) && {
            destinationWorktree: location.sourceExecutionCwd,
          }),
        destinationSessionId: null,
        requestedDestinationId: 'session-' + randomUUID(),
        throughSeq: through,
        target: command.target,
        // Preview remains on the source. No destination exists before consent.
        phase: excerpt ? 'draft' : 'summarizing',
        document: excerpt?.document ?? '',
        instruction: '',
        locale: command.locale,
        allowHistory: false,
        revision: 0,
      })
      if (excerpt) return record
      agent.followup(
        createUserMessage({
          source: {
            kind: 'acp-handoff',
            part: 'summary',
            operationId: record.id,
            automatic: true,
            launchIdentity: record.sourceIdentity,
            launchScope: initialScope,
            ...(principal && { principal }),
          },
          content: [{ type: 'text', text: summaryPrompt(record.locale, inputBudget) }],
        }),
      )
      await handoffSessions(this.ctx).flush(agent.session)
      return record
    })
    return result
  }

  private interruptLegacyHandoff(record: HandoffRecord) {
    return this.store.writeHandoff({ ...record, phase: 'interrupted', allowHistory: false })
  }

  private async refresh(record: HandoffRecord, authorize: (id: string) => void) {
    if (record.automatic && (record.phase === 'summarizing' || record.phase === 'draft'))
      return this.interruptLegacyHandoff(record)
    // A draft tied to a prior native registry cannot be resumed. Retire only
    // unsent local previews, never a queued or uncertain creation. Keep the
    // user's own text, but detach the expired chain and discard its excerpts.
    if (record.inline && record.phase === 'draft' && !record.destinationSessionId && !record.creationAttempted) {
      let expired = this.expiredNativeRegistration(record)
      if (!expired && record.previousSwitch) {
        const target = record.returnOf ? view(record).target : undefined
        const path = await this.switchPath(record.sourceSessionId, record.previousSwitch, target, authorize, true)
        expired = path.fresh
      }
      if (expired) {
        await this.privateAudience(record.sourceSessionId)
        authorize(record.sourceSessionId)
        const { previousSwitch, returnOf, localPart, ...local } = record
        return this.store.writeHandoff({ ...local, phase: 'interrupted', document: '', allowHistory: false })
      }
    }
    // Dock polling and the next hop use different source queues. Reuse
    // the first terminal receipt without weakening draft revision checks.
    const settle = (next: HandoffRecord) => {
      if (record.phase === 'queued') {
        const current = this.store.readHandoff(record.sourceSessionId, record.id)
        if (current && (current.phase === 'completed' || current.phase === 'interrupted')) return current
      }
      return this.store.writeHandoff(next)
    }
    if (record.destinationSessionId && (record.phase === 'draft' || record.phase === 'queued')) {
      if (await this.destinationGone(record.destinationSessionId)) {
        authorize(record.sourceSessionId)
        authorize(record.destinationSessionId)
        return settle({
          ...record,
          phase: 'interrupted',
          destinationUnavailable: true,
          allowHistory: false,
        })
      }
    }
    if (record.phase !== 'summarizing' && record.phase !== 'queued') return record
    const source = record.phase === 'summarizing'
    const id = source ? record.sourceSessionId : record.destinationSessionId!
    const part = source ? 'summary' : 'delivery'
    const query = this.ctx.get('sessionQuery', false)
    if (!query) throw changedSession()
    using observed = await query.observeSession(SessionId(id), { projectionMode: 'none' })
    if (observed.header.id !== id) throw changedSession()
    // A status poll needs only the receipt. Read earlier placement changes once on completion.
    const from = source ? record.throughSeq + 1 : 0
    const tail = await readObservedEvents(observed, from)
    const receipt = handoffReceipt(tail, record.id, part)
    authorize(record.sourceSessionId)
    if (!source) authorize(id)
    // The inbox may have drained, or a directory may have changed, while
    // loading the cut. Let the next status poll settle the durable receipt.
    if (Number(observed.data.seq) !== observedLength(observed)) return record
    if (!receipt.ended) {
      const live = this.ctx.get('agents', false)?.get(SessionId(id))
      if (!live || (!pending(live, record.id, part) && live.status === 'idle'))
        return settle({ ...record, phase: 'interrupted' })
      return record
    }
    if (!receipt.ok || (source && (!receipt.text || receipt.text.length > 65536)))
      return settle({ ...record, phase: 'interrupted' })
    if (!source) return settle({ ...record, phase: 'completed' })
    const prior = await readObservedEvents(observed, 0, from)
    authorize(record.sourceSessionId)
    if (Number(observed.data.seq) !== observedLength(observed)) return record
    const events = [...prior, ...tail]
    const observedCwd = observedWorkingDirectory(observed.header, events)
    const environmentId = observedEnvironment(events)
    return this.createDraft(record, authorize, receipt.text, observedCwd, environmentId)
  }

  private async createDraft(
    record: HandoffRecord,
    authorize: (id: string) => void,
    document: string,
    observedCwd: string | undefined,
    environmentId: string | undefined,
    withCapacity?: (window: number | undefined) => void,
  ) {
    if (!this.sameProfiles(record) || !this.sourceStillLocated(record, observedCwd, environmentId))
      return this.store.writeHandoff({ ...record, phase: 'interrupted', document: record.excerpt ? '' : document })
    if (record.creationAttempted && (await this.destinationGone(record.requestedDestinationId))) {
      authorize(record.sourceSessionId)
      return this.store.writeHandoff({ ...record, phase: 'interrupted', document: record.excerpt ? '' : document })
    }
    let destination: string
    try {
      destination = await createHandoffDestination(
        this.ctx,
        record.sourceSessionId,
        view(record).target,
        record.requestedDestinationId,
        (id) => {
          authorize(record.sourceSessionId)
          if (!this.sameProfiles(record) || !this.sourceStillLocated(record, observedCwd, environmentId))
            throw changedSession()
          if (id) authorize(id)
        },
        {
          existingOnly: record.creationAttempted === true,
          ...(withCapacity && { withCapacity }),
          ...(record.destinationWorktree && { destinationWorktree: record.destinationWorktree }),
          beforeCreate: () => {
            record = this.store.writeHandoff({ ...record, creationAttempted: true })
          },
        },
      )
    } catch (error) {
      const worktreeUnavailable =
        record.destinationWorktree !== undefined &&
        (error instanceof HandoffWorktreeChanged ||
          (error instanceof HarnessError && error.code === 'WORKING_DIRECTORY_NOT_FOUND'))
      if (!(error instanceof UnlistedHandoffModel) && !worktreeUnavailable) throw error
      authorize(record.sourceSessionId)
      return this.store.writeHandoff({ ...record, phase: 'interrupted', document: record.excerpt ? '' : document })
    }
    if (record.excerpt) {
      await this.privateAudience(record.sourceSessionId, destination)
      authorize(record.sourceSessionId)
      using origin = await observeHandoffSession(this.ctx, SessionId(record.sourceSessionId))
      if (!(await unchangedExcerpt(origin, record.excerpt.sourceLength)) || !hasLocalToolHost(this.ctx, destination))
        throw changedSession()
      authorize(record.sourceSessionId)
    }
    authorize(destination)
    const ready = { ...record, destinationSessionId: destination, document }
    if (!this.sameProfiles(ready)) return this.store.writeHandoff({ ...ready, phase: 'interrupted' })
    return this.store.writeHandoff({ ...ready, phase: 'draft' })
  }

  private async destinationGone(id: string) {
    const target = SessionId(id)
    const registry = handoffWorkspaces(this.ctx)
    if (!registry) throw changedSession()
    if (registry.archivedSessionIds.includes(target)) return true
    const live = handoffSessions(this.ctx)
    if (live.get(target)) return false
    const storage = this.ctx.get('sessionPersistence', false)
    if (!storage) throw changedSession()
    const stored = await storage.stat(target)
    return registry.archivedSessionIds.includes(target) || (!stored && !live.get(target))
  }

  private async cancel(record: HandoffRecord, authorize: (id: string) => void) {
    if (record.phase !== 'summarizing' && record.phase !== 'draft') return record
    const agent =
      record.phase === 'summarizing' ? this.ctx.get('agents', false)?.get(SessionId(record.sourceSessionId)) : undefined
    const queued = agent && pending(agent, record.id, 'summary')
    let running = false
    if (agent && !queued) {
      // Commands are serialized per source. If the summary advances while its
      // receipt loads, recheck the new cut before recording a terminal state.
      // A continuously changing session must stay cancellable on a later attempt.
      for (let attempt = 0; ; attempt++) {
        using observed = await observeHandoffSession(this.ctx, agent.id)
        const tail = await readObservedEvents(observed, record.throughSeq + 1)
        authorize(record.sourceSessionId)
        if (currentHandoffAgent(this.ctx, agent, observed)) {
          running = handoffReceipt(tail, record.id, 'summary').active
          break
        }
        if (attempt > 0 || !currentHandoffAgent(this.ctx, agent)) throw changedSession()
      }
    }
    authorize(record.sourceSessionId)
    const cancelled = this.store.writeHandoff({
      ...record,
      phase: 'cancelled',
      document: '',
      instruction: '',
      allowHistory: false,
    })
    if (agent) {
      if (queued) agent.inbox.remove(queued.id)
      else if (running) agent.cancel({ kind: 'hook', reason: 'acp-handoff-cancelled' }, { keepInbox: true })
      await handoffSessions(this.ctx).flush(agent.session)
    }
    return cancelled
  }

  private checkedDelivery(record: HandoffRecord, inputBudget: number | undefined) {
    const delivery = deliveryPrompt(record)
    if (inputBudget !== undefined && Buffer.byteLength(delivery) > inputBudget) {
      // Send can beat the editor's debounced save. Persist edits without consent.
      const saved = this.store.writeHandoff({ ...record, allowHistory: false })
      throw new RemoteError('dsh-acp/handoff-budget', 'Shorten the handoff document or the current request.', {
        revision: saved.revision,
      })
    }
    return delivery
  }

  private async send(record: HandoffRecord, authorize: (id: string) => void, principal?: Principal, returning = false) {
    if (!record.document.trim()) throw invalid()
    const checkpoint = await this.verifySwitch(record, authorize)
    const parent =
      checkpoint ??
      (returning && record.returnOf ? this.store.readHandoff(record.sourceSessionId, record.returnOf) : undefined)
    if (returning) {
      if (
        !parent ||
        (!checkpoint && parent.destinationSessionId !== record.sourceSessionId) ||
        record.destinationSessionId ||
        record.creationAttempted ||
        record.allowHistory ||
        (!checkpoint &&
          (parent.target.provider !== record.sourceProvider || parent.target.model !== record.sourceModel))
      )
        throw changedSession()
      authorize(parent.sourceSessionId)
      if (!(await this.eligibleReturn(parent, view(record).target))) throw changedSession()
    }
    if (!returning && record.excerpt && !record.destinationSessionId) {
      // Never persist history consent in an intermediate creation receipt.
      const { allowHistory } = record
      using origin = await observeHandoffSession(this.ctx, SessionId(record.sourceSessionId))
      if (
        !(await unchangedExcerpt(origin, record.excerpt.sourceLength)) ||
        !hasLocalToolHost(this.ctx, record.sourceSessionId, origin.data)
      )
        throw changedSession()
      const location = await observedLocation(this.ctx, origin)
      authorize(record.sourceSessionId)
      if (Number(origin.data.seq) !== observedLength(origin)) throw changedSession()
      const ready = await this.createDraft(
        { ...record, allowHistory: false },
        authorize,
        record.document,
        location.cwd,
        location.environmentId,
        (window) => {
          authorize(record.sourceSessionId)
          this.checkedDelivery(record, handoffInputBudget(window))
        },
      )
      if (ready.phase !== 'draft') return ready
      record = { ...ready, allowHistory }
    }
    const id = parent?.sourceSessionId ?? record.destinationSessionId
    if (!id) throw invalid()
    const requireProfiles = () => {
      if (!this.sameProfiles(record))
        throw new RemoteError(
          'session/model-unavailable',
          'The Agent configuration changed. Select the destination again.',
          { provider: record.target.provider, model: record.target.model },
        )
    }
    requireProfiles()
    const agent = await mainAgent(this.ctx, id)
    const target = view(record).target
    if (agent.status !== 'idle') throw changedSession()
    return agent.runMaintenance(async (signal) => {
      let inputBudget: number | undefined
      await checkHandoffModel(this.ctx, target, (window) => {
        inputBudget = handoffInputBudget(window)
      })
      // A checkout may have disappeared while the draft was open. DSH recovers its own
      // directory on ensure; never deliver the document to that replacement directory.
      const directories = this.ctx.get('workingDirectory', false)
      if (record.destinationWorktree && !directories) throw changedSession()
      const verifiedWorktree = parent
        ? record.destinationWorktree
        : record.destinationWorktree && (await directories!.ensure(agent, signal))
      using origin = await observeHandoffSession(this.ctx, SessionId(record.sourceSessionId), signal)
      const sourceLocation = await observedLocation(this.ctx, origin)
      using observed = await observeHandoffSession(this.ctx, agent.id, signal)
      const events = parent ? [] : await readObservedEvents(observed)
      if (record.excerpt) {
        await this.verifySwitch(record, authorize)
        await this.privateAudience(record.sourceSessionId, id)
        if (!(await unchangedExcerpt(origin, record.excerpt.sourceLength))) throw changedSession()
      }
      if (parent && (!parent.excerpt || !(await unchangedExcerpt(observed, parent.excerpt.sourceLength))))
        throw changedSession()
      const current = agent.model.current()
      requireProfiles()
      signal.throwIfAborted()
      authorize(record.sourceSessionId)
      authorize(id)
      if (
        !currentHandoffAgent(this.ctx, agent, observed) ||
        origin.header.id !== record.sourceSessionId ||
        Number(origin.data.seq) !== observedLength(origin)
      )
        throw changedSession()
      if (
        !hasLocalToolHost(this.ctx, agent.session) ||
        !hasLocalToolHost(this.ctx, record.sourceSessionId, origin.data)
      ) {
        // Send may beat the editor's debounced save. Keep the exact edits
        // in the current draft without queuing a message or granting history.
        this.store.writeHandoff({ ...record, allowHistory: false })
        throw new RemoteError('session/agent-busy', transferHostError(this.ctx).message, {
          reason: 'HANDOFF_EXECUTION_HOST',
        })
      }
      if (
        parent &&
        (this.returnSource(parent, target, observedLength(observed)) !== agent ||
          this.store.readHandoff(parent.sourceSessionId, parent.id)?.revision !== parent.revision ||
          this.store.readHandoff(record.sourceSessionId)?.id !== record.id ||
          !sameTransferLocation(
            transferLocation(this.ctx, agent.session, 'execution'),
            executionLocation(handoffPlacement(record), record.sourceExecutionCwd),
          ))
      )
        throw changedSession()
      if (verifiedWorktree !== record.destinationWorktree)
        return this.store.writeHandoff({ ...record, phase: 'interrupted', allowHistory: false })
      const launchScope = executionLocation(handoffPlacement(record), record.destinationWorktree)
      if (
        !this.sourceStillLocated(record, sourceLocation.cwd, sourceLocation.environmentId) ||
        !sameTransferLocation(transferLocation(this.ctx, agent.session, 'execution'), launchScope) ||
        !handoffInboxReady(agent, record.destinationWorktree !== undefined) ||
        current?.provider !== target.provider ||
        current.model !== target.model ||
        current.reasoningEffort !== target.reasoningEffort ||
        events.some((e) => e.type === 'turn/start')
      )
        throw changedSession()
      if (!this.historyEnabled()) record = { ...record, allowHistory: false }
      const delivery = this.checkedDelivery(record, inputBudget)
      // This decision is committed before the real first input. A crash between the two leaves a
      // visible interrupted operation; an unknown delivery must never be billed a second time.
      const queued = this.store.writeHandoff({
        ...record,
        ...(record.inline && parent && { requestedDestinationId: id }),
        destinationSessionId: id,
        phase: 'queued',
      })
      agent.followup(
        createUserMessage({
          source: {
            kind: 'acp-handoff',
            part: 'delivery',
            operationId: record.id,
            automatic: true,
            ...(record.inline && {
              switchInput: record.instruction,
              switchNotice: {
                fromProvider: record.sourceProvider,
                fromModel: record.sourceModel,
                toProvider: record.target.provider,
                toModel: record.target.model,
                ...(record.excerpt &&
                  (record.excerpt.omitted > 0 || record.excerpt.clipped) && { truncated: true as const }),
                ...(parent && { returned: true as const }),
              },
            }),
            launchIdentity: record.targetIdentity,
            launchScope,
            ...(principal && { principal }),
          },
          content: [{ type: 'text', text: delivery }],
        }),
      )
      await handoffSessions(this.ctx).flush(agent.session)
      // Prepare scoped history while maintenance still holds the destination's first step.
      if (queued.allowHistory) {
        try {
          await this.ctx.parallel('dsh-acp/handoff-delivered', agent, signal)
        } catch {
          this.ctx.logger.warn('Cannot prepare the handoff history tool for the destination.')
        }
      }
      return queued
    })
  }

  /** Verify delivery even when a restored destination currently uses another provider. */
  async historyCandidateFor(destinationId: string) {
    if (this.closed || !this.historyEnabled()) return undefined
    const record = this.store.readHandoff(destinationId, undefined, true)
    if (
      !record?.allowHistory ||
      record.automatic ||
      record.destinationSessionId !== destinationId ||
      !this.sameProfiles(record) ||
      (record.phase !== 'queued' && record.phase !== 'completed')
    )
      return undefined
    const agent = this.ctx.get('agents', false)?.get(SessionId(destinationId))
    if (!agent) return undefined
    if (record.phase === 'queued') {
      using observed = await observeHandoffSession(this.ctx, agent.id)
      const events = await readObservedEvents(observed)
      if (observed.header.id !== agent.id || !handoffReceipt(events, record.id, 'delivery').accepted) return undefined
    }
    const { id, revision } = record
    return {
      grant: {
        sourceSessionId: record.sourceSessionId,
        sourceCwd: record.sourceCwd,
        ...(record.environmentKey && { environmentKey: record.environmentKey }),
        ...(record.destinationWorktree && { destinationWorktree: record.destinationWorktree }),
        ...(record.sourceExecutionCwd && { sourceExecutionCwd: record.sourceExecutionCwd }),
        throughSeq: record.throughSeq,
        ...(record.workspaceId && { workspaceId: record.workspaceId }),
      },
      // The delivery receipt is durable. Check everything that can change before
      // reusing it, including a revised/withdrawn grant and a replaced Agent CLI.
      isCurrent: () => {
        if (this.closed || !this.historyEnabled() || this.ctx.get('agents', false)?.get(agent.id) !== agent)
          return false
        const current = this.store.readHandoff(destinationId, undefined, true)
        const selection = agent.model.current()
        return (
          current?.id === id &&
          current.revision === revision &&
          selection?.provider === current.target.provider &&
          selection.model === current.target.model &&
          this.sameProfiles(current)
        )
      },
    }
  }

  async historyFor(destinationId: string) {
    const candidate = await this.historyCandidateFor(destinationId)
    return candidate?.isCurrent() ? candidate.grant : undefined
  }
}
