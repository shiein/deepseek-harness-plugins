import { describe, expect, it, vi } from 'vitest'
import type { AcpHandoffCommand, AcpHandoffView } from '../../../src/contract/handoff.ts'
import {
  InlineSwitchController,
  MAX_INLINE_SWITCH_INSTRUCTION_LENGTH,
} from '../../../src/client/coordinator/inline-switch.ts'
import { SessionHandoffClient, type HandoffRequest } from '../../../src/client/coordinator/session-handoff.ts'
import { createSwitchKeyboardProxy } from '../../../src/client/ui/NativeSwitchComposer.ts'

const OP_ID = '00000000-0000-4000-8000-000000000010'

function makeDraft(overrides: Partial<AcpHandoffView> = {}): AcpHandoffView {
  return {
    inline: true,
    excerpt: { included: 2, omitted: 0, clipped: false },
    revision: 0,
    id: OP_ID,
    sourceSessionId: 'source-1',
    target: { provider: 'acp-antigravity', model: 'claude-sonnet' },
    destinationSessionId: null,
    phase: 'draft',
    document: 'Excerpt body',
    instruction: '',
    allowHistory: false,
    ...overrides,
  }
}

function setup(handler?: HandoffRequest) {
  let current: AcpHandoffView | null = makeDraft()
  const commands: AcpHandoffCommand[] = []
  const request: HandoffRequest =
    handler ??
    (async (_session, command) => {
      commands.push(command)
      if (command.kind === 'excerpt') return { ok: true, value: current }
      if (command.kind === 'status') return { ok: true, value: current }
      if (command.kind === 'cancel') {
        current = current ? { ...current, phase: 'cancelled', revision: current.revision + 1 } : null
        return { ok: true, value: current }
      }
      if (command.kind === 'send' || command.kind === 'return') {
        current = current
          ? {
              ...current,
              phase: 'queued',
              destinationSessionId: command.kind === 'return' ? 'orig-a' : 'dest-1',
              instruction: command.instruction,
              revision: current.revision + 1,
            }
          : null
        return { ok: true, value: current }
      }
      return { ok: true, value: current }
    })
  const open = vi.fn()
  const handoffs = new SessionHandoffClient(request, open)
  const controller = new InlineSwitchController(handoffs)
  return {
    handoffs,
    open,
    controller,
    commands,
    setCurrent: (view: AcpHandoffView | null) => {
      current = view
    },
    arm: (view: AcpHandoffView = makeDraft()) => {
      current = view
      return handoffs.begin(view.sourceSessionId, {
        kind: 'excerpt',
        inline: true,
        id: view.id,
        target: view.target,
        locale: 'zh',
      })
    },
  }
}

describe('InlineSwitchController', () => {
  it('ref-counts mounted native composers across multiple occurrences', () => {
    const { handoffs, controller } = setup()
    const notify = vi.fn()
    controller.subscribeNativeComposers(notify)
    const first = controller.registerNativeComposer('s1')
    const second = controller.registerNativeComposer('s1')
    expect(controller.hasNativeComposer('s1')).toBe(true)
    expect(notify).toHaveBeenCalledTimes(1)
    first()
    expect(controller.hasNativeComposer('s1')).toBe(true)
    expect(notify).toHaveBeenCalledTimes(1)
    second()
    expect(controller.hasNativeComposer('s1')).toBe(false)
    expect(notify).toHaveBeenCalledTimes(2)
    controller.dispose()
    handoffs.dispose()
  })

  it('sends plain text through the native composer and clears the draft only after confirmation', async () => {
    const { handoffs, controller, commands, arm } = setup()
    await arm()
    const clearDraft = vi.fn()
    await controller.submitFromNative(
      'source-1',
      { draft: 'Continue with Antigravity', attachmentIds: [], occurrences: [], phase: 'plain' },
      clearDraft,
    )
    expect(commands.at(-1)).toMatchObject({
      kind: 'send',
      id: OP_ID,
      instruction: 'Continue with Antigravity',
      allowHistory: false,
    })
    expect(clearDraft).toHaveBeenCalledOnce()
    expect(controller.activeDraft('source-1')).toBeUndefined()
    controller.dispose()
    handoffs.dispose()
  })

  it.each(['queued', 'completed'] as const)(
    'does not clear or navigate on another window’s %s receipt',
    async (phase) => {
      const { arm, controller, open } = setup(async (_, command) => ({
        ok: true,
        value:
          command.kind === 'excerpt'
            ? makeDraft()
            : makeDraft({ phase, revision: 1, instruction: 'Their message', destinationSessionId: 'other' }),
      }))
      await arm()
      const clear = vi.fn()
      await controller.submitFromNative(
        'source-1',
        { draft: 'My message', attachmentIds: [], occurrences: [], phase: 'plain' },
        clear,
      )
      expect(clear).not.toHaveBeenCalled()
      expect(open).not.toHaveBeenCalled()
    },
  )

  it('clears exactly once when the first status after a lost acknowledgement confirms the send', async () => {
    const { arm, controller, handoffs, open } = setup(async (_, command) => {
      if (command.kind === 'send') throw new Error('lost response')
      return {
        ok: true,
        value:
          command.kind === 'excerpt'
            ? makeDraft()
            : makeDraft({ phase: 'queued', revision: 1, instruction: 'My message', destinationSessionId: 'dest' }),
      }
    })
    await arm()
    const clear = vi.fn()
    await controller.submitFromNative(
      'source-1',
      { draft: 'My message', attachmentIds: [], occurrences: [], phase: 'plain' },
      clear,
    )
    await handoffs.refresh('source-1')
    expect(clear).toHaveBeenCalledOnce()
    expect(open).toHaveBeenCalledOnce()
  })

  it('uses return when canReturn is set', async () => {
    const { handoffs, controller, commands, arm } = setup()
    await arm(makeDraft({ canReturn: true }))
    const clearDraft = vi.fn()
    await controller.submitFromNative(
      'source-1',
      { draft: 'Back to Codex', attachmentIds: [], occurrences: [], phase: 'plain' },
      clearDraft,
    )
    expect(commands.at(-1)).toMatchObject({ kind: 'return', instruction: 'Back to Codex' })
    expect(clearDraft).toHaveBeenCalledOnce()
    controller.dispose()
    handoffs.dispose()
  })

  it('refuses attachments, slash commands, and oversized instructions without sending or clearing draft', async () => {
    const { handoffs, controller, commands, arm } = setup()
    await arm()
    const clearDraft = vi.fn()

    await controller.submitFromNative(
      'source-1',
      { draft: 'Check image', attachmentIds: ['att-1' as never], occurrences: [], phase: 'plain' },
      clearDraft,
    )
    expect(controller.stateOf('source-1').notice).toBe('switchTextOnly')
    expect(clearDraft).not.toHaveBeenCalled()

    await controller.submitFromNative(
      'source-1',
      { draft: '/help', attachmentIds: [], occurrences: [], phase: 'plain' },
      clearDraft,
    )
    expect(controller.stateOf('source-1').notice).toBe('switchPlainTextOnly')

    await controller.submitFromNative(
      'source-1',
      {
        draft: 'x'.repeat(MAX_INLINE_SWITCH_INSTRUCTION_LENGTH + 1),
        attachmentIds: [],
        occurrences: [],
        phase: 'plain',
      },
      clearDraft,
    )
    expect(controller.stateOf('source-1').error).toBe('handoffTooLong')
    expect(commands).toHaveLength(1) // only initial excerpt
    expect(clearDraft).not.toHaveBeenCalled()

    controller.clearNotice('source-1')
    expect(controller.stateOf('source-1').notice).toBeUndefined()
    controller.dispose()
    handoffs.dispose()
  })

  it('keeps the native draft intact when disconnected mid-send and reconciles on reload', async () => {
    let offline = false
    let acceptedOnHost = false
    let hostView: AcpHandoffView = makeDraft()
    const { handoffs, controller, arm } = setup(async (_session, command) => {
      if (command.kind === 'excerpt') return { ok: true, value: hostView }
      if (offline) throw new Error('network down')
      if (command.kind === 'status') return { ok: true, value: hostView }
      return { ok: true, value: hostView }
    })
    await arm(hostView)
    const clearDraft = vi.fn()

    // Case 1: Disconnect before Host accepted. Draft stays; reload unlocks without clearing draft.
    offline = true
    await controller.submitFromNative(
      'source-1',
      { draft: 'Hold on disconnect', attachmentIds: [], occurrences: [], phase: 'plain' },
      clearDraft,
    )
    expect(controller.stateOf('source-1').unconfirmed).toBe(true)
    expect(controller.isBusy('source-1')).toBe(true)
    expect(clearDraft).not.toHaveBeenCalled()

    offline = false
    await controller.reload('source-1')
    expect(controller.stateOf('source-1').unconfirmed).toBe(false)
    expect(controller.isBusy('source-1')).toBe(false)
    expect(clearDraft).not.toHaveBeenCalled()

    // Case 2: Disconnect AFTER Host committed queued delivery. Reload clears source draft.
    offline = true
    await controller.submitFromNative(
      'source-1',
      { draft: 'Committed before drop', attachmentIds: [], occurrences: [], phase: 'plain' },
      clearDraft,
    )
    expect(controller.stateOf('source-1').unconfirmed).toBe(true)
    acceptedOnHost = true
    hostView = {
      ...hostView,
      phase: 'queued',
      destinationSessionId: 'dest-2',
      instruction: 'Committed before drop',
      revision: 1,
    }
    offline = false
    await controller.reload('source-1')
    expect(acceptedOnHost).toBe(true)
    expect(clearDraft).toHaveBeenCalledOnce()
    expect(controller.activeDraft('source-1')).toBeUndefined()
    controller.dispose()
    handoffs.dispose()
  })

  it.each(['confirmed', 'replaced', 'reconnected'] as const)(
    'continues a pick after a lost cancellation receipt only for the same operation and connection (%s)',
    async (outcome) => {
      const next = vi.fn()
      const { handoffs, controller, arm } = setup(async (_session, command) => {
        if (command.kind === 'cancel') {
          if (outcome === 'reconnected') handoffs.reconnect()
          throw new Error('lost cancellation acknowledgement')
        }
        if (command.kind === 'status')
          return {
            ok: true,
            value: makeDraft({
              id: outcome === 'replaced' ? '00000000-0000-4000-8000-000000000011' : OP_ID,
              phase: 'cancelled',
              revision: 1,
            }),
          }
        return { ok: true, value: makeDraft() }
      })
      await arm()
      expect(await controller.cancel('source-1', next)).toBe(outcome === 'confirmed')
      expect(next).toHaveBeenCalledTimes(outcome === 'confirmed' ? 1 : 0)
      controller.dispose()
      handoffs.dispose()
    },
  )

  it('cancels on Escape only when the native draft is empty and unobstructed', async () => {
    const { handoffs, controller, arm } = setup()
    await arm()
    expect(controller.handleEscape('source-1', { draft: 'unsent', attachmentIds: [] })).toBe(false)
    expect(controller.handleEscape('source-1', { draft: '', attachmentIds: ['a' as never] })).toBe(false)
    expect(controller.handleEscape('source-1', { draft: '', attachmentIds: [] })).toBe(true)
    await vi.waitFor(() => expect(controller.activeDraft('source-1')).toBeUndefined())
    controller.dispose()
    handoffs.dispose()
  })
})

describe('createSwitchKeyboardProxy', () => {
  class FakeShell {
    readonly editor = { id: 'lexical-editor' }
    private state = {
      draft: 'Hello target',
      draftRev: 0,
      attachmentIds: [],
      occurrences: [] as unknown[],
      phase: 'plain' as const,
    }
    readonly submitted: Array<[string, string | undefined]> = []
    readonly pasted: string[] = []
    arbitrateResult: 'pass' | 'consumed' = 'pass'

    get snapshot() {
      return this.state
    }
    setDraft(draft: string) {
      this.state = { ...this.state, draft, draftRev: this.state.draftRev + 1 }
    }
    submit(mode: string, source?: string) {
      this.submitted.push([mode, source])
    }
    paste(text: string) {
      this.pasted.push(text)
    }
    arbitrate(_key: string, _composing: boolean) {
      return this.arbitrateResult
    }
  }

  it('does not route an inline turn to the original Agent on revocation', async () => {
    const { controller, arm, commands } = setup()
    await arm()
    const shell = new FakeShell()
    const clearDraft = vi.fn()
    const proxy = createSwitchKeyboardProxy(shell as never, controller, {
      current: { sessionId: 'source-1', recordId: OP_ID, canHandoff: false, clearDraft },
    })
    proxy.submit('queue', 'click')
    proxy.submit('queue', 'enter')
    expect(shell.submitted).toEqual([])
    expect(commands).toHaveLength(1)
    expect(clearDraft).not.toHaveBeenCalled()
  })

  it('never flattens a native reference into clipboard text for another provider', async () => {
    const { controller, arm, commands } = setup()
    await arm()
    const shell = new FakeShell()
    shell.snapshot.occurrences.push({ source: 'reference', clipboardText: '@private-path' })
    const proxy = createSwitchKeyboardProxy(shell as never, controller, {
      current: { sessionId: 'source-1', recordId: OP_ID, canHandoff: true, clearDraft: vi.fn() },
    })
    proxy.submit('queue', 'enter')
    expect(shell.submitted).toEqual([])
    expect(commands).toHaveLength(1)
    expect(controller.stateOf('source-1').notice).toBe('switchTextOnly')
  })

  it.each(['Newer draft', 'Hello target'])(
    'preserves a new revision (%s) while waiting for the receipt',
    async (text) => {
      const { controller, arm, handoffs } = setup()
      await arm()
      const shell = new FakeShell()
      const clearDraft = vi.fn(() => shell.setDraft(''))
      const proxy = createSwitchKeyboardProxy(shell as never, controller, {
        current: { sessionId: 'source-1', recordId: OP_ID, canHandoff: true, clearDraft },
      })
      proxy.submit('queue', 'enter')
      shell.setDraft(text)
      await vi.waitFor(() => expect(handoffs.get('source-1')?.phase).toBe('queued'))
      expect(shell.snapshot.draft).toBe(text)
      expect(clearDraft).not.toHaveBeenCalled()
    },
  )

  it('preserves ES6 class prototype getters/methods and routes submit & escape cleanly', async () => {
    const { handoffs, controller, commands, arm } = setup()
    const shell = new FakeShell()
    const clearDraft = vi.fn(() => shell.setDraft(''))
    const liveRef = {
      current: { sessionId: 'source-1', recordId: undefined as string | undefined, canHandoff: true, clearDraft },
    }
    const proxy = createSwitchKeyboardProxy(shell as never, controller, liveRef)

    // Prototype getter & method receiver work identically on proxy.
    expect(proxy.editor).toBe(shell.editor)
    expect(proxy.snapshot.draft).toBe('Hello target')
    proxy.paste(' world')
    expect(shell.pasted).toEqual([' world'])

    // Inactive: forwards submit directly to native shell.
    proxy.submit('queue', 'enter')
    expect(shell.submitted).toEqual([['queue', 'enter']])

    // Active inline draft: intercepts submit instead of calling native shell.
    await arm()
    proxy.submit('queue', 'click')
    expect(commands.at(-1)?.kind).toBe('excerpt')
    liveRef.current.recordId = OP_ID
    proxy.submit('queue', 'click')
    await vi.waitFor(() => expect(clearDraft).toHaveBeenCalledOnce())
    expect(shell.submitted).toHaveLength(1)
    expect(commands.at(-1)).toMatchObject({ kind: 'send', instruction: 'Hello target' })

    proxy.submit('queue', 'enter')
    expect(shell.submitted).toHaveLength(1)
    // Escape during IME composition or popup handling never cancels inline switch.
    await arm(makeDraft({ id: '00000000-0000-4000-8000-000000000011' }))
    liveRef.current.recordId = controller.activeDraft('source-1')!.id
    shell.setDraft('')
    shell.arbitrateResult = 'consumed'
    expect(proxy.arbitrate('escape', false)).toBe('consumed')
    expect(controller.activeDraft('source-1')).toBeDefined()
    shell.arbitrateResult = 'pass'
    expect(proxy.arbitrate('escape', true)).toBe('pass')
    expect(controller.activeDraft('source-1')).toBeDefined()
    expect(proxy.arbitrate('escape', false)).toBe('consumed')
    await vi.waitFor(() => expect(controller.activeDraft('source-1')).toBeUndefined())

    controller.dispose()
    handoffs.dispose()
  })
})
