import { dirname } from 'node:path';
import { cmdQuote, resolveExecutable } from '../../history/host/launch.js';

export function terminalSize({ cols, rows }) {
  if (!Number.isInteger(cols) || cols < 2 || cols > 500 || !Number.isInteger(rows) || rows < 1 || rows > 200) {
    throw new Error('Invalid terminal dimensions');
  }
  return { cols, rows };
}

export function terminalCommand(plan, cwd, platform = process.platform) {
  const args = [plan.command, ...(plan.args || [])];
  if (platform === 'win32') {
    // cmd expands the command variable once. Disable AutoRun and delayed expansion, and keep
    // transcript text out of cmd's own argument line. Embedded quotes cannot be passed safely.
    if ([cwd, ...args].some((arg) => /["\x00-\x1f]/.test(arg))) {
      throw new Error('The Windows resume command contains an unsupported quote or control character');
    }
    const command = args.map(cmdQuote).join(' ');
    const line = cwd.startsWith('\\\\') ? `pushd ${cmdQuote(cwd)} && ${command}` : command;
    return {
      argv: [process.env.ComSpec || 'cmd.exe', '/d', '/v:off', '/s', '/c', '%AGENT_HISTORY_RESUME%'],
      env: { AGENT_HISTORY_RESUME: line, COLORTERM: 'truecolor' },
    };
  }
  const resolved = resolveExecutable(plan.command);
  const shell = platform === 'darwin' ? '/bin/zsh' : '/bin/bash';
  const env = { COLORTERM: 'truecolor' };
  if (!process.env.LANG && !process.env.LC_ALL) env.LANG = 'en_US.UTF-8';
  return {
    argv: [
      shell,
      '-ilc',
      'cd -- "$1" || exit; if [ -n "$2" ]; then export PATH="$2:$PATH"; fi; shift 2; exec -- "$@"',
      'agent-workspace',
      cwd,
      resolved ? dirname(resolved) : '',
      resolved || plan.command,
      ...(plan.args || []),
    ],
    env,
  };
}
