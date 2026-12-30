import { expect, it, onTestFinished, vi } from 'vitest'
import * as v2 from '@agentclientprotocol/sdk/experimental/v2'
import { SessionRoutes } from '../../../src/protocol/v2/routes.ts'
import type { ForegroundJournal } from '../../../src/protocol/v2/foreground.ts'

const running = { sessionUpdate: 'state_update', state: 'running' } as const
const idle = { sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' } as const
const echo: v2.SessionUpdate = {
  sessionUpdate: 'user_message',
  messageId: 'm',
  content: [{ type: 'text', text: 'hello' }],
}
const signal = new AbortController().signal
async function fixture(early: v2.SessionUpdate[] = [], initial?: v2.SessionUpdate) {
  const app = v2.client()
  const routes = new SessionRoutes(app, () => true, process.cwd())
  const info = { name: 'test', version: '1' }
  const calls: v2.PromptRequest[] = []
  let peer!: v2.AgentConnection
  const send = (update: v2.SessionUpdate, sessionId = 'root') =>
    peer.client.notify('session/update', { sessionId, update })
  const cancelled = vi.fn()
  const agent = v2
    .agent()
    .onConnect((c) => {
      peer = c
    })
    .onRequest('initialize', () => ({ protocolVersion: 2, info, capabilities: { session: {} } }))
    .onRequest('session/new', async () => {
      if (initial) await send(initial)
      return { sessionId: 'root' }
    })
    .onRequest('session/prompt', async ({ params }) => {
      calls.push(params)
      for (const update of early) await send(update)
      return { messageId: 'm' }
    })
    .onNotification('session/cancel', ({ params }) => {
      cancelled(params)
    })
  const c = app.connect(agent)
  onTestFinished(() => c.close())
  await c.agent.request('initialize', { protocolVersion: 2, info, capabilities: {} })
  const lifetime = new AbortController()
  const choose = vi.fn(async () => 'deny')
  await routes.start(
    { kind: 'new' },
    { signal: lifetime.signal, allowed: () => true, update: () => {}, choose },
    () => {},
  )
  const ack = Promise.withResolvers<void>()
  const journal = {
    begin: vi.fn(async () => {}),
    accepted: vi.fn(async () => {
      ack.resolve()
    }),
    idle: vi.fn(async () => {}),
  } satisfies ForegroundJournal
  const prompt = () => routes.prompt('hello', journal, signal)
  return { peer, routes, choose, prompt, send, calls, ack: ack.promise, journal, cancelled, lifetime }
}
it('persists the key first and waits for root activity, matching echo, idle and feedback after ACK', async () => {
  const f = await fixture()
  const flush = Promise.withResolvers<void>()
  f.journal.idle.mockReturnValueOnce(flush.promise)
  const done = f.prompt()
  await f.ack
  expect(f.calls).toHaveLength(1)
  const receipt = { sessionId: 'root', idempotencyKey: f.calls[0]!.idempotencyKey }
  expect(receipt.idempotencyKey).toMatch(/^[a-f0-9-]{36}$/)
  expect(f.journal.begin).toHaveBeenCalledExactlyOnceWith(receipt)
  expect(f.journal.accepted).toHaveBeenCalledExactlyOnceWith({ ...receipt, messageId: 'm' })
  await f.send(idle)
  await f.send(echo)
  await f.send(running)
  await f.send({ sessionUpdate: 'subagent_update', sessionId: 'child' })
  await f.send(idle, 'child')
  await f.send({ sessionUpdate: 'state_update', state: 'requires_action' })
  const choice = await f.peer.client.request('session/request_permission', {
    sessionId: 'root',
    title: 'run',
    subject: { type: 'command', command: 'example', cwd: process.cwd() },
    options: [{ kind: 'reject_once', optionId: 'deny', name: 'No' }],
  })
  expect(choice.outcome).toEqual({ outcome: 'selected', optionId: 'deny' })
  expect(f.journal.idle).not.toHaveBeenCalled()
  await f.send(running)
  await f.send(idle)
  await f.send(idle)
  await vi.waitFor(() => expect(f.journal.idle).toHaveBeenCalledTimes(1))
  await expect(f.prompt()).rejects.toThrow()
  flush.resolve()
  expect(await done).toEqual({ ...receipt, messageId: 'm' })
  expect(f.calls).toHaveLength(1)
})
it.each([
  [echo, running, idle],
  [running, echo, idle],
  [running, idle, echo],
])('handles insertion notifications before the RPC result %#', async (a, b, c) => {
  const f = await fixture([a, b, c])
  await f.prompt()
  expect(f.journal.idle).toHaveBeenCalledTimes(1)
})
it('keeps waiting after a cancellation request and preserves cancelled as the stop reason', async () => {
  const f = await fixture([running, echo])
  const pending = f.prompt()
  await f.ack
  expect(await f.routes.cancel()).toBe(true)
  expect(await f.routes.cancel()).toBe(false)
  expect(f.journal.idle).not.toHaveBeenCalled()
  await f.send({ ...idle, stopReason: 'cancelled' })
  await pending
  expect(f.cancelled).toHaveBeenCalledExactlyOnceWith({ sessionId: 'root' })
  expect(f.journal.idle).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ stopReason: 'cancelled' }))
})
it.each([
  running,
  { sessionUpdate: 'state_update', state: 'requires_action' },
  { sessionUpdate: 'state_update', state: 'unknown' },
] as const)('does not start from $state', async (initial) => {
  const f = await fixture([], initial)
  await expect(f.prompt()).rejects.toThrow()
  expect(f.calls).toHaveLength(0)
})
it('never settles a foreign echo or automatically resubmits an uncertain attempt', async () => {
  const f = await fixture([running, { ...echo, messageId: 'other' }, idle])
  await expect(f.prompt()).rejects.toThrow(/uncertain/)
  await expect(f.prompt()).rejects.toThrow()
  expect(f.journal.idle).not.toHaveBeenCalled()
  expect(f.calls).toHaveLength(1)
})
it('stops waiting on lost ownership after acceptance without resending', async () => {
  const f = await fixture([running, echo])
  const done = f.prompt()
  await f.ack
  f.lifetime.abort()
  await expect(done).rejects.toMatchObject({ kind: 'aborted' })
  expect(f.journal.idle).not.toHaveBeenCalled()
  expect(f.calls).toHaveLength(1)
})
it.each(['begin', 'accepted', 'idle'] as const)('blocks resubmission if journal.%s fails', async (step) => {
  const f = await fixture([running, echo, idle])
  f.journal[step].mockRejectedValueOnce(new Error('disk unavailable'))
  await expect(f.prompt()).rejects.toThrow('disk unavailable')
  await expect(f.prompt()).rejects.toThrow()
  expect(f.calls).toHaveLength(step === 'begin' ? 0 : 1)
})
