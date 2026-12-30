import { expect, it } from 'vitest'
import * as v1 from '@agentclientprotocol/sdk/unstable'
import * as v2 from '@agentclientprotocol/sdk/experimental/v2'
import { initializeVersion, observeInitialize } from '../../../src/protocol/v2/initialize.ts'

const info = { name: 'test', version: '1' }
const one = { protocolVersion: 1, agentInfo: info, agentCapabilities: { loadSession: true } }
const two = { protocolVersion: 2, info, capabilities: {} }
const success = { jsonrpc: '2.0' as const, id: 0, result: one }

it.each([
  { id: '0' },
  { id: null },
  { jsonrpc: '1.0' },
  { method: 'initialize' },
  { error: { code: -32022 } },
  { result: { ...one, info } },
  { result: { ...one, capabilities: {} } },
  { result: { ...two, agentInfo: info } },
  { result: { ...one, protocolVersion: 3 } },
  { result: { ...one, agentCapabilities: { loadSession: 1 } } },
  { result: { ...one, agentInfo: {} } },
  { result: { ...one, authMethods: [{}] } },
])('refuses ambiguous initialize frame %#', (change) => {
  expect(initializeVersion({ ...success, ...change } as v2.AnyMessage, 0)).toBeUndefined()
})

it.each(['v1', 'v2', 'both'])('observes SDK router %s without changing SDK validation', async (mode) => {
  const router = v2.agentProtocolRouter()
  if (mode !== 'v2') router.withV1(v1.agent().onRequest('initialize', () => one))
  if (mode !== 'v1') router.withV2(v2.agent().onRequest('initialize', () => two))
  let end!: () => void
  const outgoing = new TransformStream<v2.AnyMessage, v2.AnyMessage>({
    start(controller) {
      end = () => controller.terminate()
    },
  })
  const incoming = new TransformStream<v2.AnyMessage, v2.AnyMessage>()
  const remote = router.connect({ readable: outgoing.readable, writable: incoming.writable })
  const observed = observeInitialize({ readable: incoming.readable, writable: outgoing.writable })
  const client = v2.client().connect(observed.stream)
  try {
    const result = client.agent.request('initialize', two)
    if (mode === 'v1') await expect(result).rejects.toThrow()
    else await expect(result).resolves.toMatchObject(two)
    expect(observed.selected()).toBe(mode === 'v1' ? 1 : 2)
  } finally {
    await client.close()
    end()
    await remote.closed
  }
})

it.each([
  { ...success, id: '0' },
  { ...success, error: { code: -32602 } },
  { ...success, result: two },
])('late v1 cannot change selection %#', async (first) => {
  const observed = observeInitialize({
    readable: new ReadableStream({
      start(c) {
        c.enqueue(first)
        c.enqueue(success)
        c.close()
      },
    }),
    writable: new WritableStream(),
  })
  await observed.stream.writable.getWriter().write({ jsonrpc: '2.0', method: 'initialize', id: 0, params: two })
  const reader = observed.stream.readable.getReader()
  expect((await reader.read()).value).toBe(first)
  expect((await reader.read()).value).toBe(success)
  expect(observed.selected()).not.toBe(1)
})

it.each([
  { requested: 2, supported: [1] },
  { requested: 1, supported: [1] },
  { requested: 2, supported: [1, 2] },
  { requested: 2, supported: [3] },
  { requested: 2, supported: [1, '2'] },
  { requested: 2, supported: [] },
])('rejects all version refusals %#', (data) => {
  expect(
    initializeVersion({ jsonrpc: '2.0', id: 0, error: { code: -32022, message: 'unsupported', data } }, 0),
  ).toBeUndefined()
})
