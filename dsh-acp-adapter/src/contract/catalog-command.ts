import registryJson from '../../assets/registry/registry.json' with { type: 'json' }

export const registryAgentsSnapshot = registryJson.agents

// Archive paths are never executed. Only a plain executable basename from the
// checked-in distribution may be suggested, even if the client is on another OS.
const binaryNames = new Map(
  registryAgentsSnapshot.map((agent) => {
    const binaries: Record<string, { cmd?: string } | undefined> = agent.distribution.binary ?? {}
    const names = Object.values(binaries).map(
      (entry) =>
        entry?.cmd
          ?.split(/[\\/]/)
          .at(-1)
          ?.replace(/\.(?:exe|cmd)$/i, '') ?? '',
    )
    return [agent.id, names] as const
  }),
)

/** These launch and sign-in defaults describe Google's CLI, separately from the registry's standalone server. */
export const ANTIGRAVITY_CLI = {
  command: 'agy',
  subcommand: 'acp',
  loginFlag: '--login',
  installHint: 'https://antigravity.google/docs/cli/acp',
} as const

/** Adapter-tested catalog entries in menu order. An installed CLI name can fill a binary distribution's PATH command. */
export const testedAdapters = new Map(
  [
    { id: 'devin', binaryCommand: 'devin' },
    { id: 'codebuddy-code' },
    { id: 'codex-acp' },
    { id: 'claude-acp', binaryCommand: 'claude-agent-acp' },
    { id: 'antigravity-acp' },
    { id: 'opencode', binaryCommand: 'opencode' },
    { id: 'grok-build' },
  ].map(({ id, binaryCommand }, rank) => [id, { rank, binaryCommand }] as const),
)

/** Lookup results carry a bundled command name, never a resolved user path. */
export interface CatalogMatch {
  id: string
  command: string
}

export function catalogCandidates(id: string, primary: string): string[] {
  if (id === 'kimi' || id === 'kimi-code') return []
  const names =
    id === 'codebuddy-code'
      ? [primary, 'codebuddy-code', 'codebuddy', 'cbc']
      : primary
        ? [primary]
        : (binaryNames.get(id) ?? [])
  return [...new Set(names.filter((name) => /^[a-z0-9][a-z0-9._+-]*$/iu.test(name)))]
}

export function catalogCommand(id: string, executable?: { kind: string; command: string }): string {
  if (id === 'kimi' || id === 'kimi-code') return ''
  if (id === 'antigravity-acp') return ANTIGRAVITY_CLI.command
  if (executable?.kind === 'binary') return testedAdapters.get(id)?.binaryCommand ?? executable.command
  return executable?.command ?? ''
}
