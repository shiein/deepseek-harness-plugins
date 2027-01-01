/** 面板请求的唯一校验规则（方案 §4.3）。Host 与 Client 独立打包，Host 不能依赖 Client 的构建中间文件。 */
import { z } from 'zod'

export const panelChooseRequestSchema = z.strictObject({
  requestId: z.uuid(),
  candidateId: z.string().min(1).max(64),
})

// 模块地图只允许已核实的工作区相对页面文件，禁止传入任意 OpenArgs。
export const mappedPageSchema = z.strictObject({
  expectedRealRoot: z.string().min(1).max(4096),
  file: z.string().min(1).max(2048),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
})
