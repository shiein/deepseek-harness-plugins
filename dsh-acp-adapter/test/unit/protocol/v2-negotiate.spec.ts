import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it, onTestFinished } from 'vitest'
import { negotiate } from '../../../src/protocol/v2/negotiate.ts'
import type { AcpConnectionSpec } from '../../../src/runtime/process/types.ts'
import { sharedTestSubprocess } from '../../fixtures/subprocess-seam-testing.ts'

const agent = fileURLToPath(new URL('../../mock-agent/protocol-selection.ts', import.meta.url))
async function fixture(scenario: string, onExit?: () => boolean) {
  const dir = mkdtempSync(join(tmpdir(), 'acp-selection-'))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  const log = join(dir, 'frames')
  const { seam } = await sharedTestSubprocess()
  const events: string[] = []
  const spec: AcpConnectionSpec = {
    argv: [process.execPath, agent, scenario, log],
    cwd: dir,
    env: {},
    subprocess: {
      ...seam,
      spawn(args) {
        events.push('spawn')
        const handle = seam.spawn(args)
        return {
          ...handle,
          async waitForExit(signal) {
            const stopped = await handle.waitForExit(signal)
            if (stopped) events.push('exit')
            return stopped && (onExit?.() ?? true)
          },
        }
      },
    },
  }
  return {
    spec,
    events,
    frames: () =>
      readFileSync(log, 'utf8')
        .trim()
        .split('\n')
        .map((s) => JSON.parse(s)),
  }
}
const auto = { mode: 'auto', allowed: () => true } as const

it('restarts once only after managed exit and sends real v1 client capabilities', async () => {
  const f = await fixture('v1')
  const c = await negotiate(f.spec, auto, { enablePlanUpdates: true })
  try {
    expect(c.version).toBe(1)
    expect(c.fallback).toBe(true)
    expect(f.events).toEqual(['spawn', 'exit', 'spawn'])
    expect(f.frames()).toEqual([
      { method: 'initialize', version: 2, plan: false },
      { method: 'initialize', version: 1, plan: true },
    ])
  } finally {
    await c.close()
  }
  expect(f.events.at(-1)).toBe('exit')
})

it.each([1, 2] as const)('keeps pinned v%i on a single process', async (version) => {
  const f = await fixture('v' + version)
  const c = await negotiate(f.spec, { mode: version, boundVersion: version, allowed: () => true })
  try {
    expect(c.version).toBe(version)
    expect(c.fallback).toBe(false)
    expect(f.frames()).toEqual([{ method: 'initialize', version, plan: false }])
  } finally {
    await c.close()
  }
  expect(f.events).toEqual(['spawn', 'exit'])
})

it('retains a negotiated v2 connection with no second probe', async () => {
  const f = await fixture('v2')
  const c = await negotiate(f.spec, auto)
  try {
    expect(c.version).toBe(2)
    expect(f.events).toEqual(['spawn'])
    if (c.version === 2) expect(c.connection.signal.aborted).toBe(false)
  } finally {
    await c.close()
  }
})

it.each(['mixed', 'unsupported', '-32022', '-32602', '-32600', '-32000', '-32002'])(
  'does not retry %s',
  async (scenario) => {
    const f = await fixture(scenario)
    await expect(negotiate(f.spec, auto)).rejects.toThrow()
    expect(f.events).toEqual(['spawn', 'exit'])
    expect(f.frames()).toHaveLength(1)
  },
)

it('does not retry a bound v2 on a v1-only peer', async () => {
  const f = await fixture('v1')
  await expect(negotiate(f.spec, { mode: 2, boundVersion: 2, allowed: () => true })).rejects.toThrow()
  expect(f.events).toEqual(['spawn', 'exit'])
})

it('rejects changing versions or missing admission before spawn', async () => {
  const f = await fixture('v1')
  await expect(negotiate(f.spec, { mode: 1, boundVersion: 2, allowed: () => true })).rejects.toThrow(/binding/)
  await expect(negotiate(f.spec, { ...auto, allowed: () => false })).rejects.toThrow(/authorized/)
  expect(f.events).toEqual([])
})

it('stops on unconfirmed exit', async () => {
  const f = await fixture('v1', () => false)
  await expect(negotiate(f.spec, auto)).rejects.toThrow(/cleanup not confirmed/)
  expect(f.events.filter((e) => e === 'spawn')).toHaveLength(1)
})

it('rechecks authority after teardown before starting v1', async () => {
  let allowed = true
  const f = await fixture('v1', () => {
    allowed = false
    return true
  })
  await expect(negotiate(f.spec, { ...auto, allowed: () => allowed })).rejects.toThrow(/authorized/)
  expect(f.events).toEqual(['spawn', 'exit'])
})

it.each(['abort', 'timeout'])('does not restart on %s', async (reason) => {
  const f = await fixture('hang')
  const controller = new AbortController()
  const task = negotiate(
    f.spec,
    { ...auto, signal: controller.signal },
    { initializeTimeoutMs: reason === 'timeout' ? 50 : 3000 },
  )
  if (reason === 'abort') controller.abort()
  await expect(task).rejects.toMatchObject({ kind: reason === 'abort' ? 'aborted' : 'timeout' })
  expect(f.events).toEqual(['spawn', 'exit'])
})

it('keeps a configured permission bridge on v1 before spawning', async () => {
  const f = await fixture('v1')
  const c = await negotiate(f.spec, auto, { onPermissionRequest: () => ({ outcome: { outcome: 'cancelled' } }) })
  try {
    expect(c.version).toBe(1)
    expect(c.fallback).toBe(false)
    expect(f.frames()).toEqual([{ method: 'initialize', version: 1, plan: false }])
  } finally {
    await c.close()
  }
})
it('cancellation during exit prevents the second launch', async () => {
  const controller = new AbortController()
  const f = await fixture('v1', () => {
    controller.abort()
    return true
  })
  await expect(negotiate(f.spec, { ...auto, signal: controller.signal })).rejects.toMatchObject({ kind: 'aborted' })
  expect(f.events).toEqual(['spawn', 'exit'])
})

it('refuses to restart if a peer selects v1 then exits abnormally', async () => {
  const f = await fixture('crash')
  await expect(negotiate(f.spec, auto)).rejects.toMatchObject({ kind: 'crash' })
  expect(f.events).toEqual(['spawn', 'exit'])
  expect(f.frames()).toHaveLength(1)
})

it('uses one managed connection for negotiation, session setup, insertion, approval and visible output', async () => {
  const f = await fixture('turn')
  f.spec.argv[1] = fileURLToPath(new URL('../../mock-agent/v2-turn.ts', import.meta.url))
  const c = await negotiate(f.spec, auto)
  try {
    if (c.version !== 2) throw new Error('expected protocol v2')
    const events: string[] = []
    const signal = AbortSignal.timeout(4000)
    await c.routes.start(
      { kind: 'new' },
      {
        signal,
        allowed: (id) => id === 'root',
        update: ({ update }) => events.push(update.sessionUpdate),
        choose: async () => {
          events.push('approval')
          return 'decline'
        },
      },
      () => events.push('ready'),
    )
    await c.routes.prompt(
      'test',
      {
        begin: async () => {
          events.push('begin')
        },
        accepted: async () => {
          events.push('accepted')
        },
        idle: async () => {
          events.push('flushed')
        },
      },
      signal,
    )
    expect(events).toContain('accepted')
    expect(events).toContain('approval')
    expect(events.slice(-3)).toEqual(['agent_message_chunk', 'state_update', 'flushed'])
    await c.connection.agent.request('session/close', { sessionId: 'root' })
    expect(f.frames().map((x) => x.method)).toEqual([
      'initialize',
      'session/new',
      'session/prompt',
      'permission-result',
      'session/close',
    ])
  } finally {
    await c.close()
  }
  expect(f.events).toEqual(['spawn', 'exit'])
})

it('avoids a second v2 attempt only inside the same admitted local launch generation', async () => {
  const f = await fixture('v1')
  const spec = { ...f.spec, subprocess: { ...f.spec.subprocess, localExecution: true as const } }
  const selection = { ...auto, versionScope: {} }
  const first = await negotiate(spec, selection)
  await first.close()
  expect(first.fallback).toBe(true)
  const warm = await negotiate(spec, selection, { enablePlanUpdates: true })
  await warm.close()
  expect(warm.fallback).toBe(false)
  expect(f.frames().map((m) => m.version)).toEqual([2, 1, 1])
  expect(f.frames().at(-1)?.plan).toBe(true)
  await expect(negotiate(spec, { ...selection, allowed: () => false })).rejects.toThrow(/authorized/)
  await expect(negotiate(spec, { ...selection, mode: 2 })).rejects.toThrow()
  await (await negotiate(spec, { ...selection, versionScope: {} })).close()
  await (await negotiate({ ...spec, env: { MOCK_PROFILE: 'other' } }, selection)).close()
  expect(f.frames().map((m) => m.version)).toEqual([2, 1, 1, 2, 2, 1, 2, 1])
})

it('does not remember forced v1 capabilities or a remote executable as negotiated versions', async () => {
  const f = await fixture('v1')
  const selection = { ...auto, versionScope: {} }
  const local = { ...f.spec, subprocess: { ...f.spec.subprocess, localExecution: true as const } }
  await (await negotiate(local, selection, { enableSessionCursors: true })).close()
  await (await negotiate(local, selection)).close()
  await (await negotiate(f.spec, selection)).close()
  expect(f.frames().map((m) => m.version)).toEqual([1, 2, 1, 2, 1])
})

it('refuses a changed launch between v2 teardown and v1 retry', async () => {
  const env = { MOCK_PROFILE: 'first' }
  const f = await fixture('v1', () => {
    env.MOCK_PROFILE = 'changed'
    return true
  })
  const spec = { ...f.spec, env, subprocess: { ...f.spec.subprocess, localExecution: true as const } }
  await expect(negotiate(spec, { ...auto, versionScope: {} })).rejects.toMatchObject({ kind: 'aborted' })
  expect(f.events).toEqual(['spawn', 'exit'])
})
