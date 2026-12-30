import type { AcpAgentConfig } from '../../contract/agent-config.ts'
import type { SubprocessSeam } from '../../runtime/process/subprocess.ts'
import { queryExecutableVersion } from '../../runtime/process/executable-version.ts'
import { readAccountCli } from './cli.ts'
import { windowsAgentCommand } from '../../runtime/process/windows-npm-launch.ts'
import type { AccountFields } from './fields.ts'

export async function readAntigravityAccount(
  seam: SubprocessSeam,
  profile: AcpAgentConfig,
  signal: AbortSignal,
  platform: string = process.platform,
): Promise<AccountFields> {
  const launcher = { command: profile.command, pin: true }
  const [command] = await windowsAgentCommand(launcher, profile.env, seam, signal, platform)
  const resolved = { ...profile, command }
  const version = await queryExecutableVersion(seam, command, profile.env, signal)
  signal.throwIfAborted()
  const release = /^(\d+)\.(\d+)\.(\d+)$/.exec(version ?? '')
  if (!release) throw new Error('Unknown Antigravity version')
  const major = Number(release[1]),
    minor = Number(release[2]),
    patch = Number(release[3])
  const hasUsage = major > 1 || (major === 1 && (minor > 5 || (minor === 5 && patch >= 22)))
  if (!hasUsage) return { plan: null, credits: null, windows: [], reason: 'cli-upgrade' }
  return readAccountCli(seam, resolved, 'antigravity', signal)
}
