import { lstat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, toNamespacedPath } from 'node:path'
import { standardAccountEnvironment, type AcpAccountProvider } from '../../contract/account-usage.ts'
import type { AcpAgentConfig } from '../../contract/agent-config.ts'

/** Only profiles with a locally observable login can reuse a snapshot.
 * Never open login/config files to check the preview. A CLI must also confirm the
 * actual account source during the original read. A keyring can coexist with an
 * abandoned auth.json. */
export interface AccountRead {
  explicit: boolean
  checkAccess?(): void
  readonly automatic?: boolean
  /** Recheck both the calling principal and the observed login before an automatic lookup. */
  confirmLogin?(): Promise<void>
  checkFileStore?: boolean
  fileBacked?: boolean
  passive?: boolean
}

function codexHome(env: AcpAgentConfig['env']) {
  const windows = process.platform === 'win32'
  const overrides = windows ? Object.fromEntries(Object.entries(env).map(([k, v]) => [k.toUpperCase(), v])) : env
  // Inline credentials, alternate providers and wrapper overrides cannot be
  // tied to a file on this Host. Their live results remain usable once.
  if (!standardAccountEnvironment(env, process.platform)) return
  const home =
    overrides.CODEX_HOME ??
    process.env.CODEX_HOME ??
    join(overrides[windows ? 'USERPROFILE' : 'HOME'] ?? homedir(), '.codex')
  if (!isAbsolute(home) || /^(?:\\\\|\/\/)/.test(home)) return
  return home
}

export function matchesCodexHome(env: AcpAgentConfig['env'], reported: unknown): boolean {
  const home = codexHome(env)
  if (!home || typeof reported !== 'string' || !isAbsolute(reported)) return false
  if (process.platform !== 'win32') return home.replace(/\/+$/, '') === reported.replace(/\/+$/, '')
  if (!/^(?:\\\\\?\\)?[a-z]:[\\/]/i.test(reported)) return false
  return relative(toNamespacedPath(home), toNamespacedPath(reported)) === ''
}

async function revision(file: string, optional = false): Promise<string | undefined> {
  try {
    const stat = await lstat(file, { bigint: true })
    if (!stat.isFile() || (process.getuid && stat.uid !== BigInt(process.getuid())) || (!optional && stat.size === 0n))
      return
    return [stat.dev, stat.ino, stat.ctimeNs, stat.mtimeNs, stat.size].join(':')
  } catch (error) {
    if (optional && (error as NodeJS.ErrnoException).code === 'ENOENT') return 'absent'
    return
  }
}

export async function loginRevision(
  provider: AcpAccountProvider,
  profile: AcpAgentConfig,
): Promise<string | undefined> {
  if (provider !== 'codex') return
  const home = codexHome(profile.env)
  if (!home) return
  const [login, config] = await Promise.all([
    revision(join(home, 'auth.json')),
    revision(join(home, 'config.toml'), true),
  ])
  return login && config ? login + '/' + config : undefined
}
