/** §7.1 角色仅替换身份和权限。由同一场景名在 Host、Runner 和 worker 按需组合，不复制 fixture。 */
import type { ProjectConfig, ScenarioConfig } from './config/schema.ts'

export function roleScene(role: string, data: string): string {
  return '@role:' + role + ':' + data
}

export function splitScene(name = ''): { role: string; data: string } {
  const match = /^@role:([^:]+):([\s\S]*)$/.exec(name)
  return match ? { role: match[1]!, data: match[2]! } : { role: '', data: name }
}

export function sceneFor(project: ProjectConfig, name?: string): ScenarioConfig | undefined {
  if (!name) return undefined
  const { role, data } = project.roles ? splitScene(name) : { role: '', data: name }
  const scenes = project.scenarios ?? {}
  const base = Object.hasOwn(scenes, data) ? scenes[data] : undefined
  if (!role) return base
  if (!project.roles || !Object.hasOwn(project.roles, role)) return undefined
  if (data && (!base || base.identity !== undefined || base.permissions !== undefined)) return undefined
  return { ...base, ...project.roles[role] }
}

/** 面板只能看到名称。已有完整身份场景不参与角色叠加。 */
export function roleChoices(project: ProjectConfig): { roles?: string[]; dataScenes?: string[] } {
  if (!project.roles) return {}
  const dataScenes = Object.entries(project.scenarios ?? {})
    .filter(([, scene]) => scene.identity === undefined && scene.permissions === undefined)
    .map(([name]) => name)
  return { roles: Object.keys(project.roles), dataScenes }
}
