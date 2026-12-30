import type { CrossBackendCoordinator } from '../coordinator/cross-backend-coordinator.ts'
import { retainsConversation } from '../coordinator/native-session-navigation.ts'
import {
  createElement as h,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ChangeEvent,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import { Button, isBehindModal, writeClipboard } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { DisplayCatalog } from '../coordinator/composer-catalog.ts'
import type { SnapshotSelectorHook } from '@deepseek-ai/dsh-client-store'
import { acpAgentIdFromRoute } from '../../contract/agent-config.ts'
import { includesRoute, type UseRouteOwnership } from '../data/managed-routes.ts'
import { iconProfiles, profileIcon } from './AgentIcon.ts'
import { crossBackendSelectionLabel } from './CrossBackendModal.ts'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { useSessionActionAccess, type SessionAccessSource } from './session-action-access.ts'
import type { AcpHandoffView } from '../../contract/handoff.ts'
import {
  copyableHandoff,
  savedHandoffRevision,
  draftOwner,
  type HandoffFields,
  type SessionHandoffClient,
} from '../coordinator/session-handoff.ts'
import { handoffErrorKey, type InlineSwitchController } from '../coordinator/inline-switch.ts'
import type { AcpScopeSnapshot } from '../data/logic.ts'
import type { AcpLocaleKey } from './locales.ts'
import { ScopedModal } from './ScopedModal.ts'
import css from './SessionHandoff.module.css'

type HandoffProps = PropsLocale<'acpActivity'> & {
  client: SessionHandoffClient
  sessionId: string
}

function useRecord(client: SessionHandoffClient, sessionId: string) {
  return useSyncExternalStore(client.subscribe, () => client.get(sessionId))
}

function errorKey(error: unknown): AcpLocaleKey {
  return handoffErrorKey(error)
}

function DiscardDraft({
  t,
  disabled,
  onDiscard,
  revision,
  editing,
  conflictNotice,
}: Pick<HandoffProps, 't'> & {
  disabled: boolean
  onDiscard(revision: number): void
  revision: number
  editing?: boolean
  conflictNotice?: RefObject<HTMLDivElement | null>
}) {
  const [confirming, setConfirming] = useState<number>()
  const close = () => setConfirming(undefined)
  useLayoutEffect(() => {
    if (confirming === undefined || !disabled) return
    setConfirming(undefined)
    // The disabled trigger cannot receive return focus. Show both Load and Copy without activating either.
    const notice = conflictNotice?.current
    if (!notice || isBehindModal(notice) || notice.ownerDocument.activeElement !== notice.ownerDocument.body) return
    notice.focus({ preventScroll: true })
    notice.scrollIntoView({ block: 'center' })
  }, [confirming, disabled, conflictNotice])
  return h(
    'div',
    { className: css.discard },
    h(
      Button,
      {
        type: 'button',
        variant: 'ghost',
        size: editing ? 'md' : 'sm',
        disabled,
        onClick: () => setConfirming(revision),
      },
      t('handoffDiscard'),
    ),
    h(ScopedModal, {
      open: confirming !== undefined && !disabled,
      onClose: close,
      closeLabel: t('crossBackendCancel'),
      title: t('handoffDiscardTitle'),
      description: t('handoffDiscardHint'),
      className: css.confirm!,
      footer: h(
        'div',
        { className: css.actions, 'data-paired': true },
        h(
          Button,
          { variant: 'outline', ...{ 'data-modal-autofocus': '' }, onClick: close },
          t(editing ? 'handoffKeep' : 'handoffKeepDraft'),
        ),
        h(
          Button,
          {
            variant: 'primary',
            disabled,
            onClick: () => {
              if (confirming === undefined) return
              close()
              onDiscard(confirming)
            },
          },
          t('handoffDiscard'),
        ),
      ),
    }),
  )
}

// A missing grant or unavailable excerpt must never open a fallback dialog
// or submit the original draft. Keep recovery next to the affected composer.
export function SwitchRecovery({
  coordinator,
  sessionId,
  useAccess,
  language,
  t,
}: PropsLocale<'acpActivity'> &
  PropsRuntime<'conversation.input.dock'> & {
    coordinator: CrossBackendCoordinator
    language(): 'zh' | 'en'
  }): ReactNode {
  const snapshot = useSyncExternalStore(
    (listener) => coordinator.subscribe(listener),
    () => coordinator.getSnapshot(),
  )
  const pending =
    snapshot.pending?.inline && snapshot.pending.ticket.sourceSessionId === sessionId
      ? snapshot.pending
      : (snapshot.inlineRecoveries ?? []).find((item) => item.inline && item.ticket.sourceSessionId === sessionId)
  const allowed = useAccess('dshAcp/handoff')
  if (!pending || pending.busy || (allowed && !pending.handoffError)) return null
  const key = pending.ticket.key
  return h(
    'div',
    { className: css.dock, 'data-acp-switch-recovery': '' },
    h('span', { role: 'alert', className: css.error }, t(allowed ? pending.handoffError! : 'handoffForbidden')),
    allowed &&
      h(
        Button,
        { size: 'sm', onClick: () => void coordinator.beginHandoff(key, language(), 'excerpt', true) },
        t('activity.retry'),
      ),
    h(Button, { size: 'sm', variant: 'outline', onClick: () => coordinator.showOptions(key) }, t('switchOptions')),
    h(Button, { size: 'sm', variant: 'outline', onClick: () => void coordinator.cancel(key) }, t('crossBackendCancel')),
  )
}

// Compact inline-switch status strip docked directly above DSH's native InputBar.
export function SwitchDock({
  client,
  inlineSwitch,
  sessionId,
  useAccess,
  useSessionRetainInfo,
  access,
  modelCatalog,
  profileName,
  useAgentSettings,
  useRouteOwnership,
  t,
}: HandoffProps &
  PropsRuntime<'conversation.input.dock'> & {
    inlineSwitch: InlineSwitchController
    access: SessionAccessSource
    modelCatalog: DisplayCatalog
    profileName(provider: string): string | undefined
    useAgentSettings: SnapshotSelectorHook<AcpScopeSnapshot>
    useRouteOwnership: UseRouteOwnership
  }): ReactNode {
  const main = useSessionRetainInfo(retainsConversation)
  const canRead = useAccess('dshAcp/handoff')
  const record = useRecord(client, sessionId)
  const readable = useSessionActionAccess(access, [sessionId], 'session/events')
  const hasNative = useSyncExternalStore(inlineSwitch.subscribeNativeComposers, () =>
    inlineSwitch.hasNativeComposer(sessionId),
  )
  const state = useSyncExternalStore(inlineSwitch.subscribe, () => inlineSwitch.stateOf(sessionId))
  const catalog = useSyncExternalStore(modelCatalog.subscribe, modelCatalog.getSnapshot) ?? null
  const active =
    main &&
    canRead &&
    readable.allows(sessionId) &&
    hasNative &&
    record?.inline === true &&
    record.excerpt !== undefined &&
    record.sourceSessionId === sessionId &&
    record.phase === 'draft'
  const targetProvider = active && record ? record.target.provider : ''
  const managed = useRouteOwnership(
    (routes) => Boolean(targetProvider) && includesRoute(routes.providers, targetProvider),
  )
  const id = managed ? acpAgentIdFromRoute(targetProvider) : undefined
  const profile = useAgentSettings((snapshot) => (id ? iconProfiles(snapshot)?.[id] : undefined))
  if (!active || !record || !record.excerpt) return null
  const targetName = crossBackendSelectionLabel(record.target, catalog, profileName(record.target.provider), t)
  const options = client.options.get(record.id)
  const issue = state.unconfirmed
    ? 'handoffCheckStatus'
    : state.conflict
      ? 'handoffDraftChanged'
      : (state.error ?? state.notice)
  const showReload =
    state.unconfirmed || state.conflict || (state.error !== undefined && state.error !== 'handoffTooLong')
  const statusLabel = state.sending ? t('handoffSending') : undefined
  return h(
    'div',
    { className: css.switchBar, 'data-acp-switch': '' },
    h(
      'div',
      { className: css.switchRow },
      h(
        'div',
        { className: css.switchTarget },
        h('strong', null, id && profileIcon(id, profile, 16), targetName),
        statusLabel && h('span', { role: 'status', className: css.switchStatus }, statusLabel),
      ),
      h(
        'div',
        { className: css.switchControls },
        options &&
          h(
            Button,
            {
              type: 'button',
              size: 'sm',
              variant: 'outline',
              disabled: state.busy || state.unconfirmed || state.conflict,
              onClick: () => void inlineSwitch.cancel(sessionId, options),
            },
            t('switchOptions'),
          ),
        h(
          Button,
          {
            type: 'button',
            size: 'sm',
            variant: 'outline',
            disabled: state.busy || state.unconfirmed || state.conflict,
            onClick: () => void inlineSwitch.cancel(sessionId),
          },
          t('cancel'),
        ),
      ),
    ),
    h(
      'details',
      { className: css.context },
      h('summary', null, t(record.canReturn ? 'switchDelta' : 'switchContext', { count: record.excerpt.included })),
      h('pre', null, record.document),
    ),
    issue &&
      h(
        'div',
        { role: 'alert', className: css.error },
        t(issue),
        showReload &&
          h(
            Button,
            {
              type: 'button',
              size: 'sm',
              disabled: state.busy,
              onClick: () => void inlineSwitch.reload(sessionId),
            },
            t(state.unconfirmed ? 'handoffVerifyStatus' : 'handoffReload'),
          ),
      ),
  )
}

export function HandoffDock({
  client,
  sessionId,
  useAccess,
  useSessionRetainInfo,
  openSession,
  useSessions,
  access,
  t,
}: HandoffProps &
  PropsRuntime<'conversation.input.dock'> & { access: SessionAccessSource; openSession(id: string): void }): ReactNode {
  const main = useSessionRetainInfo(retainsConversation)
  const canRead = useAccess('dshAcp/handoff')
  const record = useRecord(client, sessionId)
  const endpoints = record?.destinationSessionId ? [record.sourceSessionId, record.destinationSessionId] : [sessionId]
  const readable = useSessionActionAccess(access, endpoints, 'session/events')
  const allowed = canRead && endpoints.every((id) => readable.allows(id))
  const draftTarget =
    record?.sourceSessionId === sessionId && record.phase === 'draft' && !record.inline
      ? record.destinationSessionId
      : null
  const follow = useSessionActionAccess(access, draftTarget ? [draftTarget] : [], 'session/follow')
  const connection = useSyncExternalStore(client.subscribe, client.connectionVersion)
  const related = record?.sourceSessionId === sessionId ? record.destinationSessionId : record?.sourceSessionId
  const relatedListed = useSessions((state) => !!related && Boolean(state.byId[related as SessionId]))
  const [error, setError] = useState<AcpLocaleKey>()
  const [busy, setBusy] = useState(false)
  const [dismissed, setDismissed] = useState<string>()
  const phase = record?.phase
  const polling = phase === 'queued' || phase === 'summarizing'
  useEffect(() => {
    if (!allowed) {
      client.forget(sessionId)
      return
    }
    if (!main) return
    let current = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const refresh = async () => {
      try {
        await client.refresh(sessionId)
        if (current) setError(undefined)
      } catch (err) {
        if (current && client.get(sessionId)) setError(errorKey(err))
      } finally {
        if (current && polling)
          timer = setTimeout(() => {
            void refresh()
          }, 1200)
      }
    }
    const refocus = () => {
      if (document.visibilityState !== 'hidden') void client.refresh(sessionId).catch(() => {})
    }
    window.addEventListener('focus', refocus)
    void refresh()
    return () => {
      window.removeEventListener('focus', refocus)
      current = false
      clearTimeout(timer)
    }
  }, [client, sessionId, allowed, main, polling, connection, relatedListed])

  if (!main || !allowed || !record || phase === 'cancelled' || (phase === 'interrupted' && dismissed === record.id))
    return null
  const source = record.sourceSessionId === sessionId
  const act = async (action: () => Promise<void> | void) => {
    setBusy(true)
    try {
      await action()
      setError(undefined)
    } catch (err) {
      const key = errorKey(err)
      setError(key === 'handoffDraftChanged' && source ? 'handoffSourceDraftChanged' : key)
    } finally {
      setBusy(false)
    }
  }
  const cancel = (revision?: number) =>
    act(async () => {
      try {
        await client.change(sessionId, {
          kind: 'cancel',
          id: record.id,
          ...(revision === undefined ? {} : { revision }),
        })
      } catch (err) {
        await client.refresh(sessionId).catch(() => {})
        throw err
      }
    })
  if (phase === 'completed') return null
  if (phase === 'draft' && (!source || (record.excerpt && !draftTarget))) return null
  const status =
    phase === 'summarizing'
      ? 'handoffSummarizing'
      : phase === 'interrupted'
        ? 'handoffInterrupted'
        : phase === 'queued'
          ? 'handoffQueued'
          : source && phase === 'draft'
            ? 'handoffReady'
            : null
  return h(
    'div',
    { className: css.dock, 'data-acp-handoff': phase },
    status ? h('span', { role: 'status' }, t(status)) : null,
    source && phase === 'interrupted' && (record.document || record.instruction)
      ? h(
          'details',
          { className: css.retainedDocument },
          h('summary', null, t('handoffDocument')),
          record.document &&
            h('textarea', {
              className: css.document,
              rows: 4,
              'aria-label': t('handoffDocument'),
              value: record.document,
              readOnly: true,
            }),
          record.instruction &&
            h('textarea', {
              className: css.instruction,
              rows: 2,
              'aria-label': t('handoffTask'),
              value: record.instruction,
              readOnly: true,
            }),
        )
      : null,
    draftTarget &&
      follow.allows(draftTarget) &&
      h(
        Button,
        {
          variant: 'outline',
          size: 'sm',
          disabled: busy,
          onClick: () => {
            if (follow.allows(draftTarget)) openSession(draftTarget)
          },
        },
        t('handoffOpenDraft'),
      ),
    source && phase === 'draft'
      ? h(DiscardDraft, {
          key: record.id,
          t,
          disabled: busy,
          revision: record.revision,
          onDiscard: (revision) => {
            void cancel(revision)
          },
        })
      : phase === 'summarizing' || phase === 'interrupted'
        ? h(
            Button,
            {
              variant: 'outline',
              size: 'sm',
              disabled: busy,
              onClick: () => {
                if (phase === 'interrupted') setDismissed(record.id)
                else void cancel()
              },
            },
            t(phase === 'interrupted' ? 'crossBackendDismiss' : 'crossBackendCancel'),
          )
        : null,
    error && h('span', { role: 'alert', className: css.error }, t(error)),
  )
}

type EditorProps = HandoffProps & {
  language(): 'zh' | 'en'
  useAgentSettings: SnapshotSelectorHook<AcpScopeSnapshot>
  useRouteOwnership: UseRouteOwnership
  modelCatalog: DisplayCatalog
  profileName(provider: string): string | undefined
}

export function HandoffComposer(props: EditorProps): ReactNode {
  const record = useRecord(props.client, props.sessionId)
  if (!record || draftOwner(record) !== props.sessionId) return null
  return h(Draft, { ...props, record, key: record.id })
}

function Draft({
  client,
  sessionId,
  record,
  t,
  language,
  modelCatalog,
  profileName,
  useAgentSettings,
  useRouteOwnership,
}: EditorProps & { record: AcpHandoffView }): ReactNode {
  const catalog = useSyncExternalStore(modelCatalog.subscribe, modelCatalog.getSnapshot) ?? null
  const historyAvailable = useAgentSettings((state) =>
    state.status === 'ready' && state.value ? state.value.handoffHistoryTool !== false : !record.historyToolDisabled,
  )
  const historyId = useId()
  const managed = useRouteOwnership((routes) => includesRoute(routes.providers, record.target.provider))
  const id = managed ? acpAgentIdFromRoute(record.target.provider) : undefined
  const profile = useAgentSettings((state) => (id ? iconProfiles(state)?.[id] : undefined))
  const targetName = crossBackendSelectionLabel(record.target, catalog, profileName(record.target.provider), t)
  // A saved draft can predate explicit history consent or come from a different window.
  const [fields, setFields] = useState<HandoffFields>(() => ({
    document: record.document,
    instruction: record.instruction,
    allowHistory: false,
  }))
  const [manual, setManual] = useState(false)
  const [copy, setCopy] = useState<{ fields: HandoffFields; ok: boolean }>()
  const pending = useRef<HandoffFields | null>(null)
  const revision = useRef(record.revision)
  const alive = useRef(true)
  const [dirty, setDirty] = useState(false)
  const [sending, setSending] = useState(false)
  const [unconfirmed, setUnconfirmed] = useState(false)
  const saving = useRef<HandoffFields | null>(null)
  const [busy, setBusy] = useState(false)
  const submitting = useRef(false)
  const [error, setError] = useState<AcpLocaleKey>()
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const closed = record.phase !== 'draft'
  const conflict = error === 'handoffDraftChanged' || (!busy && record.revision > revision.current)
  const conflictNotice = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!historyAvailable)
      setFields((current) => (current.allowHistory ? { ...current, allowHistory: false } : current))
  }, [historyAvailable])
  const save = async () => {
    clearTimeout(timer.current)
    const edits = pending.current
    if (!edits) return true
    const latest = client.get(sessionId)
    if (
      submitting.current ||
      saving.current === edits ||
      latest?.id !== record.id ||
      latest.phase !== 'draft' ||
      latest.revision > revision.current
    )
      return false
    saving.current = edits
    if (alive.current) setError(undefined)
    try {
      await client.change(
        sessionId,
        {
          kind: 'save',
          id: record.id,
          revision: revision.current,
          ...edits,
          allowHistory: false,
        },
        revision,
      )
      if (client.get(sessionId)?.phase !== 'draft') return false
      if (pending.current === edits) {
        pending.current = null
        if (alive.current) setDirty(false)
      }
      return true
    } catch (err) {
      if (alive.current && pending.current === edits && !submitting.current)
        setError(errorKey(err) === 'handoffDraftChanged' ? 'handoffDraftChanged' : 'handoffSaveFailed')
      return false
    } finally {
      if (saving.current === edits) saving.current = null
    }
  }
  useEffect(() => {
    alive.current = true
    client.watchEditor(record.id, revision, pending)
    return () => {
      alive.current = false
      client.closeEditor(revision)
      const saved = client.get(sessionId)
      if (saved?.id === record.id && saved.phase === 'draft') void save()
      else clearTimeout(timer.current)
    }
  }, [client, sessionId, record.id])
  function edit(changes: Partial<HandoffFields>) {
    // Removing a detail from the brief must not silently leave it available via history.
    const next = { ...fields, ...changes, allowHistory: changes.allowHistory ?? false }
    setFields(next)
    if (changes.allowHistory !== undefined) return
    pending.current = next
    setDirty(true)
    clearTimeout(timer.current)
    if (!conflict && !unconfirmed) timer.current = setTimeout(save, 350)
  }
  const check = async () => {
    try {
      await client.refresh(sessionId)
      if (alive.current) setUnconfirmed(false)
      return true
    } catch {
      if (alive.current) setUnconfirmed(true)
      return false
    }
  }
  const finish = async (kind: 'send' | 'return' | 'cancel', afterCancel?: () => void) => {
    if (closed || unconfirmed || submitting.current || conflict) return
    submitting.current = true
    setSending(kind !== 'cancel')
    setBusy(true)
    clearTimeout(timer.current)
    try {
      if (kind !== 'cancel')
        await client.change(
          sessionId,
          {
            kind,
            id: record.id,
            revision: revision.current,
            ...fields,
            allowHistory: kind === 'send' && historyAvailable && fields.allowHistory,
          },
          revision,
        )
      else {
        await client.change(sessionId, { kind, id: record.id, revision: revision.current }, revision)
        if (client.get(sessionId)?.phase === 'cancelled') afterCancel?.()
      }
    } catch (err) {
      if (kind !== 'cancel' && alive.current) setFields((current) => ({ ...current, allowHistory: false }))
      // An interrupted reply can follow an accepted prompt. Read its durable state before offering Send again.
      if (!(await check())) return
      let key = errorKey(err)
      if (key === 'handoffExecutionHost') {
        const saved = savedHandoffRevision(client.get(sessionId), record.id, {
          ...fields,
          allowHistory: false,
        })
        if (saved !== undefined) {
          revision.current = saved
          pending.current = null
          if (alive.current) {
            setManual(true)
            setDirty(false)
          }
        } else key = 'handoffDraftChanged'
      }
      if (key === 'handoffTooLong' && err instanceof Error && 'details' in err) {
        const details = err.details
        if (details && typeof details === 'object' && 'revision' in details && typeof details.revision === 'number') {
          revision.current = details.revision
          pending.current = null
          if (alive.current) setDirty(false)
        }
      }
      // A rejected Send may have beaten the autosave timer. Save only while
      // the same draft is still current, without retrying the model request.
      if (key !== 'handoffDraftChanged' && pending.current) {
        submitting.current = false
        if (!(await save())) return
      }
      if (alive.current) setError(key)
    } finally {
      submitting.current = false
      if (alive.current) {
        setBusy(false)
        setSending(false)
      }
    }
  }
  const reload = async () => {
    clearTimeout(timer.current)
    setBusy(true)
    try {
      await client.refresh(sessionId)
      const saved = client.get(sessionId)
      if (!alive.current || !saved || saved.id !== record.id || saved.phase !== 'draft') return
      setUnconfirmed(false)
      // Status recovery must not discard a send that beat the autosave.
      // A different revision remains a visible conflict until explicit reload.
      if (unconfirmed && pending.current && savedHandoffRevision(saved, record.id, pending.current) === undefined) {
        setError(saved.revision === revision.current ? undefined : 'handoffDraftChanged')
        return
      }
      pending.current = null
      revision.current = saved.revision
      setFields({ document: saved.document, instruction: saved.instruction, allowHistory: false })
      setDirty(false)
      setManual(false)
      setError(undefined)
    } catch (err) {
      if (alive.current) setError(errorKey(err))
    } finally {
      if (alive.current) setBusy(false)
    }
  }
  const issue = closed
    ? record.phase === 'cancelled'
      ? 'handoffClosedDiscarded'
      : 'handoffClosed'
    : unconfirmed
      ? 'handoffCheckStatus'
      : conflict
        ? 'handoffDraftChanged'
        : error
  const showCopy =
    closed || manual || conflict || unconfirmed || issue === 'handoffSaveFailed' || issue === 'handoffTargetUnavailable'
  const showSend = !closed && !conflict && !unconfirmed
  const canSend = showSend && !busy && Boolean(fields.document.trim())
  if (record.inline && record.excerpt) {
    const options = client.options.get(record.id)
    const submit = () => {
      if (canSend && fields.instruction.trim()) void finish(record.canReturn ? 'return' : 'send')
    }
    const placeholder = t('switchMessage', { target: targetName })
    const empty = !fields.instruction
    return h(
      'form',
      {
        className: css.editor,
        'data-acp-switch': '',
        onSubmit: (e: FormEvent) => {
          e.preventDefault()
          submit()
        },
      },
      h(
        'div',
        { className: css.header },
        h('strong', null, id && profileIcon(id, profile, 18), targetName),
        options &&
          empty &&
          h(
            Button,
            {
              type: 'button',
              size: 'sm',
              variant: 'outline',
              disabled: busy || !showSend,
              onClick: () => void finish('cancel', options),
            },
            t('switchOptions'),
          ),
      ),
      h('textarea', {
        className: css.switchInput,
        maxLength: 32768,
        autoFocus: true,
        rows: 2,
        placeholder,
        'aria-label': placeholder,
        value: fields.instruction,
        readOnly: !showSend || busy,
        onChange: (event: ChangeEvent<HTMLTextAreaElement>) => edit({ instruction: event.target.value }),
        onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return
          if (event.key === 'Escape' && empty) {
            event.preventDefault()
            void finish('cancel')
          }
          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault()
            if (!event.repeat) submit()
          }
        },
      }),
      issue &&
        h(
          'div',
          { role: 'alert', className: css.error, ref: conflictNotice, tabIndex: -1 },
          t(issue),
          !closed &&
            h(
              Button,
              { type: 'button', disabled: busy, onClick: () => void reload() },
              t(unconfirmed ? 'handoffVerifyStatus' : 'handoffReload'),
            ),
        ),
      h(
        'div',
        { className: css.header },
        h(
          'details',
          { className: css.context },
          h('summary', null, t(record.canReturn ? 'switchDelta' : 'switchContext', { count: record.excerpt.included })),
          h('pre', null, fields.document),
        ),
        h(
          'div',
          { className: css.actions },
          closed
            ? h(Button, { type: 'button', onClick: () => client.closeEditor(revision) }, t('handoffCloseCopy'))
            : empty
              ? h(
                  Button,
                  {
                    type: 'button',
                    variant: 'outline',
                    disabled: busy || conflict || unconfirmed,
                    onClick: () => void finish('cancel'),
                  },
                  t('cancel'),
                )
              : h(DiscardDraft, {
                  t,
                  editing: true,
                  conflictNotice,
                  revision: record.revision,
                  disabled: busy || conflict || unconfirmed,
                  onDiscard: () => void finish('cancel'),
                }),
          !closed &&
            h(
              Button,
              { variant: 'primary', type: 'submit', disabled: !canSend || !fields.instruction.trim() },
              t(sending ? 'handoffSending' : 'handoffSend'),
            ),
        ),
      ),
    )
  }
  return h(
    'form',
    {
      className: css.editor,
      'data-acp-handoff-editor': '',
      onSubmit: (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault()
        if (canSend) void finish('send')
      },
    },
    h(
      'div',
      { className: css.header },
      h('strong', null, id && profileIcon(id, profile, 18), t('handoffRecipient', { target: targetName })),
      !issue &&
        h(
          'span',
          { className: css.copyStatus, role: 'status' },
          t(sending ? 'handoffSending' : dirty ? 'handoffSaving' : 'handoffSaved'),
        ),
    ),
    record.excerpt &&
      h(
        'div',
        { className: css.historyWarning },
        t('handoffExcerptNote', { included: record.excerpt.included, omitted: record.excerpt.omitted }),
        record.excerpt.clipped && ' ' + t('handoffExcerptClipped'),
      ),
    h(
      'label',
      { className: css.task },
      t('handoffDocument'),
      h('textarea', {
        className: css.document,
        rows: 5,
        maxLength: 65536,
        value: fields.document,
        disabled: busy && !closed,
        readOnly: closed,
        onChange: (e: ChangeEvent<HTMLTextAreaElement>) => edit({ document: e.target.value }),
      }),
    ),
    h(
      'label',
      { className: css.task },
      t('handoffTask'),
      h('textarea', {
        className: css.instruction,
        rows: 2,
        maxLength: 32768,
        value: fields.instruction,
        disabled: busy && !closed,
        readOnly: closed,
        onChange: (e: ChangeEvent<HTMLTextAreaElement>) => edit({ instruction: e.target.value }),
      }),
    ),
    !closed &&
      !manual &&
      h(
        'div',
        { className: css.history },
        historyAvailable &&
          h('input', {
            type: 'checkbox',
            id: historyId,
            'aria-describedby': historyId + '-scope',
            checked: fields.allowHistory,
            disabled: busy,
            onChange: (e: ChangeEvent<HTMLInputElement>) => edit({ allowHistory: e.target.checked }),
          }),
        h(
          'div',
          null,
          historyAvailable && h('label', { htmlFor: historyId }, t('handoffAllowHistory')),
          h(
            'div',
            { id: historyId + '-scope', className: css.historyWarning },
            historyAvailable &&
              fields.allowHistory &&
              h('div', null, t(record.excerpt ? 'handoffExcerptConsent' : 'handoffHistoryWarning')),
            h('div', null, t('handoffSearchScope')),
          ),
        ),
      ),

    issue &&
      h(
        'div',
        {
          role: 'alert',
          className: css.error,
          ...(issue === 'handoffDraftChanged' && { ref: conflictNotice, tabIndex: -1 }),
        },
        t(issue),
        !closed && unconfirmed
          ? h(
              Button,
              {
                size: 'sm',
                disabled: busy,
                onClick: async () => {
                  setBusy(true)
                  try {
                    if ((await check()) && alive.current) {
                      setError(undefined)
                      await save()
                    }
                  } finally {
                    if (alive.current) setBusy(false)
                  }
                },
              },
              t('handoffVerify'),
            )
          : issue === 'handoffDraftChanged'
            ? h(
                Button,
                {
                  size: 'sm',
                  disabled: busy,
                  onClick: () => {
                    void reload()
                  },
                },
                t('handoffReload'),
              )
            : issue === 'handoffSaveFailed'
              ? h(Button, { size: 'sm', disabled: busy, onClick: () => void save() }, t('handoffRetrySave'))
              : null,
      ),
    copy?.fields === fields &&
      h(
        'p',
        { role: 'status', className: copy.ok ? css.copyStatus : css.error },
        t(copy.ok ? 'handoffCopied' : 'handoffCopyFailed'),
      ),
    h(
      'div',
      { className: css.actions, 'data-paired': (showCopy && (closed || showSend)) || undefined },
      closed
        ? h(
            Button,
            { type: 'button', variant: 'outline', onClick: () => client.closeEditor(revision) },
            t('handoffCloseCopy'),
          )
        : h(DiscardDraft, {
            t,
            editing: true,
            conflictNotice,
            revision: record.revision,
            disabled: busy || conflict || unconfirmed,
            onDiscard: () => void finish('cancel'),
          }),
      showCopy &&
        h(
          Button,
          {
            variant: 'primary',
            type: 'button',
            disabled: busy || !(fields.document.trim() || fields.instruction.trim()),
            onClick: async () => {
              const ok = await writeClipboard(copyableHandoff(fields, language()))
              if (alive.current) setCopy({ fields, ok })
            },
          },
          t('handoffCopy'),
        ),
      showSend &&
        record.canReturn &&
        h(
          Button,
          {
            type: 'button',
            variant: 'outline',
            disabled: !canSend || fields.allowHistory,
            onClick: () => void finish('return'),
          },
          t('handoffReturn'),
        ),
      showSend &&
        h(
          Button,
          { variant: manual ? 'outline' : 'primary', type: 'submit', disabled: !canSend },
          t(sending ? 'handoffSending' : manual ? 'handoffRetrySend' : record.canReturn ? 'handoffNew' : 'handoffSend'),
        ),
    ),
  )
}
