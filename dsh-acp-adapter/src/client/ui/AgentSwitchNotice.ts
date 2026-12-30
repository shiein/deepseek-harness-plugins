import { createElement as h, useSyncExternalStore, type ReactNode } from 'react'
import type { ModelCatalog } from '@deepseek-ai/dsh-api-settings-controller/types'
import type { UserBeforeOwnerProps } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SnapshotSelectorHook } from '@deepseek-ai/dsh-client-store'
import { acpAgentIdFromRoute } from '../../contract/agent-config.ts'
import type { AcpSwitchNotice } from '../../contract/handoff.ts'
import { isAcpAgentManagedModel, isAcpCurrentConfigModel } from '../../contract/model-selection.ts'
import type { DisplayCatalog } from '../coordinator/composer-catalog.ts'
import type { AcpScopeSnapshot } from '../data/logic.ts'
import type { AcpLocaleKey } from './locales.ts'
import css from './AgentSwitchNotice.module.css'

type Translate = (key: AcpLocaleKey, params?: Record<string, string | number>) => string

export function selectSwitchNotice(owner: UserBeforeOwnerProps): AcpSwitchNotice | null {
  if (owner.kind !== 'user' || typeof owner.source !== 'object' || owner.source === null) return null
  const source = owner.source as { kind?: unknown; switchNotice?: unknown }
  if (source.kind !== 'acp-handoff' || typeof source.switchNotice !== 'object' || source.switchNotice === null)
    return null
  const notice = source.switchNotice as Partial<AcpSwitchNotice>
  if (
    typeof notice.fromProvider !== 'string' ||
    !notice.fromProvider ||
    typeof notice.fromModel !== 'string' ||
    !notice.fromModel ||
    typeof notice.toProvider !== 'string' ||
    !notice.toProvider ||
    typeof notice.toModel !== 'string' ||
    !notice.toModel
  )
    return null
  return {
    fromProvider: notice.fromProvider,
    fromModel: notice.fromModel,
    toProvider: notice.toProvider,
    toModel: notice.toModel,
    ...(notice.truncated === true && { truncated: true as const }),
    ...(notice.returned === true && { returned: true as const }),
  }
}

function modelLabel(provider: string, model: string, catalog: ModelCatalog | null, t: Translate): string {
  if (isAcpCurrentConfigModel(model)) return t('agentCurrentConfiguration')
  if (isAcpAgentManagedModel(model)) return t('agentManagedModel')
  const group = catalog?.groups.find((candidate) => candidate.id === provider)
  return group?.models.find((candidate) => candidate.id === model)?.name ?? model
}

function agentLabel(
  provider: string,
  model: string,
  catalog: ModelCatalog | null,
  profileName: (provider: string) => string | undefined,
): string {
  const configured = profileName(provider)?.trim()
  if (configured) return configured
  const group = catalog?.groups.find((candidate) => candidate.id === provider)
  const groupName = group?.name?.trim()
  if (groupName) return groupName
  const acpId = acpAgentIdFromRoute(provider)
  if (acpId) return acpId
  return group?.models.find((candidate) => candidate.id === model)?.name ?? provider
}

export function formatSwitchNotice(
  notice: AcpSwitchNotice,
  catalog: ModelCatalog | null,
  profileName: (provider: string) => string | undefined,
  t: Translate,
): string {
  if (notice.fromProvider === notice.toProvider) {
    return t(notice.truncated ? 'switchDividerModelTruncated' : 'switchDividerModel', {
      from: modelLabel(notice.fromProvider, notice.fromModel, catalog, t),
      to: modelLabel(notice.toProvider, notice.toModel, catalog, t),
    })
  }
  return t(notice.truncated ? 'switchDividerAgentTruncated' : 'switchDividerAgent', {
    from: agentLabel(notice.fromProvider, notice.fromModel, catalog, profileName),
    to: agentLabel(notice.toProvider, notice.toModel, catalog, profileName),
  })
}

export function AgentSwitchNotice({
  matched,
  modelCatalog,
  profileName,
  useAgentSettings,
  t,
}: PropsLocale<'acpActivity'> & {
  matched: AcpSwitchNotice
  modelCatalog: DisplayCatalog
  profileName(provider: string): string | undefined
  useAgentSettings: SnapshotSelectorHook<AcpScopeSnapshot>
}): ReactNode {
  const catalog = useSyncExternalStore(modelCatalog.subscribe, modelCatalog.getSnapshot) ?? null
  useAgentSettings((state) => state.value?.agents)
  const label = formatSwitchNotice(matched, catalog, profileName, t)
  return h(
    'div',
    {
      className: css.row,
      role: 'separator',
      'aria-label': label,
      'data-acp-switch-notice': '',
      ...(matched.truncated && { 'data-truncated': '' }),
      ...(matched.returned && { 'data-returned': '' }),
    },
    h('span', { className: css.line, 'aria-hidden': true }),
    h('span', { className: css.label }, label),
    h('span', { className: css.line, 'aria-hidden': true }),
  )
}
