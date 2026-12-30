import { readFileSync } from 'node:fs'

// src/ and lib/ have the same depth relative to the installed package.
const manifest = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'))
if (typeof manifest.version !== 'string' || !manifest.version) throw new Error('Missing ACP adapter version')
export const adapterVersion: string = manifest.version

/** Direct dependencies only. Never accept a compatible range or a profile-provided package. */
export function pinnedAdapterVersion(name: string): string | undefined {
  const version = manifest.dependencies?.[name]
  return typeof version === 'string' && /^\d+\.\d+\.\d+$/.test(version) ? version : undefined
}

export function defaultBridge(command: string, env: Readonly<Record<string, string>>) {
  return (command === 'codex-acp' || command === 'claude-agent-acp') &&
    !Object.keys(env).some((key) => /^path(ext)?$/i.test(key))
    ? command
    : undefined
}
