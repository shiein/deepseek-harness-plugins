/** 新版 DSH 的完整 Host 入口、原生工具注册与调用者隔离（方案 §4.1、§15.3）。 */
import assert from 'node:assert/strict'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRequire } from 'node:module'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import * as plugin from '../../src/index.ts'
import { installSessions, installTools, liveSession } from '../support/dsh.ts'
import { executeTool } from '../support/execute-tool.ts'

test('DSH plugin mounts six tools and serves a static preview only for its owner', { timeout: 60000 }, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-host-')))
  const ctx = new Context()
  t.after(async () => {
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  })
  const tools = installTools(ctx)
  installSessions(ctx)
  ctx.provide('workingDirectory', { get: () => root })
  const owner = await liveSession(ctx, 'owner', root)
  const other = await liveSession(ctx, 'other', root)
  await ctx.plugin(plugin, { dataDir: join(root, 'data'), trigger: 'off', nodeExecutable: process.execPath })
  const names = tools.getAll().map(tool => tool.name).sort()
  assert.deepEqual(names, ['capture', 'open', 'refresh', 'status', 'stop', 'write_scenario']
    .map(name => 'page_preview_' + name))
  await writeFile(join(root, 'index.html'), '<h1>SDK preview</h1>')
  await writeFile(join(root, 'page-preview.config.json'), JSON.stringify({
    schemaVersion: 1, projects: [{ id: 'site', root: '.', runtime: { adapter: 'static', strategy: 'static' } }],
  }))
  let seq = 0
  const invoke = async (session, name, args = {}) => {
    const result = await executeTool(tools, {
      name: 'page_preview_' + name, arguments: args, callId: ToolCallId('host-' + ++seq),
      signal: AbortSignal.timeout(30000), agent: { id: session.id, session, ctx, options: {} },
    })
    assert.equal(result.isError, false)
    return result.value
  }
  const opened = await invoke(owner, 'open', { projectId: 'site', target: { kind: 'file', path: 'index.html' } })
  assert.equal(opened.status, 'ok', JSON.stringify(opened.diagnostics))
  assert.match(await (await fetch(opened.preview.url)).text(), /<h1>SDK preview<\/h1>/)
  const require = createRequire(import.meta.url)
  assert.equal(require.cache[require.resolve('typescript')], undefined, 'plain HTML must not load TypeScript')
  assert.deepEqual((await invoke(other, 'status')).previews, [])
  const { previewId } = opened.preview
  assert.equal((await invoke(owner, 'status')).previews[0].previewId, previewId)
  assert.equal((await invoke(owner, 'stop', { previewId })).stopped[0].state, 'stopped')
})
