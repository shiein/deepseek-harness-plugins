import { describe, expect, it } from 'vitest'
import type { ModelCatalog } from '@deepseek-ai/dsh-api-settings-controller/types'
import { AgentSwitchNotice, formatSwitchNotice, selectSwitchNotice } from '../../../src/client/ui/AgentSwitchNotice.ts'
import { en, zh, type AcpLocaleKey } from '../../../src/client/ui/locales.ts'

function translator(dict: Record<AcpLocaleKey, string>) {
  return (key: AcpLocaleKey, params?: Record<string, string | number>) =>
    dict[key].replace(/\{(\w+)\}/g, (_, name: string) => String(params?.[name] ?? ''))
}

const catalog: ModelCatalog = {
  default: { provider: 'deepseek', model: 'deepseek-chat' },
  routableProviders: ['deepseek', 'acp-codex', 'acp-antigravity'],
  failures: [],
  groups: [
    {
      id: 'deepseek',
      name: 'DeepSeek',
      models: [{ id: 'deepseek-chat', name: 'DeepSeek Chat' }],
    },
    {
      id: 'acp-codex',
      name: 'Codex · ACP',
      models: [
        { id: 'gpt-5', name: 'GPT-5' },
        { id: 'gpt-5-mini', name: 'GPT-5 Mini' },
      ],
    },
    {
      id: 'acp-antigravity',
      name: 'Antigravity · ACP',
      models: [{ id: 'claude-sonnet', name: 'Claude Sonnet' }],
    },
  ],
}

const profiles: Record<string, string> = {
  'acp-codex': 'Codex',
  'acp-antigravity': 'Antigravity',
}

describe('AgentSwitchNotice', () => {
  it('elects only valid acp-handoff switchNotice payloads on user rows', () => {
    const notice = {
      fromProvider: 'acp-codex',
      fromModel: 'gpt-5',
      toProvider: 'acp-antigravity',
      toModel: 'claude-sonnet',
      truncated: true as const,
      returned: true as const,
    }
    expect(selectSwitchNotice({ kind: 'user', source: { kind: 'acp-handoff', switchNotice: notice } })).toEqual(notice)
    expect(selectSwitchNotice({ kind: 'steering', source: { kind: 'acp-handoff', switchNotice: notice } })).toBeNull()
    expect(selectSwitchNotice({ kind: 'user', source: { kind: 'user' } })).toBeNull()
    expect(
      selectSwitchNotice({
        kind: 'user',
        source: { kind: 'acp-handoff', switchNotice: { fromProvider: 'acp-codex' } },
      }),
    ).toBeNull()
  })

  it('formats cross-Agent and same-provider model switches in zh and en with truncation notices', () => {
    const tZh = translator(zh)
    const tEn = translator(en)
    const profileName = (provider: string) => profiles[provider]

    expect(
      formatSwitchNotice(
        {
          fromProvider: 'acp-codex',
          fromModel: 'gpt-5',
          toProvider: 'acp-antigravity',
          toModel: 'claude-sonnet',
        },
        catalog,
        profileName,
        tZh,
      ),
    ).toBe('已切换 Agent：Codex → Antigravity')

    expect(
      formatSwitchNotice(
        {
          fromProvider: 'acp-codex',
          fromModel: 'gpt-5',
          toProvider: 'acp-antigravity',
          toModel: 'claude-sonnet',
          truncated: true,
        },
        catalog,
        profileName,
        tZh,
      ),
    ).toBe('已切换 Agent：Codex → Antigravity（较早历史因长度限制已截断）')

    expect(
      formatSwitchNotice(
        {
          fromProvider: 'deepseek',
          fromModel: 'deepseek-chat',
          toProvider: 'acp-codex',
          toModel: 'gpt-5',
          truncated: true,
        },
        catalog,
        profileName,
        tEn,
      ),
    ).toBe('Switched Agent: DeepSeek → Codex (earlier history truncated for length)')

    expect(
      formatSwitchNotice(
        {
          fromProvider: 'acp-codex',
          fromModel: 'gpt-5',
          toProvider: 'acp-codex',
          toModel: 'gpt-5-mini',
        },
        catalog,
        profileName,
        tZh,
      ),
    ).toBe('已切换模型：GPT-5 → GPT-5 Mini')

    expect(
      formatSwitchNotice(
        {
          fromProvider: 'acp-removed-agent',
          fromModel: 'default',
          toProvider: 'acp-codex',
          toModel: 'gpt-5',
        },
        null,
        profileName,
        tEn,
      ),
    ).toBe('Switched Agent: removed-agent → Codex')
  })

  it('renders a centered hairline separator with truncated/returned attributes', () => {
    const node = AgentSwitchNotice({
      matched: {
        fromProvider: 'acp-codex',
        fromModel: 'gpt-5',
        toProvider: 'acp-antigravity',
        toModel: 'claude-sonnet',
        truncated: true,
        returned: true,
      },
      modelCatalog: {
        getSnapshot: () => catalog,
        subscribe: () => () => {},
      },
      profileName: (provider) => profiles[provider],
      useAgentSettings: ((selector: (s: never) => unknown) =>
        selector({ status: 'ready', value: {} } as never)) as never,
      t: translator(zh) as never,
    }) as {
      type: string
      props: {
        role: string
        'aria-label': string
        'data-acp-switch-notice': string
        'data-truncated': string
        'data-returned': string
        children: Array<{ type: string; props: { 'aria-hidden'?: boolean; children?: string } }>
      }
    }
    const expected = '已切换 Agent：Codex → Antigravity（较早历史因长度限制已截断）'
    expect(node.type).toBe('div')
    expect(node.props.role).toBe('separator')
    expect(node.props['aria-label']).toBe(expected)
    expect(node.props['data-acp-switch-notice']).toBe('')
    expect(node.props['data-truncated']).toBe('')
    expect(node.props['data-returned']).toBe('')
    expect(node.props.children).toHaveLength(3)
    expect(node.props.children[0]?.props['aria-hidden']).toBe(true)
    expect(node.props.children[1]?.props.children).toBe(expected)
    expect(node.props.children[2]?.props['aria-hidden']).toBe(true)
  })
})
