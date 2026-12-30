import { Readable, Writable } from 'node:stream'
import type { AcpAgentProcess } from '../runtime/process/agent-process.ts'
import { ACP_SUBPROCESS_UNAVAILABLE_MESSAGE } from '../runtime/process/subprocess.ts'
import type { AcpConnectionSpec } from '../runtime/process/types.ts'
import { AcpClientError } from './v1/errors.ts'

/** Resolve the host-approved plan exactly once per spawn. Never create a shell or substitute a provider. */
export function prepareProcess(spec: AcpConnectionSpec) {
  if (spec.argv.length === 0) {
    // 配置类失败（taxonomy category='config'）：spec 组装错误，非「命令未安装」
    throw new AcpClientError(
      'spawn-failure',
      'ACP connection spec requires a non-empty argv (argv[0] is the executable)',
      { category: 'config' },
    )
  }
  if (spec.spawnPlan !== undefined && spec.wrapArgv !== undefined) {
    throw new AcpClientError(
      'spawn-failure',
      'AcpConnectionSpec.spawnPlan and wrapArgv are mutually exclusive: a spawn plan carries the final argv (already confined)',
      { category: 'config' },
    )
  }
  // fail closed：subprocess seam 必填（宿主 ctx.subprocess 的窄化产物）；
  // 缺席 = 宿主 composition 缺 subprocess-local provider（部署/配置问题，category='config'），
  // 绝不回退自制 spawn。
  if (spec.subprocess === undefined || spec.subprocess === null) {
    throw new AcpClientError('spawn-failure', ACP_SUBPROCESS_UNAVAILABLE_MESSAGE, { category: 'config' })
  }
  const argv =
    spec.spawnPlan !== undefined
      ? [...spec.spawnPlan.argv]
      : spec.wrapArgv !== undefined
        ? spec.wrapArgv([...spec.argv])
        : spec.argv
  const command = argv[0]
  if (command === undefined || command === '') {
    throw new AcpClientError(
      'spawn-failure',
      'wrapArgv/spawnPlan must yield a non-empty argv (argv[0] is the executable)',
      { category: 'config' },
    )
  }

  return {
    command,
    args: {
      argv,
      cwd: spec.cwd,
      env: spec.spawnPlan !== undefined ? spec.spawnPlan.env : spec.env,
      subprocess: spec.subprocess,
    },
  }
}

export function processStreams(child: AcpAgentProcess) {
  // Node 的 toWeb 与 SDK 期望的 lib.dom 流类型在 BYOB reader 签名上有结构性出入，
  // 仅在接缝处做一次显式收窄（运行时是同一套 Node web stream 实现；sdk-contract 先例）。
  return [
    Writable.toWeb(child.stdin) as unknown as WritableStream<Uint8Array>,
    Readable.toWeb(child.stdout) as unknown as ReadableStream<Uint8Array>,
  ] as const
}
