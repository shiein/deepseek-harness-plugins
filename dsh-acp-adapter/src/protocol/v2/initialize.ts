import { createRequire } from 'node:module'
import type { AnyMessage, Stream } from '@agentclientprotocol/sdk/experimental/v2'
import { z } from 'zod'

// The v2 SDK validates as v2 before exposing the negotiated version. Only
// an unambiguous v1 success may authorize another process. Validate the raw
// frame against the same pinned schema as the existing /unstable client.
// -32022 means there was no common version. Even a contradictory
// supported:[1] inside that error is not a successful version selection.
let v1: z.ZodType | undefined
function validV1(value: unknown): boolean {
  if (!v1) {
    const { $defs } = createRequire(import.meta.url)('@agentclientprotocol/sdk/schema/v1/schema.unstable.json')
    v1 = z.fromJSONSchema({ $defs, ...$defs.InitializeResponse })
  }
  return v1.safeParse(value).success
}

export function initializeVersion(frame: AnyMessage, id: string | number): 1 | 2 | undefined {
  if (
    frame.jsonrpc !== '2.0' ||
    !('id' in frame) ||
    frame.id !== id ||
    'method' in frame ||
    'error' in frame ||
    !('result' in frame)
  )
    return
  const result = frame.result
  if (!result || typeof result !== 'object' || !('protocolVersion' in result)) return
  if (result.protocolVersion === 1 && !('capabilities' in result) && !('info' in result) && validV1(result)) return 1
  // This is only a candidate. The SDK must also accept the v2 response.
  if (result.protocolVersion === 2 && !('agentCapabilities' in result) && !('agentInfo' in result)) return 2
}

/** One reader, no buffering of payloads. An unexpected first frame locks out downgrade. */
export function observeInitialize(stream: Stream) {
  let id: string | number | undefined
  let version: 1 | 2 | undefined
  let observed = false
  const writer = stream.writable.getWriter()
  const writable = new WritableStream<AnyMessage>({
    write(message) {
      if (!observed) {
        if (
          id === undefined &&
          'method' in message &&
          message.method === 'initialize' &&
          'id' in message &&
          message.id !== null
        )
          id = message.id
        else observed = true
      }
      return writer.write(message)
    },
    close: () => writer.close(),
    abort: (reason) => writer.abort(reason),
  })
  const readable = stream.readable.pipeThrough(
    new TransformStream<AnyMessage, AnyMessage>({
      transform(message, controller) {
        if (!observed) {
          observed = true
          if (id !== undefined) version = initializeVersion(message, id)
        }
        controller.enqueue(message)
      },
    }),
  )
  return { stream: { readable, writable }, selected: () => version }
}
