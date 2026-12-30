import { AcpClientError } from '../../protocol/v1/errors.ts'
import { homedir } from 'node:os'
import { basename, delimiter, isAbsolute, join } from 'node:path'
import { catalogCommands } from './registry-versions.ts'
import type { SubprocessSeam } from '../../runtime/process/subprocess.ts'
import { agentCommand, managedBridge } from '../../runtime/process/agent-command.ts'

const known = new Set(catalogCommands.flatMap(({ commands }) => commands))

/** No shell startup, version-manager scripts, project bins, other apps or profile-provided HOME. */
function installPath(command: string) {
  const home = homedir()
  const folders =
    process.platform === 'win32'
      ? [join(home, 'AppData/Roaming/npm'), join(home, 'AppData/Local/pnpm'), join(home, 'scoop/shims')]
      : [
          '/opt/homebrew/bin',
          '/usr/local/bin',
          join(home, 'Library/pnpm'),
          join(home, '.local/share/pnpm'),
          join(home, '.npm-global/bin'),
          join(home, '.nvm/current/bin'),
          join(home, '.local/share/mise/shims'),
        ]
  folders.push(join(home, '.local/bin'), join(home, '.volta/bin'), join(home, '.bun/bin'), join(home, '.cargo/bin'))
  if (['devin', 'grok', 'opencode', 'codebuddy', 'agy'].includes(command))
    folders.push(join(home, '.' + command, 'bin'))
  return folders.filter((path) => isAbsolute(path) && !path.includes(delimiter)).join(delimiter)
}

export class UnsupportedAgentLauncher extends Error {}

export function executableMissing(error: unknown): boolean {
  return !!error && typeof error === 'object' && 'code' in error && error.code === 'SUBPROCESS_EXECUTABLE_NOT_FOUND'
}

export function canDiscover(command: string, env: Record<string, string>, seam: SubprocessSeam) {
  return seam.localExecution && known.has(command) && !Object.keys(env).some((key) => /^path(ext)?$/i.test(key))
}

/** Resolve exactly once before launch. Only a structured miss may expand the host search. */
export async function discoverAgentCommand(
  launcher: Parameters<typeof agentCommand>[0],
  env: Record<string, string>,
  seam?: SubprocessSeam,
  signal?: AbortSignal,
  platform: string = process.platform,
): ReturnType<typeof agentCommand> {
  const { command } = launcher
  if (!seam || !canDiscover(command, env, seam) || platform !== process.platform)
    return agentCommand(launcher, env, seam, signal, platform)
  if (managedBridge(command, env, seam)) {
    try {
      return await agentCommand(launcher, env, seam, signal, platform)
    } catch (cause) {
      signal?.throwIfAborted()
      // An incomplete local install must not hide unrelated commands from the catalog.
      throw new UnsupportedAgentLauncher('ACP bridge dependency unavailable', { cause })
    }
  }
  signal?.throwIfAborted()
  let executable: string
  try {
    executable = await seam.resolveExecutable(command, {}, signal)
  } catch (error) {
    signal?.throwIfAborted()
    if (!executableMissing(error)) throw error
    const PATH = installPath(command)
    if (!PATH) throw error
    executable = await seam.resolveExecutable(command, { PATH }, signal)
  }
  if (!isAbsolute(executable)) throw new Error('Expected absolute Agent executable')
  signal?.throwIfAborted()
  if (platform !== 'win32') {
    if (basename(executable) !== command) throw new Error('Unexpected Agent executable')
    return [executable]
  }
  try {
    const prefix = await agentCommand({ ...launcher, command: executable }, env, seam, signal, platform)
    if (!/\.(cmd|bat|ps1)$/i.test(prefix[0])) return prefix
  } catch (cause) {
    signal?.throwIfAborted()
    if (!/\.cmd$/i.test(executable)) throw cause
    throw new UnsupportedAgentLauncher('Unverified Windows shim', { cause })
  }
  throw new UnsupportedAgentLauncher('Unsupported Windows launcher')
}

/** Keep pre-spawn failures in the same diagnostic category as an OS launch failure. */
export async function prepareAgentCommand(...args: Parameters<typeof discoverAgentCommand>) {
  try {
    return await discoverAgentCommand(...args)
  } catch (cause) {
    args[3]?.throwIfAborted()
    if (
      executableMissing(cause) ||
      cause instanceof UnsupportedAgentLauncher ||
      managedBridge(args[0].command, args[1], args[2])
    )
      throw new AcpClientError('spawn-failure', 'ACP command or bridge unavailable', { cause })
    throw cause
  }
}
