import { afterEach, expect, it, vi } from 'vitest'
import { AccountUsageService } from '../../../src/remote/account/service.ts'
import { acpLaunchEnvironment } from '../../../src/domain/session/launch-fingerprint.ts'
import { claudeEnvironment } from '../../../src/host/approval-review/claude/environment.ts'

afterEach(() => vi.unstubAllEnvs())
const base = { name: 'Claude', command: 'claude-agent-acp', args: [], env: {} }
it('blocks Claude account checks before executable resolution, including legacy and custom profiles', async () => {
  const spawn = vi.fn(),
    resolveExecutable = vi.fn()
  for (const profile of [base, { ...base, command: 'team-agent', runtime: 'claude' as const }]) {
    const reader = new AccountUsageService(
      { ok: true, seam: { localExecution: true, spawn, resolveExecutable } },
      () => new Map([['claude', profile]]),
    )
    for (const refresh of [true, false]) expect((await reader.read('claude', refresh)).status).toBe('unsupported')
    await reader.close()
  }
  expect(resolveExecutable).not.toHaveBeenCalled()
  expect(spawn).not.toHaveBeenCalled()
})
it('does not inherit a subscription, redirect an API key or silently select billing', async () => {
  for (const key of Object.keys(process.env)) if (/^(ANTHROPIC_|CLAUDE_)/i.test(key)) vi.stubEnv(key, undefined)
  vi.stubEnv('ANTHROPIC_API_KEY', 'ambient')
  await expect(claudeEnvironment({ HOME: '/nonexistent' })).rejects.toThrow()
  for (const config of [
    base,
    { ...base, command: 'npx', args: ['@agentclientprotocol/claude-agent-acp@1'] },
    { ...base, command: 'wrapper', runtime: 'claude' as const },
  ])
    await expect(acpLaunchEnvironment({ config })).rejects.toThrow('ANTHROPIC_API_KEY')
  const env = { ANTHROPIC_API_KEY: 'fixture' }
  await expect(acpLaunchEnvironment({ config: { ...base, env } })).resolves.toEqual(env)
  for (const key of ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_USE_VERTEX'])
    await expect(acpLaunchEnvironment({ config: { ...base, env: { ...env, [key]: 'fixture' } } })).rejects.toThrow()
})

it('requires exactly one explicit cloud and rejects inherited billing, custom endpoints and subscription credentials', async () => {
  for (const key of Object.keys(process.env))
    if (/^(ANTHROPIC_|CLAUDE_|AWS_ENDPOINT_)/i.test(key)) vi.stubEnv(key, undefined)
  const launch = (env: Record<string, string>) => acpLaunchEnvironment({ config: { ...base, env } })
  const clouds: Record<string, string>[] = [
    { CLAUDE_CODE_USE_BEDROCK: '1', AWS_PROFILE: 'test', AWS_REGION: 'us-east-1' },
    { CLAUDE_CODE_USE_VERTEX: '1', ANTHROPIC_VERTEX_PROJECT_ID: 'test', CLOUD_ML_REGION: 'us-east1' },
    { CLAUDE_CODE_USE_FOUNDRY: '1', ANTHROPIC_FOUNDRY_RESOURCE: 'test' },
  ]
  for (const env of clouds) {
    await expect(launch(env)).resolves.toEqual(env)
    for (const key of [
      'ANTHROPIC_API_KEY',
      'CLAUDE_CODE_OAUTH_TOKEN',
      'ANTHROPIC_VERTEX_BASE_URL',
      'CLAUDE_CODE_USE_OTHER',
      'AWS_ENDPOINT_URL_BEDROCK',
    ])
      await expect(launch({ ...env, [key]: 'fixture' })).rejects.toThrow()
  }
  await expect(launch({ ...clouds[0], ...clouds[1] })).rejects.toThrow()
  await expect(launch({ CLAUDE_CODE_USE_VERTEX: '1' })).rejects.toThrow()
  vi.stubEnv('CLAUDE_CODE_USE_VERTEX', '1')
  await expect(launch({ ANTHROPIC_API_KEY: 'fixture' })).rejects.toThrow()
})

it('requires guarded Claude launches even for a Node entry or a renamed peer', async () => {
  const { checkClaudePeer, guardedArgs } = await import('../../../src/runtime/process/claude-auth.ts')
  const { pinnedAdapterVersion } = await import('../../../src/runtime/process/adapter-version.ts')
  const name = '@agentclientprotocol/claude-agent-acp'
  const peer = { name, version: pinnedAdapterVersion(name)! }
  const args = ['/opt/' + name + '/dist/index.js']
  await expect(acpLaunchEnvironment({ config: { ...base, command: 'node', args } })).rejects.toThrow(
    'ANTHROPIC_API_KEY',
  )
  const flag = '--hide-claude-auth'
  expect(guardedArgs(base.command, [])).toEqual([flag])
  expect(guardedArgs(base.command, [flag])).toEqual([flag])
  const argv = ['node', ...guardedArgs('node', args)]
  expect(argv.at(-1)).toBe(flag)
  const env = { ANTHROPIC_API_KEY: 'fixture' }
  expect(() => checkClaudePeer({ argv: ['wrapper', flag], env }, peer)).toThrow(flag)
  expect(() => checkClaudePeer({ argv, env: {} }, peer)).toThrow('ANTHROPIC_API_KEY')
  expect(() => checkClaudePeer({ argv, env }, { ...peer, version: '0.0.1' })).toThrow(flag)
  checkClaudePeer({ argv, env }, peer)
})
