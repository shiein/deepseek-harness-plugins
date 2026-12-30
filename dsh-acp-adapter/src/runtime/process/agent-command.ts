import { readFile, realpath, stat } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { pinnedAdapterVersion, defaultBridge } from './adapter-version.ts'
import type { SubprocessSeam } from './subprocess.ts'
import { windowsAgentCommand } from './windows-npm-launch.ts'

type Prefix = [string, ...string[]]
type Launcher = { command: string; pin: boolean; provider?: string | undefined }

export function managedBridge(command: string, env: Record<string, string>, seam?: SubprocessSeam) {
  return seam?.localExecution ? defaultBridge(command, env) : undefined
}

/** Resolve the installed dependency without importing it, running npm or consulting a workspace. */
async function bridgePrefix(command: 'codex-acp' | 'claude-agent-acp', signal?: AbortSignal): Promise<Prefix> {
  const name = '@agentclientprotocol/' + command
  const expected = pinnedAdapterVersion(name)
  const root = await realpath(dirname(dirname(fileURLToPath(import.meta.resolve(name)))))
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), { encoding: 'utf8', signal }))
  const entry = 'dist/index.js'
  if (!expected || pkg.name !== name || pkg.version !== expected || pkg.bin?.[command] !== entry)
    throw new Error('Unexpected ACP bridge dependency: ' + name)
  const script = await realpath(join(root, entry))
  if (relative(root, script).split(sep).join('/') !== entry || !(await stat(script)).isFile())
    throw new Error('Invalid ACP bridge entry: ' + name)
  signal?.throwIfAborted()
  return [process.execPath, script]
}

export function agentCommandEnvironment(prefix: string | string[], env: Record<string, string>) {
  return process.versions.electron && Array.isArray(prefix) && prefix[0] === process.execPath && prefix.length > 1
    ? { ...env, ELECTRON_RUN_AS_NODE: '1' }
    : env
}

export async function agentCommand(
  launcher: Launcher,
  env: Record<string, string>,
  seam?: SubprocessSeam,
  signal?: AbortSignal,
  platform: string = process.platform,
): Promise<Prefix> {
  signal?.throwIfAborted()
  const bridge = managedBridge(launcher.command, env, seam)
  if (bridge) return bridgePrefix(bridge, signal)
  return windowsAgentCommand(launcher, env, seam, signal, platform)
}
