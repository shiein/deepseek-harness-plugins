import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const plugin = fileURLToPath(new URL('../dsh-acp-adapter/', import.meta.url))
const profile = resolve(process.argv[3] ?? join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'profiles', 'desktop'))
const readManifest = dir => JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
const pkg = readManifest(plugin)
const app = '/Applications/DeepSeek Harness.app/Contents/Info.plist'
const host = process.argv[2] ?? (process.platform === 'darwin' && existsSync(app)
  ? execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print CFBundleShortVersionString', app], { encoding: 'utf8' }).trim()
  : undefined)

function check(ok, label, problem) {
  console.log(ok ? '[通过]' : '[检查]', label, ok ? '' : problem)
  if (!ok) process.exitCode = 1
}

check(host === pkg.engines.dsh, 'DSH 版本', `需要 ${pkg.engines.dsh}，${host ? '当前为 ' + host : '请通过第一个参数指定实际版本'}`)
const files = [pkg.main, pkg.exports['./client'].default, pkg.dsh.bundle.patch]
check(files.every(file => existsSync(join(plugin, file))), '本地构建', '在 dsh-acp-adapter 目录安装依赖并运行 pnpm build')
const manifest = join(profile, 'package.json')
if (existsSync(manifest)) {
  let config
  try {
    config = readManifest(profile)
  } catch (error) {
    // Never print raw profile JSON on a parse failure.
    if (!(error instanceof SyntaxError)) throw error
    throw new Error('无法解析 profile 的 package.json')
  }
  const bundles = config?.dsh?.profile?.bundles
  check(Array.isArray(bundles) && bundles.includes(pkg.name), '插件登记', '当前 profile 未启用该包，请从本地目录安装并启用')
  const installed = join(profile, 'node_modules', ...pkg.name.split('/'))
  check(existsSync(installed) && realpathSync(installed) === realpathSync(plugin), '本地目录链接', '未链接到本仓库的 dsh-acp-adapter，检查旧链接或同名 npm 包')
} else {
  check(false, 'profile', '没有找到 package.json，请通过第二个参数指定 profile 目录')
}
if (!process.exitCode) console.log('静态检查通过。请在插件详情的设置页确认可以添加 Agent。')
