import {
  createElement as h,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type ComponentType,
  type ReactNode,
} from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { ComposerBarProps, InputActions, InputState } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { DisplayCatalog } from '../coordinator/composer-catalog.ts'
import type { SessionHandoffClient } from '../coordinator/session-handoff.ts'
import type { InlineSwitchController } from '../coordinator/inline-switch.ts'
import { IDLE_INLINE_SWITCH_STATE } from '../coordinator/inline-switch.ts'
import type { SettingsScopeLike } from '../data/controller.ts'
import { crossBackendSelectionLabel } from './CrossBackendModal.ts'
import type { AcpLocaleKey } from './locales.ts'
import { composeStockSlot, type EntryProps } from './native-tool-renderer.ts'

type Translate = (key: AcpLocaleKey, params?: Record<string, string | number>) => string

type NativeKeyboard = NonNullable<ComposerBarProps['keyboard']>

interface LiveSwitchContext {
  sessionId: string | undefined
  recordId: string | undefined
  canHandoff: boolean
  clearDraft: () => void
}

/**
 * Wrap the native ES6 SessionInputShell instance in a Proxy so prototype
 * getters (`editor`, `snapshot`) and methods keep their receiver while
 * `submit` and `arbitrate('escape')` route active inline switches without
 * changing keyboard identity across switch state changes.
 */
export function createSwitchKeyboardProxy(
  nativeKeyboard: NativeKeyboard,
  inlineSwitch: InlineSwitchController,
  liveRef: { readonly current: LiveSwitchContext },
  boundSession = liveRef.current.sessionId,
): NativeKeyboard {
  const submit: NativeKeyboard['submit'] = (mode, source) => {
    const { sessionId, recordId, canHandoff, clearDraft } = liveRef.current
    // A session change, revoked grant or new receipt may precede React's next commit.
    // A submission aimed at the displayed target must never fall through to the source.
    if (sessionId !== boundSession || (sessionId && inlineSwitch.activeDraft(sessionId)?.id !== recordId)) return
    if (sessionId && recordId) {
      if (!canHandoff) return
      const snapshot = nativeKeyboard.snapshot
      void inlineSwitch.submitFromNative(sessionId, snapshot, () => {
        const current = nativeKeyboard.snapshot
        if (
          current.draftRev === snapshot.draftRev &&
          current.draft === snapshot.draft &&
          current.attachmentIds.length === 0
        )
          clearDraft()
      })
      return
    }
    nativeKeyboard.submit(mode, source)
  }
  const arbitrate: NativeKeyboard['arbitrate'] = (key, composing) => {
    const outcome = nativeKeyboard.arbitrate(key, composing)
    if (outcome !== 'pass' || key !== 'escape' || composing) return outcome
    const { sessionId, recordId, canHandoff } = liveRef.current
    if (
      sessionId &&
      sessionId === boundSession &&
      recordId &&
      inlineSwitch.activeDraft(sessionId)?.id === recordId &&
      canHandoff &&
      inlineSwitch.handleEscape(sessionId, nativeKeyboard.snapshot)
    ) {
      return 'consumed'
    }
    return outcome
  }
  return new Proxy(nativeKeyboard, {
    get(target, prop) {
      if (prop === 'submit') return submit
      if (prop === 'arbitrate') return arbitrate
      const value: unknown = Reflect.get(target, prop, target)
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value
    },
  })
}

export interface NativeSwitchComposerDeps {
  readonly handoffs: SessionHandoffClient
  readonly inlineSwitch: InlineSwitchController
  readonly modelCatalog: DisplayCatalog
  readonly settings: SettingsScopeLike
  readonly profileName: (provider: string) => string | undefined
  readonly t: Translate
}

export function createNativeSwitchComposer(deps: NativeSwitchComposerDeps) {
  return function NativeSwitchComposer({
    Native,
    nativeProps,
  }: {
    Native: ComponentType<EntryProps>
    nativeProps: EntryProps
  }): ReactNode {
    const sessionId = nativeProps.sessionId as string | undefined
    const nativeKeyboard = nativeProps.keyboard as NativeKeyboard | undefined
    const inputActions = nativeProps.inputActions as InputActions | undefined
    const useAccess = nativeProps.useAccess as ((action: string) => boolean | undefined) | undefined
    const useInput = nativeProps.useInput as (<T>(selector: (state: InputState | undefined) => T) => T) | undefined
    const useMobile = nativeProps.useMobile as (() => boolean) | undefined
    const mobile = useMobile ? useMobile() : false

    useLayoutEffect(() => {
      if (!sessionId || !nativeKeyboard) return
      return deps.inlineSwitch.registerNativeComposer(sessionId)
    }, [sessionId, nativeKeyboard])

    const record = useSyncExternalStore(deps.handoffs.subscribe, () =>
      sessionId ? deps.inlineSwitch.activeDraft(sessionId) : undefined,
    )
    const switchState = useSyncExternalStore(deps.inlineSwitch.subscribe, () =>
      sessionId ? deps.inlineSwitch.stateOf(sessionId) : IDLE_INLINE_SWITCH_STATE,
    )
    const catalog = useSyncExternalStore(deps.modelCatalog.subscribe, deps.modelCatalog.getSnapshot) ?? null
    useSyncExternalStore(deps.settings.subscribe, deps.settings.getSnapshot)

    const canHandoff = useAccess?.('dshAcp/handoff') === true
    const hasNonText = useInput ? useInput((s) => !!(s?.attachmentIds.length || s?.occurrences.length)) : false
    const isCommandDraft = useInput
      ? useInput((s) => s?.phase === 'claimed' || (s?.draft.trimStart().startsWith('/') ?? false))
      : false

    useEffect(() => {
      if (!sessionId) return
      if (switchState.notice === 'switchTextOnly' && !hasNonText) {
        deps.inlineSwitch.clearNotice(sessionId)
      } else if (switchState.notice === 'switchPlainTextOnly' && !isCommandDraft) {
        deps.inlineSwitch.clearNotice(sessionId)
      }
    }, [sessionId, hasNonText, isCommandDraft, switchState.notice])

    const context: LiveSwitchContext = {
      sessionId,
      recordId: record?.id,
      canHandoff,
      clearDraft: () => inputActions?.setDraft(''),
    }
    const liveRef = useRef(context)
    useLayoutEffect(() => {
      liveRef.current = context
    })

    const proxiedKeyboard = useMemo(
      () =>
        nativeKeyboard ? createSwitchKeyboardProxy(nativeKeyboard, deps.inlineSwitch, liveRef, sessionId) : undefined,
      [nativeKeyboard, sessionId],
    )

    const active = Boolean(sessionId && nativeKeyboard && record)
    const existingBlocked = nativeProps.blocked as { readonly reason: string } | undefined
    const blocked =
      active && record
        ? (existingBlocked ??
          (!canHandoff
            ? { reason: deps.t('handoffForbidden') }
            : switchState.sending
              ? { reason: deps.t('handoffSending') }
              : switchState.unconfirmed
                ? { reason: deps.t('handoffCheckStatus') }
                : switchState.conflict
                  ? { reason: deps.t('handoffDraftChanged') }
                  : undefined))
        : existingBlocked
    const readyToType = active && blocked === undefined

    useEffect(() => {
      if (!readyToType || mobile || !nativeKeyboard) return
      const root = nativeKeyboard.editor.getRootElement()
      if (!root) return
      root.focus({ preventScroll: true })
      nativeKeyboard.editor.focus()
    }, [readyToType, record?.id, mobile, nativeKeyboard])

    if (!active || !record) {
      return h(Native, proxiedKeyboard ? { ...nativeProps, keyboard: proxiedKeyboard } : nativeProps)
    }

    const targetName = crossBackendSelectionLabel(
      record.target,
      catalog,
      deps.profileName(record.target.provider),
      deps.t,
    )
    const existingPlaceholder = nativeProps.placeholder as string | undefined
    const placeholder = blocked?.reason ?? existingPlaceholder ?? deps.t('switchMessage', { target: targetName })

    return h(Native, {
      ...nativeProps,
      keyboard: proxiedKeyboard,
      placeholder,
      ...(blocked !== undefined ? { blocked } : {}),
      // Prevent an empty-draft click from accidentally retrying/resuming the original Agent.
      retry: undefined,
      resumeQueue: undefined,
    })
  }
}

export function installNativeSwitchComposer(ctx: Context, deps: NativeSwitchComposerDeps): void {
  const NativeSwitchComposer = createNativeSwitchComposer(deps)
  composeStockSlot(
    ctx,
    'conversation.composer.bar',
    '@deepseek-ai/dsh-client-ui-conversation',
    {},
    'acp-native-switch-composer',
    (Native, nativeProps) => h(NativeSwitchComposer, { Native, nativeProps }),
  )
}
