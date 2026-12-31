/** 只读预检缓存的输入跟踪（方案 §6.2、§6.9）。缓存仅用于解析结果，执行批准仍独立复核。 */
import { fileStatStamp } from './profile.ts'

export type WatchInput = (file: string) => Promise<void>

/** 在读取前记录声明路径，保留缺失文件和符号链接换绑信息。无法可靠取样时只禁用缓存。 */
export function planInputs(root: string) {
  const stamps = new Map<string, string | undefined>()
  const stamp = (file: string) => fileStatStamp(file, root).catch(() => undefined)
  return {
    async watch(file: string) {
      if (!stamps.has(file)) stamps.set(file, await stamp(file))
    },
    async unchanged() {
      const entries = [...stamps]
      if (!entries.length || entries.some(([, before]) => before === undefined)) return false
      const current = await Promise.all(entries.map(([file]) => stamp(file)))
      return entries.every(([, before], i) => before === current[i])
    },
  }
}
