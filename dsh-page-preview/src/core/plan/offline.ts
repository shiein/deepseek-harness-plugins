/** §5、§6.2 从具体目标的声明与静态调用收集预览线索。不会加载登录入口或读取用户凭据。 */
import { readProjectText } from '../../shared/profile.ts'
import { resolveProjectPath } from '../../shared/config/paths.ts'
import type { OfflineProfile } from '../../shared/offline.ts'
import type { PreviewPlan } from '../../shared/contracts.ts'
import type { ProjectConfig } from '../../shared/config/schema.ts'

const unique = (values: string[], limit = 64) => [...new Set(values)].slice(0, limit)
const pick = (text: string, re: RegExp) => Array.from(text.matchAll(re), hit => hit[1]!)
const literals = (text: string) => pick(text, /['"]([\w.:*-]{1,64})['"]/g)

export function inferProfile(text: string, file: string, managed: boolean): OfflineProfile {
  const vue = file.endsWith('.vue')
  const blocks = vue
    ? pick(text, /\b(?:defineProps\s*(?:<\s*|\(\s*)|props\s*:\s*)(\{[^}]{0,4000}\}|\[[^\]]{0,1000}\])/g)
    : pick(text, /(?:\b(?:interface|type)\s+\w*Props\s*=?\s*|[A-Z]\w*\s*(?:=\s*)?\(\s*)(\{[^}]{0,2000}\})/g)
  const props = unique(blocks.flatMap(block => block.startsWith('[') ? literals(block)
    : pick(block, /(?:^|[\n,;{])\s*(\w{1,60})\??\s*(?=[:,;}\n])/g)))
  const directives = vue ? unique(pick(text, /\bv-(permission|hasPermi|role|hasRole)\s*=/g)) : []
  const args = (re: RegExp) => unique(pick(text, re).flatMap(literals))
  const bindings = (names: string) => args(new RegExp(
    '(?:' + names + ')' + String.raw`\s*(\[[^\]]{1,600}\]|['"][\w.:*-]+['"])`, 'g'))
  const permissions = bindings(String.raw`v-(?:permission|hasPermi)\s*=\s*["']`
    + String.raw`|(?:hasPermission|hasPermi|permissions\.includes)\s*\(`)
  const roles = bindings(String.raw`v-(?:role|hasRole)\s*=\s*["']|(?:hasRole|roles\.includes)\s*\(`)
  const reads = unique(pick(text, /(?:\bfetch|\.get)\s*\(\s*['"](\/[\w./-]{1,190})(?:\?[^'"]*)?['"]/g)
    .filter(path => !path.startsWith('//') && !path.includes('..')
      && !/(?:^\/__dsh_preview|token|secret|password|api[_-]?key|authorization)/i.test(path)), 32)
  const login = /\b(?:isLoggedIn|requireAuth|currentUser|getUserInfo|useAuth|useUserStore)\b|\/login\b/.test(text)
  const overlay = /(?:dialog|drawer|modal|popup)/i.test(file.split('/').pop() ?? '')
  const reveal = overlay && props.some(key => ['open', 'visible', 'modelValue'].includes(key))
  return { props, permissions, roles, directives, reads, overlay: reveal, login, managed,
    variant: { access: 'all', sample: 'normal', reveal } }
}

export async function offlineProfile(root: string, project: ProjectConfig, plan: PreviewPlan) {
  const targetSelector = plan.selector
  const selector = targetSelector.kind === 'registered'
    ? project.targets?.find(item => item.id === targetSelector.id)?.selector : targetSelector
  const file = selector?.kind === 'file' ? selector.path : ''
  const target = file && await resolveProjectPath(root, file, project.runtime.dependencyRoots)
  const text = target && await readProjectText(target, root)
  return inferProfile(text ?? '', file, !!project.roles || !!project.runtime.setup)
}
