/** §6.6、§7.4 首次渲染与重载使用同一份导航和身份投影。只把浏览器需要的数据交给页面。 */
import { localRoute } from '../../shared/route.ts'
import type { PreviewPlan } from '../../shared/contracts.ts'
import type { ScenarioConfig } from '../../shared/config/schema.ts'

const json = (value: unknown) =>
  JSON.stringify(value).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')

export function sceneEntry(plan: Pick<PreviewPlan, 'route' | 'scenarioRoute' | 'memoryRoute'>, roleMode: boolean,
  scene: ScenarioConfig | undefined) {
  const route = plan.scenarioRoute ? scene?.route : plan.route
  const nav = route && localRoute(route)
  const fields = ['identity', 'permissions', 'state', 'props', 'route', 'locale'] as const
  const data = scene && Object.fromEntries(fields.filter(k => scene[k] !== undefined).map(k => [k, scene[k]]))
  if (data && route) data.route = route
  const payload = roleMode ? { ...data, isolatedRole: true } : data
  return {
    __SCENARIO_JSON__: payload ? json(payload) : 'undefined',
    __PROPS_JSON__: json(scene?.props ?? {}),
    __NAVIGATION_JSON__: nav ? json({ route, memoryRoute: plan.memoryRoute,
      href: nav.pathname + nav.search + nav.hash }) : 'undefined',
  }
}
