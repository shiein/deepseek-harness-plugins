import { expect, it } from 'vitest'
import { availableLaunchers, scannedDraft } from '../../../src/client/ui/LocalAgentScan.ts'
import { catalogCommands } from '../../../src/domain/session/registry-versions.ts'
import { catalogEntries } from '../../../src/client/data/catalog.ts'

const custom = { name: 'Custom', command: 'custom', args: [], env: {} }
const codex = { id: 'codex-acp', command: 'codex-acp' }
it('separates user ids from runtime identity, without overwriting a custom profile', () => {
  const agents = { 'codex-acp': custom, 'codex-acp-2': custom }
  expect(availableLaunchers([codex], agents).get(codex.id)).toBe(codex.command)
  const seed = scannedDraft(codex.id, codex.command, agents)!
  expect(seed).toMatchObject({ id: 'codex-acp-3', command: codex.command, runtime: 'codex', catalogId: codex.id })
  expect(availableLaunchers([codex], { custom: { ...custom, runtime: 'codex' } }).size).toBe(0)
})
it('accepts the alternate CodeBuddy command but not returned paths or unknown commands', () => {
  const buddy = { id: 'codebuddy-code', command: 'codebuddy' }
  expect(scannedDraft(buddy.id, buddy.command, {})).toMatchObject({
    command: 'codebuddy',
    argsText: '--acp',
    runtime: 'codebuddy',
  })
  expect(
    availableLaunchers(
      [
        { ...buddy, command: '/bin/codebuddy' },
        { ...codex, command: 'custom' },
      ],
      {},
    ).size,
  ).toBe(0)
  expect(scannedDraft('codex-acp', 'custom', {})).toBeUndefined()
})

it('covers every active catalog entry, preserving argument and runtime defaults', () => {
  const ids = new Set(catalogCommands.map(({ id }) => id))
  expect(ids).toEqual(new Set(catalogEntries().map((entry) => entry.id)))
  for (const { id, commands } of catalogCommands) {
    for (const command of commands) {
      expect(command).toMatch(/^[a-z0-9][a-z0-9._+-]*$/i)
      expect(scannedDraft(id, command, {})).toMatchObject({ command, catalogId: id })
    }
  }
  expect(scannedDraft('grok-build', 'grok', {})).toMatchObject({
    runtime: 'grok',
    argsText: '--no-auto-update\n--permission-mode\ndefault\nagent\nstdio',
  })
  expect(scannedDraft('cursor', 'cursor-agent', {})).toMatchObject({ argsText: 'acp' })
})
