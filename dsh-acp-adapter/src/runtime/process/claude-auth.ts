import { pinnedAdapterVersion } from './adapter-version.ts'

const name = '@agentclientprotocol/claude-agent-acp'
const flag = '--hide-claude-auth'
export function claudeLaunch(argv: readonly string[]) {
  return argv.some(
    (arg) =>
      /(?:^|[\\/])claude(?:-agent-acp|-acp)?(?:\.(?:cmd|exe)|@[^/]+)?$/i.test(arg) ||
      /(?:^|[\\/])claude-agent-acp[\\/]dist[\\/]index\.js$/i.test(arg),
  )
}
export function guardedArgs(command: string, args: readonly string[], runtime?: string) {
  return (runtime === 'claude' || claudeLaunch([command, ...args])) && !args.includes(flag)
    ? [...args, flag]
    : [...args]
}
export function checkClaudeEnvironment(env: Record<string, string>) {
  const routes = ['CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY']
  const selected = routes.filter((key) => env[key] === '1')
  const cloud = selected[0]
  const conflicting = Object.entries({ ...process.env, ...env }).some(([key, value]) => {
    if (!value) return false
    if (/^CLAUDE_CODE_USE_/i.test(key)) return key !== cloud
    if (/^ANTHROPIC_API_KEY$/i.test(key)) return !!cloud || key !== 'ANTHROPIC_API_KEY'
    return /^(?:CLAUDE_CODE_(?:OAUTH_TOKEN.*|EXECUTABLE|SKIP_.*AUTH)|ANTHROPIC_(?:AUTH_TOKEN|.*BASE_URL|CUSTOM_HEADERS)|AWS_ENDPOINT_URL.*|CLOUD_ML_UNIVERSE_DOMAIN|GOOGLE_CLOUD_UNIVERSE_DOMAIN)$/i.test(
      key,
    )
  })
  // Provider SDKs resolve credentials themselves. Never silently select a cloud from the parent.
  const configured =
    cloud === 'CLAUDE_CODE_USE_BEDROCK'
      ? env.AWS_REGION?.trim() && env.AWS_PROFILE?.trim()
      : cloud === 'CLAUDE_CODE_USE_VERTEX'
        ? env.ANTHROPIC_VERTEX_PROJECT_ID?.trim() && env.CLOUD_ML_REGION?.trim()
        : cloud === 'CLAUDE_CODE_USE_FOUNDRY'
          ? /^[a-z0-9-]+$/i.test(env.ANTHROPIC_FOUNDRY_RESOURCE ?? '')
          : env.ANTHROPIC_API_KEY?.trim()
  if (!configured || selected.length > 1 || conflicting)
    throw new Error(
      'Claude ACP requires an explicit ANTHROPIC_API_KEY or one configured cloud provider without alternate authentication or endpoints',
    )
}

// A wrapper can conceal the product until initialize. Check actual process
// options before publishing the connection, including discovery and v2.
export function checkClaudePeer(
  launch: { argv: readonly string[]; env: Record<string, string> },
  peer?: { name: string; version: string } | null,
) {
  if (peer?.name !== name) return
  if (!launch.argv.includes(flag) || !claudeLaunch(launch.argv) || peer.version !== pinnedAdapterVersion(name))
    throw new Error('Claude ACP requires the pinned bridge with --hide-claude-auth')
  checkClaudeEnvironment(launch.env)
}
