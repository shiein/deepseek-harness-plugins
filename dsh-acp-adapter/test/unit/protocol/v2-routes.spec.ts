import { expect, it, vi, onTestFinished } from 'vitest'
import * as v2 from '@agentclientprotocol/sdk/experimental/v2'
import { SessionRoutes } from '../../../src/protocol/v2/routes.ts'

const command: v2.RequestPermissionRequest = {
  sessionId: 'root',
  title: 'Run tests',
  description: 'Local project',
  subject: { type: 'command', command: 'pnpm test', cwd: '/workspace' },
  options: [
    { kind: 'allow_once', optionId: 'yes', name: 'Allow once' },
    { kind: 'reject_once', optionId: 'no', name: 'Deny' },
  ],
}
const cancel = { outcome: { outcome: 'cancelled' } }
const signal = new AbortController().signal
async function fixture() {
  const lifetime = new AbortController()
  const current = vi.fn(() => true)
  const app = v2.client()
  const routes = new SessionRoutes(app, current, '/workspace')
  const allowed = vi.fn((id: string, _parent?: string) => id === 'root')
  const update = vi.fn()
  const choose = vi.fn(
    async (_req: v2.RequestPermissionRequest, _signal: AbortSignal): Promise<string | undefined> => 'no',
  )
  const owner = { signal: lifetime.signal, allowed, update, choose }
  let end!: () => void
  const a = new TransformStream<v2.AnyMessage, v2.AnyMessage>({
    start(c) {
      end = () => c.terminate()
    },
  })
  const b = new TransformStream<v2.AnyMessage, v2.AnyMessage>()
  const info = { name: 'mock', version: '1' }
  const peer = v2
    .agent()
    .onRequest('initialize', () => ({ protocolVersion: 2, info, capabilities: { session: {} } }))
    .onRequest('session/new', () => ({ sessionId: 'root' }))
    .connect({ readable: a.readable, writable: b.writable })
  const client = app.connect({ writable: a.writable, readable: b.readable })
  onTestFinished(async () => {
    client.close()
    end()
    await peer.closed
  })
  await client.agent.request('initialize', { protocolVersion: 2, info, capabilities: {} })
  await routes.start({ kind: 'new' }, owner, () => {})
  return { routes, owner, peer, choose, current, allowed, update, lifetime }
}
const announce = (sessionId: string, child: string): v2.UpdateSessionNotification => ({
  sessionId,
  update: { sessionUpdate: 'subagent_update', sessionId: child },
})
it('passes the original command and rejected option id unchanged', async () => {
  const { routes, choose } = await fixture()
  expect(await routes.permission(command, signal)).toEqual({ outcome: { outcome: 'selected', optionId: 'no' } })
  expect(choose.mock.calls[0]?.[0]).toEqual(command)
})
it('does not inherit parent authority and checks all ancestors even after approval', async () => {
  const { routes, allowed, choose, update } = await fixture()
  const req = {
    ...command,
    sessionId: 'child',
    subject: { type: 'tool_call' as const, toolCall: { toolCallId: 'c', title: 'read' } },
  }
  expect(await routes.permission(req, signal)).toEqual(cancel)
  routes.receive(announce('root', 'child'))
  expect(await routes.permission(req, signal)).toEqual(cancel)
  expect(choose).not.toHaveBeenCalled()
  allowed.mockReturnValue(true)
  routes.receive(announce('child', 'nested'))
  expect(update).toHaveBeenCalledTimes(2)
  choose.mockImplementationOnce(async () => {
    allowed.mockImplementation((id) => id !== 'root')
    return 'yes'
  })
  expect(await routes.permission(req, signal)).toEqual(cancel)
  expect(choose.mock.calls[0]?.[0]).toEqual(req)
  expect(allowed).toHaveBeenCalledWith('child', 'root')
  expect(await routes.permission({ ...command, sessionId: 'nested' }, signal)).toEqual(cancel)
  expect(choose).toHaveBeenCalledTimes(1)
})
it.each(['root', 'child'])('closes routes on a cyclic announcement of %s', async (child) => {
  const { routes, allowed } = await fixture()
  allowed.mockReturnValue(true)
  routes.receive(announce('root', 'child'))
  expect(() => routes.receive(announce('child', child))).toThrow(/ownership/)
  expect(await routes.permission(command, signal)).toEqual(cancel)
})
it.each(['request', 'principal', 'connection'])('dismisses a pending approval on %s revocation', async (reason) => {
  const { routes, choose, lifetime } = await fixture()
  const local = new AbortController()
  choose.mockReturnValueOnce(new Promise(() => {}))
  const pending = routes.permission(command, local.signal)
  if (reason === 'request') local.abort()
  else if (reason === 'principal') lifetime.abort()
  else routes.close()
  expect(await pending).toEqual(cancel)
  expect(choose.mock.calls[0]?.[1].aborted).toBe(true)
})
it('declines missing or unknown subjects, ambiguous options, stale or unoffered choices', async () => {
  const { routes, choose, current } = await fixture()
  for (const change of [
    { sessionId: 'foreign' },
    { subject: null },
    { subject: { type: '_future' as const } },
    { options: [...command.options, ...command.options] },
    { options: [{ ...command.options[0]!, kind: '_future' as const }] },
  ]) {
    expect(await routes.permission({ ...command, ...change }, signal)).toEqual(cancel)
  }
  expect(choose).not.toHaveBeenCalled()
  choose.mockResolvedValueOnce('other')
  expect(await routes.permission(command, signal)).toEqual(cancel)
  choose.mockImplementationOnce(async () => {
    current.mockReturnValue(false)
    return 'yes'
  })
  expect(await routes.permission(command, signal)).toEqual(cancel)
})
it('routes the SDK permission method and rejects an unregistered session on the wire', async () => {
  const { peer, choose } = await fixture()
  expect(await peer.client.request('session/request_permission', { ...command, sessionId: 'other' })).toEqual(cancel)
  expect(await peer.client.request('session/request_permission', command)).toEqual({
    outcome: { outcome: 'selected', optionId: 'no' },
  })
  expect(choose).toHaveBeenCalledTimes(1)
})
