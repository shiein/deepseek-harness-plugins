/**
 * Agent-prompt instruction-file discovery and CRUD for the Agent Assets Host module.
 *
 * The editable set is fixed: two user-global `AGENTS.md` files, four workspace
 * candidates, plus nested `AGENTS.md` / `CLAUDE.md` files that already exist up to
 * depth 2 under the workspace. Third-party agent files (e.g. `~/.claude/CLAUDE.md`,
 * `~/.codeium/windsurf/memories/global_rules.md`) are listed read-only when they
 * exist: they can be viewed but never written or deleted. Anything else is rejected
 * with `forbidden` before a single byte is read or written, and every candidate is
 * checked against its root with `realpath` so a symlink cannot redirect IO outside
 * the allowed tree.
 */

import { basename, join, relative, resolve, sep } from 'node:path'
import { createTrash } from './trash.js'
import { realpath } from 'node:fs/promises'
import {
  assertUnchangedSince,
  displayPath,
  fail,
  isInside,
  listDirSafe,
  matchLineEndings,
  pathKey,
  readTextIfExists,
  resolveHomes,
  statIfExists,
  writeTextAtomic,
} from './shared.js'

/** User-global instruction files: `<dshHome>/AGENTS.md`, `<agentsHome>/AGENTS.md`. */
const USER_INSTRUCTION_FILES = Object.freeze(['AGENTS.md'])

/**
 * Third-party agent instruction files, listed read-only (only when they exist).
 * `home` is a key of `resolveHomes()`; `file` is relative to that home.
 */
const READONLY_USER_INSTRUCTION_FILES = Object.freeze([
  { home: 'claudeHome', file: 'CLAUDE.md' },
  { home: 'windsurfHome', file: join('memories', 'global_rules.md') },
  { home: 'devinHome', file: 'AGENTS.md' },
])

/** Fixed workspace-scope candidates, in display order. */
const WORKSPACE_INSTRUCTION_FILES = Object.freeze([
  'AGENTS.md',
  'CLAUDE.md',
  'AGENTS.local.md',
  'CLAUDE.local.md',
])

/** File names discovered in already-existing nested workspace directories. */
const NESTED_INSTRUCTION_FILES = Object.freeze(['AGENTS.md', 'CLAUDE.md'])

/** Directories never scanned for nested instruction files. */
const NESTED_SKIP_DIRECTORIES = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.next',
  'target',
  'vendor',
  'venv',
  '.venv',
  '__pycache__',
  'out',
  'coverage',
  'bin',
  'obj',
  'Pods',
  'DerivedData',
  'tmp',
  '.cache',
])

const NESTED_FILE_SET = new Set(NESTED_INSTRUCTION_FILES)
const SCAN_CONCURRENCY = 16

async function mapConcurrent(items, limit, worker) {
  const results = new Array(items.length)
  let next = 0
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const idx = next++
      results[idx] = await worker(items[idx], idx)
    }
  })
  await Promise.all(runners)
  return results
}

/** Maximum nested directory depth (workspace root = 0). */
const NESTED_MAX_DEPTH = 2

/**
 * Create the instruction-file API.
 *
 * @param {{ homes?: { dshHome: string, agentsHome: string, claudeHome: string,
 *           windsurfHome: string, devinHome: string } }} [options]
 */
export function createInstructions(options = {}) {
  const fallbackHomes = resolveHomes()
  const homes = {
    dshHome:
      typeof options.homes?.dshHome === 'string' && options.homes.dshHome.trim() !== ''
        ? resolve(options.homes.dshHome)
        : fallbackHomes.dshHome,
    agentsHome:
      typeof options.homes?.agentsHome === 'string' && options.homes.agentsHome.trim() !== ''
        ? resolve(options.homes.agentsHome)
        : fallbackHomes.agentsHome,
    claudeHome:
      typeof options.homes?.claudeHome === 'string' && options.homes.claudeHome.trim() !== ''
        ? resolve(options.homes.claudeHome)
        : fallbackHomes.claudeHome,
    windsurfHome:
      typeof options.homes?.windsurfHome === 'string' && options.homes.windsurfHome.trim() !== ''
        ? resolve(options.homes.windsurfHome)
        : fallbackHomes.windsurfHome,
    devinHome:
      typeof options.homes?.devinHome === 'string' && options.homes.devinHome.trim() !== ''
        ? resolve(options.homes.devinHome)
        : fallbackHomes.devinHome,
  }

  const trash = createTrash({ dshHome: homes.dshHome })

  /**
   * Enumerate every allowed instruction-file candidate for one workspace.
   *
   * @returns {Promise<Array<{
   *   scope: 'user' | 'workspace', baseRoot: string, path: string, file: string,
   *   label: string, displayPath: string, readonly?: boolean }>>}
   */
  async function enumerate(workspace, warnings) {
    const candidates = []
    const seen = new Set()
    const push = (candidate) => {
      const key = `${candidate.scope}\u0000${pathKey(candidate.path)}`
      if (seen.has(key)) return
      seen.add(key)
      candidates.push(candidate)
    }

    // 1. User-global files.
    for (const home of [homes.dshHome, homes.agentsHome]) {
      for (const file of USER_INSTRUCTION_FILES) {
        const path = join(home, file)
        const shown = displayPath(path)
        push({ scope: 'user', baseRoot: home, path, file, label: shown, displayPath: shown })
      }
    }

    // 1b. Third-party agent files — read-only, and only when they already exist
    // (there is nothing to create here, so absent files would just be noise).
    const readonlyProbes = await Promise.all(
      READONLY_USER_INSTRUCTION_FILES.map(async (item) => {
        const home = homes[item.home]
        if (typeof home !== 'string' || home === '') return null
        const path = join(home, item.file)
        const info = await statIfExists(path)
        if (info === undefined || !info.isFile()) return null
        return { item, home, path, info }
      }),
    )
    for (const hit of readonlyProbes) {
      if (!hit) continue
      const shown = displayPath(hit.path)
      push({
        scope: 'user',
        baseRoot: hit.home,
        path: hit.path,
        file: basename(hit.item.file),
        label: shown,
        displayPath: shown,
        readonly: true,
        info: hit.info,
      })
    }

    // 2. Fixed workspace candidates.
    for (const file of WORKSPACE_INSTRUCTION_FILES) {
      const path = join(workspace, file)
      push({
        scope: 'workspace',
        baseRoot: workspace,
        path,
        file,
        label: file,
        displayPath: `./${file}`,
      })
    }

    // 3. Nested files that already exist (depth <= 2), sorted by path.
    const nested = await findNested(workspace, warnings)
    nested.sort((left, right) => left.path.localeCompare(right.path))
    for (const item of nested) {
      push({
        scope: 'workspace',
        baseRoot: workspace,
        path: item.path,
        file: item.file,
        label: item.relativePath,
        displayPath: `./${item.relativePath}`,
        info: item.info,
      })
    }

    return candidates
  }

  /** Depth-limited parallel scan for existing nested AGENTS.md / CLAUDE.md files. */
  async function findNested(workspace, warnings) {
    const found = []
    let topEntries
    try {
      topEntries = await listDirSafe(workspace)
    } catch (error) {
      warnings.push(`cannot list ${displayPath(workspace)}: ${errorMessage(error)}`)
      return found
    }
    const depth1Dirs = topEntries.filter((c) => c.isDirectory && !NESTED_SKIP_DIRECTORIES.has(c.name))
    const depth2Dirs = []
    await mapConcurrent(depth1Dirs, SCAN_CONCURRENCY, async (dir1) => {
      let children
      try {
        children = await listDirSafe(dir1.path)
      } catch (error) {
        warnings.push(`cannot list ${displayPath(dir1.path)}: ${errorMessage(error)}`)
        return
      }
      // Reuse depth-1 readdir directly — zero stat calls for missing AGENTS.md/CLAUDE.md!
      for (const child of children) {
        if (child.isDirectory) {
          if (NESTED_MAX_DEPTH >= 2 && !NESTED_SKIP_DIRECTORIES.has(child.name)) {
            depth2Dirs.push(child)
          }
          continue
        }
        if (!NESTED_FILE_SET.has(child.name)) continue
        const info = await statIfExists(child.path)
        if (info === undefined || !info.isFile()) continue
        found.push({
          path: child.path,
          file: child.name,
          relativePath: relative(workspace, child.path).split(sep).join('/'),
          info,
        })
      }
    })
    if (depth2Dirs.length > 0) {
      await mapConcurrent(depth2Dirs, SCAN_CONCURRENCY, async (dir2) => {
        for (const file of NESTED_INSTRUCTION_FILES) {
          const path = join(dir2.path, file)
          const info = await statIfExists(path)
          if (info === undefined || !info.isFile()) continue
          found.push({
            path,
            file,
            relativePath: relative(workspace, path).split(sep).join('/'),
            info,
          })
        }
      })
    }
    return found
  }

  /** Resolve the `path` argument directly by allowlist rules (no full workspace tree walk on read/write/remove). */
  async function resolveCandidate(input) {
    const scope = input.scope
    if (scope !== 'user' && scope !== 'workspace') {
      fail('bad_request', `unknown instruction scope: ${String(scope)}`, 400)
    }
    const workspace = resolveWorkspace(input.workspace)
    if (typeof input.path !== 'string' || input.path.trim() === '') {
      fail('bad_request', 'path is required', 400)
    }
    const wanted = pathKey(input.path)
    if (scope === 'user') {
      for (const home of [homes.dshHome, homes.agentsHome]) {
        for (const file of USER_INSTRUCTION_FILES) {
          const path = join(home, file)
          if (pathKey(path) === wanted) {
            const shown = displayPath(path)
            return { scope: 'user', baseRoot: home, path, file, label: shown, displayPath: shown }
          }
        }
      }
      for (const item of READONLY_USER_INSTRUCTION_FILES) {
        const home = homes[item.home]
        if (typeof home !== 'string' || home === '') continue
        const path = join(home, item.file)
        if (pathKey(path) !== wanted) continue
        const info = await statIfExists(path)
        if (info === undefined || !info.isFile()) break
        const shown = displayPath(path)
        return {
          scope: 'user',
          baseRoot: home,
          path,
          file: basename(item.file),
          label: shown,
          displayPath: shown,
          readonly: true,
          info,
        }
      }
      fail('forbidden', `instruction file is not an allowed candidate: ${input.path}`, 403)
    }

    // Workspace scope: 1) fixed root candidates (editable even when absent)
    for (const file of WORKSPACE_INSTRUCTION_FILES) {
      const path = join(workspace, file)
      if (pathKey(path) === wanted) {
        return { scope: 'workspace', baseRoot: workspace, path, file, label: file, displayPath: `./${file}` }
      }
    }

    // 2) existing nested AGENTS.md / CLAUDE.md at depth 1..NESTED_MAX_DEPTH (non-hidden, non-skipped dirs)
    const resolvedTarget = resolve(input.path)
    if (isInside(workspace, resolvedTarget)) {
      const rel = relative(workspace, resolvedTarget)
      const segments = rel.split(sep).filter(Boolean)
      const file = segments[segments.length - 1]
      const dirs = segments.slice(0, -1)
      const validDepth = dirs.length >= 1 && dirs.length <= NESTED_MAX_DEPTH
      const validDirs = validDepth && dirs.every((seg) => !seg.startsWith('.') && !NESTED_SKIP_DIRECTORIES.has(seg))
      if (validDirs && NESTED_FILE_SET.has(file)) {
        const info = await statIfExists(resolvedTarget)
        if (info !== undefined && info.isFile()) {
          const relativePath = segments.join('/')
          return {
            scope: 'workspace',
            baseRoot: workspace,
            path: resolvedTarget,
            file,
            label: relativePath,
            displayPath: `./${relativePath}`,
            info,
          }
        }
      }
    }
    fail('forbidden', `instruction file is not an allowed candidate: ${input.path}`, 403)
  }

  /**
   * Reject a candidate that resolves outside its root (symlink escape), and
   * refuse a lexically out-of-root path outright.
   */
  async function assertCandidateInside(candidate) {
    if (!isInside(candidate.baseRoot, candidate.path)) {
      fail('forbidden', `instruction path is outside its root: ${candidate.path}`, 403)
    }
    const info = await statIfExists(candidate.path)
    if (info === undefined) return
    const realBase = await realPathOrFallback(candidate.baseRoot)
    const realTarget = await realPathOrFallback(candidate.path)
    if (!isInside(realBase, realTarget)) {
      fail('forbidden', `instruction path resolves outside its root: ${candidate.path}`, 403)
    }
  }

  /** Build the `InstructionView` for a candidate (without file content). */
  async function describeCandidate(candidate, fresh = false) {
    const info = !fresh && candidate.info !== undefined ? candidate.info : await statIfExists(candidate.path)
    const exists = info !== undefined && info.isFile()
    return {
      id: `${candidate.scope}|${candidate.path}`,
      scope: candidate.scope,
      file: candidate.file,
      label: candidate.label,
      path: candidate.path,
      displayPath: candidate.displayPath,
      editable: candidate.readonly !== true,
      exists,
      size: exists ? info.size : 0,
      modifiedAt: exists ? info.mtime.toISOString() : null,
    }
  }

  return {
    /** List all candidates (fixed + nested), with `exists` metadata. */
    async list(input = {}) {
      const workspace = resolveWorkspace(input.workspace)
      const warnings = []
      const candidates = await enumerate(workspace, warnings)
      const files = await Promise.all(candidates.map((candidate) => describeCandidate(candidate)))
      return { files, warnings }
    },

    /** Read one candidate; a missing file is `{ exists: false, content: '' }`, never 404. */
    async read(input = {}) {
      const candidate = await resolveCandidate(input)
      await assertCandidateInside(candidate)
      let content
      try {
        content = await readTextIfExists(candidate.path)
      } catch (error) {
        fail('forbidden', `cannot read instruction file: ${errorMessage(error)}`, 403)
      }
      const view = await describeCandidate(candidate, true)
      return { instruction: { ...view, content: content ?? '' } }
    },

    /** Write (atomically, creating parents) one candidate file. */
    async write(input = {}) {
      const candidate = await resolveCandidate(input)
      if (candidate.readonly === true) {
        fail('forbidden', `instruction file is read-only: ${candidate.path}`, 403)
      }
      await assertCandidateInside(candidate)
      const content = input.content
      if (typeof content !== 'string') fail('bad_request', 'content must be a string', 400)
      const info = await statIfExists(candidate.path)
      if (info !== undefined && info.isDirectory()) {
        fail('bad_request', 'instruction path is a directory', 400)
      }
      assertUnchangedSince(info, input.expectedModifiedAt)
      const previous = info !== undefined && info.isFile() ? await readTextIfExists(candidate.path).catch(() => undefined) : undefined
      try {
        // assertCandidateInside has checked where a link points; keep it a link.
        await writeTextAtomic(candidate.path, matchLineEndings(previous, content), undefined, { followLink: true })
      } catch (error) {
        fail('internal', `cannot write instruction file: ${errorMessage(error)}`, 500)
      }
      let view = await describeCandidate(candidate)
      if (!view.exists) {
        view = {
          ...view,
          exists: true,
          size: Buffer.byteLength(content, 'utf8'),
          modifiedAt: new Date().toISOString(),
        }
      }
      return { instruction: { ...view, content } }
    },

    /** Delete one candidate file; 404 when it does not exist. */
    async remove(input = {}) {
      const candidate = await resolveCandidate(input)
      if (candidate.readonly === true) {
        fail('forbidden', `instruction file is read-only: ${candidate.path}`, 403)
      }
      await assertCandidateInside(candidate)
      const info = await statIfExists(candidate.path)
      if (info === undefined) {
        fail('not_found', `instruction file not found: ${candidate.path}`, 404)
      }
      if (info.isDirectory()) fail('bad_request', 'instruction path is a directory', 400)
      let trashId
      try {
        trashId = await trash.put(candidate.path, 'instruction')
      } catch (error) {
        fail('internal', `cannot delete instruction file: ${errorMessage(error)}`, 500)
      }
      return { deleted: true, trashId }
    },
  }
}

/* ---------------------------------------------------------------------------
 * Helpers
 * ------------------------------------------------------------------------- */

/** Resolve the workspace argument, defaulting to the process working directory. */
function resolveWorkspace(value) {
  if (value === undefined || value === null || value === '') return process.cwd()
  if (typeof value !== 'string') fail('bad_request', 'workspace must be a filesystem path', 400)
  return resolve(value)
}

/** `realpath` that falls back to the input for paths that do not exist yet. */
async function realPathOrFallback(path) {
  try {
    return await realpath(path)
  } catch {
    return path
  }
}

/** Translate an unknown thrown value into a short message. */
function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}
