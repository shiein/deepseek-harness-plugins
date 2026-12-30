import { checkClaudePeer } from '../../runtime/process/claude-auth.ts'
import { createHash } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import * as v2 from '@agentclientprotocol/sdk/experimental/v2'
import { adapterVersion } from '../../runtime/process/adapter-version.ts'
import { AcpAgentProcess } from '../../runtime/process/agent-process.ts'
import type { AcpConnectionSpec } from '../../runtime/process/types.ts'
import { prepareProcess, processStreams } from '../stdio.ts'
import { AcpClientConnection, DEFAULT_INITIALIZE_TIMEOUT_MS } from '../v1/connection.ts'
import { AcpClientError } from '../v1/errors.ts'
import type { AcpConnectionOptions } from '../v1/types.ts'
import { SessionRoutes } from './routes.ts'
import { observeInitialize } from './initialize.ts'

type Selection = { mode: 'auto'; boundVersion?: never } | { mode: 1 | 2; boundVersion?: 1 | 2 }

interface Admission {
  /** Revalidate the same launch identity and scope before each process and before returning it. */
  allowed: () => boolean
  signal?: AbortSignal
  /** Opt in only with an opaque token owned by one authorized profile generation.
   * Rotate it on account, runtime installation, workspace or policy changes. */
  versionScope?: object
}

// v2 is already the default first handshake. Only remember a proven v1 retry,
// never a forced selection, a capability restriction or a failed handshake.
const v1Hints = new WeakMap<object, { key: string; expires: number }>()

async function launchKey(spec: AcpConnectionSpec, info: AcpConnectionOptions['clientInfo']) {
  const command = spec.argv[0]
  if (!spec.subprocess.localExecution || spec.wrapArgv || spec.spawnPlan || !command || !isAbsolute(command)) return
  const file = await stat(command, { bigint: true })
  if (!file.isFile()) return
  return createHash('sha256')
    .update(JSON.stringify([spec.argv, spec.cwd, spec.env, info]))
    .update([file.dev, file.ino, file.size, file.mtimeNs, file.ctimeNs].join('/'))
    .digest('hex')
}

type Negotiated =
  | { version: 1; connection: AcpClientConnection; fallback: boolean; close: () => Promise<void> }
  | { version: 2; connection: v2.ClientConnection; routes: SessionRoutes; fallback: false; close: () => Promise<void> }

/**
 * Internal preview transport. No Host profile opts in until its v2 permission,
 * update and resume handlers pass admission. Existing v1 consumers stay on
 * the synchronous constructor and never import the experimental SDK.
 */
export async function negotiate(
  spec: AcpConnectionSpec,
  selection: Selection & Admission,
  options: AcpConnectionOptions = {},
): Promise<Negotiated> {
  const { signal, mode, boundVersion } = selection
  const deadline = performance.now() + (options.initializeTimeoutMs ?? DEFAULT_INITIALIZE_TIMEOUT_MS)
  const cancelled = () => new AcpClientError('aborted', 'ACP initialization cancelled or no longer authorized')
  const timeout = () => new AcpClientError('timeout', 'ACP initialization budget exhausted')
  function remaining() {
    if (signal?.aborted || !selection.allowed()) throw cancelled()
    const ms = Math.ceil(deadline - performance.now())
    if (!Number.isSafeInteger(ms) || ms <= 0 || ms > 2147483647) throw timeout()
    return ms
  }
  async function openV1(fallback: boolean): Promise<Negotiated> {
    remaining()
    const connection = new AcpClientConnection(spec, options)
    try {
      await connection.initialize({ timeoutMs: remaining(), ...(signal ? { signal } : {}) })
      remaining()
      return { version: 1, connection, fallback, close: () => connection.close() }
    } catch (error) {
      await connection.close()
      throw error
    }
  }
  if (boundVersion !== undefined && boundVersion !== mode)
    throw new AcpClientError('protocol-error', 'Cannot change an existing ACP binding version')
  if (mode === 1) return openV1(false)
  // Never drop an installed v1 handler silently. Until equivalent v2 dispatch
  // exists, those profiles must stay on the original transport.
  if (
    options.fileSystemHandlers ||
    options.terminalHandlers ||
    options.enableClaudeDraftSubagents ||
    options.onElicitationRequest ||
    options.onPermissionRequest ||
    options.onSessionUpdate ||
    options.enableSessionCursors
  ) {
    if (mode === 'auto') return openV1(false)
    throw new AcpClientError('protocol-error', 'This ACP client capability requires v1')
  }

  remaining()
  const scope = mode === 'auto' && selection.versionScope
  const key = scope ? await launchKey(spec, options.clientInfo) : undefined
  remaining()
  if (scope && key) {
    const hint = v1Hints.get(scope)
    if (hint?.key === key && hint.expires > performance.now()) {
      try {
        return await openV1(false)
      } catch (error) {
        if (v1Hints.get(scope) === hint) v1Hints.delete(scope)
        throw error
      }
    }
    v1Hints.delete(scope)
  }
  const app = v2.client()
  const routes = new SessionRoutes(
    app,
    () => selection.allowed() && (options.hostOperationsAllowed?.() ?? true),
    spec.cwd,
  )
  const { args } = prepareProcess(spec)
  const child = new AcpAgentProcess(args, options)
  let client: v2.ClientConnection | undefined
  async function close() {
    try {
      routes.close()
      client?.close()
    } finally {
      await child.close()
    }
  }
  let retained = false
  try {
    const observed = observeInitialize(v2.ndJsonStream(...processStreams(child)))
    const connection = app.connect(observed.stream)
    client = connection
    const interrupted = Promise.withResolvers<never>()
    const abort = () => interrupted.reject(cancelled())
    const timer = setTimeout(() => interrupted.reject(timeout()), remaining())
    signal?.addEventListener('abort', abort, { once: true })
    try {
      const response = await Promise.race([
        connection.agent.request('initialize', {
          protocolVersion: v2.PROTOCOL_VERSION,
          info: options.clientInfo ?? { name: '@zaimokuza/dsh-acp-adapter', version: adapterVersion },
          capabilities: {},
        }),
        child.failureArm,
        interrupted.promise,
      ])
      remaining()
      if (observed.selected() !== 2 || response.protocolVersion !== 2 || connection.signal.aborted)
        throw new AcpClientError('protocol-error', 'Invalid ACP v2 initialization response')
      checkClaudePeer(args, response.info)
      retained = true
      return { version: 2, connection, routes, fallback: false, close }
    } catch (error) {
      if (mode !== 'auto' || observed.selected() !== 1 || child.failure) throw error
      remaining()
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
    }
  } finally {
    if (!retained) await close()
  }
  // A close request or the leader exiting does not prove the provider-owned range is empty.
  if (!child.isCleanupConfirmed || child.failure)
    throw new AcpClientError('crash', 'ACP v2 cleanup not confirmed. Refusing v1 restart.')
  if (child.exited?.code !== 0 || child.exited.signal !== null)
    throw new AcpClientError('crash', 'ACP v2 process did not exit cleanly. Refusing v1 restart.')
  remaining()
  if (key && key !== (await launchKey(spec, options.clientInfo))) throw cancelled()
  const result = await openV1(true)
  if (scope && key) v1Hints.set(scope, { key, expires: performance.now() + 5 * 60_000 })
  return result
}
