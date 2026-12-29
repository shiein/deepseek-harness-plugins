/** 有界源文件目录索引（方案 §5.1、§5.3）；不读文件内容、不遍历链接目录，显式根本身不因名称被排除。 */
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
export const SOURCE_EXCLUDES = new Set(['node_modules', 'dist', 'build', 'output', 'coverage'])

export async function scanProjectFiles(root: string, budget = 5000, excludeRoots: readonly string[] = []): Promise<{ files: string[], limited: boolean }> {
  const directories = [root]
  const files: string[] = []
  let entries = 0
  const excluded = new Set(excludeRoots)
  let cursor = 0
  while (cursor < directories.length) {
    const batch = directories.slice(cursor, cursor + 8)
    cursor += batch.length
    const pages = await Promise.all(batch.map(path => readdir(path, { withFileTypes: true })))
    for (const page of pages) for (const entry of page) {
      if (++entries > budget) return { files, limited: true }
      if (entry.name.startsWith('.') || SOURCE_EXCLUDES.has(entry.name)) continue
      const path = join(entry.parentPath, entry.name)
      if (entry.isDirectory() && !excluded.has(path)) directories.push(path)
      else if (entry.isFile()) files.push(path)
    }
  }
  return { files, limited: false }
}
