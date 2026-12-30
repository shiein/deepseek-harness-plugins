import { describe, expect, it, vi } from 'vitest'
import { readFile } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { agentCommand } from '../../../src/runtime/process/agent-command.ts'
import type { SubprocessSeam } from '../../../src/runtime/process/subprocess.ts'
import { pinnedAdapterVersion } from '../../../src/runtime/process/adapter-version.ts'

const local: SubprocessSeam = { localExecution: true, spawn: vi.fn(), resolveExecutable: vi.fn() }

describe('local managed ACP bridges', () => {
  it.each(['codex-acp', 'claude-agent-acp'])(
    'resolves %s from plugin dependencies without running it',
    async (command) => {
      const [node, script] = await agentCommand({ command, pin: false }, {}, local)
      expect(node).toBe(process.execPath)
      const pkg = JSON.parse(await readFile(join(dirname(script!), '../package.json'), 'utf8'))
      expect(pkg.name).toBe('@agentclientprotocol/' + command)
      expect(pkg.version).toBe(pinnedAdapterVersion(pkg.name))
      expect(local.spawn).not.toHaveBeenCalled()
      expect(local.resolveExecutable).not.toHaveBeenCalled()
    },
  )
  it('respects explicit paths, PATH overrides, remote hosts and cancellation', async () => {
    const bare = { command: 'codex-acp', pin: false }
    expect(await agentCommand(bare, {}, { spawn: local.spawn, resolveExecutable: local.resolveExecutable })).toEqual([
      'codex-acp',
    ])
    expect(await agentCommand(bare, { Path: '/custom' }, local, undefined, 'linux')).toEqual(['codex-acp'])
    expect(await agentCommand({ ...bare, command: '/custom/codex-acp' }, {}, local, undefined, 'linux')).toEqual([
      '/custom/codex-acp',
    ])
    await expect(agentCommand(bare, {}, local, AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' })
  })
})
