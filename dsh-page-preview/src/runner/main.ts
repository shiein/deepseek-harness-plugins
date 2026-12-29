/** Runner 子进程入口（方案 §6.5、§9.2）；显式执行才安装 IPC，断连/信号/异常先收束自有资源。 */
import { isAbsolute, resolve } from 'node:path'
import { realpath } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { parseHostMessage } from '../shared/plan-schema.ts'
import { runnerPaths } from '../shared/runner/paths.ts'
import type { RunnerToHost } from '../shared/ipc.ts'
import { DiagnosticCode } from '../shared/errors.ts'
import { RunnerController } from './controller.ts'

export async function runRunner(workspaceRoot: string, dataDir: string): Promise<void> {
  if (!process.send || !isAbsolute(workspaceRoot) || !isAbsolute(dataDir)) throw new Error('Runner requires IPC and absolute workspace/data directories')
  let initializing: Promise<RunnerController>
  let starting = Promise.resolve()
  let shutdown: ReturnType<RunnerController['shutdown']> | undefined
  const stop = async () => {
    const controller = await initializing
    // start 回执可能因 IPC 断开而失败。结束时仍要清理已经分配的资源。
    try { await starting } catch (error) { controller.logFatal(error) }
    return shutdown ??= controller.shutdown()
  }
  let closing: Promise<void> | undefined
  let exitRequested = false
  const send = async (message: RunnerToHost) => {
    if (!process.connected || !process.send) return
    await new Promise<void>((resolve, reject) => process.send!(message, error => error && process.connected ? reject(error) : resolve()))
  }
  const finish = (code: number) => {
    exitRequested = true
    if (closing) return closing
    closing = (async () => {
      let finalCode = code
      try { if ((await stop()).status !== 'ok') finalCode = 1 }
      catch { finalCode = 1 }
      process.exit(finalCode)
    })()
    return closing
  }
  process.on('disconnect', () => { void finish(0) })
  process.on('SIGTERM', () => { void finish(0) })
  process.on('SIGINT', () => { void finish(0) })
  const fatal = (error: unknown) => {
    void initializing.then(controller => controller.logFatal(error)).finally(() => finish(1))
  }
  process.on('uncaughtException', fatal)
  process.on('unhandledRejection', fatal)
  initializing = realpath(workspaceRoot).then(root =>
    RunnerController.create(root, dataDir, runnerPaths(dataDir, root).services, message => {
      void send(message).catch(() => finish(1))
    }))
  const controller = await initializing
  if (exitRequested) return
  process.on('message', raw => {
    void (async () => {
      let message
      try { message = parseHostMessage(raw) }
      catch {
        const requestId = typeof raw === 'object' && raw !== null && 'requestId' in raw && typeof raw.requestId === 'string' ? raw.requestId : undefined
        if (requestId) await send({ type: 'ack', requestId, ok: false, result: { status: 'error' }, diagnostics: [{ code: DiagnosticCode.configInvalid, phase: 'plan', message: 'Invalid Host IPC message' }] })
        return
      }
      if (exitRequested) return
      if (message.type === 'shutdown') {
        exitRequested = true
        const result = await stop()
        const ok = result.status === 'ok'
        await send({ type: 'ack', requestId: message.requestId, ok, result })
        await finish(ok ? 0 : 1)
        return
      }
      const run = async () => {
        const ack = await controller.handle(message)
        if (ack) await send(ack)
      }
      if (message.type === 'start') await (starting = starting.then(run))
      else await run()
    })().catch(() => finish(1))
  })
  await send({ type: 'ready-for-commands', pid: process.pid, node: { executable: process.execPath, version: process.version } })
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void runRunner(process.argv[2] ?? '', process.argv[3] ?? '').catch(() => {
    process.stderr.write('Runner initialization failed\n')
    process.exit(1)
  })
}
