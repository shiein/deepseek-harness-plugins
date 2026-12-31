/** 应用配置与只读画像的共同入口（方案 §5.1、§8）；Host/Runner 同源推断，不合并配置，不批准执行。 */
import { relative, sep } from 'node:path'
import { realpath } from 'node:fs/promises'
import { detectApps, inspectApp } from '../profile.ts'
import type { AppProfile } from '../profile.ts'
import { fingerprintJson } from '../fingerprint.ts'
import { ConfigLoadError, loadEffectiveConfigs } from './loader.ts'
import type { EffectiveProjectConfig } from './loader.ts'
import { isWithinRoot, resolveProjectPath } from './paths.ts'

export interface WorkspaceProject {
  config: EffectiveProjectConfig
  profile: AppProfile
}

export async function loadWorkspaceProjects(workspaceRoot: string, explicit?: string, options: { dataDir?: string } = {}): Promise<WorkspaceProject[]> {
  const workspace = await realpath(workspaceRoot)
  const configured = await loadEffectiveConfigs(workspace, explicit, options)
  const roots = await Promise.all(configured.map(value => resolveProjectPath(workspace, value.project.root)))
  const detected = explicit === undefined ? await detectApps(workspace, roots) : []
  const detectedRoots = await Promise.all(detected.map(value => resolveProjectPath(workspace, value.root)))
  const allRoots = [...new Set([...roots, ...detectedRoots])]
  const projects: WorkspaceProject[] = []
  for (const [index, config] of configured.entries()) {
    const root = roots[index]!
    const nested = allRoots.filter(child => child !== root && isWithinRoot(root, child))
    const profile = detected[detectedRoots.indexOf(root)] ?? await inspectApp(workspace, root, nested)
    projects.push({ config, profile })
  }
  for (const [index, profile] of detected.entries()) {
    const root = detectedRoots[index]!
    if (roots.includes(root)) continue
    // 配置应用已经拥有其中的普通 HTML 子目录；包/构建配置才构成另一应用边界。
    if (!profile.hasPackageJson && !profile.buildTools.some(value => value.value.name !== 'none') && roots.some(parent => isWithinRoot(parent, root))) continue
    const relativeRoot = relative(workspace, root).split(sep).join('/') || '.'
    const id = 'app-' + fingerprintJson(relativeRoot).slice(0, 24)
    if (configured.some(value => value.project.id === id)) throw new ConfigLoadError(workspace, [{ path: '/projects', message: 'A configured project ID conflicts with a detected application; assign an explicit ID/root mapping' }])
    projects.push({ config: { source: { kind: 'detected' }, project: { id, root: relativeRoot, runtime: {} }, diagnostics: [] }, profile })
  }
  return projects
}

/** 已知显式 projectId 且非自动识别前缀时直接加载对应配置根，避免全工作区 detectApps 扫描。 */
export async function loadWorkspaceProject(workspaceRoot: string, projectId: string,
  options: { dataDir?: string } = {}): Promise<WorkspaceProject | undefined> {
  if (!projectId.startsWith('app-')) {
    const workspace = await realpath(workspaceRoot)
    const configured = await loadEffectiveConfigs(workspace, undefined, options)
    const matchIndex = configured.findIndex(item => item.project.id === projectId)
    if (matchIndex >= 0) {
      const roots = await Promise.all(configured.map(value => resolveProjectPath(workspace, value.project.root)))
      const root = roots[matchIndex]!
      const nested = roots.filter(child => child !== root && isWithinRoot(root, child))
      const profile = await inspectApp(workspace, root, nested)
      return { config: configured[matchIndex]!, profile }
    }
  }
  const all = await loadWorkspaceProjects(workspaceRoot, undefined, options)
  return all.find(item => item.config.project.id === projectId)
}

/** Runner 已有选定的计划，只对自动识别的应用重新发现根。 */
export async function selectConfig(
  workspace: string, file: string | undefined, dataDir: string | undefined, id: string,
) {
  const opts = dataDir === undefined ? {} : { dataDir }
  const configs = await loadEffectiveConfigs(workspace, file, opts)
  const config = configs.find(item => item.project.id === id)
  if (config) return { config }
  if (file !== undefined || !id.startsWith('app-')) return undefined
  return (await loadWorkspaceProjects(workspace, file, opts)).find(item => item.config.project.id === id)
}
