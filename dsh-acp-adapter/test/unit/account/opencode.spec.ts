import { expect, it, vi } from 'vitest'
import { AccountUsageService } from '../../../src/remote/account/service.ts'
it('never starts an experimental OpenCode account command, including explicit refresh', async () => {
  const spawn = vi.fn(),
    resolveExecutable = vi.fn()
  const profile = { name: 'OpenCode', command: 'opencode', args: ['acp'], env: {} }
  const reader = new AccountUsageService(
    { ok: true, seam: { localExecution: true, spawn, resolveExecutable } },
    () => new Map([['work', profile]]),
  )
  try {
    for (const refresh of [false, true]) expect((await reader.read('work', refresh)).status).toBe('unsupported')
    expect(spawn).not.toHaveBeenCalled()
    expect(resolveExecutable).not.toHaveBeenCalled()
  } finally {
    await reader.close()
  }
})
