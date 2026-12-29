/* 启动、边界与释放回归（方案 §6.5、§6.8、§9.2）。 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { projectPlugins } from '../../src/adapters/vite/worker-core.ts'
import { configureCliCache } from '../../src/adapters/vue/cli/worker.ts'
import { parseScriptSource } from '../../src/shared/javascript.ts'
import { collectExecutionItems } from '../../src/shared/config/fingerprint.ts'
import { configFileSchema } from '../../src/shared/config/schema.ts'
import { isAllowedHost } from '../../src/runner/response-layer/host-check.ts'
import { createReportChannel } from '../../src/runner/response-layer/report-channel.ts'
import { isLoopbackAddress, parseWinListeners } from '../../src/shared/runner/winproc.ts'
import { launchCommand, platformBaseEnv } from '../../src/shared/runner/platform-env.ts'
import { UnmatchedRequestLog } from '../../src/runner/unmatched-log.ts'

test('single AST accepts JSX in JS and catches malformed TS', () => {
  const jsx = parseScriptSource('entry.js', 'export default <div/>')
  assert.equal(jsx.invalid, false)
  assert.equal(jsx.jsx, true)
  assert.ok(parseScriptSource('broken.ts', 'export const a = ;').invalid)
})

test('reject invalid Host suffixes and ports and parse localized TCP rows', () => {
  for (const host of ['[::1]evil.com', 'localhost:0', '127.0.0.1:65536', 'localhost:', '[::1]:-1']) {
    assert.equal(isAllowedHost(host), false)
  }
  assert.ok(isAllowedHost('[::1]:1234'))
  assert.ok(isLoopbackAddress('::ffff:127.1.2.3'))
  const rows = parseWinListeners([
    'TCP 127.0.0.1:23 0.0.0.0:0 45', 'TCP 127.0.0.1:24 0.0.0.0:0 ESTABLISHED 46',
    'TCP [::1]:25 [::]:0 侦听 47',
  ].join('\n'))
  assert.deepEqual(rows.map(r => r.pid), [45, 47])
  assert.deepEqual(platformBaseEnv('win32', { SYSTEMROOT: 'c' }), { SystemRoot: 'c' })
  assert.ok(launchCommand('tool.cmd', ['C:\\my dir\\'], 'win32').args[3]?.includes('dir\\\\"'))
})

test('Vite strips nested and promised mock plugins, webpack cache stays under the supplied root', async () => {
  const keep = { name: 'normal' }
  const mock = { name: 'vite:mock' }
  assert.deepEqual(await projectPlugins([false, [mock, Promise.resolve([keep, mock])]]), [keep])
  await assert.rejects(projectPlugins(Promise.reject(new Error('failed plugin'))), /failed plugin/)
  const options = { cacheDirectory: 'node_modules/.cache' }
  const config = { module: { rules: [{ oneOf: [{ use: [{ loader: 'cache-loader', options }] }] }] } }
  configureCliCache(config, 'owned', true)
  assert.equal(options.cacheDirectory, join('owned', 'cache-loader'))
  assert.deepEqual(Reflect.get(config, 'cache'), { type: 'filesystem', cacheDirectory: join('owned', 'webpack') })
})

test('build fingerprints reject directories and links to .env or outside', async t => {
  const base = await mkdtemp(join(tmpdir(), 'dsh-fingerprint-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'app')
  const file = join(root, 'vite.config.js')
  const project = { id: 'app', root: '.', runtime: {} }
  await mkdir(root)
  await mkdir(file)
  await assert.rejects(collectExecutionItems(root, project), /regular file/)
  if (process.platform === 'win32') return
  for (const target of [join(base, 'other.js'), join(root, '.env')]) {
    await rm(file, { recursive: true })
    await writeFile(target, 'private')
    await symlink(target, file)
    await assert.rejects(collectExecutionItems(root, project), /Build configuration must resolve/)
  }
})

test('scenario keys match the panel boundary and repeated query keys are a union', () => {
  for (const length of [0, 1, 256, 257]) {
    const scenarios = { ['a'.repeat(length)]: {} }
    const project = { id: 'app', root: '.', runtime: {}, scenarios }
    const parsed = configFileSchema.safeParse({ schemaVersion: 1, projects: [project] })
    assert.equal(parsed.success, length === 1 || length === 256)
  }
  const log = new UnmatchedRequestLog()
  for (const name of ['a', 'b']) log.record({ method: 'GET', path: '/q', queryKeys: [name] })
  assert.deepEqual(log.snapshot().entries[0]?.queryKeys, ['a', 'b'])
})

test('closing a build channel drains its held HTTP response and subscription', async t => {
  let subscribed!: () => void
  const active = new Promise<void>(resolve => { subscribed = resolve })
  let disposed = 0
  const channel = createReportChannel('p', 'test', () => {}, [], () => ({ build: 'a', seq: 0 }),
    undefined, undefined, () => { subscribed(); return () => { disposed++ } })
  const server = createServer((req, res) => channel(req, res, () => res.end()))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { channel.close(); server.close() })
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const request = fetch('http://127.0.0.1:' + address.port + '/__dsh_preview/build?nonce=test&since=a&seq=0')
  await active
  channel.close()
  channel.close()
  assert.equal(disposed, 1)
  assert.deepEqual(await (await request).json(), { build: 'a', seq: 0 })
})
