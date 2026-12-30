import { describe, expect, it, vi } from 'vitest'
import { readFile } from 'node:fs/promises'
import { join, dirname, delimiter } from 'node:path'
import { agentCommand } from '../../../src/runtime/process/agent-command.ts'
import type { SubprocessSeam } from '../../../src/runtime/process/subprocess.ts'
import * as versions from '../../../src/runtime/process/adapter-version.ts'
import {
  discoverAgentCommand,
  prepareAgentCommand,
  UnsupportedAgentLauncher,
} from '../../../src/domain/session/discovery.ts'
import { homedir } from 'node:os'

const local: SubprocessSeam = { localExecution: true, spawn: vi.fn(), resolveExecutable: vi.fn() }

describe('local managed ACP bridges', () => {
  it.each(['codex-acp', 'claude-agent-acp'])(
    'resolves %s from plugin dependencies without running it',
    async (command) => {
      const [node, script] = await agentCommand({ command, pin: false }, {}, local)
      expect(node).toBe(process.execPath)
      const pkg = JSON.parse(await readFile(join(dirname(script!), '../package.json'), 'utf8'))
      expect(pkg.name).toBe('@agentclientprotocol/' + command)
      expect(pkg.version).toBe(versions.pinnedAdapterVersion(pkg.name))
      expect(local.spawn).not.toHaveBeenCalled()
      expect(local.resolveExecutable).not.toHaveBeenCalled()
    },
  )
  it('isolates mismatched dependencies without falling back to PATH', async () => {
    using pin = vi.spyOn(versions, 'pinnedAdapterVersion').mockReturnValue('0.0.0')
    const launcher = { command: 'codex-acp', pin: false }
    await expect(discoverAgentCommand(launcher, {}, local)).rejects.toBeInstanceOf(UnsupportedAgentLauncher)
    await expect(prepareAgentCommand(launcher, {}, local)).rejects.toMatchObject({ kind: 'spawn-failure' })
    expect(pin).toHaveBeenCalled()
    expect(local.resolveExecutable).not.toHaveBeenCalled()
    expect(local.spawn).not.toHaveBeenCalled()
  })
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

describe('desktop Agent detection', () => {
  const missing = Object.assign(new Error('not found'), { code: 'SUBPROCESS_EXECUTABLE_NOT_FOUND' })
  it.each(['agy', 'opencode', 'devin', 'grok', 'codebuddy', 'cursor-agent', 'gemini'])(
    'finds %s on a Host with a minimal PATH, without spawning it',
    async (command) => {
      const dir = join(homedir(), '.local/bin')
      const path = join(dir, command)
      const resolveExecutable = vi.fn(async (name: string, env?: Readonly<Record<string, string>>) => {
        expect(name).toBe(command)
        if (!env?.PATH) throw missing
        const dirs = env.PATH.split(delimiter)
        expect(dirs).toContain(dir)
        expect(dirs).not.toContain('.')
        expect(dirs.join(' ')).not.toMatch(/\.lody|node_modules|other-profile/)
        return path
      })
      const prefix = await discoverAgentCommand(
        { command, pin: false },
        { HOME: '/other-profile' },
        { ...local, resolveExecutable },
      )
      expect(prefix).toEqual([path])
      expect(resolveExecutable).toHaveBeenCalledTimes(2)
      expect(local.spawn).not.toHaveBeenCalled()
    },
  )
  it('keeps a confirmed miss distinct from a protocol error', async () => {
    const resolveExecutable = vi.fn().mockRejectedValue(missing)
    await expect(
      prepareAgentCommand({ command: 'grok', pin: false }, {}, { ...local, resolveExecutable }),
    ).rejects.toMatchObject({ kind: 'spawn-failure' })
    expect(resolveExecutable).toHaveBeenCalledTimes(2)
  })
  it('does not retry failed providers or search local directories for remote/custom commands', async () => {
    const resolveExecutable = vi.fn().mockRejectedValue(new Error('transport failed'))
    const launcher = { command: 'grok', pin: false }
    const host = { ...local, resolveExecutable }
    await expect(discoverAgentCommand(launcher, {}, host)).rejects.toThrow('transport failed')
    expect(await discoverAgentCommand(launcher, {}, { spawn: local.spawn, resolveExecutable })).toEqual(['grok'])
    expect(await discoverAgentCommand(launcher, { PATH: '/custom' }, host)).toEqual(['grok'])
    expect(await discoverAgentCommand({ ...launcher, command: 'my-wrapper' }, {}, host)).toEqual(['my-wrapper'])
    expect(resolveExecutable).toHaveBeenCalledOnce()
  })
})
