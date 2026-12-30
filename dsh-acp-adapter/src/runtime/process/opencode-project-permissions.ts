const toolPattern = /^[a-zA-Z0-9_-]{1,128}$/u
// OpenCode's MCP tool names normalize UTF-16 code units (without a Unicode regex flag).
// Its native wildcard evaluator compares actions case-insensitively on Windows.
function nativeMcpName(name: string): string {
  return name.replace(/[^a-zA-Z0-9_-]/g, '_')
}

function actionKey(action: string, platform: NodeJS.Platform): string {
  // The upstream RegExp has no 'u' flag; non-ASCII characters do not fold
  // into a literal ASCII action (for example, the Kelvin sign is not 'k').
  return platform === 'win32' ? action.replace(/[A-Z]/g, (letter) => letter.toLowerCase()) : action
}

export function uniqueOpenCodeProjectTools(
  selected: readonly string[],
  definitions: ReadonlyMap<string, unknown>,
  platform: NodeJS.Platform = process.platform,
): Set<string> {
  if (!selected.length) return new Set()
  const owners = new Map<string, string | null>()
  for (const name of definitions.keys()) {
    const key = actionKey(nativeMcpName(name), platform)
    owners.set(key, owners.has(key) ? null : name)
  }
  return new Set(selected.filter((tool) => toolPattern.test(tool) && owners.get(actionKey(tool, platform)) === tool))
}
