/** Host↔Client 预览面板协议（方案 §4.3、§10）：zod schema 同时提供 TS 类型和两端严格编解码。 */
import { offlineSchema, variantSchema } from '../shared/offline.ts'
import { z } from 'zod'
import { createTypertRemoteInfo } from '@deepseek-ai/dsh-typert-protocol/remote-info'
import type { RemoteResult, RemoteStreamHandle, TypertRemoteCodecSpec, TypertRemoteSpec } from '@deepseek-ai/dsh-typert-protocol'

/** 面板只回传同一调用者经 status/stop 即可看到的字段；诊断信息带 code/phase，不回传命令、参数或环境值。 */
export const panelDiagnosticSchema = z.strictObject({
  code: z.string().min(1).max(64),
  phase: z.string().min(1).max(32),
  message: z.string().min(1).max(2048),
  hint: z.string().max(2048).exactOptional(),
  previewId: z.string().min(1).max(128).exactOptional(),
  location: z.strictObject({
    file: z.string().min(1).max(1024).exactOptional(),
    line: z.int().positive().max(1000000).exactOptional(),
    request: z.string().min(1).max(2048).exactOptional(),
  }).exactOptional(),
})
export const evidenceSchema = z.strictObject({
  status: z.enum(['proven', 'failed', 'unverified']),
  detail: z.string().max(1024).exactOptional(),
  mountSignal: z.enum(['observed', 'failed']).exactOptional(),
  at: z.string().max(64).exactOptional(),
})
const roleFields = {
  roles: z.array(z.string().min(1).max(64)).max(32).exactOptional(),
  dataScenes: z.array(z.string().min(1).max(256)).exactOptional(),
}
export const catalogSchema = z.strictObject({
  limited: z.boolean(),
  apps: z.array(z.strictObject({
    id: z.string(), root: z.string(), ...roleFields,
    pages: z.array(z.strictObject({
      title: z.string(), file: z.string(), route: z.string().exactOptional(), registered: z.string().exactOptional(),
      layout: z.boolean().exactOptional(),
    })).max(2000),
  })),
})
export type Catalog = z.infer<typeof catalogSchema>
export type CatalogPage = Catalog['apps'][number]['pages'][number]

export const panelPreviewSchema = z.strictObject({
  presentation: z.enum(['pending', 'blocked', 'partial', 'visible', 'unknown']).exactOptional(),
  offline: offlineSchema.exactOptional(),
  previewId: z.string().min(1).max(128),
  projectId: z.string().min(1).max(512),
  targetId: z.string().min(1).max(512),
  scope: z.string().min(1).max(32),
  strategy: z.string().min(1).max(32),
  state: z.string().min(1).max(32),
  freshness: z.string().min(1).max(32),
  url: z.url().exactOptional(),
  scenario: z.string().min(1).max(256).exactOptional(),
  verification: z.enum(['pending', 'passed', 'failed']).exactOptional(),
  capabilityGaps: z.array(z.strictObject({
    name: z.string().min(1).max(64),
    status: z.string().min(1).max(32),
    reason: z.string().max(1024).exactOptional(),
  })).max(32),
  readiness: z.strictObject({ serviceReachable: evidenceSchema, documentLoaded: evidenceSchema, targetMounted: evidenceSchema }),
  /** R3-6：该预览的未命中业务请求计数与丢弃数（与 status summarize 同口径）。 */
  unmatchedCount: z.int().min(0).exactOptional(),
  unmatchedDropped: z.int().min(0).exactOptional(),
  ...roleFields,
  availableScenarios: z.array(z.string().min(1).max(256)).max(32).exactOptional(),
  unmatchedItems: z.array(z.strictObject({
    method: z.string().min(1).max(16),
    path: z.string().min(1).max(512),
    count: z.int().positive(),
  })).max(10).exactOptional(),
})
/** 本轮影响分析建议（R3-6）：selector 已由 Host 投影为摘要文本；面板只展示，不执行打开。 */
export const panelSuggestionSchema = z.strictObject({
  projectId: z.string().min(1).max(512),
  selector: z.string().min(1).max(512),
  relation: z.array(z.string().min(1).max(512)).max(12),
  evidence: z.enum(['strong', 'medium', 'weak']),
  origin: z.string().min(1).max(32).exactOptional(),
  /** R5-6：一键打开的调用载荷（projectId + JSON 编码的真实 TargetSelector）；
   *  Host 侧经 openRequestSchema 严格校验后与工具 open 走同一路径（含指纹审批）。 */
  open: z.strictObject({
    projectId: z.string().min(1).max(512),
    target: z.string().min(1).max(2048),
  }).exactOptional(),
})
export const pendingCandidateSchema = z.strictObject({
  candidateId: z.string().min(1).max(64),
  projectId: z.string().min(1).max(512),
  label: z.string().min(1).max(512),
  reason: z.string().min(1).max(256).exactOptional(),
})
export type PendingCandidate = z.infer<typeof pendingCandidateSchema>
export const pendingRequestSchema = z.strictObject({
  requestId: z.uuid(), startedAt: z.int().nonnegative(),
  stage: z.enum(['resolve', 'choose', 'plan', 'approval', 'start', 'observe']),
  targetLabel: z.string().min(1).max(256).exactOptional(),
  candidates: z.array(pendingCandidateSchema).max(3).exactOptional(),
  expiresAt: z.int().nonnegative().exactOptional(),
})
export type PendingRequest = z.infer<typeof pendingRequestSchema>
export const panelChooseRequestSchema = z.strictObject({
  requestId: z.uuid(),
  candidateId: z.string().min(1).max(64),
})
export type PanelChooseRequest = z.infer<typeof panelChooseRequestSchema>
export const panelSnapshotSchema = z.strictObject({
  pendingRequest: pendingRequestSchema.exactOptional(),
  previews: z.array(panelPreviewSchema).max(64),
  diagnostics: z.array(panelDiagnosticSchema).max(32),
  diagnosticsTruncated: z.int().min(0).exactOptional(),
  /** 与 status suggestions 同一份 ImpactService.latest 投影；未分析过则字段缺失。 */
  suggestions: z.array(panelSuggestionSchema).max(3).exactOptional(),
  suggestionsOmitted: z.int().min(0).exactOptional(),
})
export const panelStopSchema = z.strictObject({
  status: z.enum(['ok', 'error', 'not_found', 'busy']),
  previewId: z.string().min(1).max(128),
  state: z.string().min(1).max(32).exactOptional(),
  residual: z.array(z.string().max(1024)).max(32).exactOptional(),
  diagnostics: z.array(panelDiagnosticSchema).max(16),
})
/** R5-6：面板一键打开的回复；诊断与 status 同口径（面板不回传命令、参数或环境值）。 */
export const panelOpenReplySchema = z.strictObject({
  status: z.enum(['ok', 'error', 'not_found', 'busy', 'needs_configuration', 'needs_selection', 'unsupported']),
  previewId: z.string().min(1).max(128).exactOptional(),
  state: z.string().min(1).max(32).exactOptional(),
  url: z.url().exactOptional(),
  diagnostics: z.array(panelDiagnosticSchema).max(16),
})
// 模块地图只允许已核实的工作区相对页面文件，禁止传入任意 OpenArgs。
export const mappedPageSchema = z.strictObject({
  expectedRealRoot: z.string().min(1).max(4096),
  file: z.string().min(1).max(2048),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
})
export const mappedReplySchema = panelOpenReplySchema.extend({
  status: z.enum([...panelOpenReplySchema.shape.status.options,
    'root_mismatch', 'session_busy', 'stale_page', 'panel_unavailable']),
})
export type MappedPage = z.infer<typeof mappedPageSchema>
export type MappedReply = z.infer<typeof mappedReplySchema>
export const panelRefreshReplySchema = z.strictObject({
  status: z.enum(['ok', 'error', 'not_found', 'busy', 'unsupported']),
  previewId: z.string().min(1).max(128),
  state: z.string().min(1).max(32).exactOptional(),
  scenario: z.string().min(1).max(256).exactOptional(),
  diagnostics: z.array(panelDiagnosticSchema).max(16),
})
export interface PanelRefreshRequest {
  clearTemporary?: true
  variant?: import('../shared/offline.ts').Variant
  previewId: string
  scenario?: string
}
export type PanelDiagnostic = z.infer<typeof panelDiagnosticSchema>
export type PanelPreview = z.infer<typeof panelPreviewSchema>
export type PanelSuggestion = z.infer<typeof panelSuggestionSchema>
export type PanelSuggestionOpen = NonNullable<PanelSuggestion['open']> & { scenario?: string; catalog?: boolean }
export type PanelSnapshot = z.infer<typeof panelSnapshotSchema>
export type PanelStopReply = z.infer<typeof panelStopSchema>
export type PanelOpenReply = z.infer<typeof panelOpenReplySchema>
export type PanelRefreshReply = z.infer<typeof panelRefreshReplySchema>

function codec(schema: z.ZodType, name: string): TypertRemoteCodecSpec {
  const convert = () => z.toJSONSchema(schema)
  let cached: ReturnType<typeof convert> | undefined
  return { mode: 'strict', typeSymbol: name, create: () => schema,
    get jsonSchema() { return cached ??= convert() } }
}
const sessionCodec = codec(z.string().min(1).max(256), 'PanelSessionId')
const sessionParameter = { name: 'sessionId', source: 'json', codec: sessionCodec, strictCodec: sessionCodec } as const
const previewIdCodec = codec(z.string().min(1).max(128), 'PanelPreviewId')
const openRequestCodec = codec(z.strictObject({
  scenario: z.string().min(1).max(256).exactOptional(), catalog: z.boolean().exactOptional(),
  projectId: z.string().min(1).max(512), target: z.string().min(1).max(2048),
}), 'PanelOpenRequest')
const mappedCodec = codec(mappedPageSchema, 'MappedPage')
const chooseRequestCodec = codec(panelChooseRequestSchema, 'PanelChooseRequest')
const refreshRequestCodec = codec(z.strictObject({
  clearTemporary: z.literal(true).exactOptional(),
  variant: variantSchema.exactOptional(),
  previewId: z.string().min(1).max(128),
  scenario: z.string().min(1).max(256).exactOptional(),
}), 'PanelRefreshRequest')
const spec = {
  package: 'dsh-page-preview',
  methods: {
    'pagePreview/catalog': {
      service: 'pagePreview', invocation: { kind: 'direct' },
      parameters: [sessionParameter], result: codec(catalogSchema, 'Catalog'),
    },
    'pagePreview/followV2': {
      service: 'pagePreview', invocation: { kind: 'direct' }, mode: 'stream',
      parameters: [sessionParameter], cancellation: { parameter: 'signal' },
      result: codec(panelSnapshotSchema, 'PanelSnapshotV2'),
    },
    'pagePreview/follow': {
      service: 'pagePreview', invocation: { kind: 'direct' }, mode: 'stream',
      parameters: [sessionParameter], cancellation: { parameter: 'signal' },
      result: codec(panelSnapshotSchema, 'PanelSnapshot'),
    },
    'pagePreview/stop': {
      service: 'pagePreview', invocation: { kind: 'direct' },
      parameters: [sessionParameter, { name: 'previewId', source: 'json', codec: previewIdCodec, strictCodec: previewIdCodec }],
      result: codec(panelStopSchema, 'PanelStopReply'),
    },
    'pagePreview/open': {
      service: 'pagePreview', invocation: { kind: 'direct' },
      parameters: [sessionParameter,
        { name: 'request', source: 'json', codec: openRequestCodec, strictCodec: openRequestCodec }],
      // R5-F5：审批等待可能很长，面板侧关闭/取消经 transport 注入的 signal 终止 open。
      cancellation: { parameter: 'signal' },
      result: codec(panelOpenReplySchema, 'PanelOpenReply'),
    },
    'pagePreview/openMappedPage': {
      service: 'pagePreview', invocation: { kind: 'direct' },
      parameters: [sessionParameter,
        { name: 'request', source: 'json', codec: mappedCodec, strictCodec: mappedCodec }],
      cancellation: { parameter: 'signal' },
      result: codec(mappedReplySchema, 'MappedReply'),
    },
    'pagePreview/choose': {
      service: 'pagePreview', invocation: { kind: 'direct' },
      parameters: [sessionParameter,
        { name: 'request', source: 'json', codec: chooseRequestCodec, strictCodec: chooseRequestCodec }],
      // R7：候选选择走真实审批与离线 open，保留 transport 取消信号。
      cancellation: { parameter: 'signal' },
      result: codec(panelOpenReplySchema, 'PanelOpenReply'),
    },
    'pagePreview/refresh': {
      service: 'pagePreview', invocation: { kind: 'direct' },
      parameters: [sessionParameter,
        { name: 'request', source: 'json', codec: refreshRequestCodec, strictCodec: refreshRequestCodec }],
      result: codec(panelRefreshReplySchema, 'PanelRefreshReply'),
    },
  },
} satisfies TypertRemoteSpec

const remoteInfo = createTypertRemoteInfo(spec, z)
export default remoteInfo

/** SDK Loader 支持显式 wire schema；这不是伪造的编译器反射结果。 */
export const TYPERT = {
  package: spec.package, face: 'host', schemas: [],
  get invocations() { return remoteInfo.descriptors },
  model: { services: [], events: [], objects: [] },
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface TypertRemoteNamespaceMap {
    pagePreview: {
      // Client 不能导入 Host Context 的类型增强；两端 sessions 服务并非同一接口。
      catalog(sessionId: string): Promise<RemoteResult<Catalog>>
      followV2(sessionId: string, signal: AbortSignal): RemoteStreamHandle<PanelSnapshot, never>
      follow(sessionId: string, signal: AbortSignal): RemoteStreamHandle<PanelSnapshot, never>
      stop(sessionId: string, previewId: string): Promise<RemoteResult<PanelStopReply>>
      open(sessionId: string, request: PanelSuggestionOpen, signal?: AbortSignal): Promise<RemoteResult<PanelOpenReply>>
      openMappedPage(sessionId: string, request: MappedPage, signal?: AbortSignal): Promise<RemoteResult<MappedReply>>
      choose(sessionId: string, request: PanelChooseRequest,
        signal?: AbortSignal): Promise<RemoteResult<PanelOpenReply>>
      refresh(sessionId: string, request: PanelRefreshRequest): Promise<RemoteResult<PanelRefreshReply>>
    }
  }
}
