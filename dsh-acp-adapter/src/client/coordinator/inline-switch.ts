import type { InputState } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { AcpHandoffView } from '../../contract/handoff.ts'
import type { AcpLocaleKey } from '../ui/locales.ts'
import type { SessionHandoffClient } from './session-handoff.ts'

export const MAX_INLINE_SWITCH_INSTRUCTION_LENGTH = 32768

export interface InlineSwitchSessionState {
  readonly recordId: string | null
  readonly sending: boolean
  readonly busy: boolean
  readonly unconfirmed: boolean
  readonly conflict: boolean
  readonly error: AcpLocaleKey | undefined
  readonly notice: AcpLocaleKey | undefined
}

export const IDLE_INLINE_SWITCH_STATE: InlineSwitchSessionState = {
  recordId: null,
  sending: false,
  busy: false,
  unconfirmed: false,
  conflict: false,
  error: undefined,
  notice: undefined,
}

export function handoffErrorKey(error: unknown): AcpLocaleKey {
  const code = error instanceof Error && 'code' in error ? error.code : undefined
  if (code === 'dsh-acp/handoff-budget') return 'handoffTooLong'
  if (code === 'session/model-unavailable') return 'handoffTargetUnavailable'
  if (code === 'session/agent-busy') {
    const details = error instanceof Error && 'details' in error ? error.details : undefined
    const reason = details && typeof details === 'object' && 'reason' in details ? details.reason : undefined
    if (reason === 'HANDOFF_EXECUTION_HOST') return 'handoffExecutionHost'
    return reason === 'HANDOFF_STALE_DRAFT' ? 'handoffDraftChanged' : 'handoffSessionChanged'
  }
  if (code === 'dsh-acp/user-rejected' || code === 'remote-access/denied') return 'handoffForbidden'
  return 'handoffCheckStatus'
}

interface SessionEntry {
  recordId: string
  revision: number
  sending: boolean
  busy: boolean
  submitting: boolean
  unconfirmed: boolean
  conflict: boolean
  error: AcpLocaleKey | undefined
  notice: AcpLocaleKey | undefined
  sentDraft?: string | undefined
  clearDraft?: (() => void) | undefined
  snapshot: InlineSwitchSessionState
}

function buildSnapshot(entry: SessionEntry): InlineSwitchSessionState {
  return {
    recordId: entry.recordId,
    sending: entry.sending,
    busy: entry.busy,
    unconfirmed: entry.unconfirmed,
    conflict: entry.conflict,
    error: entry.error,
    notice: entry.notice,
  }
}

/**
 * Coordinates inline Agent/model switching directly through DSH's native
 * composer bar (`conversation.composer.bar`), keeping the user's draft in
 * place until the Host confirms acceptance of the switch delivery.
 */
export class InlineSwitchController {
  private readonly entries = new Map<string, SessionEntry>()
  private readonly nativeComposers = new Map<string, number>()
  private readonly listeners = new Set<() => void>()
  private readonly nativeComposerListeners = new Set<() => void>()
  private readonly unsubscribeHandoffs: () => void
  private disposed = false

  constructor(private readonly handoffs: SessionHandoffClient) {
    this.unsubscribeHandoffs = this.handoffs.subscribe(() => this.reconcileFromHandoffs())
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  readonly subscribeNativeComposers = (listener: () => void): (() => void) => {
    this.nativeComposerListeners.add(listener)
    return () => {
      this.nativeComposerListeners.delete(listener)
    }
  }

  registerNativeComposer(sessionId: string): () => void {
    const previous = this.nativeComposers.get(sessionId) ?? 0
    this.nativeComposers.set(sessionId, previous + 1)
    if (previous === 0) this.emitNativeComposers()
    let released = false
    return () => {
      if (released) return
      released = true
      const current = this.nativeComposers.get(sessionId) ?? 0
      if (current <= 1) {
        this.nativeComposers.delete(sessionId)
        this.emitNativeComposers()
      } else {
        this.nativeComposers.set(sessionId, current - 1)
      }
    }
  }

  hasNativeComposer(sessionId: string): boolean {
    return (this.nativeComposers.get(sessionId) ?? 0) > 0
  }

  activeDraft(sessionId: string): AcpHandoffView | undefined {
    const record = this.handoffs.get(sessionId)
    if (
      !record ||
      !record.inline ||
      !record.excerpt ||
      record.sourceSessionId !== sessionId ||
      record.phase !== 'draft'
    )
      return undefined
    return record
  }

  stateOf(sessionId: string): InlineSwitchSessionState {
    const record = this.activeDraft(sessionId)
    if (!record) return IDLE_INLINE_SWITCH_STATE
    const entry = this.entries.get(sessionId)
    if (!entry || entry.recordId !== record.id) return IDLE_INLINE_SWITCH_STATE
    return entry.snapshot
  }

  isBusy(sessionId: string): boolean {
    const state = this.stateOf(sessionId)
    return state.sending || state.busy || state.unconfirmed
  }

  clearNotice(sessionId: string): void {
    const entry = this.entries.get(sessionId)
    if (!entry || entry.notice === undefined) return
    entry.notice = undefined
    this.publishEntry(entry)
  }

  handleEscape(sessionId: string, snapshot: Pick<InputState, 'draft' | 'attachmentIds'>): boolean {
    const record = this.activeDraft(sessionId)
    if (!record) return false
    const state = this.stateOf(sessionId)
    if (state.busy || state.unconfirmed || state.conflict) return false
    if (snapshot.draft !== '' || snapshot.attachmentIds.length > 0) return false
    void this.cancel(sessionId)
    return true
  }

  async submitFromNative(
    sessionId: string,
    snapshot: Pick<InputState, 'draft' | 'attachmentIds' | 'phase'>,
    clearNativeDraft: () => void,
  ): Promise<void> {
    if (this.disposed) return
    const record = this.activeDraft(sessionId)
    if (!record) return
    const entry = this.ensureEntry(sessionId, record)
    if (entry.submitting || entry.busy || entry.unconfirmed || entry.conflict) return

    if (snapshot.attachmentIds.length > 0) {
      entry.notice = 'switchTextOnly'
      this.publishEntry(entry)
      return
    }
    if (snapshot.phase === 'claimed' || snapshot.draft.trimStart().startsWith('/')) {
      entry.notice = 'switchPlainTextOnly'
      this.publishEntry(entry)
      return
    }
    if (!snapshot.draft.trim()) return
    if (snapshot.draft.length > MAX_INLINE_SWITCH_INSTRUCTION_LENGTH) {
      entry.notice = undefined
      entry.error = 'handoffTooLong'
      this.publishEntry(entry)
      return
    }

    entry.submitting = true
    entry.busy = true
    entry.sending = true
    entry.notice = undefined
    entry.error = undefined
    entry.sentDraft = snapshot.draft
    entry.clearDraft = clearNativeDraft
    this.publishEntry(entry)

    const rev = { current: entry.revision }
    try {
      await this.handoffs.change(
        sessionId,
        {
          kind: record.canReturn ? 'return' : 'send',
          id: record.id,
          revision: rev.current,
          document: record.document,
          instruction: snapshot.draft,
          allowHistory: false,
        },
        rev,
      )
      entry.revision = rev.current
      const latest = this.handoffs.get(sessionId)
      if (latest?.id === record.id && (latest.phase === 'queued' || latest.phase === 'completed')) {
        try {
          clearNativeDraft()
        } catch {
          // Source composer may already have detached during destination navigation.
        }
        this.entries.delete(sessionId)
        this.emit()
        return
      }
    } catch (error) {
      const reachable = await this.checkReachable(sessionId)
      if (this.disposed || this.entries.get(sessionId) !== entry) return
      if (!reachable) {
        entry.unconfirmed = true
        entry.error = 'handoffCheckStatus'
        this.publishEntry(entry)
        return
      }
      const latest = this.handoffs.get(sessionId)
      if (!latest || latest.id !== record.id || latest.phase !== 'draft') {
        if (
          latest?.id === record.id &&
          (latest.phase === 'queued' || latest.phase === 'completed') &&
          latest.instruction === snapshot.draft
        ) {
          try {
            clearNativeDraft()
          } catch {
            // Source composer may already have detached.
          }
        }
        this.entries.delete(sessionId)
        this.emit()
        return
      }
      const key = handoffErrorKey(error)
      if (key === 'handoffTooLong' && error instanceof Error && 'details' in error) {
        const details = error.details
        if (details && typeof details === 'object' && 'revision' in details && typeof details.revision === 'number') {
          entry.revision = details.revision
        }
      }
      if (key === 'handoffDraftChanged' || latest.revision > entry.revision) {
        entry.conflict = true
        entry.error = 'handoffDraftChanged'
      } else {
        entry.error = key
      }
      this.publishEntry(entry)
    } finally {
      entry.submitting = false
      entry.busy = false
      entry.sending = false
      if (this.entries.get(sessionId) === entry) this.publishEntry(entry)
    }
  }

  async cancel(sessionId: string, afterCancel?: () => void): Promise<boolean> {
    if (this.disposed) return false
    const record = this.activeDraft(sessionId)
    if (!record) return false
    const entry = this.ensureEntry(sessionId, record)
    if (entry.submitting || entry.busy || entry.unconfirmed || entry.conflict) return false

    entry.submitting = true
    entry.busy = true
    entry.error = undefined
    entry.notice = undefined
    this.publishEntry(entry)

    const rev = { current: entry.revision }
    try {
      await this.handoffs.change(sessionId, { kind: 'cancel', id: record.id, revision: rev.current }, rev)
      entry.revision = rev.current
      if (this.handoffs.get(sessionId)?.phase === 'cancelled') {
        this.entries.delete(sessionId)
        this.emit()
        afterCancel?.()
        return true
      }
      return false
    } catch (error) {
      const reachable = await this.checkReachable(sessionId)
      if (this.disposed || this.entries.get(sessionId) !== entry) return false
      if (!reachable) {
        entry.unconfirmed = true
        entry.error = 'handoffCheckStatus'
      } else {
        const latest = this.handoffs.get(sessionId)
        if (!latest || latest.id !== record.id || latest.phase !== 'draft') {
          this.entries.delete(sessionId)
          this.emit()
          return latest?.id === record.id && latest.phase === 'cancelled'
        }
        const key = handoffErrorKey(error)
        if (key === 'handoffDraftChanged' || latest.revision > entry.revision) {
          entry.conflict = true
          entry.error = 'handoffDraftChanged'
        } else {
          entry.error = key
        }
      }
      this.publishEntry(entry)
      return false
    } finally {
      entry.submitting = false
      entry.busy = false
      if (this.entries.get(sessionId) === entry) this.publishEntry(entry)
    }
  }

  async reload(sessionId: string): Promise<void> {
    if (this.disposed) return
    const record = this.activeDraft(sessionId)
    if (!record) return
    const entry = this.ensureEntry(sessionId, record)
    if (entry.busy) return

    entry.busy = true
    this.publishEntry(entry)
    try {
      await this.handoffs.refresh(sessionId)
      if (this.disposed || this.entries.get(sessionId) !== entry) return
      const saved = this.handoffs.get(sessionId)
      if (!saved || saved.id !== entry.recordId || saved.phase !== 'draft') {
        if (
          entry.unconfirmed &&
          entry.sentDraft !== undefined &&
          saved?.id === entry.recordId &&
          (saved.phase === 'queued' || saved.phase === 'completed') &&
          saved.instruction === entry.sentDraft
        ) {
          try {
            entry.clearDraft?.()
          } catch {
            // Source composer may already have detached.
          }
        }
        this.entries.delete(sessionId)
        this.emit()
        return
      }
      if (entry.unconfirmed && saved.revision > entry.revision) {
        entry.unconfirmed = false
        entry.conflict = true
        entry.error = 'handoffDraftChanged'
        this.publishEntry(entry)
        return
      }
      entry.revision = saved.revision
      entry.unconfirmed = false
      entry.conflict = false
      entry.error = undefined
      entry.notice = undefined
      entry.sentDraft = undefined
      entry.clearDraft = undefined
      this.publishEntry(entry)
    } catch (error) {
      if (this.disposed || this.entries.get(sessionId) !== entry) return
      entry.error = handoffErrorKey(error)
      this.publishEntry(entry)
    } finally {
      entry.busy = false
      if (this.entries.get(sessionId) === entry) this.publishEntry(entry)
    }
  }

  dispose(): void {
    this.disposed = true
    this.unsubscribeHandoffs()
    this.entries.clear()
    this.nativeComposers.clear()
    this.listeners.clear()
    this.nativeComposerListeners.clear()
  }

  private ensureEntry(sessionId: string, record: AcpHandoffView): SessionEntry {
    const existing = this.entries.get(sessionId)
    if (existing && existing.recordId === record.id) return existing
    const entry: SessionEntry = {
      recordId: record.id,
      revision: record.revision,
      sending: false,
      busy: false,
      submitting: false,
      unconfirmed: false,
      conflict: false,
      error: undefined,
      notice: undefined,
      snapshot: IDLE_INLINE_SWITCH_STATE,
    }
    entry.snapshot = buildSnapshot(entry)
    this.entries.set(sessionId, entry)
    return entry
  }

  private async checkReachable(sessionId: string): Promise<boolean> {
    try {
      await this.handoffs.refresh(sessionId)
      return true
    } catch {
      return false
    }
  }

  private reconcileFromHandoffs(): void {
    if (this.disposed) return
    let changed = false
    for (const [sessionId, entry] of [...this.entries]) {
      const current = this.handoffs.get(sessionId)
      if (!current || current.id !== entry.recordId || current.phase !== 'draft') {
        if (
          entry.unconfirmed &&
          entry.sentDraft !== undefined &&
          current?.id === entry.recordId &&
          (current.phase === 'queued' || current.phase === 'completed') &&
          current.instruction === entry.sentDraft
        ) {
          try {
            entry.clearDraft?.()
          } catch {
            // Source composer may already have detached.
          }
        }
        this.entries.delete(sessionId)
        changed = true
        continue
      }
      if (!entry.submitting && !entry.busy && current.revision > entry.revision && !entry.conflict) {
        entry.conflict = true
        entry.error = 'handoffDraftChanged'
        entry.snapshot = buildSnapshot(entry)
        changed = true
      }
    }
    if (changed) this.emit()
  }

  private publishEntry(entry: SessionEntry): void {
    entry.snapshot = buildSnapshot(entry)
    this.emit()
  }

  private emit(): void {
    for (const listener of this.listeners) listener()
  }

  private emitNativeComposers(): void {
    for (const listener of this.nativeComposerListeners) listener()
  }
}
