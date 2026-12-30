import { expect, it, vi } from 'vitest'
import { AccountUsageService } from '../../../src/remote/account/service.ts'
import { openReviewWorkspace } from '../../../src/host/approval-review/devin/review-workspace.ts'

it('never spawns Devin for legacy auto-refresh, preview or passive requests', async () => {
  const spawn = vi.fn()
  const resolveExecutable = vi.fn()
  for (const command of ['devin', 'team-agent']) {
    const profile = {
      name: 'Devin',
      runtime: 'devin' as const,
      command,
      args: ['acp'],
      env: {},
      autoRefreshAccount: true,
    }
    const reader = new AccountUsageService(
      { ok: true, seam: { localExecution: true, spawn, resolveExecutable } },
      () => new Map([['devin', profile]]),
    )
    for (const refresh of [false, true]) {
      await reader.read('devin', refresh, true)
      await reader.read('devin', refresh, false, true)
    }
    await reader.read('devin', false)
    await reader.close()
  }
  expect(resolveExecutable).not.toHaveBeenCalled()
  expect(spawn).not.toHaveBeenCalled()
})

it('does not borrow the interactive login for a separate Devin reviewer', async () => {
  await expect(openReviewWorkspace({})).rejects.toThrow('WINDSURF_API_KEY')
})
