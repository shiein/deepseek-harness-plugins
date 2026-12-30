// Deliberately independent of the SDK so error and mixed-version frames reach
// the adapter intact. Record only synthetic handshake facts, never request bodies.
import { appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
const [, , scenario, log] = process.argv
if (!log) throw new Error('missing test log')
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line)
  appendFileSync(
    log,
    JSON.stringify({ method, version: params.protocolVersion, plan: !!params.clientCapabilities?.plan }) + '\n',
  )
  if (scenario === 'hang') continue
  const info = { name: 'mock', version: '1' }
  const v1 = { protocolVersion: 1, agentInfo: info, agentCapabilities: {} }
  const v2 = { protocolVersion: 2, info, capabilities: {} }
  const result = scenario === 'v2' ? v2 : scenario === 'mixed' ? { ...v1, info } : v1
  const body =
    scenario === 'unsupported' && params.protocolVersion === 2
      ? { error: { code: -32022, message: 'Unsupported protocol version', data: { requested: 2, supported: [1] } } }
      : scenario?.startsWith('-')
        ? { error: { code: Number(scenario), message: 'protocolVersion 1' } }
        : { result }
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...body }) + '\n')
  if (scenario === 'crash' && params.protocolVersion === 2) {
    process.exitCode = 17
    break
  }
}
