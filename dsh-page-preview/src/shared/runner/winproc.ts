/**
 * Windows 只读探针（方案 §9.2、§6.8）：进程表、启动时间、TCP 监听归属。
 *
 * - 进程表与启动时间来自 CIM `Win32_Process`（PowerShell），启动时间取 CreationDate 的 UTC FILETIME
 *   十进制串：定长可比较，既作防 PID 复用的身份，也用于判断父子先后（Windows 不重挂孤儿，PPID
 *   可能指向已退出或被复用的 PID）。
 * - 用系统 netstat 数字端点和 PID 核对监听，避免每次检查启动 PowerShell 再加载 NetTCPIP 模块。
 * - Windows 没有进程组；组归属由 process-table.ts 的 `groupMembersOf` 按「组长后代 + 创建时间一致」
 *   判定，此处只提供原始事实。合成输出见 winproc.test.ts，实际监听和释放见 dsh-host.test.mjs。
 */

import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { ProcessIdentity } from './process-table.ts'

const execFileAsync = promisify(execFile)

/** 系统自带 Windows PowerShell 5.1 的绝对路径；不依赖 PATH，避免被同名程序劫持。 */
function powershellPath(): string {
  const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows'
  return join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
}

async function powershell(script: string): Promise<string> {
  const { stdout } = await execFileAsync(powershellPath(),
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    { windowsHide: true, maxBuffer: 32 * 1024 * 1024, timeout: 30_000 })
  return stdout
}

const PROCESS_TABLE_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  'Get-CimInstance -ClassName Win32_Process | ForEach-Object {',
  '  if ($_.CreationDate) { "{0}`t{1}`t{2}" -f $_.ProcessId, $_.ParentProcessId, $_.CreationDate.ToFileTimeUtc() }',
  '}',
].join('\n')

/** 每行 `pid<TAB>ppid<TAB>filetime`。Windows 无进程组：pgid 填自身 PID，组判定见 groupMembersOf。 */
export function parseWinProcessTable(stdout: string): Map<number, ProcessIdentity> {
  const table = new Map<number, ProcessIdentity>()
  for (const line of stdout.split(/\r?\n/)) {
    if (line.trim() === '') continue
    const match = /^(\d+)\t(\d+)\t(\d+)$/.exec(line.trim())
    if (!match) throw new Error('Unexpected Windows process table output')
    const pid = Number(match[1])
    table.set(pid, { pid, ppid: Number(match[2]), pgid: pid, startTime: match[3]! })
  }
  return table
}

export async function winProcessTable(): Promise<Map<number, ProcessIdentity>> {
  return parseWinProcessTable(await powershell(PROCESS_TABLE_SCRIPT))
}

/** 进程不存在时返回 undefined；其余失败（权限、PowerShell 不可用）如实抛出。 */
export async function winProcessStartTime(pid: number): Promise<string | undefined> {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new RangeError('PID must be a positive integer')
  const stdout = await powershell([
    "$ErrorActionPreference = 'Stop'",
    `$p = Get-CimInstance -ClassName Win32_Process -Filter 'ProcessId = ${pid}'`,
    'if ($p -and $p.CreationDate) { $p.CreationDate.ToFileTimeUtc() }',
  ].join('\n'))
  const text = stdout.trim()
  if (text === '') return undefined
  if (!/^\d+$/.test(text)) throw new Error('Unexpected Windows process start-time output')
  return text
}

export interface WinListener { address: string; port: number; pid: number }

/** TCP 监听的远端是未指定地址和零端口。按端点区分连接，不依赖本地化的状态文本。 */
export function parseWinListeners(stdout: string): WinListener[] {
  const listeners: WinListener[] = []
  let sawHeader = false
  for (const line of stdout.split(/\r?\n/)) {
    if (/\sPID\s*$/.test(line)) sawHeader = true
    if (!/^\s*TCP\s/i.test(line)) continue
    const match = /^TCP\s+(\[[^\]]+\]|[\d.]+):(\d+)\s+(\S+)\s+(?:(.+?)\s+)?(\d+)$/i.exec(line.trim())
    if (!match) throw new Error('Unexpected Windows TCP listener output')
    sawHeader = true
    if (match[4] && /^[a-z_]+$/i.test(match[4]) && !/^listen(?:ing)?$/i.test(match[4])) continue
    if (match[3] !== '0.0.0.0:0' && match[3] !== '[::]:0') continue
    const address = match[1]!.replace(/^\[|\]$/g, '')
    listeners.push({ address, port: Number(match[2]), pid: Number(match[5]) })
  }
  if (!sawHeader) throw new Error('Unexpected Windows TCP listener table')
  return listeners
}

export async function winTcpListeners(): Promise<WinListener[]> {
  const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows'
  const { stdout } = await execFileAsync(join(root, 'System32', 'netstat.exe'), ['-ano'],
    { windowsHide: true, maxBuffer: 32 * 1024 * 1024, timeout: 30_000 })
  return parseWinListeners(stdout)
}

/** 只接受 loopback 监听；`0.0.0.0` / `::` 是所有网卡，不算本机隔离的预览服务。 */
export function isLoopbackAddress(address: string): boolean {
  return address === '::1' || /^(?:::ffff:)?127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/i.test(address)
}

/** FILETIME 十进制串比较；返回负数表示 a 早于 b。 */
export function compareStartTime(a: string, b: string): number {
  const left = BigInt(a)
  const right = BigInt(b)
  if (left === right) return 0
  return left < right ? -1 : 1
}
