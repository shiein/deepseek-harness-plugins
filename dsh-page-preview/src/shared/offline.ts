/** §6.2、§7 临时预览选项随会话传递。面板仅接收识别结果和选项，不传响应体。 */
import { z } from 'zod'

export const TEMPORARY_LIMIT = 65536
export const samples = ['normal', 'empty', 'many', 'long', 'loading', 'error',
  'interactive', 'schema', 'original'] as const
export const variantSchema = z.strictObject({
  access: z.string().min(1).max(70),
  sample: z.enum(samples),
  reveal: z.boolean(),
})
export type Variant = z.infer<typeof variantSchema>
const names = z.array(z.string().max(96)).max(64)
const key = z.string().regex(/^[a-zA-Z_]\w{0,47}$/).refine(name =>
  !/^(?:__|on[A-Z])/.test(name)
    && !/(?:innerhtml|srcdoc|constructor|prototype|password|authorization|cookie|secret|token|api_?key)/i.test(name))
export const recipeSchema = z.strictObject({
  method: z.enum(['GET', 'POST']),
  path: z.string().max(190).regex(/^\/[\w.-]+(?:\/[\w.-]+)*$/).refine(p => !p.includes('..')),
  kind: z.enum(['bootstrap', 'identity', 'list']),
  bodyKeys: z.array(key).max(12).optional(),
  fields: z.array(key).max(24),
  listKey: key.optional(),
  wrapper: z.strictObject({ key, success: z.union([z.int(), z.boolean()]), payload: key }).optional(),
})
export type Recipe = z.infer<typeof recipeSchema>
export const offlineSchema = z.strictObject({
  permissions: names, roles: names, props: names, directives: names,
  assist: z.strictObject({
    version: z.literal(1), recipes: z.array(recipeSchema).max(16),
    dynamicReads: z.array(z.string().max(160).regex(/^\/(?:[\w-]+\/)+$/)).max(8),
  }).optional(),
  reads: z.array(z.string().max(200)).max(32),
  overlay: z.boolean(), login: z.boolean(), managed: z.boolean(), variant: variantSchema,
})
export type OfflineProfile = z.infer<typeof offlineSchema>

export const identityPath = /^\/(?:api\/)?(?:me|currentUser|user\/info|user\/profile)$/i

export function accessChoices(profile: OfflineProfile): string[] {
  if (profile.managed) return []
  const canBind = profile.directives.length || profile.props.some(key =>
    ['permissions', 'roles', 'currentUser', 'user', 'isLoggedIn', 'isAdmin', 'canEdit', 'readOnly'].includes(key))
  if (!canBind && !profile.assist?.recipes.some(item => item.kind === 'identity')
    && !profile.reads.some(path => identityPath.test(path))) {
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
