/** §6.2、§7 临时预览选项随会话传递。面板仅接收识别结果和选项，不传响应体。 */
import { z } from 'zod'

export const TEMPORARY_LIMIT = 65536
export const samples = ['normal', 'empty', 'many', 'long', 'loading', 'error', 'interactive', 'schema'] as const
export const variantSchema = z.strictObject({
  access: z.string().min(1).max(70),
  sample: z.enum(samples),
  reveal: z.boolean(),
})
export type Variant = z.infer<typeof variantSchema>
const names = z.array(z.string().max(96)).max(64)
export const offlineSchema = z.strictObject({
  permissions: names, roles: names, props: names, directives: names,
  reads: z.array(z.string().max(200)).max(32),
  overlay: z.boolean(), login: z.boolean(), managed: z.boolean(), variant: variantSchema,
})
export type OfflineProfile = z.infer<typeof offlineSchema>

export const identityPath = /^\/(?:api\/)?(?:me|currentUser|user\/info|user\/profile)$/i

export function accessChoices(profile: OfflineProfile): string[] {
  if (profile.managed) return []
  const canBind = profile.directives.length || profile.props.some(key =>
    ['permissions', 'roles', 'currentUser', 'user', 'isLoggedIn', 'isAdmin', 'canEdit', 'readOnly'].includes(key))
  if (!canBind && !profile.reads.some(path => identityPath.test(path))) {
    return []
  }
  return ['all', 'viewer', 'none', ...profile.roles.map(name => 'role:' + name)]
}

/** 只投影明确绑定的权限与角色。没有角色映射时不推断某个角色拥有的权限。 */
export function simulatedUser(profile: OfflineProfile) {
  const { access } = profile.variant
  const grants = profile.permissions.filter(key =>
    access === 'all' || access === 'viewer' && /(?:^|[:._-])(read|list|view|query|detail)$/i.test(key))
  const roles = access.startsWith('role:') ? [access.slice(5)] : []
  if (access === 'all') roles.push(...profile.roles)
  return { id: 'preview-' + access, name: 'Preview', permissions: grants, roles }
}
