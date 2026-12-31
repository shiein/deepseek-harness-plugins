/** 有界源文件目录索引（方案 §5.1、§5.3）；不读文件内容、不遍历链接目录，显式根本身不因名称被排除。 */
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
export const SOURCE_EXCLUDES = new Set(['node_modules', 'dist', 'build', 'output', 'coverage'])
const PRIORITY_DIRS = new Set(['src', 'app', 'pages', 'views', 'routes', 'components', 'modules', 'features'])
const DEFERRED_DIRS = new Set([
  '__tests__', '__mocks__', '__fixtures__', '__snapshots__',
  'test', 'tests', 'e2e', 'cypress', 'playwright', 'storybook', 'stories',
  'docs', 'doc', 'assets', 'public', 'static', 'locales', 'i18n', 'mock', 'mocks',
])

export async function scanProjectFiles(root: string, budget = 5000,
  excludeRoots: readonly string[] = [], signal?: AbortSignal): Promise<{ files: string[], limited: boolean }> {
  const priority: string[] = [root]
  const deferred: string[] = []
  const files: string[] = []
  let entries = 0
  const excluded = new Set(excludeRoots)
  let pCursor = 0
  let dCursor = 0
  while (pCursor < priority.length || dCursor < deferred.length) {
    signal?.throwIfAborted()
    const batch: string[] = []
    while (batch.length < 8 && pCursor < priority.length) batch.push(priority[pCursor++]!)
    while (batch.length < 8 && dCursor < deferred.length) batch.push(deferred[dCursor++]!)
    const pages = await Promise.all(batch.map(path => readdir(path, { withFileTypes: true })))
    for (const page of pages) {
      const high: string[] = []
      const normal: string[] = []
      for (const entry of page) {
        if (++entries > budget) return { files, limited: true }
        if (entry.name.startsWith('.') || SOURCE_EXCLUDES.has(entry.name)) continue
        const path = join(entry.parentPath, entry.name)
        if (entry.isDirectory() && !excluded.has(path)) {
          const lower = entry.name.toLowerCase()
          if (DEFERRED_DIRS.has(lower)) deferred.push(path)
          else if (PRIORITY_DIRS.has(lower)) high.push(path)
          else normal.push(path)
        } else if (entry.isFile()) files.push(path)
      }
      priority.push(...high, ...normal)
    }
  }
  return { files, limited: false }
}
