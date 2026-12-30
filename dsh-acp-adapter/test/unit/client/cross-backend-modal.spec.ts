import { expect, it, vi } from 'vitest'
import { CrossBackendModal, crossBackendSelectionLabel } from '../../../src/client/ui/CrossBackendModal.ts'
import {
  ACP_AGENT_MANAGED_MODEL_ID,
  ACP_CURRENT_CONFIG_MODEL_ID,
  acpDeclaredModelRoute,
} from '../../../src/contract/model-selection.ts'
import type { ModelCatalog } from '@deepseek-ai/dsh-api-settings-controller/types'

const t = (key: string, params?: Record<string, string | number>): string =>
  `${key}${params === undefined ? '' : JSON.stringify(params)}`
const selection = { provider: 'acp-custom-route', model: 'internal-model-id' }
const catalog: ModelCatalog = {
  default: selection,
  routableProviders: [selection.provider],
  failures: [],
  groups: [{ id: selection.provider, name: 'Agent Name', models: [{ id: selection.model, name: 'Model Name' }] }],
}

it('shows configured Agent and catalog model names without exposing provider routing IDs', () => {
  expect(crossBackendSelectionLabel(selection, catalog, 'My Agent', t)).toBe('My Agent · Model Name')
  expect(crossBackendSelectionLabel(selection, catalog, undefined, t)).toBe('Agent Name · Model Name')
  expect(crossBackendSelectionLabel(selection, null, undefined, t)).not.toContain(selection.provider)
  expect(crossBackendSelectionLabel({ ...selection, model: ACP_CURRENT_CONFIG_MODEL_ID }, catalog, 'My Agent', t)).toBe(
    'My Agent · agentCurrentConfiguration',
  )
  expect(crossBackendSelectionLabel({ ...selection, model: ACP_AGENT_MANAGED_MODEL_ID }, catalog, 'My Agent', t)).toBe(
    'My Agent · agentManagedModel',
  )
})

it('preserves real Agent model names even when a wire model collides with the current-config sentinel', () => {
  const model = acpDeclaredModelRoute(ACP_CURRENT_CONFIG_MODEL_ID)
  const actualName = 'Agent current configuration'
  expect(
    crossBackendSelectionLabel(
      { ...selection, model },
      {
        ...catalog,
        groups: [{ id: selection.provider, name: 'Agent Name', models: [{ id: model, name: actualName }] }],
      },
      'My Agent',
      t,
    ),
  ).toBe(`My Agent · ${actualName}`)
})

it.each([
  [null, 'handoffBlank'],
  ['create-unknown', 'independentCheckCreated'],
  ['preset-unavailable', 'independentUseDefault'],
  ['ungrouped-destination', 'unroutedHistoryOpen'],
] as const)('offers the correct destination action after %s', (phase, actionLabel) => {
  const cancel = vi.fn()
  const confirm = vi.fn()
  const coordinator = {
    getSnapshot: () => ({
      pending: {
        reason: 'model-switch',
        failure: phase === null ? null : { phase, message: 'workspace offline' },
        confirmable: true,
        busy: false,
        ticket: { key: 'change', sourceSelection: selection, targetSelection: { ...selection, model: 'new-model' } },
      },
    }),
    subscribe: () => () => {},
    cancel,
    confirm,
  }
  const modal = CrossBackendModal({
    coordinator,
    modelCatalog: { getSnapshot: () => catalog, subscribe: () => () => {} },
    profileName: () => 'My Agent',
    t,
  } as never) as {
    props: {
      title: string
      description?: string
      onClose(): void
      footer: { props: { children: { props: { children: string; onClick(): void } }[] } }
    }
  }
  expect(modal.props.title).toBe(t('crossBackendTitle', { target: 'My Agent · new-model' }))
  expect(modal.props.description).toBe(phase === null ? 'crossBackendDescription' : undefined)
  const [keep, create] = modal.props.footer.props.children
  expect(keep!.props.children).toBe('crossBackendKeepModel')
  expect(create!.props.children).toBe(actionLabel)
  keep!.props.onClick()
  expect(cancel).toHaveBeenCalledOnce()
  expect(confirm).not.toHaveBeenCalled()
  create!.props.onClick()
  expect(confirm).toHaveBeenCalledExactlyOnceWith('change', phase === 'preset-unavailable')
})

it.each([
  [true, 'crossBackendSourceUnavailable'],
  [false, 'crossBackendExistingHistory'],
] as const)('explains how to continue without a confirmed source model (removed: %s)', (sourceUnavailable, hint) => {
  const modal = CrossBackendModal({
    coordinator: {
      getSnapshot: () => ({
        pending: {
          reason: 'backend-change',
          confirmable: true,
          busy: false,
          failure: null,
          ticket: { key: 'unknown-source', sourceUnavailable, targetSelection: selection },
        },
      }),
      subscribe: () => () => {},
    },
    modelCatalog: { getSnapshot: () => catalog, subscribe: () => () => {} },
    profileName: () => undefined,
    t,
  } as never) as { props: { description: string } }
  expect(modal.props.description).toBe(hint)
})

it.each([
  [false, undefined],
  [true, undefined],
  [true, 'handoffExcerptFailed'],
] as const)('never mounts the chooser for a direct pick (access %s, error %s)', (granted, handoffError) => {
  const pending = {
    inline: true,
    canHandoff: true,
    confirmable: true,
    busy: false,
    failure: null,
    handoffError,
    ticket: { key: 'local', sourceSessionId: 'source', targetSelection: selection },
  }
  expect(
    CrossBackendModal({
      coordinator: { getSnapshot: () => ({ pending }), subscribe: () => () => {}, beginHandoff: vi.fn() },
      modelCatalog: { getSnapshot: () => catalog, subscribe: () => () => {} },
      sessionAccessSource: () => ({ getSnapshot: () => granted, subscribe: () => () => {} }),
      language: () => 'en',
      profileName: () => undefined,
      t,
    } as never),
  ).toBeNull()
})

it.each([undefined, 'handoffSourceBusy'] as const)(
  'defaults to blank and only hands off on explicit consent (previous error: %s)',
  (handoffError) => {
    const beginHandoff = vi.fn()
    const confirm = vi.fn()
    let granted = true
    const modal = CrossBackendModal({
      coordinator: {
        getSnapshot: () => ({
          pending: {
            reason: 'backend-change',
            canHandoff: true,
            handoffError,
            confirmable: true,
            busy: false,
            failure: null,
            ticket: {
              key: 'operation',
              sourceSessionId: 's',
              sourceSelection: { provider: 'native', model: 'native-model' },
              targetSelection: selection,
            },
          },
        }),
        subscribe: () => () => {},
        confirm,
        beginHandoff,
      },
      modelCatalog: { getSnapshot: () => catalog, subscribe: () => () => {} },
      profileName: () => 'My Agent',
      t,
      language: () => 'zh',
      sessionAccessSource: () => ({ getSnapshot: () => granted, subscribe: () => () => {} }),
    } as never) as {
      props: {
        title: string
        description: string
        children: { props: { children: unknown } }
      }
    }
    type Choice = { props: { 'aria-label': string; 'aria-description': string; onClick(): void } }
    const wrapper = modal.props.children
    const choices = handoffError ? (wrapper.props.children as [typeof wrapper])[0] : wrapper
    const [blank, excerpt, button] = choices.props.children as [Choice, Choice, Choice]
    expect(modal.props.title).toBe(t('crossBackendTitle', { target: 'My Agent · Model Name' }))
    expect(modal.props.description).toBe('handoffChoice')
    expect(blank.props).toMatchObject({ 'aria-label': 'handoffBlank', 'data-modal-autofocus': '' })
    expect(excerpt.props).toMatchObject({ 'aria-label': 'handoffExcerpt', 'aria-description': 'handoffExcerptHint' })
    expect(button.props).toMatchObject({ 'aria-label': 'handoffStart', 'aria-description': 'handoffHint' })
    blank.props.onClick()
    expect(confirm).toHaveBeenCalledExactlyOnceWith('operation', false)
    expect(beginHandoff).not.toHaveBeenCalled()
    button.props.onClick()
    expect(beginHandoff).toHaveBeenCalledExactlyOnceWith('operation', 'zh')
    excerpt.props.onClick()
    expect(beginHandoff).toHaveBeenNthCalledWith(2, 'operation', 'zh', 'excerpt')
    granted = false
    button.props.onClick()
    excerpt.props.onClick()
    expect(beginHandoff).toHaveBeenCalledTimes(2)
  },
)

it('renders SwitchRecovery for a parked inline failure and scopes actions to its ticket key', async () => {
  const { SwitchRecovery } = await import('../../../src/client/ui/SessionHandoff.ts')
  const beginHandoff = vi.fn()
  const showOptions = vi.fn()
  const cancel = vi.fn()
  const parked = {
    inline: true as const,
    canHandoff: true as const,
    confirmable: true,
    busy: false,
    failure: null,
    handoffError: 'handoffExcerptFailed' as const,
    ticket: { key: 'parked-key', sourceSessionId: 'session-1', targetSelection: selection },
  }
  const tree = SwitchRecovery({
    coordinator: {
      getSnapshot: () => ({
        pending: {
          confirmable: true,
          busy: false,
          failure: null,
          ticket: { key: 'other-key', sourceSessionId: 'session-2', targetSelection: selection },
        },
        created: [],
        inlineRecoveries: [parked],
      }),
      subscribe: () => () => {},
      beginHandoff,
      showOptions,
      cancel,
    },
    sessionId: 'session-1',
    useAccess: () => true,
    language: () => 'zh',
    t,
  } as never) as { props: { children: Array<{ props?: { onClick?(): void } } | false> } }
  const buttons = tree.props.children.filter((child): child is { props: { onClick(): void } } =>
    Boolean(child && child.props?.onClick),
  )
  expect(buttons).toHaveLength(3)
  buttons[0]!.props.onClick()
  buttons[1]!.props.onClick()
  buttons[2]!.props.onClick()
  expect(beginHandoff).toHaveBeenCalledExactlyOnceWith('parked-key', 'zh', 'excerpt', true)
  expect(showOptions).toHaveBeenCalledExactlyOnceWith('parked-key')
  expect(cancel).toHaveBeenCalledExactlyOnceWith('parked-key')
})
