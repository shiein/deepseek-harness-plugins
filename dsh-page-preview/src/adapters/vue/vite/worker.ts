/** Vite 每预览执行器（方案 §6.3、§6.5、§6.8、§9.2）；机制在 adapters/vite/worker-core.ts，
 * 这里只提供 Vue 钩子：vue 工具链核对、@vitejs/plugin-vue 默认加载、虚拟模块只重锚 'vue'。 */
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { resolveInstalledPackage } from '../../../shared/profile.ts'
import { readVueBuildConfig } from '../readonly-config.ts'
import { createViteSources } from './sources.ts'
import { VITE_VIRTUAL_PREFIX } from './protocol.ts'
import { runViteWorker as runCore, runIfMain } from '../../vite/worker-core.ts'
import type { ViteWorkerHooks } from '../../vite/worker-core.ts'

const hooks: ViteWorkerHooks = {
  adapterId: 'vue-vite',
  createSources: createViteSources,
  readBuildConfig: root => readVueBuildConfig(root, 'vite'),
  async verifyToolchain(input) {
    const vue = await resolveInstalledPackage(input.appRoot, input.workspaceRoot, 'vue')
    return vue?.version === input.plan.toolchain.vue
  },
  async loadDefaultPlugin(input, root) {
    const name = input.plan.toolchain.vuePlugin
    if (name !== '@vitejs/plugin-vue' && name !== '@vitejs/plugin-vue2' && name !== 'vite-plugin-vue2') {
      throw new Error('Vue compiler plugin is unresolved')
    }
    const plugin = await resolveInstalledPackage(root, input.workspaceRoot, name)
    if (!plugin || plugin.version !== input.plan.toolchain.vuePluginVersion) {
      throw new Error('Installed Vue compiler plugin differs from the approved plan')
    }
    const entry = createRequire(join(root, 'package.json')).resolve(name)
    const loaded: Record<string, unknown> = await import(pathToFileURL(entry).href)
    const factory = name === 'vite-plugin-vue2' ? loaded.createVuePlugin : loaded.default
    if (typeof factory !== 'function') throw new Error('Vue compiler plugin export is invalid')
    return factory()
  },
  virtualBare: (id, importer) =>
    id === 'vue' && importer?.startsWith(VITE_VIRTUAL_PREFIX) ? 'vue' : undefined,
  optimizeInclude: ['vue'],
  ownPathnames: [],
}

export async function runViteWorker(): Promise<void> {
  await runCore(hooks)
}
runIfMain(import.meta.url, runViteWorker)
