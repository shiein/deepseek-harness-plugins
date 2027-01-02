/**
 * Business Flow Analyst — Client half.
 * Registers a global sidebar panel icon (sidebar.panellist) whose id selects
 * the matching `main` panel, then renders the analysis workspace there.
 *
 * The flow graph is a layered drawing (top-to-bottom, or left-to-right when that reads larger)
 * whose automatic zoom keeps node text legible and scrolls along the long axis when needed.
 * Clicking a node shows its details, including the database tables it reads or writes.
 * Analyses are saved by the Host in ~/.dsh/business-flow/history.json.
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-business-flow',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    // <shared-client:ui-kit>
    // GENERATED from shared/client/ui-kit.js. Edit that file, then run: node scripts/sync-shared.mjs
    /*
     * Client pieces every panel shares. Each plugin's client.js is one self-contained module, so
     * scripts/sync-shared.mjs inlines this file between the `<shared-client:ui-kit>` markers; edit it
     * here, then run `node scripts/sync-shared.mjs`. Expects `React` in scope.
     */

    /**
     * Tokens and motion rules shared by every panel (`root` is the panel's root selector):
     * - one header height, motion durations and easing for all four panels;
     * - exit animations for overlays (`dshp-exit-*` classes, paired with usePresence);
     * - prefers-reduced-motion: animations and transitions collapse to an instant change.
     */
    function sharedPanelCss(root) {
      return `
    ${root} { --dshp-header-h: 52px; --dshp-dur-fast: .12s; --dshp-dur: .16s; --dshp-ease-out: cubic-bezier(.2, .8, .2, 1); }
    ${root} .dshp-exit-fade { animation: dshp-fade-out var(--dshp-dur) var(--dshp-ease-out) forwards; pointer-events: none; }
    ${root} .dshp-exit-pop { animation: dshp-pop-out var(--dshp-dur) var(--dshp-ease-out) forwards; pointer-events: none; }
    ${root} .dshp-exit-drawer { animation: dshp-drawer-out var(--dshp-dur) var(--dshp-ease-out) forwards; pointer-events: none; }
    @keyframes dshp-fade-out { from { opacity: 1; } to { opacity: 0; } }
    @keyframes dshp-pop-out { from { opacity: 1; transform: none; } to { opacity: 0; transform: translateY(4px) scale(.985); } }
    @keyframes dshp-drawer-out { from { opacity: 1; transform: none; } to { opacity: 0; transform: translateX(16px); } }
    @media (prefers-reduced-motion: reduce) {
      ${root} *, ${root} *::before, ${root} *::after {
        animation-duration: .01ms !important; animation-iteration-count: 1 !important;
        transition-duration: .01ms !important; scroll-behavior: auto !important;
      }
    }
    `;
    }

    function prefersReducedMotion() {
      try {
        return Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
      } catch {
        return false;
      }
    }

    /**
     * Keeps an overlay mounted for `ms` after `value` turns falsy, flagged `exiting`, so it can play an
     * exit animation instead of vanishing. `value` may be a boolean or the object the overlay renders
     * from (the last one is kept while exiting).
     * @returns {{ value: any, exiting: boolean }}
     */
    function usePresence(value, ms = 160) {
      const [kept, setKept] = React.useState(value || null);
      const live = Boolean(value);
      React.useEffect(() => {
        if (live) {
          setKept(value);
          return undefined;
        }
        if (!kept) return undefined;
        const timer = setTimeout(() => setKept(null), prefersReducedMotion() ? 0 : ms);
        return () => clearTimeout(timer);
      }, [live, value]);
      return { value: live ? value : kept, exiting: !live && Boolean(kept) };
    }
    // </shared-client:ui-kit>
    const { useState, useEffect, useMemo, useCallback, useRef } = React;

    const EN = {
      legendDecision: 'Decision', legendEnd: 'End', expand: 'Explore this step', back: 'Back to parent',
      located: 'Source located', unchecked: 'Unverified', inferred: 'Inferred', actor: 'Actor', states: 'State',
      unchanged: 'The previous graph is still displayed.',
      noMatch: 'No implementation found for this request. Try a page, action or API name.',
      truncated: 'Partial graph · expand a step for more detail',
      panelTitle: 'Flow Analyst',
      pageTitle: 'Business Flow Analyst',
      pickProject: 'Choose project…',
      rePick: 'Change…',
      noProject: 'No project selected',
      projects: 'Recent projects', projectsEmpty: 'No recent projects', projectsLoading: 'Loading projects…',
      projectMissing: 'Folder unavailable', projectNoRestorable: 'No restorable saved result',
      projectType_flow: 'flow', projectType_module: 'module map', projectType_draft: 'draft',
      openCached: 'Open cached result',
      openCachedHint: 'Reuses the matching saved analysis without calling the model',
      reanalyze: 'Re-analyze', reanalyzeHint: 'Calls the model again for the same project and business',
      businessLabel: 'Business to analyze',
      businessHint: 'Describe the business in natural language, e.g. "会员下单支付的完整链路" or "invoice approval flow"',
      analyze: 'Analyze flow',
      analyzing: 'Analyzing…',
      analyzingFor: 'Analyzing… {s}s',
      cancelRun: 'Cancel',
      cancelled: 'Cancelled',
      pingOk: 'Model ready',
      pingNoModel: 'No default model configured',
      pingFail: 'Service check failed',
      legendEntry: 'Entry',
      legendProcess: 'Process',
      legendData: 'Data',
      legendPermission: 'Permission',
      legendExternal: 'External',
      nodePanel: 'Node',
      files: 'Files',
      requirement: 'Requirement',
      requirementHint: 'Describe what you want changed or added at this node…',
      draft: 'Generate prompt',
      drafting: 'Generating…',
      promptResult: 'Generated prompt',
      promptEditable: 'Edit it here before copying or opening a session.',
      openSession: 'Open in new session',
      opening: 'Opening…',
      copyPrompt: 'Copy',
      copied: 'Copied',
      selectNode: 'Select a node to see its details and refine a requirement. Click empty space or press Esc to clear the selection.',
      deselect: 'Clear selection',
      emptyGraph: 'Pick a project directory and describe a business to draw its flow topology.',
      emptyHint: 'The configured model reads the project and drafts the graph; node details and prompts follow from there.',
      openFail: 'Could not open a session',
      modelLabel: 'model',
      edgeFlow: 'flow',
      edgeData: 'data',
      edgeAuth: 'auth',
      history: 'History',
      historyEmpty: 'No saved analyses yet',
      historyHint: 'Saved in ~/.dsh/business-flow/history.json, no limit.',
      historyCount: '{n} records · {p} projects',
      historySearch: 'Search business or project path…',
      historyLoading: 'Loading history…',
      historyNoMatch: 'No record matches',
      historyDeleteProject: 'Delete all records of this project',
      historySaveFail: 'History was not saved',
      openHistory: 'Open history ({n})',
      close: 'Close',
      cancel: 'Cancel',
      update: 'Update',
      updating: 'Updating…',
      updateHint: 'Re-analyze this project and business and update this history record',
      fullscreen: 'Full screen',
      exportMenu: 'Export',
      retry: 'Retry',
      errNetwork: 'Could not reach the plugin service. Check that DeepSeek Harness is running, then retry.',
      errTimeout: 'The analysis took too long and was stopped. Retry, or describe a narrower business.',
      errUnavailable: 'A Harness service this needs is not available in this profile.',
      errModel: 'The model did not return a usable result. Retry; if it keeps failing, try another default model.',
      errTooLarge: 'The request is too large.',
      errForbidden: 'The plugin refused a request that did not come from this window.',
      errNoProject: 'The project folder no longer exists. Choose it again.',
      errRequest: 'The request was not accepted.',
      errHost: 'The plugin hit an internal error.',
      openFile: 'Open (macOS: in the text editor; Windows/Linux: show in the file manager)',
      openFileFail: 'Could not open the file',
      diffCompare: 'Compare',
      diffCompareHint: 'Compare the graph on screen with this earlier analysis',
      diffTitle: 'Changes since {when}',
      diffClose: 'End comparison',
      diffSame: 'Same nodes and edges as that analysis.',
      diffAddedNodes: '{n} new nodes (dashed outline)',
      diffRemovedNodes: '{n} nodes no longer present',
      diffAddedEdges: '{n} new edges',
      diffRemovedEdges: '{n} edges no longer present',
      diffChangedNodes: '{n} same-name nodes changed role or state',
      diffMore: '… {n} more',
      diffNewNode: 'New since the compared analysis',
      exportMermaid: 'Copy as Mermaid',
      exportSvg: 'Download SVG',
      exportedMermaid: 'Mermaid copied',
      exportFailed: 'Export failed',
      exitFullscreen: 'Exit full screen',
      refineInPanel: 'Refine this node',
      confirmDelete: 'Delete',
      confirmDeleteTitle: 'Delete this record?',
      confirmDeleteBody: 'The saved flow "{name}" will be removed. This cannot be undone.',
      confirmDeleteProjectTitle: 'Delete all records of this project?',
      confirmDeleteProjectBody: '{n} saved flows of {name} will be removed. This cannot be undone.',
      confirmClearTitle: 'Clear all history?',
      confirmClearBody: 'All {n} saved flows will be removed. This cannot be undone.',

      historyClear: 'Clear all',
      historyDelete: 'Delete',
      nodes: 'nodes',
      edges: 'edges',
      viewSwitch: 'Topology view',
      viewAll: 'Overview',
      viewFlow: 'Business logic',
      viewData: 'Data',
      viewAuth: 'Access',
      viewExternal: 'External',
      viewAllHint: 'Every node and edge of the analysis',
      viewFlowHint: 'How a request travels: entries, steps and call edges',
      viewDataHint: 'Which steps read or write which stores and tables',
      viewAuthHint: 'Authorization boundaries and the steps they guard',
      viewExternalHint: 'Third-party services and the steps that call them',
      viewEmpty: 'Nothing of this kind in the current analysis',
      viewCount: '{n} nodes',
      zoomIn: 'Zoom in',
      zoomOut: 'Zoom out',
      zoomFit: 'Fit to view',
      summary: 'Summary',
      relatedFiles: 'Related files',
      tables: 'Tables',
      tableCount: '{n} tables',
      tableRead: 'read',
      tableWrite: 'write',
      tableReadWrite: 'read/write',
      tableUnverified: 'No table operation was identified in the related files. Check the inferred table name.',
      tableInferred: 'inferred',
      tableUnchecked: 'not checked',
      tableUncheckedHint: 'Some related files could not be checked. Table access remains unconfirmed.',
      tableFoundIn: 'Found in {file}',
      tableOperationEvidence: '{operation} evidence at {file}:{line}', tableAccessMismatch: 'access mismatch',
      flowWarnings: '{n} items to review',
      warning_entry_missing: 'Missing start node', warning_end_missing: 'Missing end node',
      warning_unreachable_nodes: 'Unreachable from a start node',
      warning_decision_exits_missing: 'Decision with fewer than two exits',
      warning_decision_conditions_missing: 'Branch missing a condition',
      warning_invalid_references: 'Invalid edge or source reference', warning_unchecked_references: 'Unchecked source reference',
      warning_table_evidence_insufficient: 'Unconfirmed table access',
      tableShared: '+{n} nodes',
      tableSharedHint: 'Highlight the {n} other nodes that use this table',
      tableFocusClear: 'Clear table highlight',
      tablesNone: 'No database table identified for this node',
      tablesMissing: 'This record predates table detection; press Update to re-analyze and list the tables',
      edgeLegendTitle: 'Edges',
      step1: 'Project',
      step2: 'Business',
      step3: 'Flow',
      step4: 'Refine',
      // Module map mode
      mmFlow: 'Flows', mmMap: 'Module map', mmSettings: 'Analysis settings', mmModuleChat: 'Chat about module', mmEntries: '{n} entries',
      mmToggle: 'Map whole system by module',
      mmToggleHint: 'Switch to the independent system module tree view (reads local cache first, 0 model calls)',
      mmInstructionHint: 'Optional grouping instruction, e.g. "Group by business capability, split live view and playback, list gateway separately, ignore demo apps"',
      mmMapSelect: 'Project maps',
      mmDefaultMap: 'Default map',
      mmCheckUpdates: 'Check updates',
      mmChecking: 'Checking…',
      mmGenerate: 'Generate module map', mmOpenCached: 'Open saved map',
      mmGenerating: 'Generating…',
      mmUpdate: 'Incremental update',
      mmUpdating: 'Updating…',
      mmViewDiff: 'View changes',
      mmLater: 'Later',
      mmUndo: 'Undo last update',
      mmDeleteMap: 'Clear current map',
      mmDeleteProject: 'Delete all module data',
      mmSearchHint: 'Search modules, files, routes…',
      mmClearSearch: 'Clear filter',
      mmMoreActions: 'More actions',
      mmTreeTitle: 'Business modules & features',
      mmSelectNode: 'Select a module, page, or feature to inspect its files and evidence.',
      mmEmptyTitle: 'No module map for this project yet',
      mmEmptyHint: 'Pick a project and click Generate to build a local module tree. Toggling, browsing, and local checks make 0 model calls.',
      mmNoProjectHint: 'Choose a project directory first to view or generate its module map.',
      mmVersion: 'Local v{v}',
      mmChangesSummary: 'Found {n} file changes',
      mmKindModule: 'Module',
      mmKindPage: 'Page',
      mmKindFeature: 'Feature',
      mmKindApiSummary: 'Summary',
      mmTagMiddleware: 'Middleware',
      mmPreview: 'Preview with Page Preview',
      mmPreviewUnavailable: 'Page Preview unavailable',
      mmPreviewReasonOffline: 'Check that Page Preview is running under Plugins. Reload both plugins after an upgrade.',
      mmChoosePreview: 'Choose a page to preview or discuss',
      mmChat: 'Chat',
      mmChatHint: 'Append code locations to the project draft without sending it',
      mmChatUnavailable: 'Cannot open this project’s chat. Check the workspace and reload Flow Analyst.',
      mmChatContext: 'Module map',
      mmChatCheck: 'Verify these locations against the current code.',
      mmChatTask: 'My request',
      mmChatMissing: 'The entry could not be verified. Check the current project files.',
      mmPreviewBusy: 'The workspace already has an active preview. Stop it in the owning session, then try again.',
      mmPreviewSessionBusy: 'The preview session is running a task. Retry when it finishes.',
      mmPreviewPanel: 'The Page Preview sidebar did not connect. Check that the plugin is running.',
      mmPreviewRoot: 'The preview session belongs to another project. Reopen this project from Recent projects.',
      mmPreviewConfig: 'Configure this project in Page Preview before launching it.',
      mmPreviewUnsupported: 'Page Preview does not support this page or project yet.',
      mmPreviewChoice: 'Page Preview needs a specific app, route or route parameters. Select these in Page Preview.',
      mmPageLocation: 'Page / source', mmPageOwner: 'Owner / route', mmPreviewStatus: 'Preview', mmPageActions: 'Actions',
      mmNotConnected: 'Offline', mmLayoutOnly: 'Layout', mmRouteChoices: 'Select route',
      mmPageChanged: 'File changed', mmNoMatch: 'Not listed', mmPageMatched: 'Matched',
      mmPreviewChecking: 'Checking Page Preview…',
      mmMapEvidence: 'Matched a saved module. Source fingerprints checked.',
      mmExpandedSearch: 'The saved evidence could not narrow this request. Searched the project.',
      mmPreviewLayout: 'Layout only. Choose a child page.',
      mmPreviewLimited: 'Not in the partial Page Preview catalog. Refresh and try again.',
      mmPreviewCatalogFailed: 'Could not verify the Page Preview catalog. Retry preview.',
      mmPreviewIssue: 'Troubleshoot this Page Preview failure',
      mmPreviewHelp: 'Troubleshoot in chat',
      mmPreviewMissing: 'No independent page matched this file. For a layout, select a child page.',
      mmFilterGenerated: 'build outputs {n}',
      mmPreviewReasonNone: 'No preview target is known for this page.',
      mmPreviewReasonChanged: 'The file changed after the preview evidence was saved. Check updates before previewing.',
      mmPreviewReasonDynamic: 'This route needs dynamic parameters, so no concrete page can be chosen automatically.',
      mmPreviewReasonMultiple: 'Several page targets exist; the evidence does not identify one safe target.',
      mmPreviewReasonLegacy: 'The preview evidence came from an older map format. Rebuild or update the map first.',
      mmPreviewReasonUnverified: 'No verified preview target is available.',
      mmCopyLoc: 'Copy file:line',
      mmCopiedLoc: 'Copied',
      mmAlsoUsedIn: 'Also used in',
      mmApiRefs: 'Related backend APIs',
      mmUncovered: 'Unclassified & uncovered scope',
      mmExcluded: 'Excluded scope',
      mmFilesSection: 'Related files',
      mmLoadMoreFiles: 'Load more files',
      mmNeedsVerification: 'Needs verification',
      mmEstimate: 'Send compact clues for {n} core files to {model} in {batches} calls (~{chars} input chars). Runs continuously until complete.',
      mmFilteredHint: 'Skipped {n} non-business files locally ({detail}).',
      mmConfirm: 'Confirm', mmContinue: 'Continue analysis', mmRebuild: 'Rebuild this map',
      mmDeleteConfirm: 'Delete module data for “{name}”, including drafts and the previous version? Flow history is kept.',
      mmUndoConfirm: 'Restore the previous version of “{name}” and its file fingerprints?',
      mmLocalOnly: 'Apply file changes locally without calling a model.',
      mmImpact: 'Affected modules include {list}', mmRemaining: 'After this run {n} batches will await confirmation.',
      mmPartial: 'Partial scan. Unconfirmed deletions are ignored.', mmClean: 'Local files checked · No changes',
      mmConflict: 'Repository changed. Create a separate map with a new instruction.',
      mmPreviewFail: 'Preview could not start. Check Page Preview and the file version.',
      mmPanelTimeout: 'Target session did not mount in time.', mmCorrupt: 'Unreadable map',
      mmCopy: 'Copy', mmStale: 'Changed', mmDraft: 'Saved progress · Continue when ready',
      mmLocal: 'Local files', mmMissing: 'Missing', mmUnverified: 'Unverified', mmLocated: 'Located',
      mmRole_page_entry: 'Page entry', mmRole_service: 'Service', mmRole_gateway: 'Gateway', mmRole_route: 'Route',
      mmRole_task: 'Task', mmRole_api: 'Backend API', mmRole_config: 'Configuration', mmRole_other: 'Related file',
      mmApiName: 'Backend APIs', mmBusy: 'Preparing…', mmOffline: 'No compatible Page Preview plugin. You can still open the file.',
      mmRequests: 'Last run · {n} calls · {chars} input chars', mmUnassigned: 'Unassigned', mmOnlyPages: 'With pages', mmUiParts: 'UI components',
      mmFrontPages: 'Frontend · {n} pages', mmPanelCount: '{n} panels or dialogs', mmPendingFiles: 'Retry {n} unresolved files',
      mmViewGraph: 'Architecture', mmViewList: 'Outline', mmViewCards: 'Cards', mmViewPages: 'Pages',
      mmEnterNode: 'Enter', mmPageDirectory: 'Page directory', mmNoPages: 'No static page or embedded UI entry was verified in this map.',
      mmFrontend: 'Frontend', mmEmbeddedUi: 'Embedded UI', mmPagesCount: '{n} pages', mmApiEndpointCount: '{n} APIs',
      mmPreviewState_verified: 'Preview verified', mmPreviewState_candidates: 'Preview candidates', mmPreviewState_dynamic_params: 'Dynamic route', mmPreviewState_unverified: 'Preview unverified', mmPreviewState_none: 'No preview',
      mmQuickClean: 'Quick metadata check · No changes', mmDynamicParams: 'params: {list}',
      mmDepth1: 'L1', mmDepth2: 'L2', mmDepthAll: 'All',
      mmRootSystem: 'System', mmAllSystem: 'All modules',
      mmFocusNode: 'Focus branch', mmExitFocus: 'Back to all',
      mmExpandChildren: 'Expand children', mmCollapseChildren: 'Collapse children',
      mmSubNodes: 'Sub-items', mmFileCount: '{n} files', mmChildCount: '{n} items',
      mmRootSummary: '{m} modules · {p} pages · {f} files',
      mmUpgradeBanner: 'This map uses legacy page evidence. Rebuild to recheck all entries using the model.',
      mmUpgradeNow: 'Rebuild & upgrade',
      mmStage1: 'Scan & filter', mmStage2: 'Global skeleton', mmStage3: 'Assign files', mmStage4: 'Verify & save',
      mmProgressMeta: 'Call {done}/{total} · {files}/{allFiles} files · {mods} modules / {nodes} nodes · {s}s',
      mmProgressFiltered: 'Filtered {n} test/config files',
      mmFilterTests: 'tests {n}', mmFilterTooling: 'tooling {n}', mmFilterScripts: 'scripts {n}',
      mmFilterDeclarations: 'declarations {n}', mmFilterManifests: 'manifests {n}',
      mmSearchEmpty: 'No matching modules, pages, or features.',
      mmOpenPreviewShort: 'Preview',
      mmQuickTip: 'Click to inspect · +/− to expand · Double-click module to focus',
    };
    const ZH = {
      legendDecision: '判断', legendEnd: '结束', expand: '展开内部流程', back: '返回上一级',
      located: '源码已定位', unchecked: '未核实', inferred: '推断', actor: '操作角色', states: '状态变化',
      unchanged: '当前保留原图。',
      noMatch: '未找到该业务的实现。可补充页面名、操作或接口名后再分析。',
      truncated: '仅展示部分流程，可选中节点展开',
      panelTitle: '流程分析',
      pageTitle: '业务流程分析',
      pickProject: '选择项目目录…',
      rePick: '更换…',
      noProject: '未选择项目',
      projects: '最近项目', projectsEmpty: '暂无最近项目', projectsLoading: '正在读取项目…',
      projectMissing: '目录不可用', projectNoRestorable: '没有可恢复的已保存结果',
      projectType_flow: '流程', projectType_module: '模块地图', projectType_draft: '草稿',
      openCached: '打开缓存结果',
      openCachedHint: '复用相同项目和业务的已保存分析，不调用模型',
      reanalyze: '重新分析', reanalyzeHint: '对相同项目和业务再次调用模型',
      businessLabel: '要分析的业务',
      businessHint: '用自然语言描述业务，例如「会员下单支付的完整链路」或「发票审批流程」',
      analyze: '分析业务流程',
      analyzing: '分析中…',
      analyzingFor: '分析中… {s} 秒',
      cancelRun: '取消',
      cancelled: '已取消',
      pingOk: '模型可用',
      pingNoModel: '未配置默认模型',
      pingFail: '服务自检失败',
      legendEntry: '入口',
      legendProcess: '流程',
      legendData: '数据',
      legendPermission: '权限',
      legendExternal: '外部',
      nodePanel: '节点',
      files: '关联文件',
      requirement: '需求描述',
      requirementHint: '描述想在这个节点上改动或新增什么…',
      draft: '生成精准 prompt',
      drafting: '生成中…',
      promptResult: '生成的 prompt',
      promptEditable: '可直接在这里修改，复制或新建会话时使用修改后的内容。',
      openSession: '在项目中新建会话',
      opening: '打开中…',
      copyPrompt: '复制',
      copied: '已复制',
      selectNode: '点击节点查看详情并细化需求；点击空白处或按 Esc 取消选择。',
      deselect: '取消选择',
      emptyGraph: '选择项目目录并描述业务后，这里会展示它的流程拓扑。',
      emptyHint: '配置好的模型会读取项目并画出流程；选中节点后还能生成更精准的需求 prompt。',
      openFail: '无法打开会话',
      modelLabel: '模型',
      edgeFlow: '调用',
      edgeData: '数据',
      edgeAuth: '鉴权',
      history: '历史',
      historyEmpty: '还没有保存的分析',
      historyHint: '保存在 ~/.dsh/business-flow/history.json，不设上限。',
      historyCount: '{n} 条 · {p} 个项目',
      historySearch: '搜索业务或项目路径…',
      historyLoading: '正在读取历史…',
      historyNoMatch: '没有匹配的记录',
      historyDeleteProject: '删除该项目的全部记录',
      historySaveFail: '历史记录未保存',
      openHistory: '打开历史（{n}）',
      close: '关闭',
      cancel: '取消',
      update: '更新',
      updating: '更新中…',
      updateHint: '用当前项目与业务重新分析，并更新这条历史记录',
      fullscreen: '全屏',
      exportMenu: '导出',
      retry: '重试',
      errNetwork: '连不上插件服务。请确认 DeepSeek Harness 正在运行，然后重试。',
      errTimeout: '分析时间过长，已停止。可以重试，或把业务描述得更具体一些。',
      errUnavailable: '当前 profile 缺少这个功能需要的 Harness 服务。',
      errModel: '模型没有返回可用的结果。可以重试；如果一直失败，换一个默认模型试试。',
      errTooLarge: '请求内容太大。',
      errForbidden: '插件拒绝了不是来自本窗口的请求。',
      errNoProject: '项目目录已经不存在，请重新选择。',
      errRequest: '请求没有被接受。',
      errHost: '插件内部出错。',
      openFile: '打开（macOS 用文本编辑器打开；Windows / Linux 在文件管理器中显示）',
      openFileFail: '无法打开文件',
      diffCompare: '对比',
      diffCompareHint: '把当前图与这条较早的分析对比',
      diffTitle: '相对 {when} 的变化',
      diffClose: '结束对比',
      diffSame: '节点与连线和那次分析相同。',
      diffAddedNodes: '新增 {n} 个节点（虚线框）',
      diffRemovedNodes: '{n} 个节点已不存在',
      diffAddedEdges: '新增 {n} 条连线',
      diffRemovedEdges: '{n} 条连线已不存在',
      diffChangedNodes: '{n} 个同名节点的角色或状态发生变化',
      diffMore: '… 还有 {n} 项',
      diffNewNode: '对比的那次分析里没有这个节点',
      exportMermaid: '复制为 Mermaid',
      exportSvg: '下载 SVG',
      exportedMermaid: '已复制 Mermaid',
      exportFailed: '导出失败',
      exitFullscreen: '退出全屏',
      refineInPanel: '细化这个节点',
      confirmDelete: '删除',
      confirmDeleteTitle: '删除这条记录？',
      confirmDeleteBody: '将删除已保存的流程「{name}」，删除后无法恢复。',
      confirmDeleteProjectTitle: '删除该项目的全部记录？',
      confirmDeleteProjectBody: '将删除 {name} 下的 {n} 条流程记录，删除后无法恢复。',
      confirmClearTitle: '清空全部历史？',
      confirmClearBody: '将删除全部 {n} 条流程记录，删除后无法恢复。',

      historyClear: '清空全部',
      historyDelete: '删除',
      nodes: '节点',
      edges: '连线',
      viewSwitch: '拓扑视图',
      viewAll: '全貌',
      viewFlow: '业务逻辑',
      viewData: '数据',
      viewAuth: '权限',
      viewExternal: '外部',
      viewAllHint: '分析出的全部节点与连线',
      viewFlowHint: '请求怎么走：入口、业务步骤与调用连线',
      viewDataHint: '哪些步骤读写了哪些存储和表',
      viewAuthHint: '鉴权边界，以及受它约束的步骤',
      viewExternalHint: '第三方服务，以及调用它们的步骤',
      viewEmpty: '当前分析里没有这一类内容',
      viewCount: '{n} 个节点',
      zoomIn: '放大',
      zoomOut: '缩小',
      zoomFit: '适应画布',
      summary: '说明',
      relatedFiles: '关联文件',
      tables: '涉及的表',
      tableCount: '{n} 张表',
      tableRead: '读',
      tableWrite: '写',
      tableReadWrite: '读写',
      tableUnverified: '在关联文件中未识别出该表的读写操作，请核对模型推断',
      tableInferred: '推断',
      tableUnchecked: '未核对',
      tableUncheckedHint: '部分关联文件未能核查，表的读写仍需确认',
      tableFoundIn: '出现在 {file}',
      tableOperationEvidence: '{operation}证据位于 {file}:{line}', tableAccessMismatch: '读写不一致',
      flowWarnings: '{n} 项需要复核',
      warning_entry_missing: '缺少起点', warning_end_missing: '缺少终点',
      warning_unreachable_nodes: '从起点无法到达',
      warning_decision_exits_missing: '判断节点不足两个出口',
      warning_decision_conditions_missing: '分支缺少条件',
      warning_invalid_references: '连线或源码引用无效', warning_unchecked_references: '尚未核实源码引用',
      warning_table_evidence_insufficient: '缺少表读写证据',
      tableShared: '+{n} 个节点',
      tableSharedHint: '在图中高亮另外 {n} 个涉及这张表的节点',
      tableFocusClear: '取消表高亮',
      tablesNone: '这个节点没有识别到直接读写的数据库表',
      tablesMissing: '这条记录生成时还没有表识别，点「更新」重新分析后即可看到涉及的表',
      edgeLegendTitle: '连线',
      step1: '项目',
      step2: '业务',
      step3: '流程',
      step4: '细化',
      // 系统模块地图模式
      mmFlow: '业务流程', mmMap: '模块地图', mmSettings: '分析设置', mmModuleChat: '模块对话', mmEntries: '{n} 个入口',
      mmToggle: '按模块梳理整个系统',
      mmToggleHint: '切换到独立的系统模块树视图（先读本地缓存，不调用模型）',
      mmInstructionHint: '可选划分指令（可留空），例如「按业务能力分组，分开实时预览和录像回放，网关单列，忽略演示工程」',
      mmMapSelect: '本项目地图',
      mmDefaultMap: '默认地图',
      mmCheckUpdates: '检查更新',
      mmChecking: '检查中…',
      mmGenerate: '生成模块地图', mmOpenCached: '打开已保存地图',
      mmGenerating: '生成中…',
      mmUpdate: '增量更新',
      mmUpdating: '更新中…',
      mmViewDiff: '查看差异',
      mmLater: '稍后',
      mmUndo: '撤销上次更新',
      mmDeleteMap: '清除当前地图',
      mmDeleteProject: '删除本项目模块数据',
      mmSearchHint: '搜索模块、文件、路由…',
      mmClearSearch: '清空搜索',
      mmMoreActions: '更多操作',
      mmTreeTitle: '业务模块与功能',
      mmSelectNode: '点击左侧模块、页面或功能查看详情、相关文件与证据状态。',
      mmEmptyTitle: '当前项目尚未生成模块地图',
      mmEmptyHint: '选择项目后点击“生成模块地图”开始梳理。勾选、看旧图、搜索和本地检查均不调用模型。',
      mmNoProjectHint: '请先选择项目目录，再查看或生成系统模块地图。',
      mmVersion: '本地版本 {v}',
      mmChangesSummary: '发现 {n} 个文件变化',
      mmKindModule: '模块',
      mmKindPage: '页面',
      mmKindFeature: '功能',
      mmKindApiSummary: '汇总',
      mmTagMiddleware: '中间件',
      mmPreview: '用 Page Preview 预览',
      mmPreviewUnavailable: 'Page Preview 不可用',
      mmPreviewReasonOffline: '请在「插件」中检查 Page Preview 是否运行。升级后需重新加载两个插件。',
      mmChoosePreview: '选择页面后预览或对话',
      mmChat: '对话',
      mmChatHint: '将代码位置追加到项目对话草稿，不自动发送',
      mmChatUnavailable: '无法打开项目对话，请检查工作区并重新加载流程分析插件。',
      mmChatContext: '模块地图',
      mmChatCheck: '请先对照当前代码核实以下位置。',
      mmChatTask: '我的需求',
      mmChatMissing: '入口未能核实，请在当前项目中确认文件位置。',
      mmPreviewBusy: '此项目已有预览。请先在原会话的「页面预览」中停止它，再重试。',
      mmPreviewSessionBusy: '预览会话正在执行任务，请在任务结束后重试。',
      mmPreviewPanel: '页面预览侧栏未连接，请检查 Page Preview 是否正在运行。',
      mmPreviewRoot: '预览会话与当前项目不一致，请从「最近项目」重新打开此项目。',
      mmPreviewConfig: '请先在 Page Preview 中完成该项目的预览配置。',
      mmPreviewUnsupported: 'Page Preview 暂不支持预览该页面或项目。',
      mmPreviewChoice: '需要在 Page Preview 中指定应用、路由或路由参数。',
      mmPageLocation: '页面 / 代码位置', mmPageOwner: '所属功能 / 路由', mmPreviewStatus: '预览状态', mmPageActions: '操作',
      mmNotConnected: '未连接', mmLayoutOnly: '布局页', mmRouteChoices: '需选路由',
      mmPageChanged: '文件已变更', mmNoMatch: '未匹配', mmPageMatched: '目录匹配',
      mmPreviewChecking: '正在核对 Page Preview 目录…',
      mmMapEvidence: '已定位到模块，已核对源码指纹。',
      mmExpandedSearch: '地图证据不足，已扩大到项目范围检索。',
      mmPreviewLayout: '这是布局容器，请选择子页面。',
      mmPreviewLimited: '预览目录未完整列出该文件，请刷新后重试。',
      mmPreviewCatalogFailed: '无法核对 Page Preview 目录，请重试预览。',
      mmPreviewIssue: '请排查这个页面的 Page Preview 预览失败原因',
      mmPreviewHelp: '对话排查',
      mmPreviewMissing: '预览目录中没有匹配的独立页面。若该文件是布局，请选择子页面。',
      mmFilterGenerated: '构建产物 {n}',
      mmPreviewReasonNone: '该页面没有已知预览目标。',
      mmPreviewReasonChanged: '文件在保存预览证据后已变化，请先检查更新再预览。',
      mmPreviewReasonDynamic: '该路由需要动态参数，不能自动猜测具体页面。',
      mmPreviewReasonMultiple: '存在多个页面目标，证据无法安全确定唯一目标。',
      mmPreviewReasonLegacy: '预览证据来自旧版地图格式，请先更新或重建地图。',
      mmPreviewReasonUnverified: '没有已核实的预览目标。',
      mmCopyLoc: '复制 file:line',
      mmCopiedLoc: '已复制',
      mmAlsoUsedIn: '也用于',
      mmApiRefs: '关联后端 API',
      mmUncovered: '未归类与未覆盖范围',
      mmExcluded: '排除范围',
      mmFilesSection: '相关文件',
      mmLoadMoreFiles: '加载更多文件',
      mmNeedsVerification: '待核实',
      mmEstimate: '将 {n} 个核心文件的精简线索提交给 {model}，预计 {batches} 次调用、约 {chars} 字符。确认后一次性持续完成。',
      mmFilteredHint: '已在本地跳过 {n} 个非业务文件（{detail}），零 Token 消耗。',
      mmConfirm: '确认', mmContinue: '继续分析', mmRebuild: '重建当前地图',
      mmDeleteConfirm: '删除「{name}」的模块数据、草稿和上一版？流程历史会保留。',
      mmUndoConfirm: '将「{name}」及文件指纹一同恢复到上一版？',
      mmLocalOnly: '本次仅在本地应用文件变更，不调用模型。',
      mmImpact: '可能影响 {list}', mmRemaining: '本次结束后还剩 {n} 批，需再次确认。',
      mmPartial: '扫描范围不完整，未确认的删除不会生效。', mmClean: '已检查本地文件，暂无变化',
      mmConflict: '仓库身份已变化，请使用新指令单独建图。',
      mmPreviewFail: '预览未启动，请检查 Page Preview 状态和文件版本。',
      mmPanelTimeout: '等待目标会话挂载超时。', mmCorrupt: '地图无法读取',
      mmCopy: '复制', mmStale: '有变更', mmDraft: '进度已保存在本地，可继续分析',
      mmLocal: '按本地文件检查', mmMissing: '缺失', mmUnverified: '待核实', mmLocated: '已定位',
      mmRole_page_entry: '页面入口', mmRole_service: '服务', mmRole_gateway: '网关', mmRole_route: '路由',
      mmRole_task: '任务', mmRole_api: '后端接口', mmRole_config: '配置', mmRole_other: '相关文件',
      mmApiName: '后端 API 接口', mmBusy: '准备中…', mmOffline: '未连接兼容的 Page Preview，仍可打开文件。',
      mmRequests: '上次运行 · {n} 次请求 · 输入 {chars} 字符', mmUnassigned: '待归属', mmOnlyPages: '只看有页面的模块', mmUiParts: '界面组件',
      mmFrontPages: '前端页面 · {n}', mmPanelCount: '面板或弹窗 · {n}', mmPendingFiles: '重试 {n} 个待确认文件',
      mmViewGraph: '架构图', mmViewList: '列表', mmViewCards: '模块总览', mmViewPages: '页面目录',
      mmEnterNode: '进入', mmPageDirectory: '页面目录', mmNoPages: '这张地图中还没有已核实的静态页面或嵌入界面入口。',
      mmFrontend: '有前端', mmEmbeddedUi: '嵌入界面', mmPagesCount: '{n} 页面', mmApiEndpointCount: '{n} API',
      mmPreviewState_verified: '预览已验证', mmPreviewState_candidates: '有预览候选', mmPreviewState_dynamic_params: '动态路由', mmPreviewState_unverified: '预览待核实', mmPreviewState_none: '无预览',
      mmQuickClean: '快速元数据检查 · 暂无变化', mmDynamicParams: '参数：{list}',
      mmDepth1: '1层', mmDepth2: '2层', mmDepthAll: '全部',
      mmRootSystem: '系统总览', mmAllSystem: '全部模块',
      mmFocusNode: '聚焦此模块', mmExitFocus: '返回全景',
      mmExpandChildren: '展开子项', mmCollapseChildren: '收起子项',
      mmSubNodes: '包含子项', mmFileCount: '{n} 文件', mmChildCount: '{n} 项',
      mmRootSummary: '{m} 模块 · {p} 页面 · {f} 文件',
      mmUpgradeBanner: '这张地图含旧版页面线索。可继续浏览，或选择「重建升级」重新核实全部入口，确认后会调用模型。',
      mmUpgradeNow: '重建升级',
      mmStage1: '扫描过滤', mmStage2: '规划骨架', mmStage3: '归类文件', mmStage4: '核验发布',
      mmProgressMeta: '第 {done}/{total} 步 · 已处理 {files}/{allFiles} 文件 · {mods} 模块 / {nodes} 节点 · {s} 秒',
      mmProgressFiltered: '已过滤 {n} 个测试与配置',
      mmFilterTests: '测试 {n}', mmFilterTooling: '工具配置 {n}', mmFilterScripts: '脚本 {n}',
      mmFilterDeclarations: '声明 {n}', mmFilterManifests: '清单 {n}',
      mmSearchEmpty: '未找到匹配的模块、页面或功能。',
      mmOpenPreviewShort: '预览',
      mmQuickTip: '单击看详情 · 点 +/− 展开 · 双击模块聚焦',
    };

    /** Raw kind colours: CSS token defaults and Mermaid export (which cannot read CSS variables). */
    const KIND_HEX = {
      entry: '#1e8e5e',
      process: '#2563eb', decision: '#c26a11', end: '#0e8388',
      data: '#b07a14',
      permission: '#cf3f44',
      external: '#6e56cf',
    };
    /** Kind colours as theme tokens (defined on .bf-page), so a theme can retint them. */
    const KIND_COLOR = Object.fromEntries(Object.entries(KIND_HEX).map(([kind, hex]) => [kind, `var(--bf-${kind}, ${hex})`]));
    /**
     * Kind colour for text: mixed toward the theme's text colour, so labels stay readable on light
     * and dark backgrounds alike (a mid-tone hue alone is too dark on dark themes).
     */
    const KIND_TEXT = Object.fromEntries(Object.keys(KIND_HEX).map((kind) => [kind, `color-mix(in srgb, ${KIND_COLOR[kind]} 76%, var(--bf-ink))`]));
    const KIND_ORDER = ['entry', 'process', 'decision', 'end', 'data', 'permission', 'external'];
    const EDGE_COLOR = { flow: 'var(--bf-edge-flow, #8b949e)', data: KIND_COLOR.data, auth: KIND_COLOR.permission };

    // Browser cache key of versions before the Host history file; only read to migrate it.
    const STORAGE_KEY = 'bizflow.history.v1';

    const ACCENT = 'var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary, #2563eb))';
    const CSS = `
      /* Breakpoints follow the panel's own width (DSH sidebars take part of the window), not the viewport. */
      .bf-page { container: bfpage / inline-size; --bf-accent: ${ACCENT};
        --bf-entry: ${KIND_HEX.entry}; --bf-process: ${KIND_HEX.process}; --bf-decision: ${KIND_HEX.decision};
        --bf-end: ${KIND_HEX.end}; --bf-data: ${KIND_HEX.data};
        --bf-permission: ${KIND_HEX.permission}; --bf-external: ${KIND_HEX.external}; --bf-write: #c4560d;
        --bf-ink: var(--dsw-alias-label-primary, #1f2328); --bf-edge-flow: var(--dsw-alias-label-tertiary, #8b949e);
        --bf-ease: cubic-bezier(0.22, 1, 0.36, 1); position: relative; display: flex; flex-direction: column;
        height: 100%; min-height: 0; overflow: hidden; box-sizing: border-box;
        background: var(--dsw-alias-bg-base, #fff); color: var(--dsw-alias-label-primary, #1f2328);
        font-size: 13px; line-height: 1.5; font-family: inherit; -webkit-font-smoothing: antialiased;
        text-rendering: optimizeLegibility; }
      .bf-page *, .bf-page *::before, .bf-page *::after { box-sizing: border-box; }
      .bf-head { position: relative; flex: none; display: flex; flex-wrap: nowrap; gap: 10px;
        align-items: center; min-height: var(--dshp-header-h); padding: 8px 16px;
        background: var(--dsw-alias-bg-base, #fff);
        border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.08)); }
      html[data-platform=darwin] .bf-head { min-height: max(var(--dshp-header-h), var(--dsh-frame-top-clearance, 0px));
        padding-left: max(16px, calc(var(--dsh-frame-leading-clearance, 0px) + 8px)); }
      .bf-brand { display: inline-flex; align-items: center; gap: 8px; font-weight: 600;
        font-size: 14px; letter-spacing: -0.01em; white-space: nowrap; flex: none; }
      .bf-brand-icon { width: 28px; height: 28px; border-radius: 8px; display: inline-flex;
        align-items: center; justify-content: center; color: var(--bf-accent);
        background: color-mix(in srgb, var(--bf-accent) 10%, transparent);
        border: 1px solid color-mix(in srgb, var(--bf-accent) 18%, transparent); }
      .bf-head-sep { width: 1px; height: 16px; flex: none; background: var(--dsw-alias-border-l1, rgba(0,0,0,.08)); }
      .bf-project { display: inline-flex; align-items: center; gap: 4px; min-width: 0; }
      .bf-project-switch { display: inline-flex; flex: none; }
      .bf-project-menu { position: absolute; top: 100%; left: min(22%, 280px); z-index: 28; width: min(430px, 74%);
        max-height: 360px; overflow: auto; padding: 5px; border-radius: 10px;
        border: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.1)); background: var(--dsw-alias-bg-base, #fff);
        box-shadow: 0 10px 28px rgba(0,0,0,.13); }
      .bf-project-list { display: grid; grid-template-columns: minmax(0, 1fr); gap: 6px; width: min(430px, 100%); margin-top: 8px;
        min-height: 0; max-height: min(340px, 38vh); overflow-y: auto; }
      .bf-project-menu .bf-project-list { width: auto; margin-top: 0; }
      .bf-project-caption { margin-top: 10px; font-size: 12px; font-weight: 600; color: var(--bf-ink); }
      .bf-project-card { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 3px 10px; width: 100%; padding: 8px 10px;
        border: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.09)); border-radius: 9px; text-align: left; cursor: pointer;
        background: var(--dsw-alias-bg-layer-1, #f6f8fa); color: var(--dsw-alias-label-primary, #1f2328); font: inherit; }
      .bf-project-card:hover:not(:disabled) { border-color: color-mix(in srgb, var(--bf-accent) 40%, transparent); background: var(--dsw-alias-bg-base, #fff); }
      .bf-project-card:disabled { opacity: .62; cursor: default; }
      .bf-project-card.is-current { border-color: color-mix(in srgb, var(--bf-accent) 55%, transparent); }
      .bf-project-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12.5px; font-weight: 600; }
      .bf-project-meta { font-size: 10.5px; color: var(--dsw-alias-label-tertiary, #8b949e); white-space: nowrap; }
      .bf-project-path { grid-column: 1 / -1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
        text-align: left; font-size: 10.5px; color: var(--dsw-alias-label-secondary, #57606a); font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace); }
      .bf-project-empty-note { padding: 12px; font-size: 12px; color: var(--dsw-alias-label-secondary, #57606a); }
      .bf-analyze-actions { display: inline-flex; align-items: stretch; gap: 6px; }
      .bf-chip { display: inline-flex; align-items: center; height: 28px; max-width: 38ch; min-width: 0; padding: 0 10px;
        border-radius: 8px; font-size: 11.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
        font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace);
        border: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.09));
        background: var(--dsw-alias-bg-layer-1, #f6f8fa); color: var(--dsw-alias-label-secondary, #57606a); }
      .bf-spacer { flex: 1; }
      .bf-btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: 32px; border-radius: 8px;
        border: 1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.14)); background: var(--dsw-alias-bg-base, #fff);
        color: var(--dsw-alias-label-primary, #1f2328); padding: 0 12px; font-family: inherit;
        font-size: 12px; font-weight: 500; cursor: pointer; white-space: nowrap;
        box-shadow: 0 1px 2px rgba(0,0,0,.03);
        transition: border-color .14s var(--bf-ease), background .14s var(--bf-ease), color .14s var(--bf-ease), transform .1s var(--bf-ease), opacity .14s; }
      .bf-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover, rgba(0,0,0,.04));
        border-color: color-mix(in srgb, var(--dsw-alias-label-primary, #1f2328) 24%, transparent); }
      .bf-btn:active:not(:disabled) { transform: scale(0.98); }
      .bf-btn:focus-visible, .bf-zoom button:focus-visible, .bf-icon-btn:focus-visible, .bf-view:focus-visible {
        outline: 2px solid var(--bf-accent); outline-offset: 1px; }
      .bf-btn:disabled { opacity: .45; cursor: default; box-shadow: none; }
      .bf-btn-primary { background: var(--dsw-alias-button-primary-fill, #1f2328); border-color: transparent;
        color: var(--dsw-alias-label-primary-foreground, #fff);
        box-shadow: inset 0 1px 0 rgba(255,255,255,.14), 0 1px 2px rgba(0,0,0,.08); }
      .bf-btn-primary:hover:not(:disabled) { background: var(--dsw-alias-button-primary-hover, #32383f); border-color: transparent; }
      .bf-btn-ghost { background: transparent; border-color: transparent; box-shadow: none;
        color: var(--dsw-alias-label-secondary, #57606a); }
      .bf-btn-ghost:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover, rgba(0,0,0,.05));
        border-color: transparent; color: var(--dsw-alias-label-primary, #1f2328); }
      .bf-btn-block { width: 100%; height: 34px; }
      .bf-btn-ask { align-self: stretch; height: auto; padding: 0 18px; min-width: 112px; border-radius: 10px; font-weight: 550; }
      .bf-run { display: flex; align-items: center; gap: 8px; min-width: 116px; justify-content: flex-end; }
      .bf-run-block { justify-content: space-between; }
      .bf-run-time { font-size: 12px; color: var(--dsw-alias-label-secondary, #57606a); font-variant-numeric: tabular-nums;
        white-space: nowrap; }
      .bf-badge { min-width: 16px; height: 16px; padding: 0 5px; border-radius: 8px;
        background: color-mix(in srgb, var(--bf-accent) 14%, transparent); color: var(--bf-accent);
        font-size: 10px; font-weight: 600; line-height: 16px; text-align: center; }
      .bf-status { display: inline-flex; align-items: center; gap: 6px; min-width: 0; max-width: 24ch;
        font-size: 11px; color: var(--dsw-alias-label-secondary, #57606a); }
      .bf-status-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .bf-dot { width: 7px; height: 7px; border-radius: 50%; flex: none; display: inline-block; }
      .bf-status .bf-dot { background: var(--dsw-alias-state-success-primary, #2f9e6e); }
      .bf-status.is-nomodel { color: var(--dsw-alias-state-warn-primary, #9a6700); }
      .bf-status.is-nomodel .bf-dot { background: var(--dsw-alias-state-warn-primary, #d4a72c); }
      .bf-status.is-fail { color: var(--dsw-alias-state-error-primary, #cf222e); }
      .bf-status.is-fail .bf-dot { background: var(--dsw-alias-state-error-primary, #cf222e); }
      .bf-steps { display: flex; gap: 10px; align-items: center; font-size: 11px; flex: none;
        color: var(--dsw-alias-label-tertiary, #8b949e); }
      .bf-step { display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; }
      .bf-step.on { color: var(--dsw-alias-label-primary, #1f2328); font-weight: 600; }
      .bf-step i, .bf-empty-steps i { width: 16px; height: 16px; border-radius: 50%; font-style: normal;
        font-size: 10px; line-height: 16px; text-align: center; flex: none;
        color: var(--dsw-alias-label-secondary, #57606a); background: var(--dsw-alias-bg-layer-2, rgba(0,0,0,.06)); }
      .bf-step.on i, .bf-empty-steps li.on i { background: var(--bf-accent); color: #fff; }
      .bf-body { display: flex; flex: 1; min-height: 0; }
      .bf-main { flex: 1; display: flex; flex-direction: column; min-width: 0; min-height: 0; }
      .bf-ask { flex: none; display: flex; gap: 10px; padding: 12px 16px 10px; align-items: stretch; }
      .bf-input { flex: 1; width: 100%; resize: none; min-height: 44px; max-height: 120px;
        border: 1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.14));
        border-radius: 9px; background: var(--dsw-specific-input-major, var(--dsw-alias-bg-layer-1, #fafbfc));
        color: var(--dsw-alias-label-primary, #1f2328);
        padding: 8px 11px; font-size: 13px; font-family: inherit; line-height: 1.5; }
      .bf-input:focus { outline: 2px solid color-mix(in srgb, var(--bf-accent) 30%, transparent);
        outline-offset: -1px; border-color: var(--bf-accent); }
      .bf-progress { flex: none; height: 2px; margin: -6px 16px 6px; border-radius: 2px; overflow: hidden;
        position: relative; background: var(--dsw-alias-bg-layer-2, rgba(0,0,0,.06)); }
      .bf-progress::after { content: ""; position: absolute; inset: 0; width: 32%;
        background: linear-gradient(90deg, transparent, var(--bf-accent), transparent);
        animation: bf-slide 1.1s ease-in-out infinite; }
      @keyframes bf-slide { from { transform: translateX(-100%); } to { transform: translateX(320%); } }
      .bf-toolbar { flex: none; display: flex; flex-wrap: nowrap; gap: 10px; align-items: center;
        padding: 2px 16px 8px; color: var(--dsw-alias-label-secondary, #57606a); font-size: 11px; min-width: 0; }
      .bf-graph-title { font-size: 12.5px; font-weight: 600; color: var(--dsw-alias-label-primary, #1f2328);
        flex: 0 1 auto; min-width: 3em; max-width: 12em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .bf-views { display: inline-flex; flex: none; gap: 2px; padding: 2px; height: 28px; align-items: center; border-radius: 8px;
        border: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.09)); background: var(--dsw-alias-bg-layer-1, #f6f8fa); }
      .bf-view { display: inline-flex; align-items: center; gap: 5px; height: 22px; padding: 0 9px; border: 0; border-radius: 6px;
        cursor: pointer; background: transparent; font: inherit; font-size: 11.5px; font-weight: 500; white-space: nowrap;
        color: var(--dsw-alias-label-secondary, #57606a); transition: background .14s var(--bf-ease), color .14s var(--bf-ease); }
      .bf-view:hover:not(:disabled) { color: var(--dsw-alias-label-primary, #1f2328); }
      .bf-view.is-on { background: var(--dsw-alias-bg-base, #fff); color: var(--dsw-alias-label-primary, #1f2328); font-weight: 600;
        box-shadow: 0 0 0 1px var(--dsw-alias-border-l1, rgba(0,0,0,.08)), 0 1px 2px rgba(0,0,0,.06); }
      .bf-view:disabled { cursor: default; opacity: .4; }
      .bf-legend { display: flex; flex-wrap: nowrap; gap: 12px; align-items: center; flex: 0 1 auto; min-width: 0;
        overflow: hidden; }
      .bf-legend-item { display: inline-flex; align-items: center; gap: 5px; font-size: 11.5px; white-space: nowrap;
        color: var(--dsw-alias-label-secondary, #57606a); }
      .bf-legend-col { flex-direction: column; align-items: stretch; gap: 6px; margin-top: 2px; }
      .bf-legend-row { display: flex; align-items: center; gap: 7px; font-size: 12px; }
      .bf-legend-count { margin-left: auto; font-variant-numeric: tabular-nums;
        color: var(--dsw-alias-label-tertiary, #8b949e); }
      .bf-count { white-space: nowrap; font-variant-numeric: tabular-nums; font-size: 11.5px;
        color: var(--dsw-alias-label-tertiary, #8b949e); }
      .bf-zoom { display: inline-flex; align-items: center; gap: 2px; padding: 2px; height: 28px; border-radius: 8px; flex: none;
        border: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.09)); background: var(--dsw-alias-bg-layer-1, #f6f8fa); }
      .bf-zoom button { display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 22px;
        border-radius: 6px; cursor: pointer; border: 0; background: transparent; color: var(--dsw-alias-label-secondary, #57606a);
        font-size: 13px; line-height: 1; transition: background .12s, color .12s; }
      .bf-zoom button:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(0,0,0,.06));
        color: var(--dsw-alias-label-primary, #1f2328); }
      .bf-zoom span { min-width: 40px; text-align: center; font-size: 11.5px; font-weight: 500;
        color: var(--dsw-alias-label-secondary, #57606a); font-variant-numeric: tabular-nums; }
      .bf-export { position: relative; display: inline-flex; }
      .bf-diff { position: absolute; left: 28px; top: 52px; z-index: 5; width: 260px; max-height: 60%; overflow-y: auto;
        display: flex; flex-direction: column; gap: 6px; padding: 10px 12px; border-radius: 12px;
        border: 1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.14));
        background: var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-2, #fff)); box-shadow: 0 12px 30px rgba(0,0,0,.14); }
      .bf-diff-group { font-size: 12px; font-weight: 600; }
      .bf-diff-group.is-added { color: var(--dsw-alias-state-success-primary, #2f9e6e); }
      .bf-diff-group.is-removed { color: var(--dsw-alias-state-error-primary, #cf222e); }
      .bf-diff-group.is-changed { color: var(--dsw-alias-state-warn-primary, #9a6700); }
      .bf-diff-list { margin: 0; padding-left: 16px; font-size: 12px; line-height: 1.55; color: var(--dsw-alias-label-secondary, #57606a); }
      .bf-diff-more { list-style: none; margin-left: -16px; color: var(--dsw-alias-label-tertiary, #8b949e); }
      .bf-menu { position: absolute; top: calc(100% + 6px); right: 0; z-index: 20; min-width: 150px; padding: 4px;
        display: flex; flex-direction: column; border-radius: 10px; border: 1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.14));
        background: var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-2, #fff)); box-shadow: 0 10px 28px rgba(0,0,0,.16); }
      .bf-zoom .bf-menu button { width: auto; height: 28px; padding: 0 10px; text-align: left; font-size: 12px; white-space: nowrap; }
      .bf-notice { position: absolute; left: 50%; bottom: 24px; transform: translateX(-50%); z-index: 6; padding: 6px 12px;
        border-radius: 8px; font-size: 12px; color: var(--dsw-alias-label-primary-foreground, #fff);
        background: var(--dsw-alias-button-primary-fill, #1f2328); pointer-events: none; }
      .bf-canvas { position: relative; flex: 1; min-height: 0; overflow: auto; margin: 0 16px 12px; padding: 12px;
        border-radius: 14px; border: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.08));
        background-color: var(--dsw-alias-bg-layer-1, #f6f8fa);
        background-image: radial-gradient(color-mix(in srgb, var(--dsw-alias-label-tertiary, #8b949e) 18%, transparent) 1px, transparent 1px);
        background-size: 20px 20px; }
      .bf-canvas.is-empty { display: flex; overflow: auto; }
      .bf-canvas::-webkit-scrollbar { width: 8px; height: 8px; }
      .bf-canvas::-webkit-scrollbar-thumb { background: var(--dsw-alias-scrollbar-bg-l1, rgba(0,0,0,.18)); border-radius: 99px; }
      .bf-stage { position: relative; width: max-content; min-width: 100%; display: flex; justify-content: center; }
      .bf-svg { display: block; }
      .bf-svg text { user-select: none; -webkit-user-select: none; }
      .bf-empty { flex: 1; display: flex; flex-direction: column; gap: 10px; align-items: center;
        justify-content: center; text-align: center; color: var(--dsw-alias-label-secondary, #57606a); padding: 0 48px; }
      .bf-empty-icon { width: 48px; height: 48px; border-radius: 14px; display: inline-flex; align-items: center;
        justify-content: center; color: var(--bf-accent); background: color-mix(in srgb, var(--bf-accent) 10%, transparent); }
      .bf-empty-title { font-size: 14px; font-weight: 600; color: var(--dsw-alias-label-primary, #1f2328); }
      .bf-empty-hint { font-size: 12px; line-height: 1.6; max-width: 52ch; }
      .bf-empty-steps { list-style: none; margin: 6px 0 0; padding: 0; display: flex; gap: 18px; font-size: 11.5px; }
      .bf-empty-steps li { display: inline-flex; align-items: center; gap: 6px; }
      .bf-empty-steps li.on { color: var(--dsw-alias-label-primary, #1f2328); font-weight: 600; }
      .bf-side { width: 356px; flex: none; display: flex; flex-direction: column; gap: 12px; min-height: 0;
        padding: 12px 16px 14px; overflow-y: auto;
        background: color-mix(in srgb, var(--dsw-alias-bg-layer-1, #f6f8fa) 55%, var(--dsw-alias-bg-base, #fff));
        border-left: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.08)); }
      .bf-card { flex: none; border: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.08));
        border-radius: 12px; background: var(--dsw-alias-bg-base, #fff);
        padding: 13px 14px; display: flex; flex-direction: column; gap: 10px; min-height: 0;
        box-shadow: 0 1px 2px rgba(0,0,0,.03); }
      .bf-card-grow { flex: 1 1 auto; min-height: 160px; }
      .bf-node-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; }
      .bf-node-name { font-size: 15px; font-weight: 600; letter-spacing: -0.01em; line-height: 1.35; overflow-wrap: anywhere; }
      .bf-node-tools { display: inline-flex; align-items: center; gap: 6px; flex: none; }
      .bf-kind { display: inline-flex; align-items: center; flex: none; font-size: 11px; font-weight: 550;
        border-radius: 6px; padding: 2px 8px; color: #fff; }
      .bf-summary { color: var(--dsw-alias-label-secondary, #57606a); line-height: 1.6; font-size: 12.5px; }
      .bf-section-label { display: flex; align-items: center; justify-content: space-between; gap: 6px;
        font-size: 11.5px; font-weight: 600; color: var(--dsw-alias-label-secondary, #57606a); }
      .bf-files { display: flex; flex-direction: column; gap: 3px; padding-top: 8px;
        border-top: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.08)); max-height: 150px; overflow-y: auto; }
      .bf-file { width: 100%; text-align: left; border: 0; background: transparent; padding: 0 4px; margin: 0 -4px;
        border-radius: 5px; cursor: pointer;
        display: block; font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace);
        font-size: 11px; line-height: 1.6; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
        color: var(--dsw-alias-label-secondary, #57606a); }
      .bf-file:hover { color: var(--bf-accent); background: var(--dsw-alias-interactive-bg-hover, rgba(0,0,0,.04)); }
      .bf-file:focus-visible { outline: 2px solid var(--bf-accent); outline-offset: 0; }
      .bf-icon-btn { display: inline-flex; align-items: center; justify-content: center; flex: none;
        border: 0; background: transparent; cursor: pointer; width: 22px; height: 22px; border-radius: 6px;
        color: var(--dsw-alias-label-secondary, #57606a); font-size: 15px; line-height: 1; }
      .bf-icon-btn:hover { color: var(--dsw-alias-label-primary, #1f2328); background: var(--dsw-alias-interactive-bg-hover, rgba(0,0,0,.05)); }
      .bf-error { flex: none; margin: 0 16px 8px; padding: 8px 11px; border-radius: 8px;
        font-size: 12px; line-height: 1.55; overflow-wrap: anywhere; max-height: 84px; overflow-y: auto;
        color: var(--dsw-alias-state-error-primary, #cf222e);
        background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #cf222e) 8%, transparent);
        border: 1px solid color-mix(in srgb, var(--dsw-alias-state-error-primary, #cf222e) 26%, transparent); }
      .bf-prompt-box { flex: 1 1 auto; min-height: 160px; width: 100%; resize: vertical; overflow-y: auto; white-space: pre-wrap;
        font: inherit; font-size: 12px; line-height: 1.65; color: var(--dsw-alias-label-primary, #1f2328);
        border: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.08)); border-radius: 8px;
        background: var(--dsw-alias-bg-base, #fff); padding: 10px; }
      .bf-prompt-box:focus { outline: 2px solid color-mix(in srgb, var(--bf-accent) 30%, transparent); outline-offset: -1px;
        border-color: var(--bf-accent); }
      .bf-error-main { display: flex; align-items: center; gap: 8px; }
      .bf-error-text { flex: 1; min-width: 0; }
      .bf-error .bf-icon-btn { color: inherit; }
      .bf-error-detail { margin-top: 4px; font-size: 11px; opacity: .8; overflow-wrap: anywhere;
        font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace); }
      .bf-prompt-hint { font-size: 11px; color: var(--dsw-alias-label-tertiary, #8b949e); }
      .bf-actions { display: flex; gap: 8px; }
      .bf-actions .bf-btn { flex: 1; }
      .bf-pop { position: absolute; top: calc(100% - 2px); right: 16px; z-index: 30;
        width: 360px; max-height: min(60vh, 520px); overflow: hidden; display: flex;
        flex-direction: column; border-radius: 12px;
        border: 1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.14));
        background: var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-2, #fff));
        box-shadow: 0 12px 32px rgba(0,0,0,.18); }
      .bf-pop-head { display: flex; align-items: center; gap: 8px;
        padding: 10px 12px; border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.08));
        font-size: 12px; font-weight: 600; }
      .bf-pop-list { overflow-y: auto; padding: 6px; }
      .bf-pop-empty { padding: 18px 12px; text-align: center; font-size: 11.5px;
        color: var(--dsw-alias-label-secondary, #57606a); }
      .bf-pop-row { display: flex; gap: 8px; align-items: flex-start; padding: 8px 9px;
        border-radius: 8px; cursor: pointer; }
      .bf-pop-row:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(0,0,0,.04)); }
      .bf-pop-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
      .bf-pop-title { font-size: 12px; font-weight: 600; overflow: hidden;
        text-overflow: ellipsis; white-space: nowrap; }
      .bf-pop-meta { font-size: 10.5px; color: var(--dsw-alias-label-secondary, #57606a);
        overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .bf-pop-del { flex: none; border: none; background: transparent; cursor: pointer;
        color: var(--dsw-alias-label-secondary, #57606a); font-size: 14px; line-height: 1;
        padding: 2px 4px; border-radius: 5px; }
      .bf-pop-del:hover { color: var(--dsw-alias-state-error-primary, #cf222e);
        background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #cf222e) 10%, transparent); }
      .bf-pop-foot { display: flex; justify-content: space-between; align-items: center;
        gap: 8px; padding: 8px 10px; border-top: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.08));
        font-size: 10.5px; color: var(--dsw-alias-label-secondary, #57606a); }
      .bf-btn-sm { height: 28px; padding: 0 10px; font-size: 11.5px; border-radius: 7px; }
      .bf-btn.is-on { background: var(--dsw-alias-interactive-bg-hover, rgba(0,0,0,.05)); color: var(--dsw-alias-label-primary, #1f2328); }
      .bf-btn-danger { background: var(--dsw-alias-state-error-primary, #cf222e); border-color: transparent; color: #fff; }
      .bf-btn-danger:hover:not(:disabled) { filter: brightness(1.06); background: var(--dsw-alias-state-error-primary, #cf222e); }
      .bf-text-danger { color: var(--dsw-alias-state-error-primary, #cf222e); }
      .bf-icon-danger:hover { color: var(--dsw-alias-state-error-primary, #cf222e);
        background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #cf222e) 10%, transparent); }
      .bf-flow-warnings { flex: none; font-size: 12px; line-height: 1.7; max-height: 128px; overflow: auto;
        overflow-wrap: anywhere; margin: 0 16px 6px; padding: 5px 10px; border-radius: 6px;
        background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #bf8208) 10%, transparent); }
      .bf-flow-warnings summary { cursor: pointer; font-weight: 600; }
      .bf-flow-warnings ul { margin: 4px 0 0; padding-left: 20px; }
      .bf-graph { position: relative; flex: 1; min-height: 0; display: flex; flex-direction: column; }
      .bf-graph:fullscreen, .bf-graph.is-native { background: var(--dsw-alias-bg-base, #fff); padding-top: 12px; }
      .bf-page.is-max .bf-head, .bf-page.is-max .bf-ask, .bf-page.is-max .bf-progress { display: none; }
      .bf-page.is-max .bf-toolbar { padding-top: 12px; }
      .bf-float { position: absolute; right: 28px; bottom: 26px; width: 320px; max-height: 60%; overflow-y: auto; z-index: 5;
        display: flex; flex-direction: column; gap: 8px; padding: 10px; border-radius: 12px;
        border: 1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.14));
        background: var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-2, #fff)); box-shadow: 0 12px 30px rgba(0,0,0,.18); }
      .bf-drawer { position: absolute; top: 48px; right: 0; bottom: 0; z-index: 40; width: min(520px, 92%);
        display: flex; flex-direction: column; border-left: 1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.14));
        background: var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-2, #fff)); box-shadow: -12px 0 32px rgba(0,0,0,.14);
        animation: bf-drawer-in .16s ease-out; }
      html[data-platform=darwin] .bf-drawer { top: max(48px, var(--dsh-frame-top-clearance, 0px)); }
      @keyframes bf-drawer-in { from { transform: translateX(16px); opacity: 0; } to { transform: none; opacity: 1; } }
      .bf-drawer-head { flex: none; display: flex; align-items: center; gap: 10px; padding: 14px 16px 10px; }
      .bf-drawer-title { display: inline-flex; align-items: center; gap: 7px; font-size: 14px; font-weight: 650; }
      .bf-drawer-search { flex: none; display: flex; align-items: center; gap: 8px; margin: 0 16px 10px; padding: 0 10px; height: 32px;
        border-radius: 8px; border: 1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.14));
        background: var(--dsw-specific-input-major, var(--dsw-alias-bg-layer-1, #fafbfc)); color: var(--dsw-alias-label-tertiary, #8b949e); }
      .bf-drawer-search input { flex: 1; min-width: 0; border: 0; outline: 0; background: transparent; font: inherit; font-size: 12.5px;
        color: var(--dsw-alias-label-primary, #1f2328); }
      .bf-drawer-list { flex: 1; min-height: 0; overflow-y: auto; padding: 0 10px 10px; display: flex; flex-direction: column; gap: 8px; }
      .bf-drawer-list .bf-error { margin: 0 6px; }
      .bf-group { border: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.08)); border-radius: 11px; overflow: hidden;
        background: var(--dsw-alias-bg-layer-1, #fafbfc); flex: none; }
      .bf-group.is-current { border-color: color-mix(in srgb, var(--bf-accent) 45%, transparent); }
      .bf-group-head { display: flex; align-items: center; gap: 4px; padding: 4px 6px 4px 4px; }
      .bf-group-toggle { flex: 1; min-width: 0; display: flex; align-items: center; gap: 7px; padding: 6px; border: 0; border-radius: 8px;
        background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; }
      .bf-group-toggle:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(0,0,0,.04)); }
      .bf-chev { display: inline-flex; transition: transform .12s; color: var(--dsw-alias-label-tertiary, #8b949e); }
      .bf-chev.is-open { transform: rotate(90deg); }
      .bf-group-main { flex: 1; min-width: 0; display: flex; flex-direction: column; }
      .bf-group-name { font-size: 13px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .bf-group-path { font-size: 12px; color: var(--dsw-alias-label-tertiary, #8b949e); overflow: hidden; text-overflow: ellipsis;
        white-space: nowrap; font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace); }
      .bf-group-count { flex: none; min-width: 22px; padding: 0 7px; border-radius: 999px; font-size: 11px; line-height: 18px; text-align: center;
        background: var(--dsw-alias-bg-layer-2, rgba(0,0,0,.06)); color: var(--dsw-alias-label-secondary, #57606a); }
      .bf-group-list { display: flex; flex-direction: column; padding: 0 6px 6px; gap: 2px; }
      .bf-hist-row { display: flex; align-items: center; gap: 8px; padding: 8px 8px 8px 32px; border-radius: 8px; cursor: pointer; }
      .bf-hist-row:hover, .bf-hist-row:focus-visible { background: var(--dsw-alias-interactive-bg-hover, rgba(0,0,0,.04)); outline: none; }
      .bf-hist-row.is-active { background: color-mix(in srgb, var(--bf-accent) 10%, transparent); }
      .bf-hist-row .bf-icon-btn { opacity: 0; }
      .bf-hist-row:hover .bf-icon-btn, .bf-hist-row:focus-within .bf-icon-btn { opacity: 1; }
      .bf-hist-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
      .bf-hist-title { font-size: 12.5px; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .bf-hist-meta { font-size: 11px; color: var(--dsw-alias-label-tertiary, #8b949e); font-variant-numeric: tabular-nums; }
      .bf-drawer-foot { flex: none; display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 10px 16px;
        border-top: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.08)); font-size: 11px; color: var(--dsw-alias-label-tertiary, #8b949e); }
      .bf-overlay { position: fixed; inset: 0; z-index: 80; display: flex; align-items: center; justify-content: center; padding: 24px;
        background: color-mix(in srgb, #000 32%, transparent); animation: bf-fade-in var(--dshp-dur) var(--dshp-ease-out); }
      .bf-dialog { animation: bf-pop-in var(--dshp-dur) var(--dshp-ease-out); }
      @keyframes bf-fade-in { from { opacity: 0; } to { opacity: 1; } }
      @keyframes bf-pop-in { from { opacity: 0; transform: translateY(4px) scale(.985); } to { opacity: 1; transform: none; } }
      .bf-dialog { width: min(420px, 100%); display: flex; flex-direction: column; gap: 10px; padding: 18px 18px 14px; border-radius: 14px;
        border: 1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.14)); background: var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-2, #fff));
        box-shadow: 0 20px 50px rgba(0,0,0,.25); }
      .bf-dialog-title { font-size: 15px; font-weight: 650; }
      .bf-dialog-body { font-size: 12.5px; line-height: 1.6; color: var(--dsw-alias-label-secondary, #57606a); overflow-wrap: anywhere; }
      .bf-dialog-foot { display: flex; justify-content: flex-end; gap: 8px; margin-top: 4px; }
      .bf-legend-sep { width: 1px; height: 12px; flex: none; background: var(--dsw-alias-border-l2, rgba(0,0,0,.14)); }
      .bf-edge-label text { font-family: inherit; }
      .bf-node:focus { outline: none; }
      .bf-canvas.is-pannable { cursor: grab; }
      .bf-canvas.is-panning { cursor: grabbing; user-select: none; }
      .bf-edge-label { animation: bf-fade-in var(--dshp-dur) var(--dshp-ease-out); }
      .bf-node { transition: transform .28s var(--dshp-ease-out), opacity var(--dshp-dur) ease; }
      .bf-edge { transition: opacity var(--dshp-dur) ease; }
      .bf-edge path { transition: d .28s var(--dshp-ease-out), stroke-width var(--dshp-dur-fast) ease; }
      .bf-section-count { margin-left: 6px; font-weight: 500; color: var(--dsw-alias-label-tertiary, #8b949e); }
      .bf-tables { display: flex; flex-direction: column; gap: 6px; padding-top: 8px;
        border-top: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.08)); }
      .bf-tables-note { padding-top: 8px; font-size: 11px; line-height: 1.55; color: var(--dsw-alias-label-tertiary, #8b949e);
        border-top: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.08)); }
      .bf-table { display: flex; flex-direction: column; gap: 3px; padding: 6px 8px; border-radius: 8px;
        border: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.08)); background: var(--dsw-alias-bg-base, #fff); }
      .bf-table.is-active { border-color: color-mix(in srgb, var(--bf-data) 55%, transparent);
        background: color-mix(in srgb, var(--bf-data) 9%, var(--dsw-alias-bg-base, #fff)); }
      .bf-table-row { display: flex; align-items: center; gap: 6px; min-width: 0; }
      .bf-table-icon { display: inline-flex; flex: none; color: var(--bf-data); }
      .bf-table-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
        font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace); font-size: 11.5px;
        color: var(--dsw-alias-label-primary, #1f2328); }
      .bf-access { flex: none; padding: 1px 6px; border-radius: 999px; font-size: 10px; font-weight: 600; line-height: 1.5; }
      .bf-access-read { color: color-mix(in srgb, var(--bf-process) 76%, var(--bf-ink)); background: color-mix(in srgb, var(--bf-process) 14%, transparent); }
      .bf-access-write { color: color-mix(in srgb, var(--bf-write) 76%, var(--bf-ink)); background: color-mix(in srgb, var(--bf-write) 14%, transparent); }
      .bf-access-readwrite { color: color-mix(in srgb, var(--bf-external) 76%, var(--bf-ink)); background: color-mix(in srgb, var(--bf-external) 14%, transparent); }
      .bf-table-inferred { flex: none; padding: 0 6px; border-radius: 999px; font-size: 10px; line-height: 1.5; cursor: help;
        color: color-mix(in srgb, var(--bf-data) 72%, var(--bf-ink)); border: 1px dashed color-mix(in srgb, var(--bf-data) 60%, transparent); }
      .bf-table-share { flex: none; padding: 1px 6px; border: 0; border-radius: 6px; background: transparent; cursor: pointer;
        font: inherit; font-size: 10.5px; color: var(--dsw-alias-label-secondary, #57606a); white-space: nowrap; }
      .bf-table-share:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(0,0,0,.05));
        color: var(--dsw-alias-label-primary, #1f2328); }
      .bf-table-share.is-on { color: color-mix(in srgb, var(--bf-data) 72%, var(--bf-ink)); background: color-mix(in srgb, var(--bf-data) 16%, transparent); }
      .bf-table-share:focus-visible { outline: 2px solid var(--bf-accent); outline-offset: 1px; }
      .bf-table-note { padding-left: 19px; font-size: 11px; line-height: 1.5; color: var(--dsw-alias-label-secondary, #57606a); }
      @container bfpage (max-width: 1320px) { .bf-legend-edge { display: none; } }
      @container bfpage (max-width: 1180px) { .bf-steps { display: none; } .bf-side { width: 300px; } .bf-graph-title { max-width: 7em; } }
      @container bfpage (max-width: 900px) {
        .bf-status.is-ok, .bf-legend { display: none; }
        .bf-side { width: 260px; }
        .bf-chip { max-width: 22ch; }
      }
      /* Module map */
      .bf-mm-toggle { position: relative; display: inline-flex; gap: 2px; background: var(--dsw-alias-bg-layer-1, #f1f4f8);
        padding: 3px; border-radius: 9px; flex-shrink: 0; }
      .bf-mm-toggle > button { cursor: pointer; background: none; color: var(--dsw-alias-label-secondary, #566170);
        border: none; padding: 6px 12px; border-radius: 7px; font-size: 12.5px; white-space: nowrap; }
      .bf-mm-toggle > [aria-pressed=true] { color: var(--bf-accent); background: var(--dsw-alias-bg-base, #fff);
        box-shadow: 0 1px 4px #1f335821; font-weight: 600; }
      .bf-mm-toggle input { position: absolute; pointer-events: none; opacity: 0; height: 1px; width: 1px; }
      .bf-mm-bar.is-saved { order: 5; margin: 0 16px; padding: 10px 0; border-top: 1px solid var(--dsw-alias-border-l1, #e3e8ef); }
      .bf-mm-bar.is-saved .bf-menu { top: auto; bottom: calc(100% + 6px); }
      .bf-mm-bar.is-saved .bf-mm-pill-meta { padding: 0 3px; background: none; border: none; }
      .bf-mm-bar.is-saved .bf-mm-pill-meta.is-mono { max-width: 155px; overflow: hidden; text-overflow: ellipsis; display: block; line-height: 24px; }
      .bf-mm-main .bf-mm-toolbar { padding: 9px 0; margin: 0 16px 12px; border-bottom: 1px solid var(--dsw-alias-border-l1, #e2e7ed); flex-wrap: wrap; }
      .bf-mm-toolbar .bf-views[role=tablist] { gap: 14px; background: none; border: none; padding: 0; overflow: visible; }
      .bf-mm-toolbar .bf-views[role=tablist] .bf-view { position: relative; padding: 0 3px; height: 32px;
        color: var(--dsw-alias-label-secondary, #57606a); font-size: 13px; box-shadow: none; border: none; }
      .bf-mm-toolbar .bf-views[role=tablist] .bf-view.is-on { color: var(--bf-accent); font-weight: 600; background: transparent; }
      .bf-mm-toolbar .bf-views[role=tablist] .bf-view.is-on::after { content: ''; position: absolute; inset: auto 1px -10px; height: 2px; background: currentColor; }
      .bf-mm-toolbar .bf-mm-search { margin-left: auto; }
      .bf-mm-toolbar .bf-mm-search + .bf-spacer { display: none; }
      @container bfpage (max-width: 710px) {
        .bf-head .bf-head-sep, .bf-head .bf-chip, .bf-head .bf-brand-icon { display: none; }
        .bf-head .bf-mm-toggle > button { padding: 5px 7px; }
      }
      @container bfpage (max-width: 530px) {
        .bf-page .bf-head { flex-wrap: wrap; row-gap: 5px; padding-block: 6px; }
        .bf-head .bf-brand { display: none; }
        .bf-head .bf-project { flex-wrap: nowrap; flex: none; }
      }
      .bf-mm-bar.is-saved .bf-mm-select { max-width: min(22vw, 210px); }
      .bf-mm-scope { display: flex; gap: 9px; align-items: center; padding: 1px 16px 13px; flex-wrap: wrap; }
      .bf-mm-scope .bf-mm-crumbs { background: none; border: none; padding: 0; flex: 1; max-width: none; }
      .bf-mm-scope .bf-mm-crumb.is-here { font-size: 17px; }
      .bf-mm-scope .bf-mm-crumb-sep { font-size: 16px; }
      .bf-mm-stage-wrap { position: relative; }
      @container bfpage (max-width: 980px) {
        .bf-mm-stage-wrap .bf-side { position: absolute; right: 0; top: 0; bottom: 0; z-index: 6; max-width: 94%;
          background: var(--dsw-alias-bg-base, #fff); box-shadow: -8px 0 24px #162e5117; }
        .bf-mm-bar.is-saved .bf-mm-pill-meta.is-mono { display: none; }
      }
      @container bfmm (max-width: 650px) {
        .bf-mm-toolbar .bf-views[role=tablist] { gap: 8px; }
        .bf-mm-toolbar .bf-views[role=tablist] .bf-view.is-on::after { bottom: -3px; }
        .bf-mm-scope .bf-mm-crumbs { flex: 1 0 100%; }
      }
      .bf-mm-wrap { flex: 1; min-width: 0; min-height: 0; display: flex; flex-direction: column; }
      .bf-mm-command { flex: none; display: flex; align-items: center; gap: 8px; padding: 10px 16px 8px; }
      .bf-mm-cmd-input { flex: 1; min-width: 0; height: 36px; padding: 0 12px; border-radius: 10px;
        border: 1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.14));
        background: var(--dsw-specific-input-major, var(--dsw-alias-bg-layer-1, #f6f8fa));
        color: var(--dsw-alias-label-primary, #1f2328); font: inherit; font-size: 12.5px;
        transition: border-color .14s var(--bf-ease), background .14s var(--bf-ease); }
      .bf-mm-cmd-input::placeholder { color: var(--dsw-alias-label-tertiary, #8b949e); }
      .bf-mm-cmd-input:focus { outline: 2px solid color-mix(in srgb, var(--bf-accent) 24%, transparent);
        outline-offset: -1px; border-color: var(--bf-accent); background: var(--dsw-alias-bg-base, #fff); }
      .bf-mm-cmd-btn { height: 36px; padding: 0 16px; border-radius: 10px; font-weight: 550; }
      .bf-mm-bar { flex: none; display: flex; flex-wrap: wrap; align-items: center; gap: 8px;
        padding: 0 16px 8px; font-size: 12px; }
      .bf-mm-select { height: 28px; max-width: 210px; padding: 0 10px; border-radius: 8px; font: inherit; font-size: 12px;
        font-weight: 500; border: 1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.14));
        background: var(--dsw-alias-bg-base, #fff); color: var(--dsw-alias-label-primary, #1f2328); cursor: pointer;
        box-shadow: 0 1px 2px rgba(0,0,0,.03); }
      .bf-mm-pill-meta { display: inline-flex; align-items: center; gap: 5px; height: 24px; padding: 0 8px;
        border-radius: 6px; font-size: 12px; font-variant-numeric: tabular-nums;
        background: var(--dsw-alias-bg-layer-1, #f6f8fa); color: var(--dsw-alias-label-secondary, #57606a);
        border: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.07)); white-space: nowrap; }
      .bf-mm-pill-meta.is-mono { font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace); font-size: 12px; }
      .bf-mm-pill-meta.is-clean { color: var(--dsw-alias-state-success-primary, #1e8e5e);
        background: color-mix(in srgb, var(--bf-entry) 8%, transparent);
        border-color: color-mix(in srgb, var(--bf-entry) 20%, transparent); }
      .bf-mm-more { position: relative; display: inline-flex; }
      .bf-mm-more .bf-menu { min-width: 168px; }
      .bf-mm-more .bf-menu button { display: flex; align-items: center; gap: 8px; width: 100%; height: 30px; padding: 0 10px;
        border: 0; border-radius: 6px; background: transparent; color: var(--dsw-alias-label-primary, #1f2328);
        font: inherit; font-size: 12px; cursor: pointer; text-align: left; white-space: nowrap; }
      .bf-mm-more .bf-menu button:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover, rgba(0,0,0,.05)); }
      .bf-mm-more .bf-menu button.bf-text-danger { color: var(--dsw-alias-state-error-primary, #cf222e); }
      .bf-mm-more .bf-menu button.bf-text-danger:hover:not(:disabled) {
        background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #cf222e) 9%, transparent); }
      .bf-mm-banner { flex: none; display: flex; flex-wrap: wrap; align-items: center; gap: 10px;
        margin: 0 16px 8px; padding: 9px 14px; border-radius: 10px; font-size: 12px;
        border: 1px solid color-mix(in srgb, var(--bf-accent) 26%, transparent);
        background: color-mix(in srgb, var(--bf-accent) 5%, var(--dsw-alias-bg-layer-1, #f6f8fa)); }
      .bf-mm-banner.is-upgrade { border-color: color-mix(in srgb, var(--bf-data) 36%, transparent);
        background: color-mix(in srgb, var(--bf-data) 7%, var(--dsw-alias-bg-layer-1, #f6f8fa)); }
      .bf-mm-prog-card { flex: none; display: flex; flex-direction: column; gap: 10px;
        margin: 0 16px 10px; padding: 12px 16px; border-radius: 12px;
        border: 1px solid color-mix(in srgb, var(--bf-accent) 26%, transparent);
        background: color-mix(in srgb, var(--bf-accent) 4%, var(--dsw-alias-bg-base, #fff));
        box-shadow: 0 2px 8px rgba(0,0,0,.04); }
      .bf-mm-prog-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .bf-mm-prog-title { font-size: 13px; font-weight: 600; color: var(--dsw-alias-label-primary, #1f2328); }
      .bf-mm-prog-track { height: 5px; border-radius: 999px; overflow: hidden;
        background: var(--dsw-alias-bg-layer-2, rgba(0,0,0,.08)); }
      .bf-mm-prog-fill { height: 100%; border-radius: 999px; background: var(--bf-accent);
        transition: width .3s var(--bf-ease); min-width: 6%; }
      .bf-mm-prog-fill.is-indet { width: 32%; animation: bf-slide 1.15s ease-in-out infinite; }
      .bf-mm-prog-steps { display: flex; flex-wrap: wrap; gap: 16px; font-size: 12px;
        color: var(--dsw-alias-label-tertiary, #8b949e); }
      .bf-mm-prog-step { display: inline-flex; align-items: center; gap: 6px; }
      .bf-mm-prog-step i { width: 17px; height: 17px; border-radius: 50%; font-style: normal; font-size: 10px; font-weight: 600;
        line-height: 17px; text-align: center; background: var(--dsw-alias-bg-layer-2, rgba(0,0,0,.07));
        color: var(--dsw-alias-label-secondary, #57606a); }
      .bf-mm-prog-step.is-done { color: var(--dsw-alias-state-success-primary, #1e8e5e); }
      .bf-mm-prog-step.is-done i { background: color-mix(in srgb, var(--bf-entry) 15%, transparent);
        color: var(--dsw-alias-state-success-primary, #1e8e5e); }
      .bf-mm-prog-step.is-active { color: var(--dsw-alias-label-primary, #1f2328); font-weight: 600; }
      .bf-mm-prog-step.is-active i { background: var(--bf-accent); color: #fff; }
      .bf-mm-prog-meta { display: flex; flex-wrap: wrap; gap: 10px; font-size: 12px;
        color: var(--dsw-alias-label-secondary, #57606a); font-variant-numeric: tabular-nums; }
      .bf-mm-stage-wrap { flex: 1; min-height: 0; display: flex; min-width: 0; }
      .bf-mm-main { container: bfmm / inline-size; flex: 1; min-width: 0; min-height: 0; display: flex; flex-direction: column; position: relative; }
      .bf-mm-toolbar { flex: none; display: flex; flex-wrap: nowrap; gap: 8px; align-items: center;
        padding: 0 16px 8px; color: var(--dsw-alias-label-secondary, #57606a); font-size: 12px; min-width: 0; }
      .bf-mm-tsep { width: 1px; height: 16px; flex: none; background: var(--dsw-alias-border-l1, rgba(0,0,0,.09)); }
      .bf-mm-crumbs { display: inline-flex; align-items: center; gap: 2px; height: 28px; padding: 0 6px;
        max-width: 340px; min-width: 0; overflow: hidden; font-size: 12px; border-radius: 8px;
        background: var(--dsw-alias-bg-layer-1, #f6f8fa); border: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.08)); }
      .bf-mm-crumb { border: 0; background: transparent; padding: 2px 6px; border-radius: 5px; cursor: pointer;
        font: inherit; color: var(--dsw-alias-label-secondary, #57606a); max-width: 150px;
        overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .bf-mm-crumb:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(0,0,0,.05));
        color: var(--dsw-alias-label-primary, #1f2328); }
      .bf-mm-crumb.is-here { color: var(--dsw-alias-label-primary, #1f2328); font-weight: 600; cursor: default; }
      .bf-mm-crumb-sep { color: var(--dsw-alias-label-tertiary, #8b949e); user-select: none; font-size: 12px; }
      .bf-mm-search { display: inline-flex; align-items: center; gap: 6px; height: 28px; width: 184px; max-width: 220px;
        padding: 0 8px; border-radius: 8px; border: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.1));
        background: var(--dsw-alias-bg-layer-1, #f6f8fa); color: var(--dsw-alias-label-tertiary, #8b949e);
        transition: border-color .14s var(--bf-ease), background .14s var(--bf-ease); }
      .bf-mm-search:focus-within { border-color: var(--bf-accent); background: var(--dsw-alias-bg-base, #fff);
        box-shadow: 0 0 0 2px color-mix(in srgb, var(--bf-accent) 18%, transparent); }
      .bf-mm-search input { flex: 1; min-width: 0; border: 0; outline: 0; background: transparent;
        font: inherit; font-size: 12px; color: var(--dsw-alias-label-primary, #1f2328); }
      .bf-mm-search input::placeholder { color: var(--dsw-alias-label-tertiary, #8b949e); }
      .bf-mm-search-clear { border: 0; background: transparent; padding: 0 2px; cursor: pointer; font-size: 13px;
        line-height: 1; color: var(--dsw-alias-label-tertiary, #8b949e); }
      .bf-mm-search-clear:hover { color: var(--dsw-alias-label-primary, #1f2328); }
      .bf-mm-graph-host { flex: 1; min-height: 0; display: flex; flex-direction: column; position: relative; }
      .bf-mm-graph-host.is-native { background: var(--dsw-alias-bg-base, #fff); padding-top: 10px; }
      .bf-mm-graph-host.is-page-max { position: fixed; inset: 0; z-index: 60; background: var(--dsw-alias-bg-base, #fff); padding-top: 10px; }
      .bf-mm-tip { position: absolute; left: 28px; bottom: 22px; z-index: 4; padding: 5px 11px; border-radius: 8px;
        font-size: 12px; color: var(--dsw-alias-label-tertiary, #8b949e); pointer-events: none;
        background: color-mix(in srgb, var(--dsw-alias-bg-base, #fff) 88%, transparent);
        border: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.08)); backdrop-filter: blur(8px); }
      .bf-mm-outline { flex: 1; min-height: 0; display: flex; flex-direction: column; margin: 0 16px 12px;
        border-radius: 14px; border: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.08));
        background: var(--dsw-alias-bg-layer-1, #f6f8fa); overflow: hidden; }
      .bf-mm-tree-list { flex: 1; min-height: 0; overflow-y: auto; padding: 10px; display: flex; flex-direction: column; gap: 2px; }
      .bf-mm-row { display: flex; align-items: center; gap: 8px; width: 100%; min-height: 32px; border: 0; border-radius: 8px;
        padding: 5px 10px; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer;
        transition: background .12s var(--bf-ease); }
      .bf-mm-row-main { display: flex; align-items: center; gap: 8px; flex: 1; min-width: 0; min-height: 28px;
        border: 0; background: transparent; color: inherit; cursor: pointer; text-align: left; font: inherit; padding: 0; }
      .bf-mm-row:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(0,0,0,.04)); }
      .bf-mm-row.is-selected { background: color-mix(in srgb, var(--bf-accent) 10%, transparent); font-weight: 600; }
      .bf-mm-row-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12.5px; }
      .bf-mm-row-count { font-size: 12px; color: var(--dsw-alias-label-tertiary, #8b949e); font-variant-numeric: tabular-nums; flex: none; }
      .bf-mm-tag { flex: none; padding: 1px 7px; border-radius: 5px; font-size: 12px; font-weight: 550;
        background: var(--dsw-alias-bg-layer-1, rgba(0,0,0,.05)); color: var(--dsw-alias-label-secondary, #57606a);
        border: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.06)); }
      .bf-mm-tag.is-warn { color: var(--dsw-alias-state-warn-primary, #9a6700);
        background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #d4a72c) 12%, transparent);
        border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #d4a72c) 24%, transparent); }
      .bf-mm-tag.is-ok { color: var(--dsw-alias-state-success-primary, #1e8e5e);
        background: color-mix(in srgb, var(--bf-entry) 10%, transparent);
        border-color: color-mix(in srgb, var(--bf-entry) 20%, transparent); }
      .bf-mm-uncovered { flex: none; padding: 7px 16px 9px; font-size: 12px; font-variant-numeric: tabular-nums;
        color: var(--dsw-alias-label-tertiary, #8b949e);
        border-top: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.06)); }
      .bf-mm-uncovered summary:hover { color: var(--dsw-alias-label-secondary, #57606a); }
      .bf-mm-side-actions { display: flex; flex-wrap: wrap; gap: 6px; }
      .bf-mm-choices { display: grid; gap: 6px; grid-template-columns: minmax(0, 1fr); }
      .bf-mm-pair { display: flex; align-items: stretch; gap: 6px; min-width: 0; }
      .bf-mm-pair > .bf-btn:first-child { flex: 1; min-width: 0; }
      .bf-mm-pair > .bf-btn:last-child { flex-shrink: 0; }
      .bf-mm-choices .bf-btn:first-child { justify-content: flex-start; }
      .bf-mm-choices span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .bf-mm-children-list { display: flex; flex-direction: column; gap: 3px; max-height: 196px; overflow-y: auto; }
      .bf-mm-file-group { display: flex; flex-direction: column; gap: 6px; }
      .bf-mm-file-group + .bf-mm-file-group { margin-top: 4px; }
      .bf-mm-file-group-head { display: flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 600;
        color: var(--dsw-alias-label-secondary, #57606a); }
      .bf-mm-file-group-count { font-size: 12px; font-weight: 500; font-variant-numeric: tabular-nums;
        color: var(--dsw-alias-label-tertiary, #8b949e); }
      .bf-mm-file-row { display: flex; flex-direction: column; gap: 3px; padding: 8px 10px; border-radius: 9px;
        background: var(--dsw-alias-bg-layer-1, #f6f8fa);
        border: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.07));
        transition: border-color .14s var(--bf-ease), background .14s var(--bf-ease); }
      .bf-mm-file-row:hover { border-color: var(--dsw-alias-border-l2, rgba(0,0,0,.15));
        background: var(--dsw-alias-bg-base, #fff); }
      .bf-mm-file-head { display: flex; align-items: center; gap: 6px; min-width: 0; }
      .bf-mm-file-dir { font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace);
        font-size: 12px; color: var(--dsw-alias-label-tertiary, #8b949e);
        overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .bf-mm-file-actions { display: flex; align-items: center; gap: 4px; flex: none; }
      .bf-mm-meta { font-size: 12px; line-height: 1.5; color: var(--dsw-alias-label-secondary, #57606a); margin-top: 1px; }
      .bf-mm-paths { overflow: auto; max-height: 24vh; white-space: pre-wrap; font: 12px/1.6 var(--ds-font-family-code, ui-monospace, monospace); margin-top: 6px; }
      .bf-mm-bar details, .bf-mm-banner details { max-width: 100%; }
      .bf-mm-wrap summary { cursor: pointer; }
      .bf-mm-wrap .bf-dialog-body { overflow: auto; max-height: 60vh; display: flex; flex-direction: column; gap: 8px; }
      .bf-mm-wrap .bf-dialog { width: min(520px, 100%); }
      .bf-mm-wrap .bf-mm-file-row .bf-file { flex: 1; min-width: 0; margin: 0; padding: 0; font-size: 12px; font-weight: 550;
        color: var(--dsw-alias-label-primary, #1f2328); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: left; }
      .bf-mm-wrap .bf-mm-file-row .bf-file:hover { color: var(--bf-accent); background: transparent; }
      .bf-mm-cards { flex: 1; min-height: 0; overflow-y: auto; margin: 0 16px 12px; padding: 12px;
        display: grid; grid-template-columns: repeat(auto-fill, minmax(min(280px, 100%), 1fr)); grid-auto-rows: max-content; gap: 12px;
        align-content: start; border-radius: 14px; border: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.08));
        background: var(--dsw-alias-bg-layer-1, #f6f8fa); }
      .bf-mm-card { display: flex; flex-direction: column; gap: 10px; min-height: 156px; padding: 14px;
        border-radius: 13px; border: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.08));
        background: var(--dsw-alias-bg-base, #fff); color: inherit; font: inherit; text-align: left; cursor: pointer;
        box-shadow: 0 1px 3px rgba(0,0,0,.04); transition: border-color .14s var(--bf-ease), box-shadow .14s var(--bf-ease), transform .14s var(--bf-ease); }
      .bf-mm-card:hover { border-color: color-mix(in srgb, var(--bf-accent) 35%, transparent);
        box-shadow: 0 4px 14px rgba(0,0,0,.07); transform: translateY(-1px); }
      .bf-mm-card.is-selected { border-color: var(--bf-accent); box-shadow: 0 0 0 2px color-mix(in srgb, var(--bf-accent) 16%, transparent); }
      .bf-mm-card-head { display: flex; align-items: flex-start; gap: 9px; min-width: 0; }
      .bf-mm-card-icon { flex: none; width: 28px; height: 28px; display: grid; place-items: center; border-radius: 8px;
        background: color-mix(in srgb, currentColor 10%, transparent); }
      .bf-mm-card-title { flex: 1; min-width: 0; font-size: 14px; font-weight: 620; line-height: 1.35;
        color: var(--dsw-alias-label-primary, #1f2328); overflow-wrap: anywhere; }
      .bf-mm-card-kind { flex: none; font-size: 12px; color: var(--dsw-alias-label-secondary, #57606a); }
      .bf-mm-card-summary { min-height: 2.8em; font-size: 12px; line-height: 1.45; color: var(--dsw-alias-label-secondary, #57606a);
        display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
      .bf-mm-card-stats { display: flex; flex-wrap: wrap; gap: 6px; margin-top: auto; }
      .bf-mm-card-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding-top: 2px; }
      .bf-mm-card-actions .bf-btn { font-size: 12px; }
      .bf-mm-card-actions .bf-mm-open:enabled { color: var(--bf-accent); background: color-mix(in srgb, var(--bf-accent) 6%, transparent);
        border-color: color-mix(in srgb, var(--bf-accent) 22%, transparent); }
      .bf-mm-scope .bf-btn-primary { background: var(--bf-accent); border-color: var(--bf-accent); color: #fff; }
      .bf-mm-scope .bf-btn-primary:hover { filter: brightness(.94); }
      .bf-mm-page-row .bf-mm-page-main:first-child { position: relative; padding-left: 42px; }
      .bf-mm-page-icon { position: absolute; left: 0; top: 50%; transform: translateY(-50%); display: grid; place-items: center;
        width: 32px; height: 32px; border-radius: 8px; color: var(--bf-accent); background: color-mix(in srgb, currentColor 8%, transparent); }
      .bf-mm-page-icon.is-blocked { color: var(--dsw-alias-label-secondary, #57606a); }
      @container bfmm (max-width: 660px) {
        .bf-mm-page-row .bf-mm-page-main:first-child { padding-left: 0; }
        .bf-mm-page-icon { display: none; }
      }
      .bf-mm-page-list { flex: 1; min-height: 0; margin: 0 16px 12px; overflow: auto; }
      .bf-mm-page-row, .bf-mm-page-head { display: grid; gap: 12px; align-items: center; padding: 10px 16px;
        grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr) 96px 146px;
        border: 1px solid var(--dsw-alias-border-l1, #e2e7ed); border-top: 0; }
      .bf-mm-page-head { position: sticky; top: 0; z-index: 1; border-radius: 10px 10px 0 0; border-top: 1px solid var(--dsw-alias-border-l1, #e2e7ed);
        color: var(--dsw-alias-label-secondary, #586574); font-size: 12px; background: var(--dsw-alias-bg-layer-1, #f6f8fa); }
      .bf-mm-page-row { min-height: 68px; box-sizing: border-box; }
      .bf-mm-page-row:last-child { border-radius: 0 0 10px 10px; }
      .bf-mm-page-row:hover, .bf-mm-page-row.is-selected { background: color-mix(in srgb, var(--bf-accent) 5%, transparent); }
      .bf-mm-page-row button:not(.bf-btn) { text-align: left; padding: 0; background: transparent; border: none; font: inherit; color: inherit; cursor: pointer; }
      .bf-mm-page-main { min-width: 0; display: flex; flex-direction: column; gap: 5px; align-items: stretch; }
      .bf-mm-page-main > * { min-width: 0; text-overflow: ellipsis; overflow: hidden; white-space: nowrap; }
      .bf-mm-page-row .bf-mm-page-main > .bf-mm-page-name { font-weight: 600; font-size: 13px; }
      .bf-mm-page-row .bf-mm-page-main > .bf-mm-page-path { color: var(--dsw-alias-label-secondary, #586574); font-size: 11.5px; font-family: var(--ds-font-family-code, monospace); }
      .bf-mm-page-row .bf-mm-page-main > .bf-mm-page-path:has(.bf-mm-dir) { display: flex; }
      .bf-mm-dir { flex-shrink: 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .bf-mm-page-owner { font-size: 12px; }
      .bf-mm-page-row .bf-mm-page-main button:hover, .bf-mm-page-row button.bf-mm-page-main:hover { color: var(--bf-accent); }
      .bf-mm-page-status { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--dsw-alias-label-secondary, #586574); }
      .bf-mm-page-status::before { content: ''; width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
      .bf-mm-page-status.is-matched { color: var(--dsw-alias-state-success-primary, #138252); }
      .bf-mm-page-badges { display: flex; gap: 7px; justify-content: flex-end; }
      .bf-mm-page-badges > .bf-btn:first-child:not(:only-child):enabled { background: color-mix(in srgb, var(--bf-accent) 6%, transparent);
        color: var(--bf-accent); border-color: color-mix(in srgb, var(--bf-accent) 24%, transparent); }
      @container bfmm (max-width: 900px) {
        .bf-mm-page-row, .bf-mm-page-head { grid-template-columns: minmax(0, 1.3fr) minmax(0, 1fr) 80px 136px; gap: 8px; padding: 9px 10px; }
        .bf-mm-page-row .bf-mm-dir { display: none; }
      }
      @container bfmm (max-width: 565px) {
        .bf-mm-page-head { display: none; }
        .bf-mm-page-row { grid-template-columns: minmax(0, 1fr) auto; padding-block: 12px; }
        .bf-mm-page-row:nth-child(2) { border-top: 1px solid var(--dsw-alias-border-l1, #e2e7ed); border-radius: 10px 10px 0 0; }
        .bf-mm-page-status { grid-area: 1 / 2; justify-self: end; }
      }
      .bf-mm-card-stats .bf-mm-tag.is-ok { font-weight: 600; }
      .bf-mm-empty-inline { padding: 28px 12px; text-align: center; font-size: 12.5px; color: var(--dsw-alias-label-tertiary, #8b949e); }
      @container bfmm (max-width: 520px) {
        .bf-mm-cards { grid-template-columns: 1fr; }
      }
      .bf-mm-edge { transition: opacity var(--dshp-dur) ease, stroke .16s ease; }
      .bf-mm-pill { cursor: pointer; }
      .bf-mm-pill rect { transition: fill .14s var(--bf-ease), stroke .14s var(--bf-ease); }
      .bf-mm-pill:hover rect { stroke: var(--bf-accent); fill: color-mix(in srgb, var(--bf-accent) 10%, var(--dsw-alias-bg-base, #fff)); }
      .bf-mm-pill:hover text { fill: var(--bf-accent); }
      .bf-mm-kind-soft { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; font-weight: 550;
        border-radius: 6px; padding: 2px 8px; border: 1px solid transparent; }
      @container bfmm (max-width: 1120px) {
        .bf-mm-toolbar .bf-legend { display: none; }
      }
      @container bfmm (max-width: 760px) {
        .bf-mm-toolbar { flex-wrap: wrap; overflow: visible; }
        .bf-mm-search { width: 136px; }
      }
      @container bfpage (max-width: 820px) {
        .bf-mm-tip { display: none; }
        .bf-mm-command { flex-wrap: wrap; }
      }
      @container bfpage (max-width: 960px) { .bf-mm-stage-wrap .bf-side { width: 300px; } }
    `;

    async function api(path, options) {
      let response;
      try {
        response = await fetch(`/api/dsh-business-flow${path}`, {
          method: options?.method ?? 'GET',
          headers: { accept: 'application/json', ...(options?.body !== undefined ? { 'content-type': 'application/json' } : {}) },
          credentials: 'same-origin',
          cache: 'no-store',
          body: options?.body === undefined ? undefined : JSON.stringify(options.body),
          ...(options?.signal ? { signal: options.signal } : {}),
        });
      } catch (error) {
        if (error?.name === 'AbortError') throw error;
        throw Object.assign(new Error(error?.message ?? 'network request failed'), { status: 0 });
      }
      let payload = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }
      if (!response.ok || !payload || payload.ok !== true) {
        throw Object.assign(
          new Error(payload?.error?.message ?? `HTTP ${response.status}`),
          { status: response.status, code: payload?.error?.code ?? '' },
        );
      }
      return payload;
    }

    // ------------------------------------------------------------------------------------------
    // History: the Host file (~/.dsh/business-flow/history.json) is the only source of truth. Entries
    // that older versions cached in this browser are uploaded once and the cache is dropped, so a
    // deleted record can never be resurrected from a stale cache.
    // ------------------------------------------------------------------------------------------

    /**
     * What a failed analysis or draft means for the user, in their language; the Host's original text
     * stays available as the detail (it names files, models and Session events).
     */
    function friendlyError(error, t) {
      if (error?.name === 'AbortError') return t('cancelled');
      const message = String(error?.message ?? '');
      switch (error?.status) {
        case 0: return t('errNetwork');
        case 504: return t('errTimeout');
        case 503: return t('errUnavailable');
        case 502: return t('errModel');
        case 413: return t('errTooLarge');
        case 403: return t('errForbidden');
        case 400: return /project (directory does not exist|path is not a directory)/.test(message) ? t('errNoProject') : t('errRequest');
        default: return error?.status >= 500 ? t('errHost') : message;
      }
    }

    function validEntry(entry) {
      return Boolean(entry && typeof entry.id === 'string'
        && typeof entry.projectPath === 'string'
        && entry.graph && Array.isArray(entry.graph.nodes));
    }

    function readLegacyHistory() {
      try {
        const raw = window.localStorage.getItem(STORAGE_KEY);
        if (raw === null) return [];
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed.filter(validEntry) : [];
      } catch {
        return [];
      }
    }

    function dropLegacyHistory() {
      try {
        window.localStorage.removeItem(STORAGE_KEY);
      } catch {
        /* privacy mode: nothing cached anyway */
      }
    }

    /**
     * Records written by older versions or edited by hand may lack `edges` (only `nodes` is required to
     * list them); every view reads both, so they are filled in here once.
     */
    function normalizeEntry(entry) {
      const graph = entry.graph;
      const nodes = graph.nodes
        .filter((node) => node && typeof node === 'object' && typeof node.id === 'string')
        .map((node) => ({
          ...node,
          actor: typeof node.actor === 'string' ? node.actor : '',
          before: typeof node.before === 'string' ? node.before : '',
          after: typeof node.after === 'string' ? node.after : '',
          name: typeof node.name === 'string' && node.name !== '' ? node.name : node.id,
          summary: typeof node.summary === 'string' ? node.summary : '',
          files: Array.isArray(node.files) ? node.files.filter((file) => typeof file === 'string') : [],
        }));
      const edges = Array.isArray(graph.edges)
        ? graph.edges.filter((edge) => edge && typeof edge === 'object')
          .map(edge => ({ ...edge,
            state: typeof edge.state === 'string' ? edge.state : '',
            label: typeof edge.label === 'string' ? edge.label : '',
          }))
        : [];
      return { ...entry, graph: { ...graph, nodes, edges } };
    }

    function sortHistory(entries) {
      return entries.map(normalizeEntry).sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
    }

    function normalizeClientInstruction(value) {
      return typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : '';
    }

    function sameBusinessText(a, b) {
      return normalizeClientInstruction(a) === normalizeClientInstruction(b);
    }

    function findCachedAnalysis(entries, projectPath, business) {
      const text = String(business ?? '').trim();
      if (!projectPath || text === '') return null;
      let latest = null;
      for (const entry of entries) {
        if (!validEntry(entry) || entry.projectPath !== projectPath) continue;
        if (sameBusinessText(entry.business || entry.graph.business, text) &&
            (!latest || Number(entry.at ?? 0) > Number(latest.at ?? 0))) latest = entry;
      }
      return latest;
    }

    function moduleMapCacheAction(maps, activeMapId, instruction, hasSnapshot) {
      const normalized = normalizeClientInstruction(instruction);
      const match = (Array.isArray(maps) ? maps : []).find(item => !item.corrupt
        && normalizeClientInstruction(item.instruction) === normalized);
      if (!match) return { action: 'generate', mapId: '' };
      if (match.mapId === activeMapId && match.hasDraft && !hasSnapshot) return { action: 'resume', mapId: match.mapId };
      if (match.mapId !== activeMapId || !hasSnapshot) return { action: 'open', mapId: match.mapId };
      return { action: 'update', mapId: match.mapId };
    }

    // A leaf can own multiple page entries but has no child cards to browse.
    function focusForModuleView(view, focus, childrenByParent) {
      if (!focus || view === 'pages' || childrenByParent.get(focus.id)?.length) return focus?.id ?? null;
      return focus.parentId ?? null;
    }

    function previewBlockReason(node, { supported, changed, upgrade }) {
      if (!supported) return 'mmPreviewReasonOffline';
      if (!node) return 'mmPreviewReasonNone';
      if (changed) return 'mmPreviewReasonChanged';
      if (node.dynamicParams?.length || /[:*]/.test(node.route ?? '')) return 'mmPreviewReasonDynamic';
      if (node.previewTarget || node.catalogTarget) return '';
      const dynamicCount = node.ui?.dynamicRouteCandidates?.length ?? 0;
      const candidateCount = node.ui?.previewCandidates?.length ?? 0;
      if (dynamicCount > 0 && candidateCount === 0) return 'mmPreviewReasonDynamic';
      if ((node.ui?.pageCount ?? 0) > 1 || candidateCount > 1) return 'mmPreviewReasonMultiple';
      if (upgrade) return 'mmPreviewReasonLegacy';
      return 'mmPreviewReasonUnverified';
    }

    function newEntryId() {
      return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    }

    function folderName(path) {
      const parts = String(path || '').split(/[\\/]/).filter(Boolean);
      return parts.length > 0 ? parts[parts.length - 1] : String(path || '');
    }

    function formatWhen(epoch) {
      const date = new Date(epoch);
      if (Number.isNaN(date.getTime())) return '';
      const pad = (value) => String(value).padStart(2, '0');
      const now = new Date();
      const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
      if (date.toDateString() === now.toDateString()) return clock;
      const day = `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
      return date.getFullYear() === now.getFullYear() ? `${day} ${clock}` : `${date.getFullYear()}-${day} ${clock}`;
    }

    // ------------------------------------------------------------------------------------------
    // Layout — layered (Sugiyama-style) drawing:
    //  1. cycles are broken by reversing DFS back edges (for ranking only);
    //  2. ranks by longest path, then sources are pulled down next to their first successor so
    //     entry points do not float far above the step they start;
    //  3. edges spanning several ranks get virtual nodes, so long edges route around real nodes
    //     instead of cutting through them;
    //  4. order inside each rank: alternating down/up barycenter sweeps, keeping the ordering with
    //     the fewest crossings;
    //  5. coordinates: each node is pulled toward the mean of its neighbours while ranks keep their
    //     order and spacing (a few relaxation rounds), then the drawing is normalised.
    // ------------------------------------------------------------------------------------------

    const NODE_W = 212;
    const NODE_H = 70;
    const DUMMY = 18;

    function layoutGraph(nodes, edges, orientation = 'vertical') {
      const vertical = orientation === 'vertical';
      const ids = nodes.map((n) => n.id);
      const known = new Set(ids);
      const pairs = [];
      const seenPair = new Set();
      edges.forEach((e, index) => {
        if (!known.has(e.from) || !known.has(e.to) || e.from === e.to) return;
        pairs.push({ index, from: e.from, to: e.to });
        seenPair.add(`${e.from}>${e.to}`);
      });

      // 1. break cycles
      const out = new Map(ids.map((id) => [id, []]));
      for (const p of pairs) out.get(p.from).push(p);
      const state = new Map();
      const reversed = new Set();
      const dfs = (id) => {
        state.set(id, 1);
        for (const p of out.get(id)) {
          const s = state.get(p.to);
          if (s === 1) reversed.add(p.index);
          else if (s === undefined) dfs(p.to);
        }
        state.set(id, 2);
      };
      for (const id of ids) if (!state.has(id)) dfs(id);
      const dag = pairs.map((p) => (reversed.has(p.index)
        ? { ...p, from: p.to, to: p.from, reversed: true }
        : { ...p, reversed: false }));

      // 2. ranks
      const preds = new Map(ids.map((id) => [id, []]));
      const succs = new Map(ids.map((id) => [id, []]));
      for (const p of dag) {
        preds.get(p.to).push(p.from);
        succs.get(p.from).push(p.to);
      }
      const rank = new Map();
      const rankOf = (id) => {
        if (rank.has(id)) return rank.get(id);
        rank.set(id, 0);
        const ps = preds.get(id);
        const value = ps.length === 0 ? 0 : Math.max(...ps.map(rankOf)) + 1;
        rank.set(id, value);
        return value;
      };
      ids.forEach(rankOf);
      for (let round = 0; round < 3; round += 1) {
        for (const id of ids) {
          if (preds.get(id).length > 0 || succs.get(id).length === 0) continue;
          const lowest = Math.min(...succs.get(id).map((s) => rank.get(s))) - 1;
          if (lowest > rank.get(id)) rank.set(id, lowest);
        }
      }
      const rankCount = Math.max(0, ...ids.map((id) => rank.get(id))) + 1;

      // 3. virtual nodes
      const size = new Map(ids.map((id) => [id, vertical ? NODE_W : NODE_H]));
      const layers = Array.from({ length: rankCount }, () => []);
      ids.forEach((id) => layers[rank.get(id)].push(id));
      const up = new Map(ids.map((id) => [id, []]));
      const down = new Map(ids.map((id) => [id, []]));
      const chains = new Map();
      let dummyCount = 0;
      for (const p of dag) {
        const r0 = rank.get(p.from);
        const r1 = rank.get(p.to);
        const chain = [p.from];
        for (let r = r0 + 1; r < r1; r += 1) {
          const dummy = `\u0000d${dummyCount += 1}`;
          size.set(dummy, DUMMY);
          rank.set(dummy, r);
          layers[r].push(dummy);
          up.set(dummy, []);
          down.set(dummy, []);
          chain.push(dummy);
        }
        chain.push(p.to);
        for (let i = 0; i < chain.length - 1; i += 1) {
          down.get(chain[i]).push(chain[i + 1]);
          up.get(chain[i + 1]).push(chain[i]);
        }
        chains.set(p.index, { chain, reversed: p.reversed });
      }

      // 4. ordering
      const order = new Map();
      const index = () => layers.forEach((layer) => layer.forEach((id, i) => order.set(id, i)));
      index();
      const crossings = () => {
        let total = 0;
        for (let r = 0; r < layers.length - 1; r += 1) {
          const segs = [];
          for (const id of layers[r]) for (const next of down.get(id)) segs.push([order.get(id), order.get(next)]);
          for (let i = 0; i < segs.length; i += 1) {
            for (let j = i + 1; j < segs.length; j += 1) {
              if ((segs[i][0] - segs[j][0]) * (segs[i][1] - segs[j][1]) < 0) total += 1;
            }
          }
        }
        return total;
      };
      const sweep = (r, neighbours) => {
        const layer = layers[r];
        const scored = layer.map((id, i) => {
          const ns = neighbours.get(id).map((n) => order.get(n)).sort((a, b) => a - b);
          if (ns.length === 0) return { id, key: i, i };
          const mid = Math.floor(ns.length / 2);
          const median = ns.length % 2 === 1 ? ns[mid] : (ns[mid - 1] + ns[mid]) / 2;
          return { id, key: median, i };
        });
        scored.sort((a, b) => (a.key - b.key) || (a.i - b.i));
        layers[r] = scored.map((item) => item.id);
        layers[r].forEach((id, i) => order.set(id, i));
      };
      let best = layers.map((layer) => [...layer]);
      let bestCross = crossings();
      for (let pass = 0; pass < 8 && bestCross > 0; pass += 1) {
        if (pass % 2 === 0) for (let r = 1; r < layers.length; r += 1) sweep(r, up);
        else for (let r = layers.length - 2; r >= 0; r -= 1) sweep(r, down);
        const c = crossings();
        if (c < bestCross) {
          bestCross = c;
          best = layers.map((layer) => [...layer]);
        }
      }
      best.forEach((layer, r) => { layers[r] = layer; });
      index();

      // 5. coordinates along the order axis
      const gap = vertical ? 36 : 26;
      const coord = new Map();
      for (const layer of layers) {
        let cursor = 0;
        for (const id of layer) {
          coord.set(id, cursor + size.get(id) / 2);
          cursor += size.get(id) + gap;
        }
      }
      const place = (layer, desired) => {
        // keep order + spacing while staying as close as possible to `desired` (two-sided pass)
        const n = layer.length;
        const left = new Array(n);
        const right = new Array(n);
        for (let i = 0; i < n; i += 1) {
          const want = desired[i];
          left[i] = i === 0 ? want
            : Math.max(want, left[i - 1] + (size.get(layer[i - 1]) + size.get(layer[i])) / 2 + gap);
        }
        for (let i = n - 1; i >= 0; i -= 1) {
          const want = desired[i];
          right[i] = i === n - 1 ? want
            : Math.min(want, right[i + 1] - (size.get(layer[i + 1]) + size.get(layer[i])) / 2 - gap);
        }
        for (let i = 0; i < n; i += 1) coord.set(layer[i], (left[i] + right[i]) / 2);
        // averaging can re-introduce overlaps; one forward fix keeps spacing exact
        for (let i = 1; i < n; i += 1) {
          const min = coord.get(layer[i - 1]) + (size.get(layer[i - 1]) + size.get(layer[i])) / 2 + gap;
          if (coord.get(layer[i]) < min) coord.set(layer[i], min);
        }
      };
      const mean = (list) => list.reduce((sum, v) => sum + v, 0) / list.length;
      for (let round = 0; round < 6; round += 1) {
        const downward = round % 2 === 0;
        const range = downward
          ? layers.map((_, r) => r)
          : layers.map((_, r) => layers.length - 1 - r);
        for (const r of range) {
          const layer = layers[r];
          const desired = layer.map((id) => {
            const ns = [...(downward ? up.get(id) : down.get(id)), ...(round > 3 ? (downward ? down.get(id) : up.get(id)) : [])];
            return ns.length === 0 ? coord.get(id) : mean(ns.map((n) => coord.get(n)));
          });
          place(layer, desired);
        }
      }
      let minCoord = Infinity;
      let maxCoord = -Infinity;
      for (const [id, c] of coord) {
        minCoord = Math.min(minCoord, c - size.get(id) / 2);
        maxCoord = Math.max(maxCoord, c + size.get(id) / 2);
      }
      if (!Number.isFinite(minCoord)) { minCoord = 0; maxCoord = 0; }

      // map to x/y (top-left of real nodes, centre points for virtual ones)
      // rank gaps leave room for one row of edge labels between layers
      const rankStep = vertical ? NODE_H + 74 : NODE_W + 104;
      const centre = (id) => {
        const o = coord.get(id) - minCoord;
        const rr = rank.get(id) * rankStep + (vertical ? NODE_H / 2 : NODE_W / 2);
        return vertical ? { x: o, y: rr } : { x: rr, y: o };
      };
      const pos = new Map();
      for (const id of ids) {
        const c = centre(id);
        pos.set(id, { x: c.x - NODE_W / 2, y: c.y - NODE_H / 2 });
      }
      const routes = new Map();
      for (const [edgeIndex, { chain, reversed: flipped }] of chains) {
        const points = chain.slice(1, -1).map(centre);
        routes.set(edgeIndex, flipped ? points.reverse() : points);
      }
      const span = maxCoord - minCoord;
      const depth = (rankCount - 1) * rankStep + (vertical ? NODE_H : NODE_W);
      return {
        pos,
        routes,
        width: (vertical ? span : depth) + (edges.some(e => e.from === e.to) ? 60 : 16),
        height: (vertical ? depth : span) + 16,
        NODE_W,
        NODE_H,
        orientation,
        crossings: bestCross,
      };
    }

    /** Scale at which a layout fits the canvas (both axes, never above 1). */
    function fitScale(layout, size) {
      if (!layout || !size || size.width <= 0 || size.height <= 0) return 1;
      return Math.min(1, (size.width - 32) / layout.width, (size.height - 24) / layout.height);
    }

    /** Below this scale node text gets too small to read, so the automatic fit stops shrinking. */
    const READABLE_SCALE = 0.8;
    const MIN_SCALE = 0.3;

    /**
     * Automatic zoom: the whole graph when it fits at a readable size; otherwise fit the width
     * (never above READABLE_SCALE) and let the canvas scroll along the long axis.
     */
    function readableScale(layout, size) {
      const all = fitScale(layout, size);
      if (all >= READABLE_SCALE || !layout || !size || size.width <= 0) return all;
      const widthFit = Math.min(1, (size.width - 32) / layout.width);
      return Math.max(all, Math.min(widthFit, READABLE_SCALE));
    }

    /** Pick the orientation that reads largest in the current canvas (ties keep top-to-bottom). */
    function pickLayout(graph, size) {
      const vertical = layoutGraph(graph.nodes, graph.edges, 'vertical');
      if (!size || size.width <= 0 || size.height <= 0) return vertical;
      const horizontal = layoutGraph(graph.nodes, graph.edges, 'horizontal');
      return fitScale(horizontal, size) > fitScale(vertical, size) * 1.08 ? horizontal : vertical;
    }

    /** Rough rendered width of a string: CJK/full-width glyphs ≈ 1em, others ≈ 0.58em. */
    function fitText(text, fontSize, maxWidth) {
      const value = String(text ?? '');
      let width = 0;
      for (let i = 0; i < value.length; i += 1) {
        const code = value.charCodeAt(i);
        width += (code >= 0x2e80 ? 1 : 0.58) * fontSize;
        if (width > maxWidth) return `${value.slice(0, Math.max(1, i - 1))}…`;
      }
      return value;
    }

    /** `/a/b/c/d/e` → `/a/…/d/e` so the project name (the tail) always stays readable. */
    function shortPath(value, max = 46) {
      if (typeof value !== 'string' || value.length <= max) return value;
      const parts = value.split(/[\\/]/).filter(Boolean);
      const tail = parts.slice(-2).join('/');
      const head = /^[A-Za-z]:/.test(value) ? parts[0] : '';
      return `${head}${head ? '\\' : '/'}…/${tail}`;
    }

    function kindLabel(kind, t) {
      return t(`legend${kind[0].toUpperCase()}${kind.slice(1)}`);
    }

    function PanelIcon({ size, active }) {
      const color = active ? 'var(--dsw-alias-brand-primary)' : 'currentColor';
      return h('svg', {
        viewBox: '0 0 24 24', width: size, height: size, fill: 'none',
        stroke: color, strokeWidth: 1.8, strokeLinecap: 'round', 'aria-hidden': true,
      },
        h('rect', { x: 7, y: 2.6, width: 10, height: 4.4, rx: 1.6 }),
        h('rect', { x: 7, y: 17, width: 10, height: 4.4, rx: 1.6 }),
        h('path', { d: 'M12 7v4.2 M7 14.2h10a2 2 0 0 0 2-2V12 M7 14.2a2 2 0 0 1-2-2V12' }),
        h('path', { d: 'M5 12v2.2 M19 12v2.2' }));
    }

    function Icon({ d, size = 14 }) {
      return h('svg', {
        viewBox: '0 0 16 16', width: size, height: size, fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
      }, h('path', { d }));
    }
    const ICON = {
      refresh: 'M13 7.4a5 5 0 1 0 .2 2 M13.2 3.6v3.9H9.3',
      fit: 'M6 2.5H2.5V6 M10 2.5h3.5V6 M6 13.5H2.5V10 M10 13.5h3.5V10 M5.5 5.5h5v5h-5z',
      expand: 'M9.5 2.5h4v4 M13.5 2.5 9 7 M6.5 13.5h-4v-4 M2.5 13.5 7 9',
      collapse: 'M13.5 6.5h-4v-4 M9.5 6.5l4-4 M2.5 9.5h4v4 M6.5 9.5l-4 4',
      history: 'M2.8 8a5.2 5.2 0 1 0 1.6-3.8 M2.6 2.8v2.6h2.6 M8 5.2V8l2 1.4',
      trash: 'M3 4.5h10 M6.5 4.5V3h3v1.5 M4.5 4.5l.6 8.5h5.8l.6-8.5',
      folder: 'M2.5 4.5a1 1 0 0 1 1-1h3l1.3 1.5h4.7a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1z',
      chevron: 'M6 4l4 4-4 4',
      search: 'M7 12a5 5 0 1 0 0-10 5 5 0 0 0 0 10z M10.6 10.6 14 14',
      download: 'M8 2.5v8 M4.8 7.6 8 10.8l3.2-3.2 M3 13.5h10',
      more: 'M3.5 8h.01 M8 8h.01 M12.5 8h.01',
      undo: 'M4 6.5h5.5a3.5 3.5 0 1 1 0 7H7 M6.5 4L4 6.5 6.5 9',
      preview: 'M2.5 3.5h11a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1z M1.5 6.5h13',
      chat: 'M4 2h8a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H7l-4 2.5V12a2 2 0 0 1-1-2V4a2 2 0 0 1 2-2z M5 6h6 M5 8.5h4',
      focus: 'M5.5 2.5h-3v3 M10.5 2.5h3v3 M5.5 13.5h-3v-3 M10.5 13.5h3v-3 M8 6.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3z',
      copy: 'M5.5 5.5h7v8h-7z M3.5 10.5h-1v-8h7v1',
      check: 'M3.2 8.4l3 3L12.8 4.8',
      graph: 'M2.5 6.2h3.6v3.6H2.5z M10 2.5h3.5v3.5H10z M10 10h3.5v3.5H10z M6.1 8h2 M8.1 4.2v7.6 M8.1 4.2H10 M8.1 11.8H10',
      cards: 'M2.5 3h4.8v4.8H2.5z M8.7 3h4.8v4.8H8.7z M2.5 9.2h4.8V14H2.5z M8.7 9.2h4.8V14H8.7z',
      pages: 'M3 2.8h8l2 2v8.7H3z M11 2.8v2h2 M5 7h6 M5 10h6',
      list: 'M3 4.5h1.5 M6.5 4.5H13 M3 8h1.5 M6.5 8H13 M3 11.5h1.5 M6.5 11.5H13',
    };

    // ------------------------------------------------------------------------------------------
    // Export: Mermaid text (pastes into Markdown/docs) and a standalone SVG of the drawing.
    // ------------------------------------------------------------------------------------------

    const MERMAID_ARROW = { flow: '-->', data: '==>', auth: '-.->' };

    /** `flowchart` source for the graph shown; node ids are re-numbered so any model id is valid. */
    function toMermaid(graph, t) {
      const ids = new Map(graph.nodes.map((node, index) => [node.id, `n${index + 1}`]));
      const text = (value) => String(value ?? '').replace(/"/g, '#quot;').replace(/[\r\n]+/g, ' ');
      const lines = ['flowchart TD'];
      for (const node of graph.nodes) {
        const kind = KIND_COLOR[node.kind] ? node.kind : 'process';
        if (kind === 'decision') {
          lines.push(`  ${ids.get(node.id)}{"${text(node.name)}"}:::decision`);
          continue;
        }
        lines.push(`  ${ids.get(node.id)}["${text(node.name)}<br/><small>${text(kindLabel(kind, t))}</small>"]:::${kind}`);
      }
      for (const edge of graph.edges) {
        const from = ids.get(edge.from);
        const to = ids.get(edge.to);
        if (!from || !to) continue;
        const arrow = MERMAID_ARROW[edge.kind] ?? MERMAID_ARROW.flow;
        const detail = [edge.label, edge.state].filter(Boolean).join(' → ');
        const label = detail ? `|"${text(detail).replace(/\|/g, '#124;')}"|` : '';
        lines.push(`  ${from} ${arrow}${label} ${to}`);
      }
      for (const [kind, color] of Object.entries(KIND_HEX)) {
        lines.push(`  classDef ${kind} stroke:${color},stroke-width:1.5px`);
      }
      return `${lines.join('\n')}\n`;
    }

    /** Value of `var(--x, fallback)` as the page currently resolves it; nested fallbacks are followed. */
    function resolveCssColor(value, style) {
      let out = String(value);
      for (let guard = 0; guard < 4 && out.includes('var('); guard += 1) {
        out = out.replace(/var\((--[\w-]+)(?:,\s*([^()]*(?:\([^()]*\))?[^()]*))?\)/g, (all, name, fallback) => {
          const resolved = style.getPropertyValue(name).trim();
          return resolved !== '' ? resolved : (fallback ?? '').trim();
        });
      }
      return out;
    }

    /**
     * A standalone SVG of the drawing: theme variables are resolved to the colours on screen (a file
     * cannot see the page's CSS) and a background is added so it reads the same outside the app.
     */
    function svgForDownload(svg, page) {
      const style = window.getComputedStyle(page);
      const clone = svg.cloneNode(true);
      const [, , width, height] = String(svg.getAttribute('viewBox') || '0 0 0 0').split(/\s+/).map(Number);
      // XMLSerializer writes the SVG namespace itself; setting xmlns again would duplicate the attribute.
      clone.setAttribute('width', String(width));
      clone.setAttribute('height', String(height));
      clone.removeAttribute('class');
      // A probe inside the page turns var() / color-mix() into the plain rgb() other viewers understand.
      const probe = document.createElement('span');
      page.appendChild(probe);
      const colors = new Map();
      const plain = value => {
        if (!colors.has(value)) {
          const resolved = resolveCssColor(value, style);
          probe.style.color = '';
          probe.style.color = resolved;
          colors.set(value, probe.style.color ? window.getComputedStyle(probe).color : resolved);
        }
        return colors.get(value);
      };
      for (const element of [clone, ...clone.querySelectorAll('*')]) {
        for (const attribute of ['fill', 'stroke']) {
          const value = element.getAttribute(attribute);
          if (value && (value.includes('var(') || value.includes('color-mix('))) element.setAttribute(attribute, plain(value));
        }
      }
      probe.remove();
      const background = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      background.setAttribute('width', '100%');
      background.setAttribute('height', '100%');
      background.setAttribute('fill', resolveCssColor('var(--dsw-alias-bg-base, #ffffff)', style));
      clone.insertBefore(background, clone.firstChild);
      const family = style.fontFamily && style.fontFamily !== 'inherit' ? style.fontFamily : '';
      clone.setAttribute('font-family', family || 'system-ui, -apple-system, "Segoe UI", sans-serif');
      return `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(clone)}`;
    }

    function downloadText(name, text, type) {
      const url = URL.createObjectURL(new Blob([text], { type }));
      const link = document.createElement('a');
      link.href = url;
      link.download = name;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    function fileStem(value) {
      const stem = String(value || 'business-flow').replace(/[\\/:*?"<>|\s]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
      return stem || 'business-flow';
    }

    const KIND_GLYPH = {
      decision: 'M8 1L15 8L8 15L1 8Z', end: 'M3 3H13V13H3Z',
      entry: 'M2.5 8h6.5 M6.5 5.3 9.2 8l-2.7 2.7 M10.5 3.2h1.8a1.2 1.2 0 0 1 1.2 1.2v7.2a1.2 1.2 0 0 1-1.2 1.2h-1.8',
      process: 'M3.5 3h9v3.6h-9z M3.5 9.4h9V13h-9z M8 6.6v2.8',
      data: 'M3 4.2c0-.9 2.2-1.6 5-1.6s5 .7 5 1.6v7.6c0 .9-2.2 1.6-5 1.6s-5-.7-5-1.6z'
        + ' M3 4.2c0 .9 2.2 1.6 5 1.6s5-.7 5-1.6 M3 8c0 .9 2.2 1.6 5 1.6s5-.7 5-1.6',
      permission: 'M8 2.2l4.6 1.7v3.5c0 2.9-1.9 5.1-4.6 6.1-2.7-1-4.6-3.2-4.6-6.1V3.9z M6 7.9l1.4 1.4 2.7-2.7',
      external: 'M8 2.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11z M2.5 8h11'
        + ' M8 2.5c1.5 1.5 2.3 3.4 2.3 5.5S9.5 12 8 13.5 M8 2.5C6.5 4 5.7 5.9 5.7 8s.8 4 2.3 5.5',
    };
    const TABLE_GLYPH = 'M2.5 3.5h11v9h-11z M2.5 6.6h11 M6.6 6.6v5.9';

    function tablesOf(node) {
      return Array.isArray(node?.tables)
        ? node.tables.filter((table) => table && typeof table.name === 'string' && table.name !== '')
        : [];
    }

    /** Lower-cased table name → ids of the nodes that touch it. */
    /**
     * Topology views derived from the one analysis (no extra model call). A view keeps its core
     * node kinds, the edges of its kinds, and both endpoints of every kept edge — so the access
     * view also shows the steps a permission guards and the external view shows who calls out.
     */
    const VIEWS = [
      { id: 'all' },
      { id: 'flow', coreKinds: ['entry', 'process', 'decision', 'end'], edgeKinds: ['flow'] },
      { id: 'data', coreKinds: ['data'], edgeKinds: ['data'], withTables: true },
      { id: 'auth', coreKinds: ['permission'], edgeKinds: ['auth'] },
      { id: 'external', coreKinds: ['external'], touchingCore: true },
    ];

    /** @returns {{nodes: any[], edges: any[]}} the subgraph a view shows (the graph itself for `all`). */
    function deriveView(graph, viewId) {
      const view = VIEWS.find((item) => item.id === viewId);
      if (graph === null || view === undefined || view.id === 'all') return graph;
      const core = new Set(graph.nodes
        .filter((n) => view.coreKinds.includes(n.kind) || (view.withTables === true && tablesOf(n).length > 0))
        .map((n) => n.id));
      const edges = graph.edges.filter((e) => (view.touchingCore === true
        ? core.has(e.from) || core.has(e.to)
        : view.edgeKinds.includes(e.kind)));
      const keep = new Set(core);
      for (const e of edges) { keep.add(e.from); keep.add(e.to); }
      const nodes = graph.nodes.filter((n) => keep.has(n.id));
      const known = new Set(nodes.map((n) => n.id));
      return { ...graph, nodes, edges: edges.filter((e) => known.has(e.from) && known.has(e.to)) };
    }

    /**
     * What changed between two analyses of a business. Node ids are model-chosen per run, so nodes are
     * matched by name (case-insensitive) and edges by their endpoint names, kind and rule.
     */
    function graphDiff(base, next) {
      const normalize = node => String(node?.name ?? '').trim().toLowerCase();
      const identifiers = new Map();
      const remaining = new Set(base.nodes);
      for (const [i, node] of base.nodes.entries()) identifiers.set(node, 'base' + i);
      // Match strongest evidence first. A repeated name must never overwrite a sibling.
      const pairs = [];
      for (const after of next.nodes) {
        for (const before of remaining) {
          if (normalize(before) !== normalize(after)) continue;
          const location = after.evidence?.file && before.evidence?.file === after.evidence.file;
          const shared = (after.files ?? []).some(file => before.files?.includes(file));
          const score = (location ? 8 : 0) + (shared ? 4 : 0)
            + (before.actor === after.actor ? 2 : 0) + (before.kind === after.kind ? 1 : 0);
          pairs.push({ before, after, score });
        }
      }
      for (const { before, after } of pairs.sort((a, b) => b.score - a.score)) {
        if (!remaining.has(before) || identifiers.has(after)) continue;
        identifiers.set(after, identifiers.get(before));
        remaining.delete(before);
      }
      for (const [i, node] of next.nodes.entries()) if (!identifiers.has(node)) identifiers.set(node, 'new' + i);
      const key = node => identifiers.get(node);
      const baseNames = new Map(base.nodes.map(node => [key(node), node]));
      const nextNames = new Map(next.nodes.map(node => [key(node), node]));
      const edgeKeys = (graph) => {
        const names = new Map(graph.nodes.map((node) => [node.id, node]));
        const out = new Map();
        for (const edge of graph.edges) {
          const from = names.get(edge.from);
          const to = names.get(edge.to);
          if (from && to) out.set(`${key(from)}\u0000${key(to)}\u0000${edge.kind}\u0000${JSON.stringify([edge.label || "", edge.state || ""])}`, { from: from.name, to: to.name, kind: edge.kind, label: edge.label, state: edge.state });
        }
        return out;
      };
      const baseEdges = edgeKeys(base);
      const nextEdges = edgeKeys(next);
      const changedNodes = [];
      for (const [nodeKey, before] of baseNames) {
        const after = nextNames.get(nodeKey);
        if (!after) continue;
        const fields = ['kind', 'actor', 'before', 'after', 'reachable', 'exitsIncomplete'];
        const changes = fields
          .filter((field) => JSON.stringify(before[field] ?? null) !== JSON.stringify(after[field] ?? null))
          .map((field) => ({ field, before: before[field], after: after[field] }));
        if (changes.length > 0) changedNodes.push({ name: after.name || before.name, changes });
      }
      return {
        addedNodes: next.nodes.filter((node) => !baseNames.has(key(node))),
        removedNodes: base.nodes.filter((node) => !nextNames.has(key(node))),
        changedNodes,
        addedEdges: [...nextEdges].filter(([edgeKey]) => !baseEdges.has(edgeKey)).map(([, edge]) => edge),
        removedEdges: [...baseEdges].filter(([edgeKey]) => !nextEdges.has(edgeKey)).map(([, edge]) => edge),
      };
    }

    function DiffCard({ diff, base, onClose, t }) {
      const list = (items, render) => (items.length === 0 ? null : h('ul', { className: 'bf-diff-list' },
        items.slice(0, 12).map((item, index) => h('li', { key: index }, render(item))),
        items.length > 12 ? h('li', { className: 'bf-diff-more' }, t('diffMore', { n: items.length - 12 })) : null));
      const unchanged = diff.addedNodes.length + diff.removedNodes.length + diff.changedNodes.length + diff.addedEdges.length + diff.removedEdges.length === 0;
      return h('div', { className: 'bf-diff', role: 'region', 'aria-label': t('diffTitle', { when: formatWhen(base.at) }) },
        h('div', { className: 'bf-node-head' },
          h('div', { className: 'bf-section-label' }, t('diffTitle', { when: formatWhen(base.at) })),
          h('button', { className: 'bf-icon-btn', onClick: onClose, title: t('diffClose'), 'aria-label': t('diffClose') }, '×')),
        unchanged ? h('div', { className: 'bf-summary' }, t('diffSame')) : null,
        diff.addedNodes.length ? h('div', { className: 'bf-diff-group is-added' }, t('diffAddedNodes', { n: diff.addedNodes.length })) : null,
        list(diff.addedNodes, (node) => node.name),
        diff.removedNodes.length ? h('div', { className: 'bf-diff-group is-removed' }, t('diffRemovedNodes', { n: diff.removedNodes.length })) : null,
        list(diff.removedNodes, (node) => node.name),
        diff.changedNodes.length ? h('div', { className: 'bf-diff-group is-changed' }, t('diffChangedNodes', { n: diff.changedNodes.length })) : null,
        list(diff.changedNodes, (node) => `${node.name} · ${node.changes.map((change) => `${change.field}: ${change.before ?? '—'} → ${change.after ?? '—'}`).join(' · ')}`),
        diff.addedEdges.length ? h('div', { className: 'bf-diff-group is-added' }, t('diffAddedEdges', { n: diff.addedEdges.length })) : null,
        list(diff.addedEdges, (edge) => [edge.from, edge.label, edge.to, edge.state].filter(Boolean).join(' → ')),
        diff.removedEdges.length ? h('div', { className: 'bf-diff-group is-removed' }, t('diffRemovedEdges', { n: diff.removedEdges.length })) : null,
        list(diff.removedEdges, (edge) => [edge.from, edge.label, edge.to, edge.state].filter(Boolean).join(' → ')));
    }

    function tableUsage(graph) {
      const usage = new Map();
      for (const node of graph?.nodes ?? []) {
        for (const table of tablesOf(node)) {
          const key = table.name.toLowerCase();
          if (!usage.has(key)) usage.set(key, []);
          if (!usage.get(key).includes(node.id)) usage.get(key).push(node.id);
        }
      }
      return usage;
    }

    /** Rough rendered width of `text` (CJK/full-width glyphs ≈ 1em, others ≈ 0.58em). */
    function textWidth(text, fontSize) {
      let width = 0;
      for (const ch of String(text ?? '')) width += (ch.charCodeAt(0) >= 0x2e80 ? 1 : 0.58) * fontSize;
      return width;
    }

    /**
     * Edge end points spread along the node side they leave/enter, ordered by where the other
     * end lies, so fan-in and fan-out stay apart instead of meeting in one point.
     * Returns edge index → { from, to } anchor points.
     */
    function edgePorts(graph, layout) {
      const { pos, routes, NODE_W: W, NODE_H: H } = layout;
      const vertical = layout.orientation !== 'horizontal';
      const centre = (box) => ({ x: box.x + W / 2, y: box.y + H / 2 });
      const diamonds = new Set(graph.nodes.filter(n => n.kind === 'decision').map(n => n.id));
      const groups = new Map();
      const ends = new Map();
      const add = (edgeIndex, end, id, box, toward) => {
        const c = centre(box);
        const side = vertical ? (toward.y >= c.y ? 'b' : 't') : (toward.x >= c.x ? 'r' : 'l');
        const key = `${id}\u0000${side}`;
        if (!groups.has(key)) groups.set(key, { box, side, diamond: diamonds.has(id), members: [] });
        groups.get(key).members.push({ edgeIndex, end, cross: vertical ? toward.x : toward.y });
      };
      graph.edges.forEach((e, i) => {
        const a = pos.get(e.from);
        const b = pos.get(e.to);
        if (!a || !b || e.from === e.to) return;
        const via = routes.get(i) ?? [];
        add(i, 'from', e.from, a, via[0] ?? centre(b));
        add(i, 'to', e.to, b, via[via.length - 1] ?? centre(a));
      });
      for (const { box, side, diamond, members } of groups.values()) {
        members.sort((m, n) => m.cross - n.cross);
        const length = vertical ? W : H;
        const step = vertical ? 18 : 12;
        const span = Math.min(length * (vertical ? 0.72 : 0.6), (members.length - 1) * step);
        members.forEach((member, k) => {
          const offset = members.length === 1 ? 0 : -span / 2 + (k * span) / (members.length - 1);
          const point = vertical
            ? { x: box.x + W / 2 + offset, y: side === 'b' ? box.y + H : box.y }
            : { x: side === 'r' ? box.x + W : box.x, y: box.y + H / 2 + offset };
          // Bring fan-out ports back to the sloping side of the decision diamond.
          if (diamond && vertical) point.y += (side === 'b' ? -1 : 1) * Math.abs(offset) * H / W;
          if (diamond && !vertical) point.x += (side === 'r' ? -1 : 1) * Math.abs(offset) * W / H;
          if (!ends.has(member.edgeIndex)) ends.set(member.edgeIndex, {});
          ends.get(member.edgeIndex)[member.end] = point;
        });
      }
      return ends;
    }

    /** Control points of the cubic between `a` and `b`, tangent to the rank axis. */
    function segmentControls(a, b, vertical) {
      if (vertical) {
        const k = (b.y - a.y) / 2;
        return [{ x: a.x, y: a.y + k }, { x: b.x, y: b.y - k }];
      }
      const k = (b.x - a.x) / 2;
      return [{ x: a.x + k, y: a.y }, { x: b.x - k, y: b.y }];
    }

    /** Smooth path through `points` with tangents along the rank axis. */
    function smoothPath(points, vertical) {
      let d = `M${points[0].x} ${points[0].y}`;
      for (let i = 1; i < points.length; i += 1) {
        const [c1, c2] = segmentControls(points[i - 1], points[i], vertical);
        d += ` C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${points[i].x} ${points[i].y}`;
      }
      return d;
    }

    /** Candidate label centres on the drawn curve, middle segment and middle of the curve first. */
    function labelCandidates(points, vertical) {
      const segments = [];
      for (let i = 1; i < points.length; i += 1) segments.push([points[i - 1], points[i]]);
      const middle = (segments.length - 1) / 2;
      const ordered = segments
        .map((segment, i) => ({ segment, i }))
        .sort((p, q) => Math.abs(p.i - middle) - Math.abs(q.i - middle));
      const out = [];
      for (const t of [0.5, 0.36, 0.64, 0.24, 0.76]) {
        for (const { segment: [a, b] } of ordered) {
          const [c1, c2] = segmentControls(a, b, vertical);
          const u = 1 - t;
          out.push({
            x: u * u * u * a.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * b.x,
            y: u * u * u * a.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * b.y,
          });
        }
      }
      return out;
    }

    function overlaps(r, list) {
      return list.some((o) => r.x < o.x + o.w && r.x + r.w > o.x && r.y < o.y + o.h && r.y + r.h > o.y);
    }

    function GraphView({ graph, layout, selectedId, onSelect, zoom, focusIds, addedIds, t }) {
      const { pos, routes, NODE_W: W, NODE_H: H } = layout;
      const vertical = layout.orientation !== 'horizontal';
      const [hoverNode, setHoverNode] = useState(null);
      const [hoverEdge, setHoverEdge] = useState(null);
      const [focusedNode, setFocusedNode] = useState(null);
      const ports = useMemo(() => edgePorts(graph, layout), [graph, layout]);

      // What the drawing emphasises: a table highlight wins, then the selection, then the hover.
      const focusNode = selectedId ?? hoverNode;
      const lit = new Set();
      const litEdges = new Set();
      if (focusIds !== null && focusIds.length > 0) {
        for (const id of focusIds) lit.add(id);
        graph.edges.forEach((e, i) => { if (lit.has(e.from) && lit.has(e.to)) litEdges.add(i); });
      } else if (focusNode !== null) {
        lit.add(focusNode);
        graph.edges.forEach((e, i) => {
          if (e.from !== focusNode && e.to !== focusNode) return;
          litEdges.add(i);
          lit.add(e.from);
          lit.add(e.to);
        });
      }
      if (hoverEdge !== null && graph.edges[hoverEdge]) {
        litEdges.add(hoverEdge);
        lit.add(graph.edges[hoverEdge].from);
        lit.add(graph.edges[hoverEdge].to);
      }
      const emphasis = lit.size > 0 || litEdges.size > 0;

      const drawn = graph.edges.map((e, i) => {
        const a = pos.get(e.from);
        const b = pos.get(e.to);
        const end = ports.get(i);
        if (!a || !b) return null;
        if (e.from === e.to) {
          const y = a.y + H / 2, right = a.x + W;
          const diamond = graph.nodes.some(n => n.id === e.from && n.kind === 'decision');
          const x = diamond ? right - 10 * W / H : right;
          return { e, i, points: [{ x, y: y - 10 }, { x: right + 22, y: y - 10 },
            { x: right + 22, y: y + 10 }, { x, y: y + 10 }] };
        }
        if (!end?.from || !end?.to) return null;
        return { e, i, points: [end.from, ...(routes.get(i) ?? []), end.to] };
      });

      // Labels: emphasised edges first and always shown; the rest only where they fit without
      // covering a node or another label (the full text stays available as a tooltip).
      const blocked = [];
      for (const [, box] of pos) blocked.push({ x: box.x - 4, y: box.y - 3, w: W + 8, h: H + 6 });
      const labels = new Map();
      const order = drawn.filter(Boolean).sort((p, q) => Number(litEdges.has(q.i)) - Number(litEdges.has(p.i)));
      for (const item of order) {
        const text = [item.e.label, item.e.state].filter(Boolean).join(' → ');
        if (text === '') continue;
        const forced = litEdges.has(item.i);
        if (emphasis && !forced) continue;
        const fontSize = 10;
        const width = Math.min(forced ? 190 : 150, textWidth(text, fontSize) + 14);
        const height = 17;
        let chosen = null;
        const candidates = labelCandidates(item.points, vertical);
        for (const c of candidates) {
          const rect = { x: c.x - width / 2, y: c.y - height / 2, w: width, h: height };
          if (!overlaps(rect, blocked)) { chosen = rect; break; }
        }
        if (chosen === null && forced) {
          const c = candidates[0];
          chosen = { x: c.x - width / 2, y: c.y - height / 2, w: width, h: height };
        }
        if (chosen === null) continue;
        blocked.push({ x: chosen.x - 3, y: chosen.y - 2, w: chosen.w + 6, h: chosen.h + 4 });
        labels.set(item.i, { rect: chosen, text: fitText(text, fontSize, width - 12), forced });
      }

      const edgeLayer = drawn.map((item) => {
        if (item === null) return null;
        const { e, i, points } = item;
        const kind = EDGE_COLOR[e.kind] ? e.kind : 'flow';
        const stroke = EDGE_COLOR[kind];
        const on = litEdges.has(i);
        const d = smoothPath(points, vertical);
        return h('g', {
          key: `e${i}`, className: 'bf-edge', opacity: emphasis && !on ? 0.16 : 1,
          style: { opacity: emphasis && !on ? 0.16 : 1 },
          onMouseEnter: () => setHoverEdge(i), onMouseLeave: () => setHoverEdge(null),
        },
          h('title', null, [e.label, e.state].filter(Boolean).join(' → ')
            || t(`edge${kind[0].toUpperCase()}${kind.slice(1)}`)),
          h('path', { d, fill: 'none', stroke: 'transparent', strokeWidth: 12 }),
          h('path', {
            // The CSS `d` mirrors the attribute so a re-layout can morph the curve (Chromium).
            d, style: { d: `path('${d}')` }, fill: 'none', stroke, strokeWidth: on ? 2.2 : 1.4, strokeLinecap: 'round',
            markerEnd: `url(#bf-arrow-${kind})`, opacity: on ? 1 : 0.78,
            strokeDasharray: kind === 'auth' ? '5 4' : undefined,
          }));
      });

      const labelLayer = [...labels.entries()].map(([i, { rect, text, forced }]) => {
        const kind = EDGE_COLOR[graph.edges[i].kind] ? graph.edges[i].kind : 'flow';
        return h('g', { key: `l${i}`, className: 'bf-edge-label', pointerEvents: 'none' },
          h('rect', {
            x: rect.x, y: rect.y, width: rect.w, height: rect.h, rx: rect.h / 2,
            fill: 'var(--dsw-alias-bg-base, #fff)',
            stroke: EDGE_COLOR[kind], strokeOpacity: forced ? 0.7 : 0.32, strokeWidth: 1,
          }),
          h('text', {
            x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 + 3.5, fontSize: 10, textAnchor: 'middle',
            fill: forced ? 'var(--dsw-alias-label-primary, #1f2328)' : 'var(--dsw-alias-label-secondary, #57606a)',
          }, text));
      });

      const nodeLayer = graph.nodes.map((n) => {
        const p = pos.get(n.id);
        if (!p) return null;
        const kind = KIND_COLOR[n.kind] ? n.kind : 'process';
        const color = KIND_COLOR[kind];
        const selected = n.id === selectedId;
        const hovered = n.id === hoverNode;
        const focused = focusIds !== null && focusIds.includes(n.id);
        const dim = emphasis && !lit.has(n.id);
        const tableCount = tablesOf(n).length;
        const transition = n.before || n.after ? (n.before || '…') + ' → ' + (n.after || '…') : '';
        const sub = transition || n.summary || kindLabel(kind, t);
        const caption = [n.actor || kindLabel(kind, t), t(n.confidence || 'unchecked')].join(' · ');
        return h('g', {
          key: n.id, className: 'bf-node', 'data-id': n.id,
          // Attribute for exported files, style for the browser: a CSS transform can transition.
          transform: `translate(${p.x},${p.y})`,
          opacity: dim ? 0.32 : 1,
          style: { cursor: 'pointer', transform: `translate(${p.x}px, ${p.y}px)`, opacity: dim ? 0.32 : 1 },
          onClick: (event) => { event.stopPropagation(); onSelect(n.id); },
          tabIndex: 0,
          role: 'button',
          'aria-label': `${n.name}, ${kindLabel(kind, t)}${n.summary ? `, ${n.summary}` : ''}`,
          'aria-pressed': selected,
          onKeyDown: (event) => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            onSelect(selected ? null : n.id);
          },
          onFocus: () => setFocusedNode(n.id),
          onBlur: () => setFocusedNode((current) => (current === n.id ? null : current)),
          onMouseEnter: () => setHoverNode(n.id),
          onMouseLeave: () => setHoverNode(null),
        },
          h('title', null, `${n.name}${n.summary ? `\n${n.summary}` : ''}`),
          focusedNode === n.id ? h('rect', {
            className: 'bf-focus-ring', x: -5, y: -5, width: W + 10, height: H + 10, rx: 16, fill: 'none',
            stroke: ACCENT, strokeWidth: 2,
          }) : null,
          addedIds?.has(n.id) ? h('rect', {
            x: -3, y: -3, width: W + 6, height: H + 6, rx: 14, fill: 'none',
            stroke: KIND_COLOR.entry, strokeWidth: 1.6, strokeDasharray: '5 4',
          }, h('title', null, t('diffNewNode'))) : null,
          selected || focused ? h('rect', {
            x: -4, y: -4, width: W + 8, height: H + 8, rx: 15, fill: 'none',
            stroke: selected ? ACCENT : KIND_COLOR.data, strokeOpacity: 0.28, strokeWidth: 4,
          }) : null,
          kind === 'decision' ? h('g', null,
            h('polygon', { points: `0,${H/2} ${W/2},0 ${W},${H/2} ${W/2},${H}`,
              fill: 'var(--dsw-alias-bg-layer-2, #fff)', stroke: selected ? ACCENT : color, strokeWidth: 1.6 }),
            h('text', { x: W / 2, y: H / 2 + 4, textAnchor: 'middle', fontSize: 12, fontWeight: 600,
              fill: KIND_TEXT.decision }, fitText(n.name, 12, W * .72))) : h('g', null,
          h('rect', {
            width: W, height: H, rx: 12,
            fill: 'var(--dsw-alias-bg-layer-2, #fff)',
            stroke: selected ? ACCENT : focused ? KIND_COLOR.data : hovered ? color
              : 'var(--dsw-alias-border-l2, rgba(0,0,0,.14))',
            strokeWidth: selected ? 2 : 1.2,
            filter: 'url(#bf-soft)',
          }),
          h('rect', { x: 12, y: 12, width: 24, height: 24, rx: 7, fill: color, fillOpacity: 0.13 }),
          h('path', {
            d: KIND_GLYPH[kind], transform: 'translate(16,16)', fill: 'none', stroke: color,
            strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round',
          }),
          h('text', {
            x: 46, y: 24, fontSize: 12.5, fontWeight: 600,
            fill: 'var(--dsw-alias-label-primary, #1f2328)',
          }, fitText(n.name, 12.5, W - 58)),
          h('text', {
            x: 46, y: 41, fontSize: 10.5,
            fill: 'var(--dsw-alias-label-secondary, #57606a)',
          }, fitText(sub, 10.5, W - 58)),
          h('text', { x: 46, y: 59, fontSize: 9.5, fontWeight: 600, fill: KIND_TEXT[kind] }, fitText(caption, 9.5, W - 90))),
          tableCount === 0 ? null : h('g', { transform: `translate(${W - 12},0)` },
            h('title', null, t('tableCount', { n: tableCount })),
            h('path', {
              d: TABLE_GLYPH, transform: `translate(${-14 - textWidth(String(tableCount), 9.5) - 3},49) scale(.8)`,
              fill: 'none', stroke: KIND_COLOR.data, strokeWidth: 1.5, strokeLinejoin: 'round',
            }),
            h('text', {
              x: 0, y: 59, fontSize: 9.5, fontWeight: 600, textAnchor: 'end', fill: KIND_TEXT.data,
            }, String(tableCount))));
      });

      return h('svg', {
        className: 'bf-svg',
        width: layout.width * zoom,
        height: layout.height * zoom,
        viewBox: `0 0 ${layout.width} ${layout.height}`,
        role: 'img',
        onClick: () => onSelect(null),
      },
        h('defs', null,
          Object.entries(EDGE_COLOR).map(([kind, color]) => h('marker', {
            key: kind, id: `bf-arrow-${kind}`, viewBox: '0 0 10 10', refX: 8.6, refY: 5,
            markerWidth: 7, markerHeight: 7, markerUnits: 'userSpaceOnUse', orient: 'auto-start-reverse',
          }, h('path', { d: 'M0 1L9 5L0 9z', fill: color }))),
          h('filter', { id: 'bf-soft', x: '-20%', y: '-30%', width: '140%', height: '170%' },
            h('feDropShadow', { dx: 0, dy: 1, stdDeviation: 1.8, floodOpacity: 0.1 }))),
        h('g', { transform: 'translate(8,8)' }, edgeLayer, nodeLayer, labelLayer));
    }

    const ACCESS_KEY = { read: 'tableRead', write: 'tableWrite', readwrite: 'tableReadWrite' };

    /**
     * Tables a node reads or writes. `foundIn: null` marks a name the Host did not find in any
     * related file (model inference); `undefined` comes from records saved before the check.
     */
    function TablesSection({ node, usage, focusTable, setFocusTable, known, t }) {
      const tables = tablesOf(node);
      if (!known) return h('div', { className: 'bf-tables-note' }, t('tablesMissing'));
      if (tables.length === 0) {
        return node.kind === 'data' ? h('div', { className: 'bf-tables-note' }, t('tablesNone')) : null;
      }
      return h('div', { className: 'bf-tables' },
        h('div', { className: 'bf-section-label' }, t('tables'),
          h('span', { className: 'bf-section-count' }, String(tables.length))),
        tables.map((table) => {
          const key = table.name.toLowerCase();
          const others = (usage.get(key) ?? []).filter((id) => id !== node.id);
          const active = focusTable === key;
          const access = ACCESS_KEY[table.access];
          const inferred = table.foundIn === null;
          const unchecked = table.unchecked || table.accessUnchecked;
          const operations = table.operations ?? (table.evidence ? { [table.operation]: table.evidence } : {});
          const operationHint = Object.entries(operations).filter(([key, hit]) => ACCESS_KEY[key] && hit?.file)
            .map(([key, hit]) => t('tableOperationEvidence', { operation: t(ACCESS_KEY[key]), file: hit.file, line: hit.line }))
            .join('\n');
          return h('div', { key, className: `bf-table${active ? ' is-active' : ''}` },
            h('div', { className: 'bf-table-row' },
              h('span', { className: 'bf-table-icon' }, h(Icon, { d: TABLE_GLYPH, size: 13 })),
              h('span', {
                className: 'bf-table-name',
                title: typeof table.foundIn === 'string' ? t('tableFoundIn', { file: table.foundIn }) : table.name,
              }, table.name),
              inferred || unchecked ? h('span', {
                className: 'bf-table-inferred',
                title: t(unchecked ? 'tableUncheckedHint' : 'tableUnverified'),
              }, t(unchecked ? 'tableUnchecked' : 'tableInferred')) : null,
              access === undefined ? null : h('span', {
                className: `bf-access bf-access-${table.access}`,
                title: operationHint || undefined,
              }, t(access)),
              table.accessMismatch ? h('span', { className: 'bf-table-inferred', title: t('tableAccessMismatch') }, t('tableAccessMismatch')) : null,
              others.length === 0 ? null : h('button', {
                className: `bf-table-share${active ? ' is-on' : ''}`,
                title: active ? t('tableFocusClear') : t('tableSharedHint', { n: others.length }),
                'aria-pressed': active,
                onClick: (event) => { event.stopPropagation(); setFocusTable(active ? null : key); },
              }, t('tableShared', { n: others.length }))),
            table.note ? h('div', { className: 'bf-table-note' }, table.note) : null);
        }));
    }

    function ConfirmDialog({ title, body, confirmLabel, cancelLabel, busy, exiting, onConfirm, onCancel, primary, returnFocus }) {
      const cancelRef = useRef(null);
      const confirmRef = useRef(null);
      const close = useRef(null);
      close.current = !busy && !exiting ? onCancel : null;
      useEffect(() => {
        const previous = returnFocus ?? document.activeElement;
        cancelRef.current?.focus();
        const onKey = event => {
          if (event.key === 'Escape') {
            event.stopPropagation();
            close.current?.();
          } else if (event.key === 'Tab') {
            event.preventDefault();
            const [first, last] = [cancelRef.current, confirmRef.current];
            if (document.activeElement === first) last?.focus();
            else if (document.activeElement === last || !event.shiftKey) first?.focus();
            else last?.focus();
          }
        };
        window.addEventListener('keydown', onKey, true);
        return () => {
          window.removeEventListener('keydown', onKey, true);
          if (previous?.isConnected) previous.focus?.();
        };
      }, []);
      return h('div', {
        className: `bf-overlay${exiting ? ' dshp-exit-fade' : ''}`,
        onClick: (event) => event.stopPropagation(),
        onMouseDown: (event) => { if (event.target === event.currentTarget && !busy) onCancel(); },
      },
        h('div', { className: `bf-dialog${exiting ? ' dshp-exit-pop' : ''}`, role: 'alertdialog', 'aria-modal': 'true', 'aria-label': title },
          h('div', { className: 'bf-dialog-title' }, title),
          h('div', { className: 'bf-dialog-body' }, body),
          h('div', { className: 'bf-dialog-foot' },
            h('button', { className: 'bf-btn', ref: cancelRef, onClick: onCancel, disabled: busy }, cancelLabel),
            h('button', { className: primary ? 'bf-btn bf-btn-primary' : 'bf-btn bf-btn-danger', ref: confirmRef, onClick: onConfirm, disabled: busy }, confirmLabel))));
    }

    function HistoryDrawer({ entries, loading, error, currentId, currentProject, onPick, onAskDelete, onClose, onCompare, comparable, exiting, t }) {
      const [query, setQuery] = useState('');
      const [collapsed, setCollapsed] = useState(() => new Set());
      const needle = query.trim().toLowerCase();
      const groups = useMemo(() => {
        const byPath = new Map();
        for (const entry of entries) {
          const text = `${entry.business || ''} ${entry.graph?.business || ''} ${entry.projectPath}`.toLowerCase();
          if (needle !== '' && !text.includes(needle)) continue;
          if (!byPath.has(entry.projectPath)) byPath.set(entry.projectPath, []);
          byPath.get(entry.projectPath).push(entry);
        }
        return [...byPath.entries()]
          .map(([path, list]) => ({ path, list: sortHistory(list), latest: Math.max(...list.map((e) => e.at ?? 0)) }))
          .sort((a, b) => (a.path === currentProject ? -1 : b.path === currentProject ? 1 : b.latest - a.latest));
      }, [entries, needle, currentProject]);
      const toggle = (path) => setCollapsed((prev) => {
        const next = new Set(prev);
        if (next.has(path)) next.delete(path);
        else next.add(path);
        return next;
      });
      return h('aside', {
        className: `bf-drawer${exiting ? ' dshp-exit-drawer' : ''}`, role: 'dialog', 'aria-label': t('history'),
        onClick: (event) => event.stopPropagation(),
      },
        h('div', { className: 'bf-drawer-head' },
          h('span', { className: 'bf-drawer-title' }, h(Icon, { d: ICON.history }), t('history')),
          h('span', { className: 'bf-count' }, t('historyCount', { n: entries.length, p: new Set(entries.map((e) => e.projectPath)).size })),
          h('span', { style: { flex: 1 } }),
          h('button', { className: 'bf-icon-btn', onClick: onClose, title: t('close'), 'aria-label': t('close') }, '×')),
        h('div', { className: 'bf-drawer-search' },
          h(Icon, { d: ICON.search, size: 13 }),
          h('input', {
            value: query, placeholder: t('historySearch'), 'aria-label': t('historySearch'),
            onChange: (event) => setQuery(event.target.value),
          })),
        h('div', { className: 'bf-drawer-list' },
          loading ? h('div', { className: 'bf-pop-empty' }, t('historyLoading')) : null,
          error ? h('div', { className: 'bf-error' }, error) : null,
          !loading && groups.length === 0
            ? h('div', { className: 'bf-pop-empty' }, entries.length === 0 ? t('historyEmpty') : t('historyNoMatch'))
            : null,
          groups.map((group) => {
            const isCollapsed = collapsed.has(group.path) && needle === '';
            return h('section', { key: group.path, className: `bf-group${group.path === currentProject ? ' is-current' : ''}` },
              h('div', { className: 'bf-group-head' },
                h('button', { className: 'bf-group-toggle', onClick: () => toggle(group.path), 'aria-expanded': !isCollapsed },
                  h('span', { className: `bf-chev${isCollapsed ? '' : ' is-open'}` }, h(Icon, { d: ICON.chevron, size: 12 })),
                  h(Icon, { d: ICON.folder, size: 14 }),
                  h('span', { className: 'bf-group-main' },
                    h('span', { className: 'bf-group-name' }, folderName(group.path)),
                    h('span', { className: 'bf-group-path', title: group.path }, group.path)),
                  h('span', { className: 'bf-group-count' }, String(group.list.length))),
                h('button', {
                  className: 'bf-icon-btn bf-icon-danger', title: t('historyDeleteProject'), 'aria-label': t('historyDeleteProject'),
                  onClick: () => onAskDelete({ kind: 'project', projectPath: group.path, count: group.list.length }),
                }, h(Icon, { d: ICON.trash, size: 13 }))),
              isCollapsed ? null : h('div', { className: 'bf-group-list' },
                group.list.map((entry) => h('div', {
                  key: entry.id,
                  className: `bf-hist-row${entry.id === currentId ? ' is-active' : ''}`,
                  role: 'button', tabIndex: 0,
                  onClick: () => onPick(entry),
                  onKeyDown: event => {
                    if (event.target !== event.currentTarget || !['Enter', ' '].includes(event.key)) return;
                    event.preventDefault();
                    onPick(entry);
                  },
                },
                  h('div', { className: 'bf-hist-main' },
                    h('div', { className: 'bf-hist-title' }, entry.business || entry.graph.business || folderName(entry.projectPath)),
                    h('div', { className: 'bf-hist-meta' },
                      `${formatWhen(entry.at)} · ${entry.graph.nodes.length} ${t('nodes')} · ${entry.graph.edges.length} ${t('edges')}`)),
                  comparable(entry) ? h('button', {
                    className: 'bf-btn bf-btn-ghost bf-btn-sm', title: t('diffCompareHint'),
                    onClick: (event) => { event.stopPropagation(); onCompare(entry); },
                  }, t('diffCompare')) : null,
                  h('button', {
                    className: 'bf-icon-btn bf-icon-danger', title: t('historyDelete'), 'aria-label': t('historyDelete'),
                    onClick: (event) => { event.stopPropagation(); onAskDelete({ kind: 'entry', id: entry.id, title: entry.business || entry.graph.business }); },
                  }, h(Icon, { d: ICON.trash, size: 13 }))))));
          })),
        h('div', { className: 'bf-drawer-foot' },
          h('span', null, t('historyHint')),
          entries.length === 0 ? null : h('button', {
            className: 'bf-btn bf-btn-ghost bf-btn-sm bf-text-danger',
            onClick: () => onAskDelete({ kind: 'all', count: entries.length }),
          }, t('historyClear'))));
    }

    // ------------------------------------------------------------------------------------------
    // Page state that outlives the component: switching to another sidebar panel unmounts the page,
    // and an analysis that is still running must land (and the typed text stay) when it comes back.
    // Module scope = one per loaded client, i.e. per window.
    // ------------------------------------------------------------------------------------------

    const PAGE_STATE = new Map();
    const PAGE_LISTENERS = new Map();

    function setPageState(key, value) {
      const previous = PAGE_STATE.get(key);
      const next = typeof value === 'function' ? value(previous) : value;
      if (Object.is(previous, next)) return;
      PAGE_STATE.set(key, next);
      for (const listener of PAGE_LISTENERS.get(key) ?? []) listener();
    }

    function flowStateKey(projectPath) {
      return 'flow:' + JSON.stringify(projectPath || '');
    }

    const recentProjects = new Set();
    const PROJECT_CACHE_LIMIT = 8;

    // Trim reconstructible state only. A live request or unsaved draft is
    // pinned even if that temporarily exceeds the cache target.
    function rememberProject(path) {
      if (!path) return;
      recentProjects.delete(path);
      recentProjects.add(path);
      for (const old of recentProjects) {
        if (recentProjects.size <= PROJECT_CACHE_LIMIT) break;
        if (old === path) continue;
        const flow = flowStateKey(old) + ':';
        const map = moduleStateKey(old);
        const read = key => PAGE_STATE.get(flow + key);
        if (read('busy') || read('requirement') || read('prompt') || read('error')
          || read('parents')?.some(p => p.requirement || p.prompt)
          || PAGE_STATE.get(map + ':job') || PAGE_STATE.get(map + ':result')?.error) continue;
        for (const key of PAGE_STATE.keys()) {
          if (!key.startsWith(flow) && key !== map && !key.startsWith(map + ':')) continue;
          if (PAGE_LISTENERS.has(key) || (key === flow + 'business' && read('business'))) continue;
          PAGE_STATE.delete(key);
        }
        previewBridge.sessions.delete(old);
        recentProjects.delete(old);
      }
    }

    function setFlowState(projectPath, values) {
      const prefix = flowStateKey(projectPath) + ':';
      for (const [key, value] of Object.entries(values)) setPageState(prefix + key, value);
    }

    function flowRef(projectPath, name, initial) {
      const key = flowStateKey(projectPath) + ':ref:' + name;
      if (!PAGE_STATE.has(key)) PAGE_STATE.set(key, { current: initial });
      return PAGE_STATE.get(key);
    }

    function moduleStateKey(projectPath) {
      return 'mm:' + JSON.stringify(projectPath || '');
    }

    // The request belongs to the project. Only the mounted panel may load the
    // published map, once the host has also finished any pending draft save.
    async function runModuleJob(cacheKey, kind, args, { mapId, scope }, post) {
      if (PAGE_STATE.get(cacheKey + ':job')) return;
      const controller = new AbortController();
      setPageState(cacheKey + ':job', { action: kind, mapId, startedAt: Date.now(), controller });
      const result = { mapId };
      try {
        const response = await post(kind, { ...args, confirmedScope: scope }, controller.signal);
        if (response.status === 'completed') {
          setPageState(cacheKey + ':' + mapId + ':settings', false);
          result.resetExpansion = kind === 'generate';
        }
      } catch (error) {
        if (!controller.signal.aborted) result.error = error.message;
        if (kind === 'generate') result.instruction = args.instruction;
      } finally {
        setPageState(cacheKey + ':result', result);
        setPageState(cacheKey + ':job', null);
        markProjectsChanged();
      }
    }

    function markProjectsChanged() {
      setPageState('projectsVersion', (PAGE_STATE.get('projectsVersion') ?? 0) + 1);
    }

    function beginFlowRun(projectPath, kind) {
      const operation = flowRef(projectPath, 'operation', 0);
      operation.current++;
      const token = operation.current;
      const control = flowRef(projectPath, 'runControl', null);
      control.current?.abort();
      const controller = new AbortController();
      control.current = controller;
      setFlowState(projectPath, {
        busy: kind, busySince: Date.now(), error: '', errorDetail: '', errorRetry: null,
      });
      return { controller, token };
    }

    function flowRunCurrent(projectPath, token) {
      return flowRef(projectPath, 'operation', 0).current === token;
    }

    function finishFlowRun(projectPath, token, controller) {
      if (!flowRunCurrent(projectPath, token)) return;
      const control = flowRef(projectPath, 'runControl', null);
      if (control.current === controller) control.current = null;
      setFlowState(projectPath, { busy: '' });
    }

    /** useState whose value lives in PAGE_STATE; writes after unmount are kept for the next mount. */
    function usePersisted(key, initial) {
      if (!PAGE_STATE.has(key)) PAGE_STATE.set(key, initial);
      const subscribe = useCallback(listener => {
        const group = PAGE_LISTENERS.get(key) ?? new Set();
        PAGE_LISTENERS.set(key, group);
        group.add(listener);
        return () => {
          group.delete(listener);
          if (group.size === 0) PAGE_LISTENERS.delete(key);
        };
      }, [key]);
      const value = React.useSyncExternalStore(subscribe, () => PAGE_STATE.get(key));
      const set = useCallback(next => setPageState(key, next), [key]);
      return [value, set];
    }

    // ------------------------------------------------------------------------------------------
    // Mirror Page Preview's mapped-page selection for early feedback. Only a
    // successful openMappedPage can authorize and launch the project.
    function previewDirectory(catalog) {
      const files = new Map();
      for (const app of catalog.apps) {
        for (const page of app.pages) {
          const file = [app.root, page.file].join('/').split('/').filter(p => p && p !== '.').join('/');
          const entry = files.get(file) ?? { apps: new Set(), routes: [] };
          if (!page.layout) {
            entry.apps.add(app);
            if (page.route) entry.routes.push(page.route);
          }
          files.set(file, entry);
        }
      }
      const reasons = new Map();
      for (const [file, { apps, routes }] of files) {
        reasons.set(file, !apps.size ? 'mmPreviewLayout'
          : apps.size > 1 || routes.length > 1 ? 'mmPreviewChoice'
          : routes.some(route => /[:*]/.test(route)) ? 'mmPreviewReasonDynamic' : '');
      }
      return file => reasons.get(file) ?? (catalog.limited ? 'mmPreviewLimited' : 'mmPreviewMissing');
    }

    function previewFailure(key, t) {
      // Never copy a remote error string, diagnostic or arbitrary status into the draft.
      return Object.assign(new Error(t(key)), { previewReason: key });
    }

    function sameWorkspace(cwd, project) {
      if (typeof cwd !== 'string' || !cwd || typeof project !== 'string' || !project) return false;
      const trim = value => /^[a-z]:[\\/]|^\\\\/i.test(value)
        ? value.replaceAll('\\', '/').replace(/\/+$/, '') : value.replace(/\/+$/, '');
      return trim(cwd) === trim(project);
    }

    async function previewSessionMatches(cwd, project, signal) {
      if (sameWorkspace(cwd, project)) return true;
      if (typeof cwd !== 'string' || !cwd) return false;
      // Only resolve the previous session of this project. Its symlink may
      // have changed since the last click, so never cache an alias as proof.
      try {
        const root = await api('/resolve-project', { method: 'POST', body: { projectPath: cwd }, signal });
        return sameWorkspace(root.projectPath, project);
      } catch (error) {
        if (error.status === 400) return false; // The previous directory no longer exists.
        throw error;
      }
    }

    const previewBridge = {
      scope: null,
      active: null,
      sessions: new Map(),
      // Keep just the last catalog, shared by rows and clicks. Browsing must
      // never create a conversation. A click may supply its new session.
      catalog(project, revision, session) {
        const scope = this.scope;
        if (typeof scope?.remote.pagePreview.catalog !== 'function') return null;
        if (!session) {
          const rows = scope.get?.('sessions')?.list?.getSnapshot()?.byId ?? {};
          session = Object.keys(rows).find(id => sameWorkspace(rows[id]?.cwd, project));
        }
        if (!session) return null;
        const last = this.lastCatalog;
        if (last?.project === project && last.revision === revision && last.scope === scope
          && Date.now() - last.at < 15000) return last.result;
        const entry = { scope, project, revision, at: Date.now() };
        this.lastCatalog = entry;
        entry.result = Promise.resolve().then(() => scope.remote.pagePreview.catalog(session)).then(reply => {
          if (!reply.ok || !Array.isArray(reply.value?.apps)) throw new Error('catalog');
          return previewDirectory(reply.value);
        }).catch(error => {
          if (this.lastCatalog === entry) this.lastCatalog = null;
          throw error;
        });
        return entry.result;
      },
      // Keep the navigation alive when this panel yields to the target conversation.
      // Any other navigation cancels the open, including a pending approval.
      async open(project, target, alive, t, revision, onDirectory) {
        const scope = this.scope;
        if (!scope || !target) throw new Error(t('mmPreviewUnavailable'));
        this.active?.abort();
        const controller = new AbortController();
        this.active = controller;
        const { signal } = controller;
        const mounted = scope.sidebarRight.mounted;
        let off;
        let timer;
        let session;
        try {
          const view = await scope.workspaces.create({ path: project });
          if (!alive() || signal.aborted) return;
          const id = view?.id ?? view?.workspaceId;
          if (!id) throw new Error(t('mmPreviewUnavailable'));
          // connectWorkspace can create a new session. Only reuse one this
          // bridge opened, while it still belongs to this exact project.
          const saved = this.sessions.get(project);
          const row = saved && scope.get?.('sessions')?.list?.getSnapshot()?.byId?.[saved];
          const reuse = saved && await previewSessionMatches(row?.cwd, project, signal);
          if (!alive() || signal.aborted) return;
          session = reuse ? saved : await scope.uiWorkspace.connectWorkspace(id);
          if (!alive() || signal.aborted) return;
          if (!session) throw new Error(t('mmPanelTimeout'));
          this.sessions.set(project, session);
          const directory = this.catalog(project, revision, session);
          if (directory) {
            const reasonFor = await directory.catch(() => { throw previewFailure('mmPreviewCatalogFailed', t); });
            if (!alive() || signal.aborted) return;
            onDirectory?.(reasonFor);
            const reason = reasonFor(target.file);
            if (reason) throw previewFailure(reason, t);
          } else if (target.requiresCatalog) {
            throw previewFailure('mmPreviewCatalogFailed', t);
          }
          const ready = new Promise((resolve, reject) => {
            timer = setTimeout(() => reject(new Error(t('mmPanelTimeout'))), 15000);
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
            const initiallyMounted = mounted.getSnapshot();
            let attached = false;
            const changed = () => {
              const current = mounted.getSnapshot();
              if (current === session) { attached = true; resolve(); }
              // Before the target first mounts, the previously visible Session is expected; only a
              // different navigation supersedes this open. After attach, leaving it cancels the RPC.
              else if (attached || (current && current !== initiallyMounted)) controller.abort();
            };
            off = mounted.subscribe(changed);
            scope.uiWorkspace.openSession(session);
            changed();
          });
          await ready;
          clearTimeout(timer);
          signal.throwIfAborted();
          const result = await scope.remote.pagePreview.openMappedPage(session, {
            expectedRealRoot: project, file: target.file, sha256: target.sha256,
          }, signal);
          signal.throwIfAborted();
          if (!result.ok || result.value.status !== 'ok') {
            const status = result.value?.status ?? 'error';
            const reason = new Map([
              ['busy', 'mmPreviewBusy'], ['not_found', 'mmPreviewMissing'], ['stale_page', 'mmPreviewReasonChanged'],
              ['session_busy', 'mmPreviewSessionBusy'], ['panel_unavailable', 'mmPreviewPanel'],
              ['needs_configuration', 'mmPreviewConfig'], ['unsupported', 'mmPreviewUnsupported'],
              ['root_mismatch', 'mmPreviewRoot'], ['needs_selection', 'mmPreviewChoice'],
            ]).get(status);
            throw previewFailure(reason ?? 'mmPreviewFail', t);
          }
        } catch (error) {
          if (signal.aborted) return;
          if (session && mounted.getSnapshot() === session) scope.layout.selectPanel('business-flow');
          throw error;
        } finally {
          clearTimeout(timer);
          off?.();
          if (this.active === controller) this.active = null;
        }
      },
    };

    function moduleNodeKindLabel(node, t) {
      if (node.kind === '__root__') return t('mmRootSystem');
      if (node.tags?.includes('middleware')) return t('mmTagMiddleware');
      return t({ module: 'mmKindModule', page: 'mmKindPage', feature: 'mmKindFeature', api_summary: 'mmKindApiSummary' }[node.kind] || 'mmKindFeature');
    }

    function moduleVisualKind(node) {
      if (node.kind === '__root__') return 'root';
      if (node.kind === 'api_summary') return 'api_summary';
      if (node.tags?.includes('middleware')) return 'middleware';
      if (node.kind === 'module') return 'module';
      if (node.kind === 'page') return 'page';
      return 'feature';
    }

    const MM_HEX = {
      root: '#2563eb',
      module: '#2563eb',
      middleware: '#6e56cf',
      page: '#1e8e5e',
      feature: '#0e8388',
      api_summary: '#b07a14',
    };
    const MM_COLOR = {
      root: 'var(--bf-accent, #2563eb)',
      module: 'var(--bf-process, #2563eb)',
      middleware: 'var(--bf-external, #6e56cf)',
      page: 'var(--bf-entry, #1e8e5e)',
      feature: 'var(--bf-end, #0e8388)',
      api_summary: 'var(--bf-data, #b07a14)',
    };
    const MM_TEXT = Object.fromEntries(
      Object.keys(MM_COLOR).map((kind) => [kind, `color-mix(in srgb, ${MM_COLOR[kind]} 78%, var(--bf-ink))`]),
    );
    const MM_GLYPH = {
      root: 'M2.5 5.2L8 2.4l5.5 2.8L8 8 2.5 5.2z M2.5 8.5L8 11.3l5.5-2.8 M2.5 11.3L8 14l5.5-2.7',
      module: 'M2.5 3h4.6v4.6H2.5z M8.9 3h4.6v4.6H8.9z M2.5 9.4h4.6V14H2.5z M8.9 9.4h4.6V14H8.9z',
      middleware: 'M3 4.5h3.5v7H3z M9.5 4.5H13v7H9.5z M6.5 6.8h3 M6.5 9.2h3',
      page: 'M2.5 3.2h11a1 1 0 0 1 1 1v7.6a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1V4.2a1 1 0 0 1 1-1z M1.5 6h13 M5.2 6v6.8',
      feature: 'M8 2.3l4.8 2.7v6L8 13.7 3.2 11V5z M8 8V13.7 M8 8l4.8-3 M8 8L3.2 5',
      api_summary: 'M3 4.2c0-.9 2.2-1.6 5-1.6s5 .7 5 1.6v7.6c0 .9-2.2 1.6-5 1.6s-5-.7-5-1.6z M3 4.2c0 .9 2.2 1.6 5 1.6s5-.7 5-1.6 M3 8c0 .9 2.2 1.6 5 1.6s5-.7 5-1.6',
    };

    const MM_NODE_W = 240;
    const MM_NODE_H = 74;
    const MM_RANK_GAP = 88;
    const MM_SIBLING_GAP = 14;
    const MM_GROUP_GAP = 22;
    const MM_PAD = 32;

    function splitFilePath(file) {
      const text = String(file || '');
      const idx = Math.max(text.lastIndexOf('/'), text.lastIndexOf('\\'));
      return idx < 0 ? { dir: '', base: text } : { dir: text.slice(0, idx), base: text.slice(idx + 1) };
    }

    /** Compute a tidy left-to-right hierarchical tree layout for visible module-map nodes. */
    function layoutModuleTree(rootNode, getChildren, isExpanded) {
      const pos = new Map();
      const edges = [];
      const visible = [];
      const subHeight = new Map();
      const visited = new Set();

      const measure = (node, depth) => {
        if (visited.has(node.id)) return MM_NODE_H;
        visited.add(node.id);
        const kids = isExpanded(node, depth) ? getChildren(node.id) : [];
        if (kids.length === 0) {
          subHeight.set(node.id, MM_NODE_H);
          return MM_NODE_H;
        }
        const gap = depth === 0 ? MM_GROUP_GAP : MM_SIBLING_GAP;
        let total = 0;
        kids.forEach((child, idx) => {
          if (idx > 0) total += gap;
          total += measure(child, depth + 1);
        });
        const height = Math.max(MM_NODE_H, total);
        subHeight.set(node.id, height);
        return height;
      };

      const totalH = measure(rootNode, 0);
      const placed = new Set();
      let maxDepth = 0;

      const place = (node, depth, topY) => {
        if (placed.has(node.id)) return;
        placed.add(node.id);
        if (depth > maxDepth) maxDepth = depth;
        const height = subHeight.get(node.id) ?? MM_NODE_H;
        const x = MM_PAD + depth * (MM_NODE_W + MM_RANK_GAP);
        const y = topY + (height - MM_NODE_H) / 2;
        pos.set(node.id, { x, y, depth });
        visible.push(node);
        const kids = isExpanded(node, depth) ? getChildren(node.id) : [];
        if (kids.length === 0) return;
        const gap = depth === 0 ? MM_GROUP_GAP : MM_SIBLING_GAP;
        let childrenSpan = 0;
        kids.forEach((child, idx) => {
          if (idx > 0) childrenSpan += gap;
          childrenSpan += subHeight.get(child.id) ?? MM_NODE_H;
        });
        let cursor = topY + (height - childrenSpan) / 2;
        for (const child of kids) {
          edges.push({ from: node.id, to: child.id, kind: moduleVisualKind(child) });
          place(child, depth + 1, cursor);
          cursor += (subHeight.get(child.id) ?? MM_NODE_H) + gap;
        }
      };

      place(rootNode, 0, MM_PAD);
      const width = MM_PAD * 2 + (maxDepth + 1) * MM_NODE_W + maxDepth * MM_RANK_GAP + 24;
      const height = Math.max(MM_NODE_H + MM_PAD * 2, totalH + MM_PAD * 2);
      return { pos, edges, visible, width, height, NODE_W: MM_NODE_W, NODE_H: MM_NODE_H };
    }

    function moduleMapToMermaid(rootNode, layout, nodeLabel, t) {
      const ids = new Map(layout.visible.map((node, idx) => [node.id, `m${idx + 1}`]));
      const esc = (value) => String(value ?? '').replace(/"/g, '#quot;').replace(/[\r\n]+/g, ' ');
      const lines = ['flowchart LR'];
      for (const node of layout.visible) {
        const vkind = moduleVisualKind(node);
        lines.push(`  ${ids.get(node.id)}["${esc(nodeLabel(node))}<br/><small>${esc(moduleNodeKindLabel(node, t))}</small>"]:::${vkind}`);
      }
      for (const edge of layout.edges) {
        const from = ids.get(edge.from);
        const to = ids.get(edge.to);
        if (from && to) lines.push(`  ${from} --> ${to}`);
      }
      for (const [kind, hex] of Object.entries(MM_HEX)) {
        lines.push(`  classDef ${kind} stroke:${hex},stroke-width:1.5px`);
      }
      return `${lines.join('\n')}\n`;
    }

    function ModuleGraphView({
      rootNode, layout, childrenByParent, expandedSet, query, matchedIds,
      selectedNodeId, onSelect, onToggleExpand, onFocusNode, nodeLabel, zoom, t,
    }) {
      const { pos, edges, visible, NODE_W: W, NODE_H: H } = layout;
      const [hoverId, setHoverId] = useState(null);
      const [focusedKey, setFocusedKey] = useState(null);
      const parentMap = useMemo(() => {
        const map = new Map();
        for (const edge of edges) map.set(edge.to, edge.from);
        return map;
      }, [edges]);

      const activeId = selectedNodeId ?? hoverId;
      const litNodes = useMemo(() => {
        const set = new Set();
        if (query !== '' && matchedIds.size > 0) {
          for (const id of matchedIds) {
            let cursor = id;
            while (cursor && !set.has(cursor)) {
              set.add(cursor);
              cursor = parentMap.get(cursor);
            }
          }
          return set;
        }
        if (!activeId || !pos.has(activeId)) return set;
        let cursor = activeId;
        while (cursor && !set.has(cursor)) {
          set.add(cursor);
          cursor = parentMap.get(cursor);
        }
        const byFrom = new Map();
        for (const edge of edges) {
          if (!byFrom.has(edge.from)) byFrom.set(edge.from, []);
          byFrom.get(edge.from).push(edge.to);
        }
        const queue = [activeId];
        while (queue.length > 0) {
          const cur = queue.shift();
          for (const childId of (byFrom.get(cur) ?? [])) {
            if (!set.has(childId)) {
              set.add(childId);
              queue.push(childId);
            }
          }
        }
        return set;
      }, [activeId, edges, parentMap, pos, query, matchedIds]);

      const hasEmphasis = litNodes.size > 0;

      const edgeLayer = edges.map((edge, idx) => {
        const a = pos.get(edge.from);
        const b = pos.get(edge.to);
        if (!a || !b) return null;
        const fromHasPill = edge.from !== rootNode.id && (childrenByParent.get(edge.from)?.length ?? 0) > 0;
        const startX = a.x + W + (fromHasPill ? 14 : 0);
        const startY = a.y + H / 2;
        const endX = b.x;
        const endY = b.y + H / 2;
        const midX = startX + (endX - startX) * 0.5;
        const d = `M${startX} ${startY} C ${midX} ${startY}, ${midX} ${endY}, ${endX} ${endY}`;
        const on = litNodes.has(edge.from) && litNodes.has(edge.to);
        const stroke = on ? MM_COLOR[edge.kind] : 'var(--bf-edge-flow, #8b949e)';
        return h('path', {
          key: `me-${idx}`,
          className: 'bf-mm-edge',
          d,
          fill: 'none',
          stroke,
          strokeWidth: on ? 2 : 1.35,
          strokeLinecap: 'round',
          opacity: hasEmphasis && !on ? 0.18 : on ? 0.92 : 0.46,
        });
      });

      const nodeLayer = visible.map((node) => {
        const box = pos.get(node.id);
        if (!box) return null;
        const isRoot = node.id === rootNode.id;
        const isSyntheticRoot = node.kind === '__root__';
        const vkind = moduleVisualKind(node);
        const color = MM_COLOR[vkind];
        const textColor = MM_TEXT[vkind];
        const kids = childrenByParent.get(node.id) ?? [];
        const hasKids = kids.length > 0 && !isRoot;
        const isExpanded = query !== '' || expandedSet.has(node.id);
        const selected = !isSyntheticRoot && node.id === selectedNodeId;
        const hovered = node.id === hoverId;
        const matched = query !== '' && matchedIds.has(node.id);
        const dim = hasEmphasis && !litNodes.has(node.id);
        const labelText = nodeLabel(node);
        const kindTag = moduleNodeKindLabel(node, t);
        const tagW = Math.max(30, Math.ceil(textWidth(kindTag, 9.5) + 12));
        const subText = node.summary || kindTag;
        const countParts = [];
        if (!isSyntheticRoot && kids.length > 0) countParts.push(t('mmChildCount', { n: kids.length }));
        const fCount = typeof node.fileCount === 'number' ? node.fileCount : node.evidenceCount;
        if (node.ui?.pageCount) countParts.unshift(t('mmFrontPages', { n: node.ui.pageCount }));
        if (!isSyntheticRoot && fCount > 0) countParts.push(t('mmFileCount', { n: fCount }));
        const metaText = isSyntheticRoot ? kindTag : countParts.join(' · ');
        const pillText = isExpanded ? '−' : `+${kids.length}`;
        const pillW = isExpanded ? 20 : Math.max(24, 12 + String(kids.length).length * 7);

        return h('g', {
          key: node.id,
          className: 'bf-node',
          'data-id': node.id,
          transform: `translate(${box.x},${box.y})`,
          opacity: dim ? 0.36 : 1,
          style: { cursor: isSyntheticRoot ? 'default' : 'pointer', transform: `translate(${box.x}px, ${box.y}px)`, opacity: dim ? 0.36 : 1 },
          onClick: (event) => {
            event.stopPropagation();
            if (!isSyntheticRoot) onSelect(node.id);
          },
          onDoubleClick: (event) => {
            event.stopPropagation();
            if (!isRoot && kids.length > 0) onFocusNode(node.id);
          },
          tabIndex: isSyntheticRoot ? -1 : 0,
          role: isSyntheticRoot ? undefined : 'button',
          'aria-label': isSyntheticRoot ? labelText : `${labelText}, ${kindTag}${metaText ? `, ${metaText}` : ''}`,
          'aria-pressed': isSyntheticRoot ? undefined : selected,
          onKeyDown: (event) => {
            if (isSyntheticRoot) return;
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              onSelect(selected ? null : node.id);
            } else if (event.key === 'ArrowRight' && hasKids && !isExpanded) {
              event.preventDefault();
              onToggleExpand(node.id);
            } else if (event.key === 'ArrowLeft' && hasKids && isExpanded) {
              event.preventDefault();
              onToggleExpand(node.id);
            }
          },
          onFocus: () => { if (!isSyntheticRoot) setFocusedKey(node.id); },
          onBlur: () => setFocusedKey((cur) => (cur === node.id ? null : cur)),
          onMouseEnter: () => setHoverId(node.id),
          onMouseLeave: () => setHoverId((cur) => (cur === node.id ? null : cur)),
        },
          h('title', null, `${labelText}${node.summary ? `\n${node.summary}` : ''}`),
          focusedKey === node.id ? h('rect', {
            className: 'bf-focus-ring', x: -5, y: -5, width: W + 10, height: H + 10, rx: 16, fill: 'none',
            stroke: ACCENT, strokeWidth: 2,
          }) : null,
          selected || matched ? h('rect', {
            x: -3.5, y: -3.5, width: W + 7, height: H + 7, rx: 15, fill: 'none',
            stroke: selected ? ACCENT : color, strokeOpacity: 0.24, strokeWidth: 3.5,
          }) : null,
          h('rect', {
            width: W, height: H, rx: 12,
            fill: isRoot
              ? 'color-mix(in srgb, var(--bf-accent) 6%, var(--dsw-alias-bg-layer-2, #fff))'
              : 'var(--dsw-alias-bg-layer-2, #fff)',
            stroke: selected ? ACCENT : hovered || matched ? color
              : isRoot ? 'color-mix(in srgb, var(--bf-accent) 42%, var(--dsw-alias-border-l2, rgba(0,0,0,.14)))'
              : 'var(--dsw-alias-border-l2, rgba(0,0,0,.13))',
            strokeWidth: selected ? 1.7 : isRoot ? 1.35 : 1,
            filter: 'url(#bf-mm-soft)',
          }),
          h('rect', {
            x: 5, y: 15, width: 3, height: H - 30, rx: 1.5,
            fill: color, fillOpacity: selected || hovered || isRoot ? 0.9 : 0.55,
          }),
          h('rect', { x: 15, y: 14, width: 28, height: 28, rx: 8, fill: color, fillOpacity: isRoot ? 0.14 : 0.1 }),
          h('path', {
            d: MM_GLYPH[vkind], transform: 'translate(21,20)', fill: 'none', stroke: color,
            strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round',
          }),
          h('text', {
            x: 51, y: 26, fontSize: 13, fontWeight: 600,
            fill: 'var(--dsw-alias-label-primary, #1f2328)',
          }, fitText(labelText, 13, W - 64 - tagW)),
          !isSyntheticRoot ? h('g', { transform: `translate(${W - tagW - 10},13)` },
            h('rect', { width: tagW, height: 17, rx: 5, fill: color, fillOpacity: 0.1 }),
            h('text', {
              x: tagW / 2, y: 11.8, fontSize: 9.5, fontWeight: 550, textAnchor: 'middle',
              fill: textColor,
            }, kindTag)) : null,
          node.needsVerification ? h('circle', {
            cx: W - tagW - 17, cy: 21.5, r: 3.5,
            fill: 'var(--dsw-alias-state-warn-primary, #d4a72c)',
          }, h('title', null, t('mmNeedsVerification'))) : null,
          h('text', {
            x: 51, y: 44.5, fontSize: 12,
            fill: 'var(--dsw-alias-label-secondary, #57606a)',
          }, fitText(subText, 12, W - 64)),
          metaText ? h('text', {
            x: 51, y: 61.5, fontSize: 12, fontWeight: 500,
            fill: isSyntheticRoot ? textColor : 'var(--dsw-alias-label-tertiary, #8b949e)',
          }, fitText(metaText, 12, W - 68)) : null,
          hasKids ? h('g', {
            className: 'bf-mm-pill',
            transform: `translate(${W - 6},${H / 2 - 10})`,
            role: 'button',
            'aria-label': isExpanded ? t('mmCollapseChildren') : t('mmExpandChildren'),
            onClick: (event) => {
              event.stopPropagation();
              onToggleExpand(node.id);
            },
          },
            h('rect', {
              width: pillW, height: 20, rx: 10,
              fill: 'var(--dsw-alias-bg-base, #fff)',
              stroke: selected || hovered ? color : 'var(--dsw-alias-border-l2, rgba(0,0,0,.18))',
              strokeWidth: 1.15,
              filter: 'url(#bf-mm-soft)',
            }),
            h('text', {
              x: pillW / 2, y: 13.5, fontSize: 10, fontWeight: 600, textAnchor: 'middle',
              fill: selected || hovered ? textColor : 'var(--dsw-alias-label-secondary, #57606a)',
            }, pillText)) : null);
      });

      return h('svg', {
        className: 'bf-svg',
        width: layout.width * zoom,
        height: layout.height * zoom,
        viewBox: `0 0 ${layout.width} ${layout.height}`,
        role: 'img',
        onClick: () => onSelect(null),
      },
        h('defs', null,
          h('filter', { id: 'bf-mm-soft', x: '-16%', y: '-24%', width: '132%', height: '156%' },
            h('feDropShadow', { dx: 0, dy: 1.5, stdDeviation: 2.2, floodOpacity: 0.065 }))),
        h('g', null, edgeLayer, nodeLayer));
    }

    function ModuleProgressCard({ progress, elapsed, onCancel, t }) {
      const stages = [t('mmStage1'), t('mmStage2'), t('mmStage3'), t('mmStage4')];
      const stageIndex = progress?.stageIndex ?? 1;
      const totalBatches = progress?.totalBatches ?? 0;
      const completedBatches = progress?.completedBatches ?? 0;
      const pct = totalBatches > 0
        ? Math.min(98, Math.max(8, Math.round((completedBatches / totalBatches) * 100)))
        : 0;
      const isIndet = totalBatches <= 0;
      return h('div', { className: 'bf-mm-prog-card', role: 'status' },
        h('div', { className: 'bf-mm-prog-head' },
          h('span', { className: 'bf-mm-prog-title' }, progress?.message || t('mmGenerating')),
          h('span', { className: 'bf-spacer' }),
          progress?.filteredFiles > 0 ? h('span', { className: 'bf-mm-tag' }, t('mmProgressFiltered', { n: progress.filteredFiles })) : null,
          onCancel ? h('button', { className: 'bf-btn bf-btn-sm', onClick: onCancel }, t('cancelRun')) : null),
        h('div', { className: 'bf-mm-prog-track' },
          h('div', {
            className: `bf-mm-prog-fill${isIndet ? ' is-indet' : ''}`,
            style: isIndet ? undefined : { width: `${pct}%` },
          })),
        h('div', { className: 'bf-mm-prog-steps' },
          stages.map((label, idx) => {
            const num = idx + 1;
            const cls = num < stageIndex ? ' is-done' : num === stageIndex ? ' is-active' : '';
            return h('span', { key: label, className: `bf-mm-prog-step${cls}` },
              h('i', null, num < stageIndex ? '✓' : String(num)), label);
          })),
        h('div', { className: 'bf-mm-prog-meta' },
          h('span', null, t('mmProgressMeta', {
            done: completedBatches,
            total: totalBatches || '…',
            files: progress?.processedFiles ?? 0,
            allFiles: progress?.totalFiles || '…',
            mods: progress?.moduleCount ?? 0,
            nodes: progress?.nodeCount ?? 0,
            s: elapsed,
          })),
          progress?.requests ? h('span', null, t('mmRequests', { n: progress.requests, chars: progress.inputChars }),
            progress.totalTokens != null ? ' · ' + progress.totalTokens + ' tokens' : '') : null));
    }

    function formatFilterStats(stats, t) {
      if (!stats || !stats.total) return '';
      const parts = [
        stats.tests ? t('mmFilterTests', { n: stats.tests }) : '',
        stats.tooling ? t('mmFilterTooling', { n: stats.tooling }) : '',
        stats.scripts ? t('mmFilterScripts', { n: stats.scripts }) : '',
        stats.declarations ? t('mmFilterDeclarations', { n: stats.declarations }) : '',
        stats.manifests ? t('mmFilterManifests', { n: stats.manifests }) : '',
        stats.generated ? t('mmFilterGenerated', { n: stats.generated }) : '',
      ].filter(Boolean);
      return parts.join('、');
    }

    function defaultExpandedForMap(map) {
      const topModules = (map?.nodes ?? []).filter((n) => !n.parentId && n.kind === 'module');
      return topModules.length <= 6 ? topModules.map((n) => n.id) : [];
    }

    function moduleChatPrompt({ path, summary, page, files, previewReason }, t) {
      const rows = [t('mmChatContext') + ' · ' + (path.join(' / ') || t('mmUnassigned')), summary, t('mmChatCheck')];
      if (page) {
        const info = [page.name, page.route].filter(Boolean).join(' · ');
        if (info) rows.push(t('mmKindPage') + ' · ' + info);
      }
      if (typeof previewReason === 'string' && Object.hasOwn(EN, previewReason) && previewReason.startsWith('mmPreview')) {
        rows.push(t('mmPreviewIssue') + ' · ' + t(previewReason));
      }
      if (!files.length || (page && !page.located)) rows.push(t('mmChatMissing'));
      const tail = '\n\n' + t('mmChatTask') + '\n';
      let text = rows.filter(Boolean).join('\n');
      for (const item of files) {
        const location = item.file + (item.line ? ':' + item.line : '');
        const symbol = item.symbol === page?.name ? '' : item.symbol;
        const row = [t('mmRole_' + item.role), location, symbol, item.endpoint].filter(Boolean).join(' · ');
        // Keep paths intact and reserve the last line for the user's task.
        if (text.length + row.length + tail.length + 3 <= 2000) text += '\n- ' + row;
      }
      return text + tail;
    }

    async function openModuleChat(ctx, snapshot, context, signal, t) {
      signal.throwIfAborted();
      const workspaces = ctx.get('workspaces');
      const ui = ctx.get('uiWorkspace');
      if (!workspaces?.create || !ui?.startSession || !snapshot.realRoot ||
        snapshot.realRoot !== context.realRoot || snapshot.mapId !== context.mapId) {
        throw new Error(t('mmChatUnavailable'));
      }
      const prompt = moduleChatPrompt(context, t);
      const view = await workspaces.create({ path: snapshot.realRoot });
      signal.throwIfAborted();
      const id = view?.id ?? view?.workspaceId;
      if (!id) throw new Error(t('mmChatUnavailable'));
      // startSession reveals the conversation after draft initialization. Manually
      // closing the panel here cancels that navigation before the prompt is applied.
      ui.startSession(id, { prompt, whenDraftExists: 'append' });
    }

    function ModuleMapWorkspace({ ctx, projectPath, t, projectList = null }) {
      const cacheKey = moduleStateKey(projectPath);
      const [activeMapId, setActiveMapId] = usePersisted(cacheKey, '');
      const mapStateKey = `${cacheKey}:${activeMapId || 'none'}`;
      const [instruction, setInstruction] = useState('');
      const [maps, setMaps] = useState([]);
      const [snapshot, setSnapshot] = useState(null);
      const [draftAction, setDraftAction] = useState('');
      const [selectedNodeId, setSelectedNodeId] = usePersisted(mapStateKey + ':node', null);
      const [expandedIds, setExpandedIds] = usePersisted(mapStateKey + ':expanded', []);
      const [focusNodeId, setFocusNodeId] = usePersisted(mapStateKey + ':focus', null);
      const [viewMode, setViewMode] = usePersisted(mapStateKey + ':view', 'cards');
      const [search, setSearch] = usePersisted(mapStateKey + ':search', '');
      const scrollKey = mapStateKey + ':scroll:' + viewMode + ':' + (focusNodeId ?? '');
      const saveScroll = event => {
        if (!search.trim()) PAGE_STATE.set(scrollKey, event.currentTarget.scrollTop);
      };
      const [checkResult, setCheckResult] = useState(null);
      const [nodeFiles, setNodeFiles] = useState(null);
      const [pending, setPending] = useState('load');
      const [job] = usePersisted(cacheKey + ':job', null);
      const [now, setNow] = useState(Date.now());
      const [liveProgress, setLiveProgress] = useState(null);
      const mmBusy = job?.action || liveProgress?.action || pending;
      const mmBusySince = job?.startedAt ?? liveProgress?.startedAt ?? 0;
      const lastAudit = snapshot?.lastRun;
      const [settingsOpen, setSettingsOpen] = usePersisted(mapStateKey + ':settings', false);
      const [mmError, setMmError] = useState('');
      const [catalog, setCatalog] = useState(null);
      const [previewError, setPreviewError] = usePersisted(mapStateKey + ':previewError', '');
      const [previewSupported] = usePersisted('mmPreviewSupported', false);
      const [dialog, setDialog] = useState(null);
      const [copiedLoc, setCopiedLoc] = useState('');
      const [zoom, setZoom] = useState(1);
      const [zoomTouched, setZoomTouched] = useState(false);
      const [canvasSize, setCanvasSize] = useState({ width: 0, height: 0 });
      const [fullscreen, setFullscreen] = useState('');
      const [exportOpen, setExportOpen] = useState(false);
      const [moreOpen, setMoreOpen] = useState(false);
      const [notice, setNotice] = useState('');
      const [panning, setPanning] = useState(false);

      const treeRef = useRef(null);
      const canvasRef = useRef(null);
      const hostRef = useRef(null);
      const panRef = useRef(null);
      const zoomRef = useRef(zoom);
      zoomRef.current = zoom;
      const alive = useRef(true);
      const action = useRef(null);
      const checking = useRef(null);
      const fetching = useRef(null);

      const clearError = () => {
        setMmError('');
        setPreviewError('');
        setCatalog(previous => previous?.failed ? null : previous);
      };
      const showError = error => { if (error.name !== 'AbortError') setMmError(error.message); };
      const post = (path, body, signal) => api('/modules/' + path, {
        method: 'POST', body: { projectPath, ...body }, signal,
      });

      const isLongJob = mmBusy === 'generate' || mmBusy === 'update';
      const elapsed = isLongJob && mmBusySince > 0 ? Math.max(0, Math.round((now - mmBusySince) / 1000)) : 0;

      useEffect(() => {
        if (!isLongJob) return;
        setNow(Date.now());
        const tick = window.setInterval(() => setNow(Date.now()), 1000);
        return () => window.clearInterval(tick);
      }, [isLongJob]);

      useEffect(() => {
        if (notice === '') return undefined;
        const timer = window.setTimeout(() => setNotice(''), 1800);
        return () => window.clearTimeout(timer);
      }, [notice]);

      useEffect(() => {
        if (!exportOpen && !moreOpen) return undefined;
        const close = () => { setExportOpen(false); setMoreOpen(false); };
        window.addEventListener('click', close);
        return () => window.removeEventListener('click', close);
      }, [exportOpen, moreOpen]);

      useEffect(() => {
        const onChange = () => {
          const active = document.fullscreenElement === hostRef.current && hostRef.current !== null;
          setFullscreen((cur) => (active ? 'native' : cur === 'native' ? '' : cur));
          setZoomTouched(false);
        };
        document.addEventListener('fullscreenchange', onChange);
        return () => document.removeEventListener('fullscreenchange', onChange);
      }, []);

      useEffect(() => {
        const onKey = (event) => {
          if (event.key !== 'Escape') return;
          if (dialog) return;
          if (exportOpen) { setExportOpen(false); return; }
          if (moreOpen) { setMoreOpen(false); return; }
          if (fullscreen === 'page') { setFullscreen(''); setZoomTouched(false); return; }
          if (selectedNodeId) setSelectedNodeId(null);
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
      }, [dialog, exportOpen, moreOpen, fullscreen, selectedNodeId]);

      async function run(key, task) {
        if (!projectPath || action.current || PAGE_STATE.get(cacheKey + ':job')) return;
        checking.current?.abort();
        const controller = new AbortController();
        action.current = controller;
        setPending(key);
        clearError();
        try { await task(controller.signal); }
        catch (error) {
          if (!controller.signal.aborted && error.code === 'no_changes') {
            window.setTimeout(() => { if (alive.current) handleCheckUpdates('full'); }, 0);
          } else if (!controller.signal.aborted) showError(error);
        } finally {
          if (action.current === controller) {
            setPending('');
            action.current = null;
          }
        }
      }

      async function load(signal, preferred, { resetExpansion = false, instruction: retryInstruction } = {}) {
        const listed = await post('list', {}, signal);
        signal.throwIfAborted();
        const mapId = listed.maps.find(m => m.mapId === preferred)?.mapId ?? listed.lastUsedMapId ?? '';
        const info = listed.maps.find(m => m.mapId === mapId);
        setMaps(listed.maps);
        setActiveMapId(mapId);
        setSnapshot(null);
        setCheckResult(null);
        setNodeFiles(null);
        setDraftAction('');
        setInstruction((current) => {
          const next = retryInstruction ?? info?.instruction ?? '';
          return current !== '' && normalizeClientInstruction(current) === normalizeClientInstruction(next) ? current : next;
        });
        if (!mapId) { setPageState(cacheKey + ':reference', null); return; }
        const payload = await post('get', { mapId }, signal);
        signal.throwIfAborted();
        const map = payload.map;
        setDraftAction(payload.draftAction ?? '');
        setSnapshot(map);
        setPageState(cacheKey + ':reference', map && { mapId, expectedVersion: map.version });
        setZoomTouched(false);
        const nodeIds = new Set((map?.nodes ?? []).map((n) => n.id));
        // This async function may have been started on a different map.
        const target = cacheKey + ':' + mapId;
        if (!nodeIds.has(PAGE_STATE.get(target + ':focus'))) setPageState(target + ':focus', null);
        if (!nodeIds.has(PAGE_STATE.get(target + ':node'))) setPageState(target + ':node', null);
        if (resetExpansion || !PAGE_STATE.has(target + ':expanded') || !PAGE_STATE.get(target + ':expanded').every(id => nodeIds.has(id))) {
          setPageState(target + ':expanded', defaultExpandedForMap(map));
          for (const key of PAGE_STATE.keys()) if (key.startsWith(target + ':scroll:')) PAGE_STATE.delete(key);
        }
      }

      useEffect(() => {
        alive.current = true;
        return () => {
          alive.current = false;
          action.current?.abort();
          action.current = null;
          checking.current?.abort();
          fetching.current?.abort();
        };
      }, []);

      useEffect(() => {
        if (!projectPath) { setPending(''); return; }
        const controller = new AbortController();
        const { signal } = controller;
        const result = PAGE_STATE.get(cacheKey + ':result');
        let preferred = job?.mapId ?? result?.mapId ?? activeMapId;
        let timer;
        const poll = async () => {
          let progress;
          try {
            ({ progress } = await post('progress', {}, signal));
          } catch (error) {
            if (signal.aborted) return;
            showError(error);
          }
          if (signal.aborted) return;
          setLiveProgress(progress ?? null);
          if (job || progress) {
            preferred = progress?.mapId ?? preferred;
            timer = window.setTimeout(poll, 900);
            return;
          }
          try {
            await load(signal, preferred, preferred === result?.mapId ? result : undefined);
            signal.throwIfAborted();
            if (result?.error) setMmError(result.error);
            if (result === PAGE_STATE.get(cacheKey + ':result')) PAGE_STATE.delete(cacheKey + ':result');
          } catch (error) {
            if (!signal.aborted) showError(error);
          } finally {
            if (!signal.aborted) setPending('');
          }
        };
        if (!job) setPending('load');
        poll();
        return () => { controller.abort(); window.clearTimeout(timer); };
      }, [job, projectPath]);

      function handleCheckUpdates(mode = 'quick') {
        if (!snapshot || action.current || dialog || PAGE_STATE.get(cacheKey + ':job')) return;
        if (checking.current && !checking.current.signal.aborted && (mode === 'quick' || checking.current.mode === 'full')) return;
        const controller = new AbortController();
        controller.mode = mode;
        checking.current?.abort();
        checking.current = controller;
        const signal = controller.signal;
        post('check', { mapId: snapshot.mapId, mode }, signal).then(result => {
          signal.throwIfAborted();
          if (result.version !== snapshot.version) return run('load', s => load(s, snapshot.mapId));
          setCheckResult(result.report);
        }).catch(error => { if (!signal.aborted) showError(error); })
          .finally(() => { if (checking.current === controller) checking.current = null; });
      }

      useEffect(() => {
        if (!snapshot) return undefined;

        const first = setTimeout(() => handleCheckUpdates('quick'), 0);
        let timer;
        const focus = () => { clearTimeout(timer); timer = setTimeout(() => handleCheckUpdates('quick'), 600); };
        window.addEventListener('focus', focus);
        return () => {
          clearTimeout(first);
          clearTimeout(timer);
          window.removeEventListener('focus', focus);
          checking.current?.abort();
        };
      }, [snapshot]);

      const plan = (kind, returnFocus = document.activeElement) => run('plan', async signal => {
        const args = kind === 'update' ? { mapId: activeMapId, expectedVersion: snapshot.version } : { instruction };
        const payload = await post('plan', { action: kind, ...args }, signal);
        signal.throwIfAborted();
        const p = payload.plan;
        const filterDetail = formatFilterStats(p.filteredStats, t);
        setDialog({
          returnFocus,
          title: t(p.resume ? 'mmContinue' : kind === 'update' ? 'mmUpdate' : p.version ? 'mmRebuild' : 'mmGenerate'),
          body: h(React.Fragment, null,
            h('div', null, p.model ? t('mmEstimate', {
              model: p.model.provider + '/' + p.model.model, n: p.candidates, batches: p.estimatedBatches, chars: p.estimatedMaxChars > p.estimatedChars ? p.estimatedChars + '–' + p.estimatedMaxChars : p.estimatedChars,
            }) : t('mmLocalOnly')),
            p.filteredFiles > 0 && filterDetail ? h('div', { className: 'bf-summary' }, t('mmFilteredHint', { n: p.filteredFiles, detail: filterDetail })) : null,
            p.remainingBatches ? h('div', null, t('mmRemaining', { n: p.remainingBatches })) : null,
            p.affected.length ? h('div', null, t('mmImpact', { list: p.affected.join('、') })) : null,
            p.scanState !== 'complete' ? h('div', null, t('mmPartial')) : null,
            h('div', { className: 'bf-mm-paths' }, [...p.local, ...p.files].slice(0, 120).join('\n'))),
          confirm: () => {
            if (action.current) return;
            checking.current?.abort();
            clearError();
            return runModuleJob(cacheKey, kind, args, p, post);
          },
        });
      });

      function handleGenerateCommand() {
        if (cacheAction.action === 'open') {
          run('load', signal => load(signal, cacheAction.mapId));
        } else if (checkOnly) {
          handleCheckUpdates('full');
        } else if (cacheAction.action === 'update') {
          plan('update');
        } else {
          plan('generate');
        }
      }

      function handleDelete(scope) {
        const undo = scope === 'undo';
        setDialog({
          destructive: !undo, title: t(undo ? 'mmUndo' : scope === 'map' ? 'mmDeleteMap' : 'mmDeleteProject'),
          body: t(undo ? 'mmUndoConfirm' : 'mmDeleteConfirm', { name: scope === 'project' ? projectPath :
            maps.find(m => m.mapId === activeMapId)?.instruction || t('mmDefaultMap') }),
          confirm: () => run(scope, async signal => {
            await post(undo ? 'undo' : 'delete', {
              scope, ...(scope === 'project' ? {} : { mapId: activeMapId, expectedVersion: snapshot?.version }),
            }, signal);
            signal.throwIfAborted();
            await load(signal, activeMapId, { resetExpansion: true });
            markProjectsChanged();
          }),
        });
      }

      function loadNodeFiles(nodeId, offset = 0) {
        fetching.current?.abort();
        const controller = new AbortController();
        fetching.current = controller;
        const { signal } = controller;
        post('node-files', { mapId: activeMapId, nodeId, offset, limit: 50, expectedVersion: snapshot.version }, signal)
          .then(payload => {
            signal.throwIfAborted();
            setNodeFiles(prev => ({ ...payload, items: offset ? [...prev.items, ...payload.items] : payload.items }));
          }).catch(error => { if (!signal.aborted) showError(error); });
      }

      useEffect(() => {
        setNodeFiles(null);
        if (snapshot && selectedNodeId) loadNodeFiles(selectedNodeId);
        return () => fetching.current?.abort();
      }, [snapshot, selectedNodeId]);

      const openFile = (file, nodeId = selectedNodeId) => post('open-file', {
        file, mapId: snapshot.mapId, expectedVersion: snapshot.version,
        ...(nodeId === null ? { unassigned: true } : { nodeId }),
      }).catch(showError);

      const copyLocation = async (file, line) => {
        const text = line ? file + ':' + line : file;
        try {
          await navigator.clipboard.writeText(text);
          setCopiedLoc(text);
          setTimeout(() => setCopiedLoc(''), 1500);
        } catch (error) { showError(error); }
      };

      const revision = snapshot && JSON.stringify([snapshot.mapId, snapshot.version, snapshot.generatedAt]);
      const revisionRef = useRef(revision);
      React.useLayoutEffect(() => { revisionRef.current = revision; }, [revision]);
      const [opening, setOpening] = useState(null);
      const inspectPages = viewMode === 'pages' || !!selectedNodeId;
      useEffect(() => {
        if (!previewSupported || !snapshot || !inspectPages) return;
        let current = true;
        const pending = previewBridge.catalog(snapshot.realRoot, revision);
        pending?.then(reasonFor => {
          if (current) setCatalog({ revision, reasonFor });
        }, () => {
          // Loading a map must remain usable even if this optional service fails.
          if (current) setCatalog({ revision, failed: true });
        });
        return () => { current = false; };
      }, [previewSupported, snapshot, revision, inspectPages, checkResult]);

      const blockPreview = page => {
        const reason = previewBlockReason(page, {
          supported: previewSupported, changed: page && stale(page), upgrade: snapshot?.needsUpgrade,
        });
        if (reason) return reason;
        return catalog?.revision === revision ? catalog.reasonFor?.(page.file) ?? '' : '';
      };

      const handlePreviewPage = (page, owner) => {
        if (mmBusy || opening || blockPreview(page)) return;
        clearError();
        const target = page.previewTarget ?? { ...page.catalogTarget, requiresCatalog: true };
        setOpening(target);
        previewBridge.open(snapshot.realRoot, target, () => alive.current && revisionRef.current === revision, t, revision,
          reasonFor => setCatalog({ revision, reasonFor })).catch(error => {
          setPreviewError({
            revision, nodeId: owner?.id, file: target.file,
            reason: error.previewReason ?? 'mmPreviewFail',
          });
        }).finally(() => setOpening(current => current === target ? null : current));
      };

      const chatButton = (node, page, compact = true, previewReason, moduleChat = false) => h('button', {
        type: 'button', className: moduleChat ? 'bf-btn bf-btn-primary' : compact ? 'bf-btn bf-btn-sm' : 'bf-btn',
        disabled: !!mmBusy, title: t('mmChatHint'),
        onDoubleClick: event => event.stopPropagation(),
        onClick: event => {
          event.stopPropagation();
          run('chat', async signal => {
            // A pending preview navigation must not take focus back from this draft.
            previewBridge.active?.abort();
            const pages = node ? [...(node.ui?.pages ?? []), ...(node.ui?.embedded ?? [])] : snapshot.coverage?.unassignedPages;
            const context = await post('chat-context', {
              mapId: snapshot.mapId, expectedVersion: snapshot.version, nodeId: node?.id,
              ...(page ? { pageIndex: pages.indexOf(page) } : {}),
            }, signal);
            await openModuleChat(ctx, snapshot, { ...context, previewReason }, signal, t);
          });
        },
      }, h(Icon, { d: ICON.chat, size: compact ? 13 : 14 }), t(previewReason ? 'mmPreviewHelp' : moduleChat ? 'mmModuleChat' : 'mmChat'));

      const singlePage = node => node.ui?.pages?.length === 1 ? node.ui.pages[0] : null;

      const expandedSet = useMemo(() => new Set(expandedIds), [expandedIds]);
      const toggleExpand = useCallback((id) => {
        setExpandedIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
      }, [setExpandedIds]);

      const nodes = Array.isArray(snapshot?.nodes) ? snapshot.nodes : [];
      const nodeById = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
      const failure = previewError && previewError.revision === revision ? previewError : null;
      const failedOwner = failure?.nodeId ? nodeById.get(failure.nodeId) : null;
      const failedPage = failure && (failure.nodeId ? failedOwner?.ui?.pages : snapshot.coverage?.unassignedPages)
        ?.find(page => page.file === failure.file);
      const selectedNode = useMemo(() => (selectedNodeId ? nodeById.get(selectedNodeId) ?? null : null), [nodeById, selectedNodeId]);
      const focusNode = useMemo(() => (focusNodeId ? nodeById.get(focusNodeId) ?? null : null), [nodeById, focusNodeId]);
      const nodeLabel = useCallback((node) => (node.kind === 'api_summary' ? t('mmApiName') : node.name), [t]);
      const query = search.trim().toLowerCase();
      React.useLayoutEffect(() => {
        if (treeRef.current) treeRef.current.scrollTop = query ? 0 : (PAGE_STATE.get(scrollKey) ?? 0);
      }, [query, snapshot, scrollKey]);

      const childrenByParent = useMemo(() => {
        const grouped = new Map();
        const orderRank = (n) => (n.kind === 'api_summary' ? 3 : n.tags?.includes('middleware') ? 2 : n.kind === 'module' ? 0 : n.kind === 'page' ? 1 : 2);
        for (const node of nodes) {
          const parentKey = node.parentId ?? '__root__';
          if (!grouped.has(parentKey)) grouped.set(parentKey, []);
          grouped.get(parentKey).push(node);
        }
        for (const list of grouped.values()) {
          list.sort((a, b) => orderRank(a) - orderRank(b) || nodeLabel(a).localeCompare(nodeLabel(b)));
        }
        return grouped;
      }, [nodes, nodeLabel]);

      const scopeIds = useMemo(() => {
        if (!focusNode) return null;
        const ids = new Set([focusNode.id]);
        for (const id of ids) for (const child of childrenByParent.get(id) ?? []) ids.add(child.id);
        return ids;
      }, [focusNode, childrenByParent]);
      // Use the most specific owner for a mount shared by several levels.
      const directory = useMemo(() => {
        const index = new Map();
        function insert(page, node, depth) {
          const key = JSON.stringify([page.file, page.kind, page.name, page.route]);
          const old = index.get(key);
          if (!old || depth > old.depth || (old.depth === depth && !old.node?.previewTarget && node?.previewTarget)) {
            index.set(key, { key, page, node, depth });
          }
        }
        for (const node of nodes) {
          if (scopeIds && !scopeIds.has(node.id)) continue;
          const depth = !node.parentId ? 1 : nodeById.get(node.parentId)?.parentId ? 3 : 2;
          for (const page of node.ui?.pages ?? []) insert(page, node, depth);
          for (const page of node.ui?.embedded ?? []) insert(page, node, depth);
        }
        if (!scopeIds) for (const page of snapshot?.coverage?.unassignedPages ?? []) insert(page, null, 0);
        return [...index.values()].sort((a, b) => b.depth - a.depth || a.page.file.localeCompare(b.page.file));
      }, [nodes, nodeById, snapshot, scopeIds]);

      const systemRootNode = useMemo(() => {
        const topMods = nodes.filter((n) => !n.parentId && n.kind === 'module').length;
        const pageCount = directory.filter(x => x.page.kind === 'page').length;
        const totalFiles = typeof snapshot?.totalFileCount === 'number'
          ? snapshot.totalFileCount
          : nodes
            .filter((n) => !n.parentId)
            .reduce((sum, n) => sum + (typeof n.fileCount === 'number' ? n.fileCount : n.evidenceCount ?? 0), 0);
        return {
          id: '__root__',
          kind: '__root__',
          name: folderName(projectPath) || t('mmRootSystem'),
          summary: t('mmRootSummary', { m: topMods, p: pageCount, f: totalFiles }),
          tags: [],
        };
      }, [nodes, directory, snapshot, projectPath, t]);

      const activeRoot = focusNode ?? systemRootNode;

      const nodeText = useMemo(() => new Map(nodes.map(node => [node.id, [
        nodeLabel(node), node.summary, ...(node.searchTerms ?? []),
        ...(node.api?.endpoints ?? []).map(e => e.method + ' ' + e.path),
      ].filter(Boolean).join('\n').toLowerCase()])), [nodes, nodeLabel]);
      const pageText = page => [page.name, page.file, page.route, page.symbol].join('\n').toLowerCase();
      const matchedIds = useMemo(() => {
        const ids = new Set();
        if (query) {
          for (const [id, text] of nodeText) if ((!scopeIds || scopeIds.has(id)) && text.includes(query)) ids.add(id);
          for (const { page, node } of directory) if (node && pageText(page).includes(query)) ids.add(node.id);
        }
        return ids;
      }, [nodeText, directory, query, scopeIds]);

      const searchVisibleIds = useMemo(() => {
        if (query === '') return null;
        const keep = new Set();
        for (const id of matchedIds) {
          let cursor = id;
          while (cursor && !keep.has(cursor)) {
            keep.add(cursor);
            cursor = nodeById.get(cursor)?.parentId ?? null;
          }
        }
        return keep;
      }, [query, matchedIds, nodeById]);

      const getGraphChildren = useCallback((id) => {
        const raw = childrenByParent.get(id) ?? [];
        if (!searchVisibleIds) return raw;
        return raw.filter((n) => searchVisibleIds.has(n.id));
      }, [childrenByParent, searchVisibleIds]);

      const graphRoot = activeRoot;
      const graphLayout = useMemo(() => {
        if (!snapshot || viewMode !== 'graph') return null;
        return layoutModuleTree(
          graphRoot,
          getGraphChildren,
          (node, depth) => depth === 0 || query !== '' || expandedSet.has(node.id),
        );
      }, [snapshot, viewMode, graphRoot, getGraphChildren, query, expandedSet]);

      const breadcrumbs = useMemo(() => {
        const trail = [];
        let cursor = focusNode;
        const seen = new Set();
        while (cursor && !seen.has(cursor.id)) {
          seen.add(cursor.id);
          trail.unshift(cursor);
          cursor = cursor.parentId ? nodeById.get(cursor.parentId) ?? null : null;
        }
        return trail;
      }, [focusNode, nodeById]);

      const activeDepth = useMemo(() => {
        if (query !== '') return 3;
        const level1 = (childrenByParent.get(activeRoot.id) ?? []).filter((n) => (childrenByParent.get(n.id)?.length ?? 0) > 0);
        if (level1.length === 0) return 1;
        const allExpandable = [];
        const walk = (parentId) => {
          for (const child of (childrenByParent.get(parentId) ?? [])) {
            const kids = childrenByParent.get(child.id) ?? [];
            if (kids.length > 0) {
              allExpandable.push(child.id);
              walk(child.id);
            }
          }
        };
        walk(activeRoot.id);
        const expandedInScope = allExpandable.filter((id) => expandedSet.has(id));
        if (expandedInScope.length === 0) return 1;
        if (expandedInScope.length === allExpandable.length) return 3;
        const level1Ids = new Set(level1.map((n) => n.id));
        if (expandedInScope.length === level1Ids.size && expandedInScope.every((id) => level1Ids.has(id))) return 2;
        return 0;
      }, [activeRoot.id, childrenByParent, expandedSet, query]);

      const setDepthLevel = useCallback((level) => {
        const rootId = activeRoot.id;
        const level1 = childrenByParent.get(rootId) ?? [];
        if (level === 1) {
          setExpandedIds([]);
        } else if (level === 2) {
          setExpandedIds(level1.filter((n) => (childrenByParent.get(n.id)?.length ?? 0) > 0).map((n) => n.id));
        } else {
          setExpandedIds(nodes.filter((n) => (childrenByParent.get(n.id)?.length ?? 0) > 0).map((n) => n.id));
        }
        setZoomTouched(false);
      }, [activeRoot.id, childrenByParent, nodes]);

      const handleFocusNode = useCallback((id) => {
        setFocusNodeId(id);
        setSelectedNodeId(null);
        setSearch('');
        setZoomTouched(false);
        if (id) {
          const kids = childrenByParent.get(id) ?? [];
          setExpandedIds(kids.length <= 6 ? kids.filter((n) => (childrenByParent.get(n.id)?.length ?? 0) > 0).map((n) => n.id) : []);
        } else {
          setExpandedIds(defaultExpandedForMap(snapshot));
        }
      }, [childrenByParent, snapshot, setFocusNodeId, setSelectedNodeId, setExpandedIds]);

      const handleSelectNode = useCallback((id) => {
        setSelectedNodeId(id);
      }, [setSelectedNodeId]);

      useEffect(() => {
        const el = canvasRef.current;
        if (!el || viewMode !== 'graph' || !snapshot) return undefined;
        const measure = () => setCanvasSize((cur) => (
          cur.width === el.clientWidth && cur.height === el.clientHeight
            ? cur
            : { width: el.clientWidth, height: el.clientHeight }
        ));
        measure();
        if (typeof ResizeObserver === 'undefined') return undefined;
        const observer = new ResizeObserver(measure);
        observer.observe(el);
        return () => observer.disconnect();
      }, [viewMode, snapshot === null]);

      const applyFit = useCallback((mode = 'readable') => {
        if (!graphLayout || canvasSize.width <= 0 || canvasSize.height <= 0) return;
        const availW = Math.max(240, canvasSize.width - 28);
        const availH = Math.max(200, canvasSize.height - 28);
        const raw = Math.min(1, availW / graphLayout.width, availH / graphLayout.height);
        const floor = mode === 'all' ? 0.3 : 0.8;
        const next = Math.max(floor, Math.round(raw * 100) / 100);
        setZoom((cur) => (cur === next ? cur : next));
        if (mode === 'all' && canvasRef.current) canvasRef.current.scrollTo?.({ left: 0, top: 0 });
      }, [graphLayout, canvasSize]);

      useEffect(() => {
        if (!zoomTouched && viewMode === 'graph') applyFit('readable');
      }, [applyFit, zoomTouched, viewMode]);

      useEffect(() => {
        const el = canvasRef.current;
        if (!el || viewMode !== 'graph' || !selectedNodeId) return undefined;
        const frame = window.requestAnimationFrame(() => {
          const nodeEl = el.querySelector(`[data-id="${CSS.escape ? CSS.escape(selectedNodeId) : selectedNodeId.replace(/"/g, '\\"')}"]`);
          if (!nodeEl) return;
          const view = el.getBoundingClientRect();
          const box = nodeEl.getBoundingClientRect();
          const pad = 32;
          if (box.left >= view.left + pad && box.right <= view.right - pad
            && box.top >= view.top + pad && box.bottom <= view.bottom - pad) return;
          const dx = (box.left + box.right) / 2 - (view.left + view.right) / 2;
          const dy = (box.top + box.bottom) / 2 - (view.top + view.bottom) / 2;
          el.scrollBy?.({ left: dx, top: dy, behavior: 'smooth' });
        });
        return () => window.cancelAnimationFrame(frame);
      }, [selectedNodeId, viewMode, graphLayout, zoom, canvasSize]);

      useEffect(() => {
        const el = canvasRef.current;
        if (!el || viewMode !== 'graph' || !snapshot) return undefined;
        const onWheel = (event) => {
          if (!event.ctrlKey && !event.metaKey) return;
          event.preventDefault();
          const from = zoomRef.current;
          const to = Math.min(2, Math.max(0.3, Math.round(from * Math.exp(-event.deltaY * 0.01) * 100) / 100));
          if (to === from) return;
          const box = el.getBoundingClientRect();
          const px = event.clientX - box.left;
          const py = event.clientY - box.top;
          const anchorX = (el.scrollLeft + px) / from;
          const anchorY = (el.scrollTop + py) / from;
          setZoomTouched(true);
          setZoom(to);
          window.requestAnimationFrame(() => {
            el.scrollLeft = anchorX * to - px;
            el.scrollTop = anchorY * to - py;
          });
        };
        el.addEventListener('wheel', onWheel, { passive: false });
        return () => el.removeEventListener('wheel', onWheel);
      }, [viewMode, snapshot === null]);

      const startPan = useCallback((event) => {
        const el = canvasRef.current;
        if (!el || event.button !== 0 || event.target.closest?.('.bf-node, button, .bf-mm-pill')) return;
        const pan = { x: event.clientX, y: event.clientY, left: el.scrollLeft, top: el.scrollTop, moved: false };
        panRef.current = pan;
        const move = (moveEvent) => {
          const dx = moveEvent.clientX - pan.x;
          const dy = moveEvent.clientY - pan.y;
          if (!pan.moved && Math.hypot(dx, dy) < 4) return;
          if (!pan.moved) { pan.moved = true; setPanning(true); }
          el.scrollLeft = pan.left - dx;
          el.scrollTop = pan.top - dy;
        };
        const end = () => {
          window.removeEventListener('pointermove', move);
          window.removeEventListener('pointerup', end);
          window.removeEventListener('pointercancel', end);
          setPanning(false);
          if (!pan.moved) panRef.current = null;
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', end);
        window.addEventListener('pointercancel', end);
      }, []);

      const toggleFullscreen = useCallback(async () => {
        if (fullscreen === 'native') {
          try { await document.exitFullscreen?.(); } catch { setFullscreen(''); }
          return;
        }
        if (fullscreen === 'page') { setFullscreen(''); setZoomTouched(false); return; }
        const el = hostRef.current;
        try {
          if (el && typeof el.requestFullscreen === 'function' && document.fullscreenEnabled !== false) {
            await el.requestFullscreen();
            return;
          }
        } catch {}
        setFullscreen('page');
        setZoomTouched(false);
      }, [fullscreen]);

      const exportMermaid = useCallback(async () => {
        setExportOpen(false);
        if (!graphLayout) return;
        try {
          await navigator.clipboard.writeText(moduleMapToMermaid(activeRoot, graphLayout, nodeLabel, t));
          setNotice(t('exportedMermaid'));
        } catch (error) { showError(error); }
      }, [activeRoot, graphLayout, nodeLabel, t]);

      const exportSvg = useCallback(() => {
        setExportOpen(false);
        const svg = hostRef.current?.querySelector('svg.bf-svg');
        const page = hostRef.current?.closest('.bf-page');
        if (!svg || !page) return;
        try {
          downloadText(`${fileStem(folderName(projectPath) + '-modules')}.svg`, svgForDownload(svg, page), 'image/svg+xml');
        } catch (error) { showError(error); }
      }, [projectPath]);

      const renderOutlineNodes = (parentKey, depth) => {
        const list = childrenByParent.get(parentKey) ?? [];
        const rows = [];
        for (const node of list) {
          const children = childrenByParent.get(node.id) ?? [];
          const matchesSelf = query === '' || matchedIds.has(node.id);
          const childRows = renderOutlineNodes(node.id, depth + 1);
          if (query !== '' && !matchesSelf && childRows.length === 0) continue;
          const isExpanded = query !== '' || expandedSet.has(node.id);
          const vkind = moduleVisualKind(node);
          const fCount = typeof node.fileCount === 'number' ? node.fileCount : node.evidenceCount;
          rows.push(h('div', {
            key: node.id,
            className: `bf-mm-row${selectedNodeId === node.id ? ' is-selected' : ''}`,
            style: { paddingLeft: `${10 + depth * 18}px` },
          },
            children.length > 0
              ? h('button', {
                type: 'button', className: 'bf-icon-btn', 'aria-expanded': isExpanded, disabled: !!query,
                'aria-label': (isExpanded ? t('mmCollapseChildren') : t('mmExpandChildren')) + ' ' + nodeLabel(node),
                onClick: () => toggleExpand(node.id),
              }, isExpanded ? '▾' : '▸')
              : h('span', { style: { width: 22, flex: 'none' } }),
            h('button', {
              type: 'button', className: 'bf-mm-row-main',
              onClick: () => handleSelectNode(node.id),
              onDoubleClick: () => { if (children.length > 0) { setViewMode('graph'); handleFocusNode(node.id); } },
            },
            h('i', { className: 'bf-dot', style: { background: MM_COLOR[vkind] } }),
            h('span', { className: 'bf-mm-row-name', title: node.summary || nodeLabel(node) }, nodeLabel(node)),
            node.ui?.pageCount ? h('span', { className: 'bf-mm-tag is-ok' }, t('mmFrontPages', { n: node.ui.pageCount })) : null,
            fCount > 0 ? h('span', { className: 'bf-mm-row-count' }, t('mmFileCount', { n: fCount })) : null,
            node.needsVerification ? h('span', { className: 'bf-mm-tag is-warn' }, t('mmNeedsVerification')) : null,
            h('span', { className: 'bf-mm-tag' }, moduleNodeKindLabel(node, t)))));
          if (isExpanded && childRows.length > 0) rows.push(...childRows);
        }
        return rows;
      };

      const previewStateLabel = (state) => t(`mmPreviewState_${state || 'none'}`);
      const nodePathLabel = (node) => {
        const parts = [];
        let cursor = node?.parentId ? nodeById.get(node.parentId) : null;
        const seen = new Set();
        while (cursor && !seen.has(cursor.id)) {
          seen.add(cursor.id);
          parts.unshift(nodeLabel(cursor));
          cursor = cursor.parentId ? nodeById.get(cursor.parentId) : null;
        }
        return parts.join(' / ');
      };
      const [onlyPages, setOnlyPages] = usePersisted(mapStateKey + ':onlyPages', false);
      const cardNodes = useMemo(() => {
        const options = query ? nodes.filter(node => matchedIds.has(node.id)) : childrenByParent.get(activeRoot.id) ?? [];
        return onlyPages ? options.filter(node => node.ui?.pageCount > 0) : options;
      }, [nodes, query, matchedIds, childrenByParent, activeRoot.id, onlyPages]);

      const renderNodeBadges = (node) => {
        const badges = [];
        const fileCount = typeof node.fileCount === 'number' ? node.fileCount : node.evidenceCount ?? 0;
        if (fileCount > 0) badges.push(h('span', { key: 'files', className: 'bf-mm-tag' }, t('mmFileCount', { n: fileCount })));
        const parts = (node.ui?.dialogCount ?? 0) + (node.ui?.panelCount ?? 0);
        if (node.ui?.pageCount > 0) badges.push(h('span', { key: 'pages', className: 'bf-mm-tag is-ok' }, t('mmFrontPages', { n: node.ui.pageCount })));
        else if (parts) badges.push(h('span', { key: 'parts', className: 'bf-mm-tag' }, t('mmPanelCount', { n: parts })));
        else if (node.ui?.componentCount > 0) badges.push(h('span', { key: 'ui', className: 'bf-mm-tag' }, t('mmUiParts')));
        if (node.ui?.embeddedCount > 0) badges.push(h('span', { key: 'embedded', className: 'bf-mm-tag' }, t('mmEmbeddedUi')));
        if (node.api?.endpointCount > 0) badges.push(h('span', { key: 'api', className: 'bf-mm-tag' }, t('mmApiEndpointCount', { n: node.api.endpointCount + (node.api.endpointCountLimited ? '+' : '') })));
        const needs = node.needsVerification || (node.ui?.needsVerificationCount ?? 0) > 0;
        if (needs) badges.push(h('span', { key: 'verify', className: 'bf-mm-tag is-warn' }, t('mmNeedsVerification')));
        if (node.kind === 'page' && node.ui?.previewState && node.ui.previewState !== 'none') {
          badges.push(h('span', {
            key: 'preview',
            className: `bf-mm-tag${node.ui.previewState === 'verified' || node.ui.previewState === 'candidates' ? ' is-ok' : ' is-warn'}`,
          }, previewStateLabel(node.ui.previewState)));
        }
        return badges;
      };

      const previewButton = (node, compact) => {
        const page = singlePage(node);
        const multiple = node.ui?.pages?.length > 1;
        if (!page && !multiple && node.kind !== 'page') return null;
        const reason = multiple ? '' : blockPreview(page);
        return h('button', {
          type: 'button', className: 'bf-btn bf-mm-open ' + (compact ? 'bf-btn-sm' : 'bf-btn-primary'),
          title: reason ? t(reason) : multiple ? t('mmChoosePreview') : t('mmPreview'),
          disabled: !!mmBusy || !!opening || !!reason, onDoubleClick: event => event.stopPropagation(),
          onClick: event => {
            event.stopPropagation();
            if (!multiple) return handlePreviewPage(page, node);
            handleFocusNode(node.id);
            setViewMode('pages');
          },
        }, h(Icon, { d: ICON.preview, size: 13 }), t('mmOpenPreviewShort'));
      };

      const renderCard = (node) => {
        const children = childrenByParent.get(node.id) ?? [];
        const vkind = moduleVisualKind(node);
        const enter = () => {
          if (query) setSearch('');
          if (children.length > 0) handleFocusNode(node.id);
          else handleSelectNode(node.id);
        };
        return h('div', {
          key: node.id,
          role: 'group',
          tabIndex: 0,
          className: `bf-mm-card${selectedNodeId === node.id ? ' is-selected' : ''}`,
          onClick: () => handleSelectNode(node.id),
          onDoubleClick: enter,
          onKeyDown: (event) => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); enter(); } },
        },
          h('div', { className: 'bf-mm-card-head' },
            h('span', { className: 'bf-mm-card-icon', style: { color: MM_COLOR[vkind] } },
              h(Icon, { d: MM_GLYPH[vkind], size: 16 })),
            h('span', { className: 'bf-mm-card-title', title: nodeLabel(node) }, nodeLabel(node)),
            h('span', { className: 'bf-mm-card-kind' }, moduleNodeKindLabel(node, t))),
          h('div', { className: 'bf-mm-card-summary' }, query !== '' ? nodePathLabel(node) || node.summary : node.summary),
          h('div', { className: 'bf-mm-card-stats' }, renderNodeBadges(node)),
          h('div', { className: 'bf-mm-card-actions' },
            children.length > 0 ? h('button', {
              className: 'bf-btn bf-btn-sm',
              onClick: (event) => { event.stopPropagation(); enter(); },
            }, t('mmEnterNode')) : null,
            previewButton(node, true),
            chatButton(node, singlePage(node))));
      };

      const pageRows = useMemo(() => {
        if (viewMode !== 'pages') return [];
        if (!query) return directory;
        // An exact page file must not bring along its siblings just because
        // the owner also has that file in its search terms.
        const specific = directory.filter(({ page }) => pageText(page).includes(query));
        if (specific.length) return specific;
        return directory.filter(({ node }) => {
          for (let owner = node; owner; owner = nodeById.get(owner.parentId)) {
            if (scopeIds && !scopeIds.has(owner.id)) break;
            if (matchedIds.has(owner.id)) return true;
          }
          return false;
        });
      }, [viewMode, directory, query, nodeById, scopeIds, matchedIds]);

      const renderPageRow = ({ key, node, page }) => {
        const owner = node ? [nodePathLabel(node), nodeLabel(node)].filter(Boolean).join(' / ') : t('mmUnassigned');
        const name = page.evidence === 'legacy_role' && node ? nodeLabel(node) : page.name || node?.name || page.file.split('/').pop();
        const openSource = () => openFile(page.file, node?.id ?? null);
        const select = () => node ? handleSelectNode(node.id) : openSource();
        const embedded = page.kind === 'embedded_ui';
        const reason = embedded ? 'mmEmbeddedUi' : blockPreview(page);
        const checked = !reason && catalog?.revision === revision && !!catalog.reasonFor;
        const label = ({
          mmPreviewReasonOffline: 'mmNotConnected', mmPreviewLayout: 'mmLayoutOnly',
          mmPreviewChoice: 'mmRouteChoices', mmPreviewReasonDynamic: 'mmPreviewState_dynamic_params',
          mmPreviewReasonChanged: 'mmPageChanged', mmPreviewMissing: 'mmNoMatch', mmEmbeddedUi: 'mmEmbeddedUi',
        })[reason] ?? (checked ? 'mmPageMatched' : 'mmNeedsVerification');
        const location = page.file + (page.line ? ':' + page.line : '');
        const hint = reason ? t(reason) : t('mmPreview');
        return h('div', {
          key, className: 'bf-mm-page-row' + (node && selectedNodeId === node.id ? ' is-selected' : ''),
        },
          h('div', { className: 'bf-mm-page-main' },
            h('span', { className: 'bf-mm-page-icon' + (reason ? ' is-blocked' : ''), 'aria-hidden': true },
              h(Icon, { d: reason === 'mmPreviewLayout' ? ICON.cards : ICON.pages, size: 16 })),
            h('button', { type: 'button', className: 'bf-mm-page-name', title: name, onClick: select }, name),
            h('button', { type: 'button', className: 'bf-mm-page-path', title: location, onClick: openSource },
              h('span', { className: 'bf-mm-dir' }, location.slice(0, location.lastIndexOf('/') + 1)),
              location.split('/').pop())),
          h('button', { type: 'button', className: 'bf-mm-page-main', title: owner, onClick: select },
            h('span', { className: 'bf-mm-page-owner' }, node ? nodeLabel(node) : t('mmUnassigned')),
            page.route ? h('span', { className: 'bf-mm-page-path', title: page.route }, page.route) : null),
          h('span', {
            className: 'bf-mm-page-status' + (checked ? ' is-matched' : ''),
            title: [hint, ...(page.dynamicParams ?? [])].join(' '),
          }, t(label)),
          h('div', { className: 'bf-mm-page-badges' },
            !embedded ? h('button', {
              type: 'button', className: 'bf-btn bf-btn-sm', disabled: !!mmBusy || !!opening || !!reason, title: hint,
              onClick: () => handlePreviewPage(page, node),
            }, h(Icon, { d: ICON.preview, size: 12 }), t('mmOpenPreviewShort')) : null,
            chatButton(node, page)));
      };

      const changeCount = checkResult
        ? (checkResult.added?.length ?? 0) + (checkResult.modified?.length ?? 0)
          + (checkResult.deleted?.length ?? 0) + (checkResult.renamed?.length ?? 0)
        : 0;
      const diff = checkResult ? [
        ...checkResult.added.map(path => '+ ' + path), ...checkResult.modified.map(path => '~ ' + path),
        ...checkResult.deleted.map(path => '− ' + path), ...checkResult.renamed.map(r => r.from + ' → ' + r.to),
      ] : [];
      const changedNodes = nodes.filter(n => checkResult?.affectedNodeIds.includes(n.id));
      const impact = changedNodes.filter(n => !n.parentId).map(n => n.name);
      const staleFiles = useMemo(() => new Set(checkResult
        ? [...checkResult.deleted, ...checkResult.modified, ...checkResult.renamed.map(r => r.from)] : []), [checkResult]);
      const stale = item => staleFiles.has(item.file);
      const normalizedInstruction = normalizeClientInstruction(instruction);
      const unchangedInstruction = Boolean(snapshot)
        && normalizeClientInstruction(snapshot?.instruction) === normalizedInstruction;
      const cacheAction = moduleMapCacheAction(maps, activeMapId, instruction, Boolean(snapshot));
      const checkOnly = cacheAction.action === 'update' && !draftAction && !changeCount;
      const currentFiles = nodeFiles && selectedNode && nodeFiles.nodeId === selectedNode.id ? nodeFiles : null;

      const groupedFiles = useMemo(() => {
        if (!currentFiles?.items?.length) return [];
        const groups = new Map();
        const byDomain = selectedNode?.kind === 'api_summary';
        for (const item of currentFiles.items) {
          const groupKey = byDomain
            ? (item.domain || t('mmRole_api'))
            : t('mmRole_' + item.role);
          if (!groups.has(groupKey)) groups.set(groupKey, []);
          groups.get(groupKey).push(item);
        }
        return [...groups.entries()];
      }, [currentFiles, selectedNode, t]);

      const selectedChildren = selectedNode ? (childrenByParent.get(selectedNode.id) ?? []) : [];
      const selectedVKind = selectedNode ? moduleVisualKind(selectedNode) : 'module';
      const previewChoices = selectedNode?.kind === 'page' && selectedNode.ui?.pages?.length > 1
        ? selectedNode.ui.pages : [];
      const selectedPreviewReason = selectedNode && singlePage(selectedNode) ? blockPreview(singlePage(selectedNode)) : '';
      const detailPanel = selectedNode === null ? null : h('aside', { className: 'bf-side' },
        h('div', { className: 'bf-card' },
          h('div', { className: 'bf-node-head' },
            h('div', { className: 'bf-node-name' }, nodeLabel(selectedNode)),
            h('span', { className: 'bf-node-tools' },
              h('span', {
                className: 'bf-mm-kind-soft',
                style: {
                  color: MM_TEXT[selectedVKind],
                  background: `color-mix(in srgb, ${MM_COLOR[selectedVKind]} 12%, transparent)`,
                  borderColor: `color-mix(in srgb, ${MM_COLOR[selectedVKind]} 24%, transparent)`,
                },
              },
                h('i', { className: 'bf-dot', style: { background: MM_COLOR[selectedVKind] } }),
                moduleNodeKindLabel(selectedNode, t)),
              h('button', {
                className: 'bf-icon-btn', title: t('deselect'), 'aria-label': t('deselect'),
                onClick: () => setSelectedNodeId(null),
              }, '×'))),
          selectedNode.summary ? h('div', { className: 'bf-summary' }, selectedNode.summary) : null,
          selectedNode.ui || selectedNode.api ? h('div', { className: 'bf-mm-card-stats' }, renderNodeBadges(selectedNode)) : null,
          selectedNode.api?.endpoints?.length ? h('div', { className: 'bf-mm-meta' },
            selectedNode.api.endpoints.slice(0, 4).map(item => `${item.method} ${item.path}`).join(' · ')) : null,
          previewChoices.length > 0
            ? h('div', { className: 'bf-mm-choices' },
              h('div', { className: 'bf-summary' }, t('mmChoosePreview')),
              previewChoices.map((page, index) => h('div', { key: index + ':' + page.file, className: 'bf-mm-pair' },
                h('button', {
                  className: 'bf-btn bf-btn-sm', disabled: !!mmBusy || !!opening || !!blockPreview(page),
                  title: blockPreview(page) ? t(blockPreview(page)) : page.file,
                  onClick: () => handlePreviewPage(page, selectedNode),
                }, h(Icon, { d: ICON.preview, size: 13 }),
                h('span', null, page.file.split('/').pop() + (page.route ? ' · ' + page.route : ''))),
                chatButton(selectedNode, page))))
            : h('div', { className: 'bf-mm-pair' },
              previewButton(selectedNode, false),
              chatButton(selectedNode, singlePage(selectedNode), false)),
          selectedPreviewReason
            ? h('div', { className: 'bf-summary' }, t(selectedPreviewReason))
            : null,
          (selectedChildren.length > 0 || selectedNode.apiRefs?.length > 0) ? h('div', { className: 'bf-mm-side-actions' },
            selectedChildren.length > 0 ? h('button', {
              className: 'bf-btn bf-btn-sm',
              onClick: () => handleFocusNode(focusNodeId === selectedNode.id ? null : selectedNode.id),
            }, h(Icon, { d: ICON.focus, size: 13 }), focusNodeId === selectedNode.id ? t('mmExitFocus') : t('mmFocusNode')) : null,
            selectedChildren.length > 0 && selectedNode.id !== activeRoot.id ? h('button', {
              className: 'bf-btn bf-btn-sm',
              onClick: () => toggleExpand(selectedNode.id),
            }, expandedSet.has(selectedNode.id) ? t('mmCollapseChildren') : t('mmExpandChildren')) : null,
            selectedNode.apiRefs?.length > 0 ? h('button', {
              className: 'bf-btn bf-btn-sm',
              onClick: () => handleSelectNode(selectedNode.apiRefs[0]),
            }, t('mmApiRefs')) : null) : null,
          selectedNode.alsoUsedIn?.length > 0
            ? h('div', { className: 'bf-summary' }, `${t('mmAlsoUsedIn')}: ${selectedNode.alsoUsedIn.join(', ')}`)
            : null,
          selectedChildren.length > 0 ? h('div', { className: 'bf-files' },
            h('div', { className: 'bf-section-label' },
              h('span', null, t('mmSubNodes')),
              h('span', { className: 'bf-count' }, String(selectedChildren.length))),
            h('div', { className: 'bf-mm-children-list' },
              selectedChildren.map((child) => h('button', {
                key: child.id,
                className: 'bf-mm-row',
                onClick: () => {
                  if (!expandedSet.has(selectedNode.id)) toggleExpand(selectedNode.id);
                  handleSelectNode(child.id);
                },
              },
                h('i', { className: 'bf-dot', style: { background: MM_COLOR[moduleVisualKind(child)] } }),
                h('span', { className: 'bf-mm-row-name' }, nodeLabel(child)),
                h('span', { className: 'bf-mm-tag' }, moduleNodeKindLabel(child, t)))))) : null),
        h('div', { className: 'bf-card bf-card-grow' },
          h('div', { className: 'bf-section-label' },
            h('span', null, t('mmFilesSection')),
            h('span', { className: 'bf-count' }, String(currentFiles?.total ?? '…'))),
          groupedFiles.map(([groupLabel, groupItems]) => h('div', { key: groupLabel, className: 'bf-mm-file-group' },
            h('div', { className: 'bf-mm-file-group-head' },
              h('span', null, groupLabel),
              h('span', { className: 'bf-mm-file-group-count' }, `· ${groupItems.length}`)),
            groupItems.map((item) => {
              const loc = item.line ? `${item.file}:${item.line}` : item.file;
              const { dir, base } = splitFilePath(item.file);
              const baseLoc = item.line ? `${base}:${item.line}` : base;
              const isStale = stale(item);
              const statusCls = isStale || item.status === 'missing' ? ' is-warn' : item.status === 'located' ? ' is-ok' : '';
              return h('div', { key: item.id || loc, className: 'bf-mm-file-row' },
                h('div', { className: 'bf-mm-file-head' },
                  h('button', {
                    className: 'bf-file',
                    disabled: item.status === 'missing' || item.status === 'unchecked',
                    title: `${t('openFile')}\n${loc}`,
                    onClick: () => openFile(item.file),
                  }, baseLoc),
                  h('span', { className: 'bf-mm-file-actions' },
                    h('span', { className: `bf-mm-tag${statusCls}` }, isStale ? t('mmStale') :
                      t(({ located: 'mmLocated', missing: 'mmMissing' })[item.status] || 'mmUnverified')),
                    h('button', {
                      className: 'bf-icon-btn',
                      title: copiedLoc === loc ? t('mmCopiedLoc') : t('mmCopyLoc'),
                      'aria-label': t('mmCopyLoc'),
                      onClick: () => copyLocation(item.file, item.line),
                    }, h(Icon, { d: copiedLoc === loc ? ICON.check : ICON.copy, size: 13 })))),
                dir ? h('div', { className: 'bf-mm-file-dir', title: item.file }, dir) : null,
                item.symbol || item.service || item.responsibility
                  ? h('span', { className: 'bf-mm-meta' },
                    [item.symbol, item.service, item.responsibility].filter(Boolean).join(' · '))
                  : null);
            }))),
          currentFiles?.hasMore
            ? h('button', {
              className: 'bf-btn bf-btn-sm',
              disabled: mmBusy !== '',
              onClick: () => loadNodeFiles(selectedNode.id, currentFiles.items.length),
            }, t('mmLoadMoreFiles'))
            : null));

      const filteredSummaryText = formatFilterStats(snapshot?.coverage?.filteredStats, t);

      return h('div', { className: 'bf-mm-wrap' },
        dialog ? h(ConfirmDialog, {
          title: dialog.title, body: dialog.body, returnFocus: dialog.returnFocus, cancelLabel: t('cancel'), confirmLabel: t('mmConfirm'),
          primary: !dialog.destructive, onConfirm: () => { setDialog(null); dialog.confirm(); },
          onCancel: () => setDialog(null),
        }) : null,
        !snapshot || settingsOpen || isLongJob ? h('div', { className: 'bf-mm-command' },
          h('input', {
            type: 'text',
            className: 'bf-mm-cmd-input',
            value: instruction,
            disabled: Boolean(mmBusy),
            maxLength: 4000,
            placeholder: t('mmInstructionHint'),
            onChange: (event) => setInstruction(event.target.value),
            onKeyDown: (event) => {
              if (event.key === 'Enter' && mmBusy === '' && projectPath !== '') handleGenerateCommand();
            },
          }),
          isLongJob
            ? h('button', {
              className: 'bf-btn bf-btn-primary bf-mm-cmd-btn',
              disabled: true,
            }, `${t(mmBusy === 'update' ? 'mmUpdating' : 'mmGenerating')} ${elapsed}s`)
            : h('button', {
              className: 'bf-btn bf-btn-primary bf-mm-cmd-btn',
              disabled: mmBusy !== '' || projectPath === '',
              onClick: handleGenerateCommand,
            }, h(Icon, { d: ICON.refresh, size: 13 }), t(checkOnly ? 'mmCheckUpdates' : cacheAction.action === 'open'
              ? 'mmOpenCached'
              : cacheAction.action === 'resume' ? 'mmContinue' : cacheAction.action === 'update' ? 'mmUpdate' : 'mmGenerate'))) : null,
        isLongJob ? h(ModuleProgressCard, {
          progress: liveProgress, elapsed, onCancel: job ? () => job.controller.abort() : null, t,
        }) : null,
        h('div', { className: 'bf-mm-bar' + (snapshot ? ' is-saved' : '') },
          h('select', {
            className: 'bf-mm-select',
            'aria-label': t('mmMapSelect'),
            value: activeMapId,
            disabled: projectPath === '' || mmBusy !== '',
            onChange: (event) => {
              const nextId = event.target.value;
              run('load', signal => load(signal, nextId));
            },
          },
            maps.length === 0
              ? h('option', { value: '' }, t('mmDefaultMap'))
              : maps.map((item) => h('option', { key: item.mapId, value: item.mapId },
                item.corrupt ? t('mmCorrupt') : item.instruction?.slice(0, 48) || t('mmDefaultMap')))),
          snapshot ? h('span', { className: 'bf-mm-pill-meta' }, t('mmVersion', { v: snapshot.version })) : null,
          snapshot ? h('span', { className: 'bf-mm-pill-meta is-mono' }, snapshot.repoIdentity?.label || t('mmLocal')) : null,
          lastAudit
            ? h('span', { className: 'bf-mm-pill-meta' }, t('mmRequests', { n: lastAudit.requests, chars: lastAudit.inputChars }),
              lastAudit.totalTokens != null ? ' · ' + lastAudit.totalTokens + ' tokens' : '') : null,
          checkResult && !changeCount && checkResult.scanState === 'complete' && !checkResult.identityConflict
            ? h('span', { className: 'bf-mm-pill-meta is-clean' }, t(checkResult.mode === 'quick' ? 'mmQuickClean' : 'mmClean')) : null,
          h('span', { className: 'bf-spacer' }),
          snapshot ? h('button', {
            className: 'bf-btn bf-btn-sm bf-btn-ghost', 'aria-expanded': settingsOpen,
            onClick: () => setSettingsOpen(!settingsOpen),
          }, t('mmSettings')) : null,
          snapshot && (!settingsOpen || !checkOnly) ? h('button', {
            className: 'bf-btn bf-btn-sm',
            disabled: mmBusy !== '' || projectPath === '' || snapshot === null,
            onClick: () => handleCheckUpdates('full'),
          }, h(Icon, { d: ICON.refresh, size: 12 }), t('mmCheckUpdates')) : null,
          snapshot?.canUndo ? h('button', {
            className: 'bf-btn bf-btn-sm',
            disabled: mmBusy !== '',
            onClick: () => handleDelete('undo'),
          }, h(Icon, { d: ICON.undo, size: 12 }), t('mmUndo')) : null,
          mmBusy && !isLongJob && action.current ? h('button', { className: 'bf-btn bf-btn-sm', onClick: () => action.current?.abort() },
            t('mmBusy') + ' · ' + t('cancel')) : null,
          (activeMapId || maps.length > 0) ? h('span', { className: 'bf-mm-more' },
            h('button', {
              className: 'bf-btn bf-btn-sm bf-btn-ghost',
              title: t('mmMoreActions'),
              'aria-label': t('mmMoreActions'),
              'aria-haspopup': 'menu',
              'aria-expanded': moreOpen,
              disabled: mmBusy !== '',
              onClick: (event) => { event.stopPropagation(); setMoreOpen((open) => !open); },
            }, h(Icon, { d: ICON.more, size: 14 })),
            moreOpen ? h('div', { className: 'bf-menu', role: 'menu', onClick: (event) => event.stopPropagation() },
              activeMapId && unchangedInstruction ? h('button', {
                role: 'menuitem',
                onClick: () => { setMoreOpen(false); plan('generate'); },
              }, h(Icon, { d: ICON.refresh, size: 13 }), t('mmRebuild')) : null,
              activeMapId ? h('button', {
                role: 'menuitem',
                onClick: () => { setMoreOpen(false); handleDelete('map'); },
              }, h(Icon, { d: ICON.trash, size: 13 }), t('mmDeleteMap')) : null,
              maps.length > 0 ? h('button', {
                role: 'menuitem',
                className: 'bf-text-danger',
                onClick: () => { setMoreOpen(false); handleDelete('project'); },
              }, h(Icon, { d: ICON.trash, size: 13 }), t('mmDeleteProject')) : null) : null) : null),
        opening ? h('div', { className: 'bf-mm-banner', role: 'status' },
          t('mmPreviewChecking'), h('button', {
            className: 'bf-btn bf-btn-sm', onClick: () => { previewBridge.active?.abort(); setOpening(null); },
          }, t('cancel'))) : null,
        mmError || failure || (inspectPages && catalog?.revision === revision && catalog?.failed) ? h('div', { className: 'bf-error', role: 'alert' },
          h('div', { className: 'bf-error-main' },
            h('span', { className: 'bf-error-text' }, mmError || t(failure?.reason ?? 'mmPreviewCatalogFailed')),
            !mmError && failedPage ? chatButton(failedOwner, failedPage, true, failure.reason) : null,
            h('button', { className: 'bf-icon-btn', title: t('close'), 'aria-label': t('close'), onClick: clearError }, '×'))) : null,
        snapshot?.needsUpgrade && !isLongJob ? h('div', { className: 'bf-mm-banner is-upgrade', role: 'status' },
          h('span', null, t('mmUpgradeBanner')),
          h('span', { className: 'bf-spacer' }),
          h('button', { className: 'bf-btn bf-btn-sm bf-btn-primary', disabled: !!mmBusy, onClick: () => plan('generate') },
            t('mmUpgradeNow'))) : null,
        draftAction && !isLongJob && normalizedInstruction === normalizeClientInstruction(maps.find(m => m.mapId === activeMapId)?.instruction)
          ? h('div', { className: 'bf-mm-banner' }, t('mmDraft'),
            h('button', { className: 'bf-btn bf-btn-sm bf-btn-primary', disabled: !!mmBusy, onClick: () => plan(draftAction) },
              t('mmContinue'))) : null,
        checkResult?.identityConflict || (checkResult && checkResult.scanState !== 'complete')
          ? h('div', { className: 'bf-mm-banner' }, t(checkResult.identityConflict ? 'mmConflict' : 'mmPartial')) : null,
        checkResult && !checkResult.dismissed && changeCount > 0 ? h('div', { className: 'bf-mm-banner', role: 'status' },
          h('span', null, t('mmChangesSummary', { n: changeCount })),
          impact.length ? h('span', null, t('mmImpact', { list: impact.slice(0, 5).join('、') })) : null,
          h('details', null, h('summary', null, t('mmViewDiff')), h('div', { className: 'bf-mm-paths' }, diff.join('\n'))),
          h('span', { className: 'bf-spacer' }),
          h('button', { className: 'bf-btn bf-btn-sm bf-btn-primary', disabled: !!mmBusy || !unchangedInstruction || checkResult.identityConflict, onClick: () => plan('update') },
            mmBusy === 'update' ? t('mmUpdating')
              : checkResult.unresolved?.length === changeCount ? t('mmPendingFiles', { n: changeCount }) : t('mmUpdate')),
          h('button', { className: 'bf-btn bf-btn-sm', onClick: () => setCheckResult({ ...checkResult, dismissed: true }) }, t('mmLater'))) : null,
        snapshot === null
          ? h('div', { className: 'bf-canvas is-empty' },
            h('div', { className: 'bf-empty' },
              h('span', { className: 'bf-empty-icon' }, h('svg', {
                viewBox: '0 0 24 24', width: 26, height: 26, fill: 'none',
                stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round',
              },
                h('rect', { x: 2.5, y: 9, width: 6, height: 6, rx: 1.5 }),
                h('rect', { x: 14.5, y: 3, width: 7, height: 5, rx: 1.5 }),
                h('rect', { x: 14.5, y: 10, width: 7, height: 5, rx: 1.5 }),
                h('rect', { x: 14.5, y: 17, width: 7, height: 5, rx: 1.5 }),
                h('path', { d: 'M8.5 12h3 M11.5 5.5v14 M11.5 5.5h3 M11.5 12.5h3 M11.5 19.5h3' }))),
              h('div', { className: 'bf-empty-title' }, projectPath === '' ? t('noProject') : t('mmEmptyTitle')),
              h('div', { className: 'bf-empty-hint' }, projectPath === '' ? t('mmNoProjectHint') : t('mmEmptyHint')),
              projectList))
          : h('div', { className: 'bf-mm-stage-wrap' },
            h('div', { className: 'bf-mm-main' },
              h('div', {
                className: `bf-mm-graph-host${fullscreen === 'native' ? ' is-native' : fullscreen === 'page' ? ' is-page-max' : ''}`,
                ref: hostRef,
              },
                h('div', { className: 'bf-mm-toolbar' },
                  h('div', { className: 'bf-views', role: 'tablist', 'aria-label': t('viewSwitch') },
                    [
                      ['cards', ICON.cards, 'mmViewCards'],
                      ['pages', ICON.pages, 'mmViewPages'],
                      ['graph', ICON.graph, 'mmViewGraph'],
                      ['list', ICON.list, 'mmViewList'],
                    ].map(([mode, icon, labelKey]) => h('button', {
                      key: mode, role: 'tab', 'aria-selected': viewMode === mode,
                      className: `bf-view${viewMode === mode ? ' is-on' : ''}`,
                      onClick: () => {
                        const nextFocus = focusForModuleView(mode, focusNode, childrenByParent);
                        if (nextFocus !== focusNodeId) handleFocusNode(nextFocus);
                        setViewMode(mode);
                      },
                    }, h(Icon, { d: icon, size: 12 }), t(labelKey)))),
                  viewMode === 'cards' ? h('button', {
                    className: 'bf-btn bf-btn-sm bf-mm-only-pages', 'aria-pressed': onlyPages,
                    onClick: () => setOnlyPages(!onlyPages),
                  }, h(Icon, { d: onlyPages ? ICON.check : ICON.pages, size: 13 }), t('mmOnlyPages')) : null,
                  viewMode === 'graph' ? h('span', { className: 'bf-mm-tsep', 'aria-hidden': true }) : null,
                  viewMode === 'graph' ? h('div', { className: 'bf-views' },
                    [
                      [1, t('mmDepth1')],
                      [2, t('mmDepth2')],
                      [3, t('mmDepthAll')],
                    ].map(([lvl, label]) => h('button', {
                      key: lvl, type: 'button',
                      className: `bf-view${activeDepth === lvl ? ' is-on' : ''}`,
                      onClick: () => setDepthLevel(lvl),
                    }, label))) : null,
                  h('div', { className: 'bf-mm-search' },
                    h(Icon, { d: ICON.search, size: 12 }),
                    h('input', {
                      type: 'text',
                      value: search,
                      placeholder: t('mmSearchHint'),
                      'aria-label': t('mmSearchHint'),
                      onChange: (event) => {
                        setSearch(event.target.value);
                        setSelectedNodeId(null);
                      },
                    }),
                    search ? h('button', {
                      type: 'button',
                      className: 'bf-mm-search-clear',
                      title: t('mmClearSearch'),
                      'aria-label': t('mmClearSearch'),
                      onClick: () => setSearch(''),
                    }, '×') : null),
                  h('span', { className: 'bf-spacer' }),
                  viewMode === 'graph' ? h('div', { className: 'bf-legend' },
                    [
                      ['module', t('mmKindModule')],
                      ['middleware', t('mmTagMiddleware')],
                      ['page', t('mmKindPage')],
                      ['feature', t('mmKindFeature')],
                      ['api_summary', t('mmKindApiSummary')],
                    ].map(([kind, label]) => h('span', { key: kind, className: 'bf-legend-item' },
                      h('i', { className: 'bf-dot', style: { background: MM_COLOR[kind] } }), label))) : null,
                  viewMode === 'graph' ? h('div', { className: 'bf-zoom' },
                    h('button', {
                      title: t('zoomOut'), 'aria-label': t('zoomOut'),
                      onClick: () => { setZoomTouched(true); setZoom((z) => Math.max(0.3, Math.round((z - 0.1) * 100) / 100)); },
                    }, '−'),
                    h('span', null, `${Math.round(zoom * 100)}%`),
                    h('button', {
                      title: t('zoomIn'), 'aria-label': t('zoomIn'),
                      onClick: () => { setZoomTouched(true); setZoom((z) => Math.min(2, Math.round((z + 0.1) * 100) / 100)); },
                    }, '+'),
                    h('button', {
                      title: t('zoomFit'), 'aria-label': t('zoomFit'),
                      onClick: () => { setZoomTouched(true); applyFit('all'); },
                    }, h(Icon, { d: ICON.fit, size: 13 })),
                    h('button', {
                      title: fullscreen ? t('exitFullscreen') : t('fullscreen'),
                      'aria-label': fullscreen ? t('exitFullscreen') : t('fullscreen'),
                      onClick: toggleFullscreen,
                    }, h(Icon, { d: fullscreen ? ICON.collapse : ICON.expand, size: 13 })),
                    h('span', { className: 'bf-export' },
                      h('button', {
                        title: t('exportMenu'), 'aria-label': t('exportMenu'), 'aria-haspopup': 'menu', 'aria-expanded': exportOpen,
                        onClick: (event) => { event.stopPropagation(); setExportOpen((open) => !open); },
                      }, h(Icon, { d: ICON.download, size: 13 })),
                      exportOpen ? h('div', { className: 'bf-menu', role: 'menu', onClick: (event) => event.stopPropagation() },
                        h('button', { role: 'menuitem', onClick: exportMermaid }, t('exportMermaid')),
                        h('button', { role: 'menuitem', onClick: exportSvg }, t('exportSvg'))) : null)) : null),
                focusNode ? h('div', { className: 'bf-mm-scope' },
                  breadcrumbs.length > 0 ? h('div', { className: 'bf-mm-crumbs', 'aria-label': 'breadcrumb' },
                    h('button', {
                      type: 'button', className: 'bf-mm-crumb',
                      onClick: () => handleFocusNode(null),
                    }, t('mmAllSystem')),
                    breadcrumbs.map((crumb, idx) => h(React.Fragment, { key: crumb.id },
                      h('span', { className: 'bf-mm-crumb-sep' }, '›'),
                      h('button', {
                        type: 'button',
                        className: `bf-mm-crumb${idx === breadcrumbs.length - 1 ? ' is-here' : ''}`,
                        onClick: () => { if (idx < breadcrumbs.length - 1) handleFocusNode(crumb.id); },
                      }, nodeLabel(crumb))))) : null,
                  viewMode === 'pages' ? h('span', { className: 'bf-mm-tag' }, t('mmEntries', { n: pageRows.length })) : null,
                  h('button', { className: 'bf-btn', onClick: () => handleSelectNode(focusNode.id) },
                    t('mmFilesSection') + ' · ' + focusNode.fileCount),
                  chatButton(focusNode, null, false, null, true)) : null,
                viewMode === 'graph'
                  ? h('div', {
                    className: `bf-canvas is-pannable${panning ? ' is-panning' : ''}${query !== '' && matchedIds.size === 0 ? ' is-empty' : ''}`,
                    ref: canvasRef,
                    onClick: (event) => { if (event.target === event.currentTarget) setSelectedNodeId(null); },
                    onClickCapture: (event) => {
                      if (panRef.current?.moved) { event.stopPropagation(); panRef.current = null; }
                    },
                    onPointerDown: startPan,
                  },
                    query !== '' && matchedIds.size === 0
                      ? h('div', { className: 'bf-empty' }, h('div', { className: 'bf-empty-hint' }, t('mmSearchEmpty')))
                      : graphLayout ? h('div', { className: 'bf-stage' },
                        h(ModuleGraphView, {
                          rootNode: graphRoot,
                          layout: graphLayout,
                          childrenByParent,
                          expandedSet,
                          query,
                          matchedIds,
                          selectedNodeId,
                          onSelect: handleSelectNode,
                          onToggleExpand: toggleExpand,
                          onFocusNode: handleFocusNode,
                          nodeLabel,
                          zoom,
                          t,
                        })) : null)
                  : viewMode === 'list'
                    ? h('div', { className: 'bf-mm-outline' },
                      h('div', {
                        className: 'bf-mm-tree-list',
                        ref: treeRef,
                        onScroll: saveScroll,
                      }, renderOutlineNodes(focusNode ? focusNode.id : '__root__', 0)))
                    : viewMode === 'pages'
                      ? h('div', { className: 'bf-mm-page-list', ref: treeRef, onScroll: saveScroll },
                        h('div', { className: 'bf-mm-page-head' },
                          ...['mmPageLocation', 'mmPageOwner', 'mmPreviewStatus', 'mmPageActions'].map(key => h('span', { key }, t(key)))),
                        pageRows.length > 0 ? pageRows.map(renderPageRow) : h('div', { className: 'bf-mm-empty-inline' }, t(query !== '' ? 'mmSearchEmpty' : 'mmNoPages')))
                      : h('div', {
                        className: 'bf-mm-cards', ref: treeRef,
                        onScroll: saveScroll,
                      },
                        cardNodes.length > 0 ? cardNodes.map(renderCard) : h('div', { className: 'bf-mm-empty-inline' }, t(query !== '' ? 'mmSearchEmpty' : 'mmSelectNode'))),
                viewMode === 'graph' && !selectedNode ? h('div', { className: 'bf-mm-tip' }, t('mmQuickTip')) : null,
                notice !== '' ? h('div', { className: 'bf-notice', role: 'status' }, notice) : null),
              snapshot.coverage && (snapshot.coverage.uncovered?.length > 0 || filteredSummaryText)
                ? h('details', { className: 'bf-mm-uncovered' },
                  h('summary', null, [
                    filteredSummaryText ? t('mmProgressFiltered', { n: snapshot.coverage.filteredStats.total }) + `（${filteredSummaryText}）` : '',
                    snapshot.coverage.uncovered?.length ? `${t('mmUncovered')} · ${snapshot.coverage.uncovered.length}` : '',
                  ].filter(Boolean).join(' · ')),
                  snapshot.coverage.uncovered?.length ? h('div', { className: 'bf-mm-paths' }, snapshot.coverage.uncovered
                    .slice(0, 120).map(item => item.path + ' · ' + item.reason).join('\n')) : null)
                : null),
            detailPanel));
    }

    function Page(ctx, t) {
      return function BusinessFlowPage() {
        const [mmEnabled, setMmEnabled] = usePersisted('mmEnabled', false);
        const [projectPath, setProjectPath] = usePersisted('projectPath', '');
        useEffect(() => { rememberProject(projectPath); }, [projectPath]);
        const flowKey = flowStateKey(projectPath);
        const [business, setBusiness] = usePersisted(flowKey + ':business', '');
        const [graph, setGraph] = usePersisted(flowKey + ':graph', null);
        /** Project the graph on screen was drawn from; drafts and new sessions always use it. */
        const [graphProject, setGraphProject] = usePersisted(flowKey + ':graphProject', '');
        const [currentId, setCurrentId] = usePersisted(flowKey + ':currentId', null);
        const [selectedId, setSelectedId] = usePersisted(flowKey + ':selectedId', null);
        const [requirement, setRequirement] = usePersisted(flowKey + ':requirement', '');
        const [prompt, setPrompt] = usePersisted(flowKey + ':prompt', '');
        /** The prompt card stays while the user edits, even if they clear the text. */
        const [promptShown, setPromptShown] = usePersisted(flowKey + ':promptShown', false);
        const [busy, setBusy] = usePersisted(flowKey + ':busy', '');
        const [error] = usePersisted(flowKey + ':error', '');
        /** Host text behind a translated error, and how to retry the failed action (if it can be). */
        const [errorDetail, setErrorDetail] = usePersisted(flowKey + ':errorDetail', '');
        const [errorRetry] = usePersisted(flowKey + ':errorRetry', null);
        const setError = useCallback((message) => {
          setFlowState(projectPath, { error: message, errorDetail: '', errorRetry: null });
        }, [projectPath]);
        /** Show a failed request in the user's language, keep the original text, and offer retry. */
        const failWith = useCallback((failure, retry, targetProject = projectPath) => {
          const friendly = friendlyError(failure, t);
          const original = String(failure?.message ?? '');
          setFlowState(targetProject, {
            error: friendly,
            errorDetail: failure?.name === 'AbortError' || original === friendly ? '' : original,
            errorRetry: failure?.name === 'AbortError' ? null : retry,
          });
        }, [projectPath, t]);
        /** Model check: `ok` with the provider/model, `nomodel`, `fail`, or '' while unknown. */
        const [modelStatus, setStatus] = useState({ state: '', text: '' });
        const status = { ...modelStatus, text: modelStatus.state === 'nomodel' ? t('pingNoModel')
          : modelStatus.state === 'fail' ? t('pingFail') + ': ' + modelStatus.text : modelStatus.text };
        const [copied, setCopied] = useState(false);
        const [history, setHistory] = useState([]);
        const [historyLoading, setHistoryLoading] = useState(true);
        const [historyError, setHistoryError] = useState('');
        const [historyOpen, setHistoryOpen] = useState(false);
        const [projects, setProjects] = useState([]);
        const [projectsLoading, setProjectsLoading] = useState(true);
        const [projectsError, setProjectsError] = useState('');
        const [projectsOpen, setProjectsOpen] = useState(false);
        const [projectsVersion] = usePersisted('projectsVersion', 0);
        const projectsRequest = useRef(0);
        const refreshProjects = useCallback(async () => {
          const request = ++projectsRequest.current;
          setProjectsLoading(true);
          try {
            const value = await api('/projects');
            if (request !== projectsRequest.current) return;
            setProjects(Array.isArray(value.projects) ? value.projects : []);
            const scanErrors = Array.isArray(value.errors) ? value.errors : [];
            setProjectsError(scanErrors.length ? scanErrors.map(item => item.message).join(' · ') : '');
          } catch (error) {
            if (request !== projectsRequest.current) return;
            setProjects([]);
            setProjectsError(error.message);
          } finally {
            if (request === projectsRequest.current) setProjectsLoading(false);
          }
        }, []);
        const [confirm, setConfirm] = useState(null);
        const [confirmBusy, setConfirmBusy] = useState(false);
        const [zoom, setZoom] = useState(1);
        const [zoomTouched, setZoomTouched] = useState(false);
        const [fullscreen, setFullscreen] = useState('');
        const [focusTable, setFocusTable] = useState(null);
        const [view, setView] = usePersisted(flowKey + ':view', 'flow');
        const [parents, setParents] = usePersisted(flowKey + ':parents', []);
        /** History record the graph on screen is compared with, if any. */
        const [compareId, setCompareId] = usePersisted(flowKey + ':compareId', null);
        const [, setLocaleTick] = useState(0);
        const canvasRef = useRef(null);
        const graphRef = useRef(null);
        const projectOpenSeq = useRef(0);
        /** The live Session of the graph on screen, so its prompt refinements continue there. */
        const analysisSession = flowRef(projectPath, 'analysisSession', '');
        /** The running analysis or draft request, so the user can cancel it. */
        const runControl = flowRef(projectPath, 'runControl', null);
        const [busySince, setBusySince] = usePersisted(flowKey + ':busySince', 0);
        const [now, setNow] = useState(Date.now());
        const longRunning = busy === 'analyze' || busy === 'update' || busy === 'draft';
        useEffect(() => {
          if (!longRunning) return undefined;
          const timer = window.setInterval(() => setNow(Date.now()), 1000);
          return () => window.clearInterval(timer);
        }, [longRunning]);
        const elapsed = longRunning && busySince > 0 ? Math.max(0, Math.round((now - busySince) / 1000)) : 0;
        const cancelRun = useCallback(() => { runControl.current?.abort(); }, [runControl]);

        const selected = graph?.nodes.find((n) => n.id === selectedId) ?? null;
        const views = useMemo(() => VIEWS.map((item) => {
          const sub = deriveView(graph, item.id);
          return { id: item.id, graph: sub, count: sub === null ? 0 : sub.nodes.length };
        }), [graph]);
        // A record without anything of the chosen kind falls back to the overview; the disabled
        // button shows why.
        const activeView = views.find((item) => item.id === view && item.count > 0) ?? views[0];
        const shown = activeView.graph;
        const [canvasSize, setCanvasSize] = useState({ width: 0, height: 0 });
        const sizeBucket = `${Math.round(canvasSize.width / 80)}x${Math.round(canvasSize.height / 80)}`;
        const layout = useMemo(
          () => (shown === null ? null : pickLayout(shown, canvasSize)),
          // eslint-disable-next-line react-hooks/exhaustive-deps
          [shown, sizeBucket],
        );

        const usage = useMemo(() => tableUsage(graph), [graph]);
        const shownIds = useMemo(() => new Set(shown?.nodes.map((n) => n.id) ?? []), [shown]);
        const focusIds = focusTable === null ? null : (usage.get(focusTable) ?? []).filter((id) => shownIds.has(id));

        const switchView = useCallback((next) => {
          setView(next);
          setZoomTouched(false);
          const sub = views.find((item) => item.id === next)?.graph;
          if (selectedId !== null && sub && !sub.nodes.some((n) => n.id === selectedId)) setSelectedId(null);
        }, [views, selectedId, projectPath]);
        // Records saved before table detection carry no `tables` field on any node.
        const tablesKnown = graph !== null && graph.nodes.some((n) => Array.isArray(n.tables));

        // A different node starts a fresh requirement. Compared with the previous selection (not run on
        // mount), so returning to the panel keeps what was typed for the selected node.
        const lastSelected = useRef({ projectPath, selectedId });
        useEffect(() => {
          const previous = lastSelected.current;
          lastSelected.current = { projectPath, selectedId };
          if (previous.projectPath !== projectPath || previous.selectedId === selectedId) return;
          setRequirement('');
          setPrompt('');
          setPromptShown(false);
          setFocusTable(null);
        }, [projectPath, selectedId]);

        useEffect(() => { setFocusTable(null); }, [graph]);

        useEffect(() => {
          if (mmEnabled) return;
          const onKey = (event) => {
            if (event.key !== 'Escape' || confirm !== null) return;
            if (historyOpen) setHistoryOpen(false);
            else if (fullscreen === 'page') setFullscreen('');
            else if (focusTable !== null) setFocusTable(null);
            else if (selectedId !== null) setSelectedId(null);
          };
          window.addEventListener('keydown', onKey);
          return () => window.removeEventListener('keydown', onKey);
        }, [selectedId, historyOpen, fullscreen, confirm, focusTable, projectPath, mmEnabled]);

        const loadHistory = useCallback(async () => {
          setHistoryLoading(true);
          setHistoryError('');
          try {
            const value = await api('/history');
            let remote = Array.isArray(value.entries) ? value.entries.filter(validEntry) : [];
            const legacy = readLegacyHistory();
            const known = new Set(remote.map((entry) => entry.id));
            const missing = legacy.filter((entry) => !known.has(entry.id));
            if (missing.length > 0) {
              const merged = await api('/history/save', { method: 'POST', body: { entries: missing } });
              markProjectsChanged();
              remote = Array.isArray(merged.entries) ? merged.entries.filter(validEntry) : remote;
            }
            if (legacy.length > 0) dropLegacyHistory();
            setHistory(sortHistory(remote));
          } catch (e) {
            setHistoryError(e.message);
          } finally {
            setHistoryLoading(false);
          }
        }, []);

        useEffect(() => { loadHistory(); }, [loadHistory]);
        useEffect(() => { refreshProjects(); }, [refreshProjects, projectsVersion]);

        useEffect(() => {
          const locale = ctx.get('locale');
          if (locale === undefined || typeof locale.subscribe !== 'function') return undefined;
          return locale.subscribe(() => setLocaleTick((value) => value + 1));
        }, []);

        useEffect(() => {
          let controller;
          const refresh = async () => {
            controller?.abort();
            controller = new AbortController();
            const { signal } = controller;
            try {
              const value = await api('/ping', { signal });
              if (!signal.aborted) setStatus(value.configured
                ? { state: 'ok', text: `${value.provider}/${value.model}` }
                : { state: 'nomodel' });
            } catch (e) {
              if (!signal.aborted) setStatus({ state: 'fail', text: e.message });
            }
          };
          refresh();
          window.addEventListener('focus', refresh);
          return () => { controller.abort(); window.removeEventListener('focus', refresh); };
        }, [mmEnabled, projectPath]);

        useEffect(() => {
          if (!historyOpen) return undefined;
          const close = () => setHistoryOpen(false);
          const timer = window.setTimeout(() => window.addEventListener('click', close), 0);
          return () => {
            window.clearTimeout(timer);
            window.removeEventListener('click', close);
          };
        }, [historyOpen]);

        useEffect(() => {
          if (!projectsOpen) return undefined;
          const close = () => setProjectsOpen(false);
          const dismiss = event => { if (event.key === 'Escape') close(); };
          window.addEventListener('keydown', dismiss);
          const timer = window.setTimeout(() => window.addEventListener('click', close), 0);
          return () => {
            window.clearTimeout(timer);
            window.removeEventListener('keydown', dismiss);
            window.removeEventListener('click', close);
          };
        }, [projectsOpen]);

        useEffect(() => {
          const el = canvasRef.current;
          if (el === null) return undefined;
          const measure = () => setCanvasSize((current) => (
            current.width === el.clientWidth && current.height === el.clientHeight
              ? current
              : { width: el.clientWidth, height: el.clientHeight }));
          measure();
          if (typeof ResizeObserver === 'undefined') return undefined;
          const observer = new ResizeObserver(measure);
          observer.observe(el);
          return () => observer.disconnect();
        }, [graph === null, mmEnabled]);

        // Fit the whole graph into the visible canvas (both axes); a very large graph stops at 50%
        // and scrolls inside the canvas instead of shrinking into unreadable boxes.
        /** `readable` keeps text legible (may scroll); `all` shows the whole graph at once. */
        const applyFit = useCallback((mode = 'readable') => {
          if (layout === null) return;
          const raw = mode === 'all' ? fitScale(layout, canvasSize) : readableScale(layout, canvasSize);
          const next = Math.max(MIN_SCALE, Math.round(raw * 100) / 100);
          setZoom((current) => (current === next ? current : next));
          const el = canvasRef.current;
          if (el !== null) el.scrollTo?.({ left: 0, top: 0 });
        }, [layout, canvasSize]);

        useEffect(() => {
          if (!zoomTouched) applyFit();
        }, [applyFit, zoomTouched]);

        // Keep the selected node (or the nodes of a highlighted table) on screen: opening the side
        // panel narrows the canvas and re-fits the zoom, which would otherwise scroll it away.
        useEffect(() => {
          const ids = focusIds !== null && focusIds.length > 0 ? focusIds : selectedId !== null ? [selectedId] : [];
          const el = canvasRef.current;
          if (ids.length === 0 || el === null) return undefined;
          const frame = window.requestAnimationFrame(() => {
            const boxes = ids
              .map((id) => [...el.querySelectorAll('.bf-node')].find((node) => node.dataset.id === id))
              .filter(Boolean)
              .map((node) => node.getBoundingClientRect());
            if (boxes.length === 0) return;
            const view = el.getBoundingClientRect();
            const union = {
              left: Math.min(...boxes.map((b) => b.left)), right: Math.max(...boxes.map((b) => b.right)),
              top: Math.min(...boxes.map((b) => b.top)), bottom: Math.max(...boxes.map((b) => b.bottom)),
            };
            const pad = 16;
            const inside = union.left >= view.left + pad && union.right <= view.right - pad
              && union.top >= view.top + pad && union.bottom <= view.bottom - pad;
            if (inside) return;
            // Centre the group when it fits, otherwise bring its top-left corner into view.
            const fitsX = union.right - union.left <= view.width - 2 * pad;
            const fitsY = union.bottom - union.top <= view.height - 2 * pad;
            const dx = fitsX ? (union.left + union.right) / 2 - (view.left + view.right) / 2 : union.left - view.left - pad;
            const dy = fitsY ? (union.top + union.bottom) / 2 - (view.top + view.bottom) / 2 : union.top - view.top - pad;
            el.scrollBy?.({ left: dx, top: dy, behavior: 'smooth' });
          });
          return () => window.cancelAnimationFrame(frame);
        }, [selectedId, focusIds, zoom, layout]);

        // Zoom with Ctrl/⌘ + wheel or a trackpad pinch (sent as ctrl+wheel), keeping the point under the
        // pointer in place. Native listener: React's wheel handlers are passive and cannot prevent the
        // page zoom/scroll.
        const zoomRef = useRef(zoom);
        zoomRef.current = zoom;
        useEffect(() => {
          const el = canvasRef.current;
          if (el === null || graph === null) return undefined;
          const onWheel = (event) => {
            if (!event.ctrlKey && !event.metaKey) return;
            event.preventDefault();
            const from = zoomRef.current;
            const to = Math.min(2, Math.max(MIN_SCALE, Math.round(from * Math.exp(-event.deltaY * 0.01) * 100) / 100));
            if (to === from) return;
            const box = el.getBoundingClientRect();
            const px = event.clientX - box.left;
            const py = event.clientY - box.top;
            const anchorX = (el.scrollLeft + px) / from;
            const anchorY = (el.scrollTop + py) / from;
            setZoomTouched(true);
            setZoom(to);
            window.requestAnimationFrame(() => {
              el.scrollLeft = anchorX * to - px;
              el.scrollTop = anchorY * to - py;
            });
          };
          el.addEventListener('wheel', onWheel, { passive: false });
          return () => el.removeEventListener('wheel', onWheel);
        }, [graph === null, mmEnabled]);

        // Drag the empty canvas (or the drawing's background) to pan; nodes keep their click.
        const panRef = useRef(null);
        const [panning, setPanning] = useState(false);
        const startPan = useCallback((event) => {
          const el = canvasRef.current;
          if (el === null || event.button !== 0 || event.target.closest?.('.bf-node, button, .bf-float, .bf-diff')) return;
          const pan = { x: event.clientX, y: event.clientY, left: el.scrollLeft, top: el.scrollTop, moved: false };
          panRef.current = pan;
          const move = (moveEvent) => {
            const dx = moveEvent.clientX - pan.x;
            const dy = moveEvent.clientY - pan.y;
            if (!pan.moved && Math.hypot(dx, dy) < 4) return;
            if (!pan.moved) { pan.moved = true; setPanning(true); }
            el.scrollLeft = pan.left - dx;
            el.scrollTop = pan.top - dy;
          };
          const end = () => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', end);
            window.removeEventListener('pointercancel', end);
            setPanning(false);
            if (!pan.moved) panRef.current = null;
          };
          window.addEventListener('pointermove', move);
          window.addEventListener('pointerup', end);
          window.addEventListener('pointercancel', end);
        }, []);

        // Browser fullscreen of the graph area, with an in-page maximise fallback.
        useEffect(() => {
          const onChange = () => {
            const active = document.fullscreenElement === graphRef.current && graphRef.current !== null;
            setFullscreen((current) => (active ? 'native' : current === 'native' ? '' : current));
            setZoomTouched(false);
          };
          document.addEventListener('fullscreenchange', onChange);
          return () => document.removeEventListener('fullscreenchange', onChange);
        }, []);

        const toggleFullscreen = useCallback(async () => {
          if (fullscreen === 'native') {
            try { await document.exitFullscreen?.(); } catch { setFullscreen(''); }
            return;
          }
          if (fullscreen === 'page') { setFullscreen(''); setZoomTouched(false); return; }
          const el = graphRef.current;
          try {
            if (el && typeof el.requestFullscreen === 'function' && document.fullscreenEnabled !== false) {
              await el.requestFullscreen();
              return;
            }
          } catch {
            /* refused by the shell: fall back to maximising inside the panel */
          }
          setFullscreen('page');
          setZoomTouched(false);
        }, [fullscreen]);

        const selectProject = useCallback((path) => {
          projectOpenSeq.current++;
          if (path) {
            const emptyBusinessKey = flowStateKey('') + ':business';
            const targetBusinessKey = flowStateKey(path) + ':business';
            const targetBusiness = PAGE_STATE.get(targetBusinessKey);
            if ((!PAGE_STATE.has(targetBusinessKey) || targetBusiness === '') && PAGE_STATE.get(emptyBusinessKey)) {
              setPageState(targetBusinessKey, PAGE_STATE.get(emptyBusinessKey));
            }
          }
          setProjectPath(path);
        }, [setProjectPath]);

        const pick = useCallback(async () => {
          const ui = ctx.get('uiWorkspace');
          if (ui === undefined) { setError('uiWorkspace service unavailable'); return; }
          try {
            const seq = ++projectOpenSeq.current;
            const path = await ui.pickDirectory();
            if (!path || seq !== projectOpenSeq.current) return;
            const value = await api('/resolve-project', { method: 'POST', body: { projectPath: path } });
            if (seq === projectOpenSeq.current) selectProject(value.projectPath);
          } catch (e) { setError(e.message); }
        }, [selectProject, setError]);

        const remember = useCallback(async (entry, targetProject = projectPath) => {
          try {
            // Earlier analyses of the same business are kept so they can be compared; "Update" reuses
            // the record's id and so replaces only that record.
            const value = await api('/history/upsert', { method: 'POST', body: { entry } });
            if (Array.isArray(value.entries)) setHistory(sortHistory(value.entries.filter(validEntry)));
            refreshProjects();
          } catch (e) {
            // Shown on the page too: the drawer that also lists it is usually closed.
            const message = `${t('historySaveFail')}: ${e.message}`;
            setHistoryError(message);
            setFlowState(targetProject, { error: message, errorDetail: '', errorRetry: null });
          }
        }, [projectPath, t, refreshProjects]);

        const loadRecord = useCallback((entry) => {
          const targetProject = entry.projectPath;
          selectProject(targetProject);
          flowRef(targetProject, 'analysisSession', '').current = '';
          lastSelected.current = { projectPath: targetProject, selectedId: null };
          setFlowState(targetProject, {
            business: entry.business || entry.graph.business || '', parents: [], view: 'flow',
            graph: entry.graph, graphProject: targetProject, currentId: entry.id, compareId: null,
            selectedId: null, requirement: '', prompt: '', promptShown: false,
            error: '', errorDetail: '', errorRetry: null,
          });
          setZoomTouched(false);
          setHistoryOpen(false);
          setProjectsOpen(false);
        }, [selectProject]);

        const runAnalysis = useCallback(async (path, text, keepId, focus) => {
          const { controller, token } = beginFlowRun(path, keepId ? 'update' : 'analyze');
          const read = (key, fallback) => {
            const stateKey = flowStateKey(path) + ':' + key;
            return PAGE_STATE.has(stateKey) ? PAGE_STATE.get(stateKey) : fallback;
          };
          const sessionRef = flowRef(path, 'analysisSession', '');
          try {
            // Aborting closes the request; the Host then stops the agent turn and disposes its Session.
            const value = await api('/analyze', {
              method: 'POST', body: { projectPath: path, business: text, focus, ...PAGE_STATE.get('mm:' + JSON.stringify(path) + ':reference') }, signal: controller.signal,
            });
            if (!flowRunCurrent(path, token)) return;
            if (path === PAGE_STATE.get('projectPath') && value.retrieval?.source === 'module') setNotice(t('mmMapEvidence'));
            else if (path === PAGE_STATE.get('projectPath') && value.retrieval?.reason && value.retrieval.reason !== 'no_unique_map') setNotice(t('mmExpandedSearch'));
            const nextGraph = value.graph ?? null;
            if (nextGraph === null) {
              if (!focus && !keepId) {
                setFlowState(path, {
                  graph: null, selectedId: null, currentId: null, parents: [], requirement: '', prompt: '', promptShown: false,
                });
              }
              setFlowState(path, {
                error: t('noMatch') + (focus || keepId ? ' ' + t('unchanged') : ''), errorDetail: '', errorRetry: null,
              });
              return;
            }
            const updates = {
              view: 'flow', compareId: null, graph: nextGraph, graphProject: path,
              selectedId: null, requirement: '', prompt: '', promptShown: false,
            };
            if (focus) {
              updates.parents = [...read('parents', []), {
                graph: read('graph', null), graphProject: read('graphProject', ''), currentId: read('currentId', null),
                selectedId: read('selectedId', null), view: read('view', 'flow'), requirement: read('requirement', ''),
                prompt: read('prompt', ''), promptShown: read('promptShown', false), session: sessionRef.current,
              }];
            } else if (!keepId) updates.parents = [];
            const id = keepId || newEntryId();
            updates.currentId = id;
            sessionRef.current = value.sessionId ?? '';
            setFlowState(path, updates);
            setZoomTouched(false);
            await remember({ id, at: Date.now(), projectPath: path, business: text, graph: nextGraph }, path);
          } catch (e) {
            if (flowRunCurrent(path, token)) failWith(e, { kind: 'analysis', text, keepId, focus }, path);
          } finally {
            finishFlowRun(path, token, controller);
          }
        }, [remember, failWith, t]);

        const cachedAnalysis = useMemo(
          () => findCachedAnalysis(history, projectPath, business),
          [history, projectPath, business],
        );
        const analyze = useCallback(() => {
          if (cachedAnalysis) return loadRecord(cachedAnalysis);
          return runAnalysis(projectPath, business.trim(), null);
        }, [cachedAnalysis, loadRecord, runAnalysis, projectPath, business]);
        const reanalyze = useCallback(
          () => runAnalysis(projectPath, business.trim(), null),
          [runAnalysis, projectPath, business],
        );
        const current = history.find((entry) => entry.id === currentId) ?? null;
        const compare = compareId === null || compareId === currentId ? null : history.find((entry) => entry.id === compareId) ?? null;
        const diff = useMemo(() => (compare === null || graph === null ? null : graphDiff(compare.graph, graph)), [compare, graph]);
        const addedIds = useMemo(() => (diff === null ? null : new Set(diff.addedNodes.map((node) => node.id))), [diff]);
        const update = useCallback(() => {
          if (current === null) return runAnalysis(projectPath, business.trim(), null);
          return runAnalysis(current.projectPath, current.business || business.trim(), current.id);
        }, [runAnalysis, current, projectPath, business]);

        const draft = useCallback(async () => {
          if (!selected || !graphProject) return;
          const targetProject = graphProject;
          const nodeId = selected.id;
          const graphAtRequest = graph;
          const { controller, token } = beginFlowRun(targetProject, 'draft');
          const sessionRef = flowRef(targetProject, 'analysisSession', '');
          const read = (key, fallback) => {
            const stateKey = flowStateKey(targetProject) + ':' + key;
            return PAGE_STATE.has(stateKey) ? PAGE_STATE.get(stateKey) : fallback;
          };
          try {
            const value = await api('/draft', {
              signal: controller.signal,
              method: 'POST',
              body: { projectPath: targetProject, business: graph?.business || business, node: selected, graph, requirement, sessionId: sessionRef.current },
            });
            if (!flowRunCurrent(targetProject, token)) return;
            sessionRef.current = value.sessionId ?? '';
            // The user may have picked another node (or record) while the model was writing; the
            // prompt belongs to the node it was drafted for, so a late answer is dropped.
            if (read('selectedId', null) !== nodeId || read('graph', null) !== graphAtRequest) return;
            setFlowState(targetProject, { prompt: value.prompt, promptShown: true });
          } catch (e) {
            if (flowRunCurrent(targetProject, token)) failWith(e, { kind: 'draft', nodeId }, targetProject);
          } finally {
            finishFlowRun(targetProject, token, controller);
          }
        }, [graphProject, business, graph, selected, requirement, failWith]);

        const openSession = useCallback(async () => {
          const targetProject = graphProject;
          const { controller, token } = beginFlowRun(targetProject, 'open');
          try {
            const workspaces = ctx.get('workspaces');
            const ui = ctx.get('uiWorkspace');
            if (workspaces === undefined || ui === undefined) throw new Error('workspace services unavailable');
            const view = await workspaces.create({ path: targetProject });
            const id = view && (view.id ?? view.workspaceId);
            if (id === undefined) throw new Error('workspace create returned no id');
            ui.startSession(id, { prompt, whenDraftExists: 'replace' });
          } catch (e) {
            if (!controller.signal.aborted) setFlowState(targetProject, { error: `${t('openFail')}: ${e.message}`, errorDetail: '', errorRetry: null });
          } finally {
            finishFlowRun(targetProject, token, controller);
          }
        }, [graphProject, prompt, t]);

        const [exportOpen, setExportOpen] = useState(false);
        useEffect(() => {
          if (!exportOpen) return undefined;
          const close = () => setExportOpen(false);
          window.addEventListener('click', close);
          return () => window.removeEventListener('click', close);
        }, [exportOpen]);
        const exportMermaid = useCallback(async () => {
          setExportOpen(false);
          if (shown === null) return;
          try {
            await navigator.clipboard.writeText(toMermaid(shown, t));
            setError('');
            setNotice(t('exportedMermaid'));
          } catch (e) { setError(`${t('exportFailed')}: ${e?.message ?? e}`); }
        }, [shown]);
        const exportSvg = useCallback(() => {
          setExportOpen(false);
          const svg = graphRef.current?.querySelector('svg.bf-svg');
          const page = graphRef.current?.closest('.bf-page');
          if (!svg || !page) return;
          try {
            downloadText(`${fileStem(graph?.business || business)}.svg`, svgForDownload(svg, page), 'image/svg+xml');
          } catch (e) { setError(`${t('exportFailed')}: ${e?.message ?? e}`); }
        }, [graph, business]);
        const [notice, setNotice] = useState('');
        useEffect(() => {
          if (notice === '') return undefined;
          const timer = window.setTimeout(() => setNotice(''), 1800);
          return () => window.clearTimeout(timer);
        }, [notice]);

        const openProject = useCallback(async (project) => {
          if (!project?.exists) {
            setNotice(t('projectMissing'));
            return;
          }
          const openSeq = ++projectOpenSeq.current;
          let flowEntry = project.latestFlowId ? history.find(entry => entry.id === project.latestFlowId) ?? null : null;
          const hasMap = (project.mapCount ?? 0) > 0 || (project.draftCount ?? 0) > 0;
          const preferMap = hasMap && (project.latestModuleAt ?? 0) >= (project.latestFlowAt ?? 0);
          if (!preferMap && project.latestFlowId && flowEntry === null) {
            try {
              const value = await api('/history');
              if (openSeq !== projectOpenSeq.current) return;
              const entries = sortHistory((Array.isArray(value.entries) ? value.entries : []).filter(validEntry));
              setHistory(entries);
              flowEntry = entries.find(entry => entry.id === project.latestFlowId) ?? null;
            } catch (error) {
              if (openSeq === projectOpenSeq.current) setProjectsError(error.message);
              return;
            }
          }
          if (openSeq !== projectOpenSeq.current) return;
          setProjectsOpen(false);
          if (preferMap) {
            setMmEnabled(true);
            selectProject(project.path);
            return;
          }
          if (flowEntry) {
            setMmEnabled(false);
            const key = flowStateKey(project.path);
            if (PAGE_STATE.get(key + ':busy') || PAGE_STATE.get(key + ':graph')) selectProject(project.path);
            else loadRecord(flowEntry);
            return;
          }
          if (hasMap) {
            setMmEnabled(true);
            selectProject(project.path);
            return;
          }
          selectProject(project.path);
          if ((project.flowCount ?? 0) > 0) setNotice(t('projectNoRestorable'));
        }, [history, loadRecord, selectProject, setMmEnabled, t]);

        const projectTypeText = (project) => (project.types ?? [])
          .map(type => t('projectType_' + type)).filter(Boolean).join(' · ');
        const renderProjectCard = (project) => h('button', {
          key: project.path,
          type: 'button',
          className: 'bf-project-card' + (project.path === projectPath ? ' is-current' : ''),
          disabled: !project.exists,
          title: project.exists ? project.path : `${project.path} · ${t('projectMissing')}`,
          onClick: (event) => { event.stopPropagation(); openProject(project); },
        },
          h('span', { className: 'bf-project-name' }, project.name || project.path),
          h('span', { className: 'bf-project-meta' },
            [projectTypeText(project), project.latestAt ? formatWhen(project.latestAt) : '', project.exists ? '' : t('projectMissing')]
              .filter(Boolean).join(' · ')),
          h('span', { className: 'bf-project-path' }, shortPath(project.path)));

        const openFile = useCallback(async (file) => {
          try {
            await api('/open-file', { method: 'POST', body: { projectPath: graphProject, file } });
          } catch (e) { setError(`${t('openFileFail')}: ${e.message}`); }
        }, [graphProject]);

        const copy = useCallback(async () => {
          try {
            await navigator.clipboard.writeText(prompt);
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
          } catch { /* clipboard unavailable */ }
        }, [prompt]);

        const confirmDelete = useCallback(async () => {
          if (confirm === null) return;
          setConfirmBusy(true);
          try {
            const body = confirm.kind === 'entry' ? { ids: [confirm.id] }
              : confirm.kind === 'project' ? { projectPath: confirm.projectPath }
                : { all: true };
            const value = await api('/history/delete', { method: 'POST', body });
            setHistory(sortHistory((value.entries ?? []).filter(validEntry)));
            refreshProjects();
            setConfirm(null);
          } catch (e) {
            setHistoryError(e.message);
            setConfirm(null);
          } finally {
            setConfirmBusy(false);
          }
        }, [confirm, refreshProjects]);

        const analyzeDisabled = historyLoading || busy !== '' || projectPath === '' || business.trim() === '';
        const step = prompt !== '' ? 4 : graph !== null ? 3 : business.trim() !== '' ? 2 : 1;
        const maximised = fullscreen !== '';

        const reference = item => {
          const ref = item.evidence;
          const status = t(['located', 'inferred'].includes(item.confidence) ? item.confidence : 'unchecked');
          if (!ref || typeof ref.file !== 'string') return h('span', { className: 'bf-summary' }, status);
          return h('button', { className: 'bf-file', onClick: () => openFile(ref.file), title: t('openFile') },
            status + ' · ' + ref.file + ':' + ref.line + ' · ' + ref.symbol);
        };
        const nodeCard = selected === null ? null : [
          h('div', { key: 'head', className: 'bf-card' },
            h('div', { className: 'bf-node-head' },
              h('div', { className: 'bf-node-name' }, selected.name),
              h('span', { className: 'bf-node-tools' },
                h('span', { className: 'bf-kind', style: { background: KIND_COLOR[selected.kind] ?? KIND_COLOR.process } },
                  kindLabel(selected.kind, t)),
                h('button', {
                  className: 'bf-icon-btn', title: t('deselect'), 'aria-label': t('deselect'),
                  onClick: () => setSelectedId(null),
                }, '×'))),
            selected.summary === '' ? null : h('div', { className: 'bf-summary' }, selected.summary),
            selected.actor ? h('div', { className: 'bf-summary' }, t('actor') + ' · ' + selected.actor) : null,
            selected.before || selected.after ? h('div', { className: 'bf-summary' },
              t('states') + ' · ' + (selected.before || '…') + ' → ' + (selected.after || '…')) : null,
            reference(selected),
            graph.edges.filter(e => e.from === selected.id && e.kind === 'flow').map((edge, i) => {
              const target = graph.nodes.find(n => n.id === edge.to);
              if (!target) return null;
              return h('div', { key: i, className: 'bf-files' },
                h('button', { className: 'bf-file', onClick: () => { setView('flow'); setSelectedId(target.id); } },
                  [edge.label, target.name, edge.state].filter(Boolean).join(' → ')), reference(edge));
            }),
            h('button', { className: 'bf-btn bf-btn-block', disabled: busy !== '', onClick: () =>
              runAnalysis(graphProject, (current?.business || graph.business || business) + ' / ' + selected.name,
                null, { name: selected.name, files: [...new Set([selected.evidence?.file, ...selected.files].filter(Boolean))] }) }, t('expand')),
            h(TablesSection, { node: selected, usage, focusTable, setFocusTable, known: tablesKnown, t }),
            selected.files.length > 0 ? h('div', { className: 'bf-files' },
              h('div', { className: 'bf-section-label' }, t('relatedFiles')),
              selected.files.map((file, index) => h('button', {
                key: `${file}-${index}`, className: 'bf-file', title: `${t('openFile')}\n${file}`,
                onClick: () => openFile(file),
              }, file)))
              : null),
        ];

        const sidePanel = selected === null || maximised ? null : h('aside', { className: 'bf-side' },
          nodeCard,
          h('div', { key: 'req', className: 'bf-card' },
            h('div', { className: 'bf-section-label' }, t('requirement')),
            h('textarea', {
              className: 'bf-input', rows: 3, value: requirement,
              placeholder: t('requirementHint'),
              onChange: (e) => setRequirement(e.target.value),
              onKeyDown: (e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && busy === '' && requirement.trim() !== '') draft();
              },
            }),
            busy === 'draft'
              ? h('div', { className: 'bf-run bf-run-block' },
                h('span', { className: 'bf-run-time', role: 'status' }, `${t('drafting')} ${elapsed}s`),
                h('button', { className: 'bf-btn', onClick: cancelRun }, t('cancelRun')))
              : h('button', {
                className: 'bf-btn bf-btn-primary bf-btn-block', onClick: draft,
                disabled: busy !== '' || requirement.trim() === '',
              }, t('draft'))),
          !promptShown ? null : h('div', { key: 'prompt', className: 'bf-card bf-card-grow' },
            h('div', { className: 'bf-section-label' }, t('promptResult')),
            h('textarea', {
              className: 'bf-prompt-box', value: prompt, 'aria-label': t('promptResult'), spellCheck: false,
              onChange: (event) => setPrompt(event.target.value),
            }),
            h('div', { className: 'bf-prompt-hint' }, t('promptEditable')),
            h('div', { className: 'bf-actions' },
              h('button', { className: 'bf-btn', onClick: copy }, copied ? t('copied') : t('copyPrompt')),
              h('button', {
                className: 'bf-btn bf-btn-primary', onClick: openSession, disabled: busy !== '' || prompt.trim() === '',
              }, busy === 'open' ? t('opening') : t('openSession')))));

        // Overlays stay mounted briefly after closing so they can animate out.
        const drawerPresence = usePresence(historyOpen);
        const confirmPresence = usePresence(confirm);
        const shownConfirm = confirmPresence.value;
        const confirmSpec = !shownConfirm ? null
          : shownConfirm.kind === 'entry'
            ? { title: t('confirmDeleteTitle'), body: t('confirmDeleteBody', { name: shownConfirm.title || '—' }) }
            : shownConfirm.kind === 'project'
              ? { title: t('confirmDeleteProjectTitle'), body: t('confirmDeleteProjectBody', { name: shownConfirm.projectPath, n: shownConfirm.count }) }
              : { title: t('confirmClearTitle'), body: t('confirmClearBody', { n: shownConfirm.count }) };

        const recentProjectList = h(React.Fragment, null,
          projects.length ? h('div', { className: 'bf-project-caption' }, t('projects')) : null,
          projectsLoading ? h('div', { className: 'bf-project-empty-note' }, t('projectsLoading'))
            : projects.length > 0 ? h('div', { className: 'bf-project-list' }, projects.map(renderProjectCard)) : null,
          projectsError ? h('div', { className: 'bf-project-empty-note', role: 'status' }, projectsError) : null);

        const modeCheckbox = h('div', { className: 'bf-mm-toggle', role: 'group', 'aria-label': t('viewSwitch') },
          h('input', { type: 'checkbox', tabIndex: -1, checked: mmEnabled, 'aria-label': t('mmToggle'),
            onChange: event => setMmEnabled(event.target.checked) }),
          [false, true].map(on => h('button', {
            key: String(on), type: 'button', 'aria-pressed': mmEnabled === on, title: on ? t('mmToggleHint') : t('mmFlow'),
            onClick: () => setMmEnabled(on),
          }, t(on ? 'mmMap' : 'mmFlow'))));

        return h('div', { className: `bf-page${fullscreen === 'page' ? ' is-max' : ''}` },
          h('style', null, sharedPanelCss('.bf-page') + CSS),
          h('div', { className: 'bf-head', 'data-window-drag': true },
            h('span', { className: 'bf-brand' },
              h('span', { className: 'bf-brand-icon' }, h('svg', {
                viewBox: '0 0 24 24', width: 15, height: 15, fill: 'none',
                stroke: 'currentColor', strokeWidth: 1.9, strokeLinecap: 'round',
              },
                h('path', { d: 'M6 4v5a2 2 0 0 0 2 2h8a2 2 0 0 1 2 2v3' }),
                h('circle', { cx: 6, cy: 3.2, r: 1.6 }),
                h('circle', { cx: 18, cy: 19, r: 1.6 }))),
              t('pageTitle')),
            h('span', { className: 'bf-project' },
              h('span', { className: 'bf-chip', title: projectPath }, projectPath === '' ? t('noProject') : folderName(projectPath) || shortPath(projectPath)),
              h('button', { className: 'bf-btn bf-btn-sm bf-btn-ghost', onClick: pick }, projectPath === '' ? t('pickProject') : t('rePick')),
              h('span', { className: 'bf-project-switch' },
                h('button', {
                  className: `bf-btn bf-btn-sm bf-btn-ghost${projectsOpen ? ' is-on' : ''}`,
                  title: t('projects'), 'aria-label': t('projects'), 'aria-expanded': projectsOpen,
                  onClick: (event) => { event.stopPropagation(); setProjectsOpen(open => !open); },
                }, t('projects'), ' ▾'),
                projectsOpen ? h('div', { className: 'bf-project-menu', role: 'menu', onClick: event => event.stopPropagation() },
                  projectsLoading ? h('div', { className: 'bf-project-empty-note' }, t('projectsLoading'))
                    : projects.length > 0 ? h('div', { className: 'bf-project-list' }, projects.map(renderProjectCard))
                      : h('div', { className: 'bf-project-empty-note' }, t('projectsEmpty')),
                  projectsError ? h('div', { className: 'bf-project-empty-note', role: 'status' }, projectsError) : null) : null)),
            h('span', { className: 'bf-head-sep', 'aria-hidden': true }),
            modeCheckbox,
            h('span', { className: 'bf-spacer' }),
            mmEnabled ? null : h('div', { className: 'bf-steps' },
              [t('step1'), t('step2'), t('step3'), t('step4')].map((label, index) => h('span', {
                key: label, className: `bf-step${step > index ? ' on' : ''}`,
              }, h('i', null, String(index + 1)), label))),
            status.state === '' ? null : h('span', {
              className: `bf-status is-${status.state}`, title: status.text, role: status.state === 'ok' ? undefined : 'status',
            },
              h('i', { className: 'bf-dot' }),
              h('span', { className: 'bf-status-text' }, status.text)),
            mmEnabled ? null : h('button', {
              className: `bf-btn bf-btn-ghost${historyOpen ? ' is-on' : ''}`,
              onClick: (event) => { event.stopPropagation(); setHistoryOpen((open) => !open); },
            }, h(Icon, { d: ICON.history }), t('history'), history.length > 0
              ? h('span', { className: 'bf-badge' }, history.length > 999 ? '999+' : String(history.length))
              : null)),
          h('div', { className: 'bf-body' },
            mmEnabled
              ? h(ModuleMapWorkspace, { key: projectPath, ctx, projectPath, t, projectList: recentProjectList })
              : h(React.Fragment, null,
                h('div', { className: 'bf-main' },
                  h('div', { className: 'bf-ask' },
                    h('textarea', {
                  className: 'bf-input', value: business, rows: 2,
                  placeholder: t('businessHint'),
                  onChange: (e) => setBusiness(e.target.value),
                  onKeyDown: (e) => {
                    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !analyzeDisabled) analyze();
                  },
                }),
                busy === 'analyze' || busy === 'update'
                  ? h('div', { className: 'bf-run' },
                    h('span', { className: 'bf-run-time', role: 'status' }, t('analyzingFor', { s: elapsed })),
                    h('button', { className: 'bf-btn', onClick: cancelRun }, t('cancelRun')))
                  : h('div', { className: 'bf-analyze-actions' },
                    h('button', {
                      className: 'bf-btn bf-btn-primary bf-btn-ask', onClick: analyze, disabled: analyzeDisabled,
                      title: cachedAnalysis ? t('openCachedHint') : undefined,
                    }, t(cachedAnalysis ? 'openCached' : 'analyze')),
                    cachedAnalysis ? h('button', {
                      className: 'bf-btn bf-btn-ghost', onClick: reanalyze, disabled: analyzeDisabled,
                      title: t('reanalyzeHint'),
                    }, t('reanalyze')) : null)),
              busy === 'analyze' || busy === 'update' ? h('div', { className: 'bf-progress' }) : null,
              error !== '' ? h('div', { className: 'bf-error', role: 'alert' },
                h('div', { className: 'bf-error-main' },
                  h('span', { className: 'bf-error-text' }, error),
                  errorRetry && (errorRetry.kind === 'analysis' || errorRetry.nodeId === selected?.id) ? h('button', {
                    className: 'bf-btn bf-btn-sm', disabled: busy !== '',
                    onClick: () => {
                      setError('');
                      if (errorRetry.kind === 'analysis') runAnalysis(projectPath, errorRetry.text, errorRetry.keepId, errorRetry.focus);
                      else if (errorRetry.nodeId === selected?.id) draft();
                    },
                  }, t('retry')) : null,
                  h('button', { className: 'bf-icon-btn', title: t('close'), 'aria-label': t('close'), onClick: () => setError('') }, '×')),
                errorDetail ? h('div', { className: 'bf-error-detail' }, errorDetail) : null) : null,
              h('div', { className: `bf-graph${fullscreen === 'native' ? ' is-native' : ''}`, ref: graphRef },
                Array.isArray(graph?.warnings) && graph.warnings.length ? h('details', { className: 'bf-flow-warnings' },
                  h('summary', null, t('flowWarnings', { n: graph.warnings.reduce((sum, item) => sum + (item.count ?? 1), 0) })),
                  h('ul', null, graph.warnings.map(item => h('li', { key: item.code },
                    t('warning_' + item.code), ' × ', item.count ?? 1,
                    Array.isArray(item.nodes) && item.nodes.length ? ' · ' + item.nodes.join('、') : '')))) : null,
                graph !== null ? h('div', { className: 'bf-toolbar' },
                  h('div', { className: 'bf-views', role: 'tablist', 'aria-label': t('viewSwitch') },
                    views.map((item) => {
                      const label = t(`view${item.id[0].toUpperCase()}${item.id.slice(1)}`);
                      const empty = item.count === 0;
                      return h('button', {
                        key: item.id,
                        role: 'tab',
                        'aria-selected': item.id === activeView.id,
                        className: `bf-view${item.id === activeView.id ? ' is-on' : ''}`,
                        disabled: empty,
                        title: empty
                          ? t('viewEmpty')
                          : `${t(`view${item.id[0].toUpperCase()}${item.id.slice(1)}Hint`)} · ${t('viewCount', { n: item.count })}`,
                        onClick: () => switchView(item.id),
                      }, label);
                    })),
                  parents.length ? h('button', { className: 'bf-btn bf-btn-sm', disabled: busy !== '', onClick: () => {
                    const prev = parents[parents.length - 1];
                    setParents(parents.slice(0, -1)); setGraph(prev.graph); setGraphProject(prev.graphProject);
                    setCurrentId(prev.currentId); setSelectedId(prev.selectedId); setView(prev.view);
                    analysisSession.current = prev.session;
                    lastSelected.current = { projectPath, selectedId: prev.selectedId };
                    setCompareId(null); setZoomTouched(false); setError('');
                    setPrompt(prev.prompt); setRequirement(prev.requirement); setPromptShown(prev.promptShown);
                  } }, '← ' + t('back')) : null,
                  graph.truncated ? h('span', { className: 'bf-count' }, t('truncated')) : null,
                  h('span', { className: 'bf-graph-title', title: graph.business || business }, graph.business || business),
                  h('span', { className: 'bf-count' },
                    `${shown.nodes.length} ${t('nodes')} · ${shown.edges.length} ${t('edges')}${current ? ` · ${formatWhen(current.at)}` : ''}`),
                  h('button', {
                    className: 'bf-btn bf-btn-sm', onClick: update, disabled: busy !== '' || (current === null && analyzeDisabled),
                    title: t('updateHint'),
                  }, h(Icon, { d: ICON.refresh, size: 13 }), busy === 'update' ? t('updating') : t('update')),
                  h('span', { style: { flex: 1 } }),
                  h('div', { className: 'bf-legend' },
                    KIND_ORDER.filter((kind) => shown.nodes.some((n) => n.kind === kind)).map((kind) => h('span', { key: kind, className: 'bf-legend-item' },
                      h('i', { className: 'bf-dot', style: { background: KIND_COLOR[kind] } }),
                      kindLabel(kind, t))),
                    h('span', { className: 'bf-legend-sep bf-legend-edge', 'aria-hidden': true }),
                    ['flow', 'data', 'auth'].filter((kind) => shown.edges.some((e) => e.kind === kind)).map((kind) => h('span', { key: kind, className: 'bf-legend-item bf-legend-edge' },
                      h('svg', { width: 18, height: 8, 'aria-hidden': true },
                        h('path', {
                          d: 'M1 4h16', stroke: EDGE_COLOR[kind], strokeWidth: 1.6, strokeLinecap: 'round',
                          strokeDasharray: kind === 'auth' ? '4 3' : undefined,
                        })),
                      t(`edge${kind[0].toUpperCase()}${kind.slice(1)}`)))),
                  h('div', { className: 'bf-zoom' },
                    h('button', {
                      title: t('zoomOut'), 'aria-label': t('zoomOut'),
                      onClick: () => { setZoomTouched(true); setZoom((z) => Math.max(0.3, Math.round((z - 0.1) * 100) / 100)); },
                    }, '−'),
                    h('span', null, `${Math.round(zoom * 100)}%`),
                    h('button', {
                      title: t('zoomIn'), 'aria-label': t('zoomIn'),
                      onClick: () => { setZoomTouched(true); setZoom((z) => Math.min(2, Math.round((z + 0.1) * 100) / 100)); },
                    }, '+'),
                    h('button', {
                      title: t('zoomFit'), 'aria-label': t('zoomFit'),
                      onClick: () => { setZoomTouched(true); applyFit('all'); },
                    }, h(Icon, { d: ICON.fit, size: 13 })),
                    h('button', {
                      title: maximised ? t('exitFullscreen') : t('fullscreen'),
                      'aria-label': maximised ? t('exitFullscreen') : t('fullscreen'),
                      onClick: toggleFullscreen,
                    }, h(Icon, { d: maximised ? ICON.collapse : ICON.expand, size: 13 })),
                    h('span', { className: 'bf-export' },
                      h('button', {
                        title: t('exportMenu'), 'aria-label': t('exportMenu'), 'aria-haspopup': 'menu', 'aria-expanded': exportOpen,
                        onClick: (event) => { event.stopPropagation(); setExportOpen((open) => !open); },
                      }, h(Icon, { d: ICON.download, size: 13 })),
                      exportOpen ? h('div', { className: 'bf-menu', role: 'menu', onClick: (event) => event.stopPropagation() },
                        h('button', { role: 'menuitem', onClick: exportMermaid }, t('exportMermaid')),
                        h('button', { role: 'menuitem', onClick: exportSvg }, t('exportSvg'))) : null))) : null,
                h('div', {
                  className: `bf-canvas${graph === null ? ' is-empty' : ' is-pannable'}${panning ? ' is-panning' : ''}`,
                  ref: canvasRef,
                  onClick: (event) => { if (event.target === event.currentTarget) setSelectedId(null); },
                  onClickCapture: (event) => {
                    // A drag that panned the canvas must not also clear the selection on release.
                    if (panRef.current?.moved) { event.stopPropagation(); panRef.current = null; }
                  },
                  onPointerDown: startPan,
                },
                  graph === null
                    ? h('div', { className: 'bf-empty' },
                      h('span', { className: 'bf-empty-icon' }, h('svg', {
                        viewBox: '0 0 24 24', width: 26, height: 26, fill: 'none',
                        stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round',
                      },
                        h('rect', { x: 3, y: 3, width: 7, height: 5, rx: 1.6 }),
                        h('rect', { x: 14, y: 3, width: 7, height: 5, rx: 1.6 }),
                        h('rect', { x: 8.5, y: 16, width: 7, height: 5, rx: 1.6 }),
                        h('path', { d: 'M6.5 8v3.5h11V8 M12 11.5V16' }))),
                      h('div', { className: 'bf-empty-title' }, t('emptyGraph')),
                      h('div', { className: 'bf-empty-hint' }, t('emptyHint')),
                      h('ol', { className: 'bf-empty-steps' },
                        [t('step1'), t('step2'), t('step3'), t('step4')].map((label, index) => h('li', {
                          key: label, className: step > index ? 'on' : '',
                        }, h('i', null, String(index + 1)), label))),
                      recentProjectList,
                      history.length > 0 ? h('button', {
                        className: 'bf-btn', onClick: (event) => { event.stopPropagation(); setHistoryOpen(true); },
                      }, h(Icon, { d: ICON.history }), t('openHistory', { n: history.length })) : null)
                    : h('div', { className: 'bf-stage' },
                      h(GraphView, { graph: shown, layout, selectedId, zoom, focusIds, addedIds, onSelect: setSelectedId, t }))),
                compare === null || diff === null ? null
                  : h(DiffCard, { diff, base: compare, onClose: () => setCompareId(null), t }),
                notice === '' ? null : h('div', { className: 'bf-notice', role: 'status' }, notice),
                maximised && selected !== null
                  ? h('div', { className: 'bf-float' }, nodeCard,
                    h('button', {
                      className: 'bf-btn bf-btn-primary bf-btn-block',
                      onClick: () => { if (fullscreen === 'native') document.exitFullscreen?.(); setFullscreen(''); },
                    }, t('refineInPanel')))
                  : null)),
                sidePanel)),
          !mmEnabled && drawerPresence.value ? h(HistoryDrawer, {
            exiting: drawerPresence.exiting,
            entries: history,
            loading: historyLoading,
            error: historyError,
            currentId,
            currentProject: projectPath,
            onPick: loadRecord,
            onAskDelete: setConfirm,
            onClose: () => setHistoryOpen(false),
            // Another run of the business on screen (same project and business text).
            comparable: (entry) => graph !== null && current !== null && entry.id !== currentId
              && entry.projectPath === current.projectPath && (entry.business || '') === (current.business || ''),
            onCompare: (entry) => { setCompareId(entry.id); setHistoryOpen(false); },
            t,
          }) : null,
          confirmSpec === null ? null : h(ConfirmDialog, {
            exiting: confirmPresence.exiting,
            title: confirmSpec.title,
            body: confirmSpec.body,
            confirmLabel: t('confirmDelete'),
            cancelLabel: t('cancel'),
            busy: confirmBusy,
            onConfirm: confirmDelete,
            onCancel: () => { if (!confirmBusy) setConfirm(null); },
          }));
      };
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        const localeOf = () => ctx.get('locale');
        // Resolve at call time: the panel follows a locale switch without re-applying.
        const fill = (text, values) => (values === undefined ? text
          : String(text).replace(/\{(\w+)\}/g, (all, name) => (values[name] === undefined ? all : String(values[name]))));
        const translate = (key, values) => fill(lookup(key), values);
        const lookup = (key) => {
          const locale = localeOf();
          if (locale === undefined) return EN[key] ?? key;
          const bound = locale.bind('business-flow');
          const value = bound(key);
          if (value !== key) return value;
          // The dictionary lookup fell through (unknown id or late registration):
          // fall back by the active language read straight from the snapshot.
          let active = '';
          try {
            active = locale.getLocale?.().active ?? '';
          } catch {
            /* snapshot unavailable */
          }
          const dict = /^zh/i.test(active) ? ZH : EN;
          return dict[key] ?? EN[key] ?? key;
        };
        const t = translate;
        const locale = localeOf();
        if (locale !== undefined) {
          ctx.effect(() => {
            const disposers = [];
            const add = (id, dict) => {
              if (typeof id !== 'string' || id === '') return;
              try {
                disposers.push(locale.register('business-flow', id, dict));
              } catch {
                /* already registered, or this build rejects the id */
              }
            };
            // The active id may be `zh`, `zh-CN`, `zh-Hans`, `zh-Hans-CN`, …; the
            // fallback chain otherwise walks straight to `en`, so register for
            // every locale the application declares plus the common tags.
            const declared = [];
            try {
              const snapshot = locale.getLocale?.();
              for (const entry of snapshot?.locales ?? []) {
                if (typeof entry?.id === 'string') declared.push(entry.id);
              }
            } catch {
              /* snapshot unavailable */
            }
            const ids = new Set(['en', 'zh', 'zh-CN', 'zh-Hans', 'zh-Hans-CN', ...declared]);
            for (const id of ids) {
              if (/^zh/i.test(id)) add(id, ZH);
              else if (/^en/i.test(id)) add(id, EN);
            }
            return () => {
              for (const dispose of disposers) {
                try {
                  dispose();
                } catch {
                  /* already removed */
                }
              }
            };
          }, 'business-flow locales');
        }


        ctx.inject?.(['remote', 'remote.pagePreview', 'uiWorkspace', 'workspaces', 'layout', 'sidebarRight'], scope => {
          if (typeof scope.remote.pagePreview.openMappedPage !== 'function') return;
          previewBridge.scope = scope;
          setPageState('mmPreviewSupported', true);
          scope.effect(() => () => {
            previewBridge.active?.abort();
            previewBridge.sessions.clear();
            previewBridge.lastCatalog = null;
            previewBridge.scope = null;
            setPageState('mmPreviewSupported', false);
          });
        });

        ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register(
            { name: 'sidebar.panellist', id: 'business-flow', order: 60, label: () => t('panelTitle') },
            PanelIcon,
          ));

        ctx.slots.inject('main', () =>
          ctx.slots.register({ name: 'main', key: 'business-flow' }, Page(ctx, t)));
      },
    };
  },
});
