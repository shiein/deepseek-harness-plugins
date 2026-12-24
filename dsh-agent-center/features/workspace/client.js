// Serialized by build.mjs. Must remain self-contained (no top-level imports or external variables).
export function createWorkspaceClient(React, ctx, workspace, themeMod, createRenderer) {
  const h = React.createElement;
  const { TerminalView, api: workspaceApi } = workspace;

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

  const SIDEBAR_WIDTH_KEY = 'dsh-agent-workspace:sidebar-width';
  const DEFAULT_SIDEBAR_WIDTH = 260;
  const MIN_SIDEBAR_WIDTH = 220;
  const MAX_SIDEBAR_WIDTH = 360;

  const STATUS_RANK = {
    blocked: 1,
    error: 2,
    done: 3,
    working: 4,
    starting: 5,
    unknown: 6,
    idle: 7,
    exited: 8,
  };

  const CONFIRM_CLOSE_STATES = new Set(['working', 'blocked', 'starting', 'unknown', 'error']);

  const DICT = {
    zh: {
      backToCenter: 'Agent 中心',
      spaces: 'Spaces',
      otherProjects: '其他项目',
      agents: 'Agents',
      scopeAll: '全部',
      scopeCurrent: '当前',
      newSession: '新建会话',
      fromHistory: '从历史继续',
      openFolder: '打开其他目录…',
      noTerminalsTitle: '还没有运行中的 Agent',
      noTerminalsHint: '你可以新建一个 Agent 会话，或从历史对话中继续。',
      disconnected: '连接已中断，任务仍在运行。正在重连…',
      reconnectNow: '立即重连',
      dshRestarted: 'DSH 已重启，此终端已结束',
      resumeSession: '继续会话',
      close: '关闭',
      cancel: '取消',
      retry: '重试',
      rename: '重命名',
      renameTitle: '重命名终端',
      renamePlaceholder: '输入终端名称（1–80 字符）',
      saveName: '保存名称',
      alwaysDark: '终端固定深色',
      copyPath: '复制项目路径',
      copyFailed: '无法复制项目路径，请检查剪贴板权限。',
      closeTerminal: '关闭终端',
      closeConfirmTitle: '关闭运行中的终端',
      closeConfirmBody: '关闭后，正在运行的任务会停止。',
      stopAndClose: '停止并关闭',
      closeFailed: '关闭失败：{error}',
      moreActions: '更多操作',
      collapseSidebar: '收起侧栏',
      expandSidebar: '展开侧栏',
      openSidebar: '打开侧栏',
      selectProject: '选择项目',
      selectAgent: '选择 Agent',
      noProjects: '没有可选项目，请先打开一个目录。',
      noAgents: '没有检测到支持命令行的 Agent。',
      notDetected: '未检测到',
      startAgent: '启动 {agent}',
      limitReached: '最多同时运行 8 个终端，请先关闭一个',
      cwdMissing: '项目目录不存在：{path}',
      commandNotFound: '找不到命令 {command}，请先安装或检查 PATH',
      exitedWithCode: '已退出，退出码 {code}',
      exitedNormally: '已退出',
      exitedInterrupted: '已中断（130）',
      runningTime: '{duration}',
      'status.blocked': '待操作',
      'status.error': '出错',
      'status.done': '已完成',
      'status.working': '进行中',
      'status.starting': '启动中',
      'status.unknown': '未上报',
      'status.idle': '空闲',
      'status.exited': '已退出',
      'kind.permission': '等待授权',
      'kind.question': '等待回答',
      'kind.auth': '等待登录',
      'live.blocked': '{title} 待操作：{detail}',
      'live.error': '{title} 出错：{detail}',
      unrecordedProject: '未记录项目',
      allSpaces: '全部 Space',
      pathCopied: '已复制路径',
      shortcuts: '快捷键',
      shortcutSwitch: '切换 Agent',
      shortcutUrgent: '待处理项',
      shortcutSidebar: '定位侧栏',
    },
    en: {
      backToCenter: 'Agent Center',
      spaces: 'Spaces',
      otherProjects: 'Other projects',
      agents: 'Agents',
      scopeAll: 'All',
      scopeCurrent: 'Current',
      newSession: 'New session',
      fromHistory: 'Resume from history',
      openFolder: 'Open folder…',
      noTerminalsTitle: 'No running Agents yet',
      noTerminalsHint: 'Start a new Agent session or continue one from History.',
      disconnected: 'Connection lost; tasks are still running. Reconnecting…',
      reconnectNow: 'Reconnect now',
      dshRestarted: 'DSH restarted and this terminal ended',
      resumeSession: 'Resume session',
      close: 'Close',
      cancel: 'Cancel',
      retry: 'Retry',
      rename: 'Rename',
      renameTitle: 'Rename terminal',
      renamePlaceholder: 'Enter terminal title (1–80 characters)',
      saveName: 'Save name',
      alwaysDark: 'Always dark terminal',
      copyPath: 'Copy project path',
      copyFailed: 'Could not copy the path. Check clipboard permissions.',
      closeTerminal: 'Close terminal',
      closeConfirmTitle: 'Close running terminal',
      closeConfirmBody: 'Closing this terminal will stop the running task.',
      stopAndClose: 'Stop and close',
      closeFailed: 'Close failed: {error}',
      moreActions: 'More actions',
      collapseSidebar: 'Collapse sidebar',
      expandSidebar: 'Expand sidebar',
      openSidebar: 'Open sidebar',
      selectProject: 'Select project',
      selectAgent: 'Select Agent',
      noProjects: 'No projects available. Open a directory first.',
      noAgents: 'No CLI-capable Agents found.',
      notDetected: 'Not detected',
      startAgent: 'Start {agent}',
      limitReached: 'Up to 8 terminals can run at once; close one first',
      cwdMissing: 'Project folder does not exist: {path}',
      commandNotFound: 'Command {command} not found; install it or check PATH',
      exitedWithCode: 'Exited with code {code}',
      exitedNormally: 'Exited',
      exitedInterrupted: 'Interrupted (130)',
      runningTime: '{duration}',
      'status.blocked': 'Needs input',
      'status.error': 'Error',
      'status.done': 'Done',
      'status.working': 'Working',
      'status.starting': 'Starting',
      'status.unknown': 'No status',
      'status.idle': 'Idle',
      'status.exited': 'Exited',
      'kind.permission': 'Awaiting permission',
      'kind.question': 'Awaiting answer',
      'kind.auth': 'Awaiting sign-in',
      'live.blocked': '{title} needs input: {detail}',
      'live.error': '{title} error: {detail}',
      unrecordedProject: 'Unrecorded project',
      allSpaces: 'All Spaces',
      pathCopied: 'Path copied',
      shortcuts: 'Shortcuts',
      shortcutSwitch: 'Switch Agent',
      shortcutUrgent: 'Next urgent',
      shortcutSidebar: 'Focus sidebar',
    },
  };

  function tr(locale, key, vars) {
    const table = DICT[locale === 'en' ? 'en' : 'zh'];
    let out = table[key] || DICT.zh[key] || key;
    if (vars) {
      for (const [k, v] of Object.entries(vars)) out = out.replaceAll(`{${k}}`, String(v ?? ''));
    }
    return out;
  }

  function comparablePath(value) {
    const raw = String(value || '').trim();
    const windows = /^[A-Za-z]:[\\/]/.test(raw) || raw.startsWith('\\\\') || raw.includes('\\');
    let out = raw.replace(/\\/g, '/');
    if (out.length > 1) out = out.replace(/\/+$/, '');
    if (/^[A-Za-z]:$/.test(out)) out = `${out}/`;
    return windows ? out.toLowerCase() : out;
  }

  function baseName(path) {
    const norm = String(path || '').replace(/\\/g, '/').replace(/\/+$/, '');
    if (!norm) return '';
    const idx = norm.lastIndexOf('/');
    return idx >= 0 ? norm.slice(idx + 1) : norm;
  }

  function parentName(path) {
    const norm = String(path || '').replace(/\\/g, '/').replace(/\/+$/, '');
    const idx = norm.lastIndexOf('/');
    if (idx <= 0) return '';
    const parent = norm.slice(0, idx);
    const pIdx = parent.lastIndexOf('/');
    return pIdx >= 0 ? parent.slice(pIdx + 1) : parent;
  }

  function compactHomePath(path) {
    const text = String(path || '');
    return text.replace(/^\/Users\/[^/]+/, '~').replace(/^\/home\/[^/]+/, '~');
  }

  function formatDuration(ms, locale) {
    const sec = Math.max(0, Math.floor(ms / 1000));
    if (sec < 60) return locale === 'en' ? `${sec}s` : `${sec} 秒`;
    const min = Math.floor(sec / 60);
    if (min < 60) return locale === 'en' ? `${min}m` : `${min} 分钟`;
    const hr = Math.floor(min / 60);
    const remMin = min % 60;
    return locale === 'en' ? `${hr}h ${remMin}m` : `${hr} 小时 ${remMin} 分`;
  }

  function statusRank(terminal) {
    return STATUS_RANK[terminal?.status?.state] || STATUS_RANK.unknown;
  }

  function lastActivity(terminal) {
    return terminal?.status?.since || terminal?.exitedAt || terminal?.startedAt || 0;
  }

  function sortAgents(list) {
    return [...list].sort((a, b) => {
      const rankDiff = statusRank(a) - statusRank(b);
      if (rankDiff !== 0) return rankDiff;
      return lastActivity(b) - lastActivity(a);
    });
  }

  /**
   * Group terminals + catalog projects into Spaces (Section 5.5).
   * Disambiguates identical basenames with their parent directory name.
   */
  function buildSpaces(terminals, catalogProjects, locale) {
    const activeMap = new Map();
    for (const term of terminals) {
      const key = comparablePath(term.projectPath) || '::unknown';
      let space = activeMap.get(key);
      if (!space) {
        space = {
          key,
          path: term.projectPath || '',
          name: baseName(term.projectPath) || term.projectName || tr(locale, 'unrecordedProject'),
          parent: parentName(term.projectPath),
          terminals: [],
          runningCount: 0,
          topState: 'exited',
          lastActiveAt: 0,
          hasTerminals: true,
        };
        activeMap.set(key, space);
      }
      space.terminals.push(term);
      if (term.process !== 'exited') space.runningCount += 1;
      if ((STATUS_RANK[term.status?.state] || 99) < (STATUS_RANK[space.topState] || 99)) {
        space.topState = term.status?.state || 'unknown';
      }
      space.lastActiveAt = Math.max(space.lastActiveAt, lastActivity(term));
    }

    const otherSpaces = [];
    for (const proj of catalogProjects || []) {
      const key = comparablePath(proj.path);
      if (!key || activeMap.has(key)) continue;
      otherSpaces.push({
        key,
        path: proj.path,
        name: baseName(proj.path) || proj.name || proj.path,
        parent: parentName(proj.path),
        terminals: [],
        runningCount: 0,
        topState: null,
        lastActiveAt: proj.lastActiveAt || 0,
        hasTerminals: false,
      });
    }

    const activeSpaces = [...activeMap.values()].sort((a, b) => b.lastActiveAt - a.lastActiveAt);
    const all = [...activeSpaces, ...otherSpaces];
    const nameCounts = new Map();
    for (const s of all) {
      nameCounts.set(s.name, (nameCounts.get(s.name) || 0) + 1);
    }
    for (const s of all) {
      s.displayName = nameCounts.get(s.name) > 1 && s.parent ? `${s.parent}/${s.name}` : s.name;
    }
    return { activeSpaces, otherSpaces };
  }

  /**
   * Unified geometric 1.5px stroke SVG icons for all workspace controls (zero raw text symbols).
   */
  function UiIcon({ name, size = 16 }) {
    let body = null;
    if (name === 'folder' || name === 'sidebar' || name === 'terminal' || name === 'copy') {
      const paths = {
        folder: 'M1.5 4a1 1 0 0 1 1-1h4l1.5 1.75h5.5a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1Z',
        sidebar: 'M3 2.5h10q1 0 1 1v9q0 1-1 1H3q-1 0-1-1v-9q0-1 1-1ZM6 3v10',
        terminal: 'M2 4l4 4-4 4m6 0h6',
        copy: 'M6 6h8v8H6ZM10 3V2H2v8h1',
      };
      body = h('path', { d: paths[name], stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' });
    } else if (name === 'plus') {
      body = h('path', { d: 'M8 3.5v9M3.5 8h9', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' });
    } else if (name === 'close') {
      body = h('path', { d: 'M4.5 4.5l7 7m0-7-7 7', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' });
    } else if (name === 'more') {
      body = [
        h('circle', { key: 'a', cx: 3.5, cy: 8, r: 1.15, fill: 'currentColor' }),
        h('circle', { key: 'b', cx: 8, cy: 8, r: 1.15, fill: 'currentColor' }),
        h('circle', { key: 'c', cx: 12.5, cy: 8, r: 1.15, fill: 'currentColor' }),
      ];
    } else if (name === 'arrowLeft') {
      body = h('path', { d: 'M12 8H4.5m0 0L8 4.5M4.5 8L8 11.5', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' });
    } else if (name === 'chevronLeft') {
      body = h('path', { d: 'M10 3.5L5.5 8 10 12.5', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' });
    } else if (name === 'chevronRight') {
      body = h('path', { d: 'M6 3.5L10.5 8 6 12.5', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' });
    } else if (name === 'chevronDown') {
      body = h('path', { d: 'M4.5 6.25L8 9.75l3.5-3.5', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' });
    } else if (name === 'chevronSmallRight') {
      body = h('path', { d: 'M6.25 4.5L9.75 8l-3.5 3.5', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' });
    } else if (name === 'check') {
      body = h('path', { d: 'M3.5 8.5l3 3 6-6.5', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' });
    } else if (name === 'menu') {
      body = h('path', { d: 'M3 4.5h10M3 8h10M3 11.5h10', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' });
    }
    return h('svg', { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true }, body);
  }

  /**
   * 8 distinct geometric SVG shapes (16x16, stroke-width 1.5, currentColor) per Section 5.1 & 7.5.
   */
  function StatusIcon({ state, color, label, notified }) {
    const s = state || 'unknown';
    let shape;
    if (s === 'blocked') {
      // Half circle: outline circle + left filled semicircle
      shape = [
        h('circle', { key: 'c', cx: 8, cy: 8, r: 5, stroke: 'currentColor', strokeWidth: 1.5, fill: 'none' }),
        h('path', { key: 'h', d: 'M8 3a5 5 0 0 0 0 10V3z', fill: 'currentColor' }),
      ];
    } else if (s === 'error') {
      // Cross
      shape = h('path', { d: 'M4.5 4.5l7 7m0-7-7 7', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' });
    } else if (s === 'done') {
      // Checkmark
      shape = h('path', { d: 'M3.5 8.5l3 3 6-6.5', stroke: 'currentColor', strokeWidth: 1.5, fill: 'none', strokeLinecap: 'round', strokeLinejoin: 'round' });
    } else if (s === 'working') {
      // Solid circle (no animation per Section 7.5)
      shape = h('circle', { cx: 8, cy: 8, r: 4.5, fill: 'currentColor' });
    } else if (s === 'starting') {
      // Dashed circle
      shape = h('circle', { cx: 8, cy: 8, r: 4.5, stroke: 'currentColor', strokeWidth: 1.5, strokeDasharray: '2.2 2.2', fill: 'none' });
    } else if (s === 'unknown') {
      // Horizontal dash
      shape = h('path', { d: 'M4 8h8', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' });
    } else if (s === 'idle') {
      // Hollow circle
      shape = h('circle', { cx: 8, cy: 8, r: 4.5, stroke: 'currentColor', strokeWidth: 1.5, fill: 'none' });
    } else {
      // Exited: hollow square
      shape = h('rect', { x: 4, y: 4, width: 8, height: 8, rx: 1, stroke: 'currentColor', strokeWidth: 1.5, fill: 'none' });
    }
    return h('span', { className: 'dacw-status-wrap', style: color ? { color } : undefined, 'aria-label': label, role: 'img' },
      h('svg', { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true }, shape),
      notified ? h('span', { className: 'dacw-notify-dot', 'aria-hidden': true }) : null,
    );
  }

  function agentDetail(term, locale, nowMs, spaceName) {
    const detail = agentSubtitle(term, locale, nowMs);
    const state = term.status?.state || 'unknown';
    const progress = state === 'working' && Number.isFinite(term.status.progress) ? `${term.status.progress}%` : '';
    return [term.agentName, progress, detail === tr(locale, `status.${state}`) ? spaceName : detail].filter(Boolean).join(' · ');
  }

  function agentSubtitle(term, locale, nowMs) {
    const st = term.status || {};
    const state = st.state || 'unknown';
    if (state === 'blocked') {
      const kindText = st.kind ? tr(locale, `kind.${st.kind}`) : tr(locale, 'status.blocked');
      return st.message ? `${kindText}：${st.message}` : kindText;
    }
    if (state === 'error') {
      if (term.process === 'exited' && term.exitCode === 127) {
        return tr(locale, 'commandNotFound', { command: term.agentName || term.agentId });
      }
      if (st.message) return st.message;
      if (term.exitCode !== null && term.exitCode !== undefined) return tr(locale, 'exitedWithCode', { code: term.exitCode });
      if (term.error) return term.error;
      return tr(locale, 'status.error');
    }
    if (state === 'working') {
      if (st.message) return st.message;
      return formatDuration(nowMs - (st.since || term.startedAt || nowMs), locale);
    }
    if (state === 'done') {
      return st.message || tr(locale, 'status.done');
    }
    if (state === 'exited') {
      if (term.exitCode === 130) return tr(locale, 'exitedInterrupted');
      if (term.exitCode === 0) return tr(locale, 'exitedNormally');
      return term.exitCode != null ? tr(locale, 'exitedWithCode', { code: term.exitCode }) : tr(locale, 'exitedNormally');
    }
    if (state === 'starting') return tr(locale, 'status.starting');
    if (state === 'idle') return tr(locale, 'status.idle');
    return tr(locale, 'status.unknown');
  }

  /**
   * Centralized DSH sidebar auto-collapse controller (Section 6.3 & 13).
   * Only collapses if not already collapsed; only restores if still collapsed by us and user did not re-expand.
   */
  let sidebarWarned = false;
  function createSidebarAutoCollapse(hostCtx) {
    let collapsedByUs = false;
    let observer = null;

    const getLayout = () => {
      try {
        return typeof hostCtx?.get === 'function' ? hostCtx.get('layout') : hostCtx?.layout;
      } catch {
        return undefined;
      }
    };
    const isCollapsed = () => typeof document !== 'undefined' && Boolean(document.querySelector('[data-sidebar-collapsed]'));

    function enter() {
      const layout = getLayout();
      if (typeof document === 'undefined' || typeof layout?.toggleSidebar !== 'function') {
        if (!sidebarWarned) {
          sidebarWarned = true;
          console.warn('[agent-workspace] DSH layout.toggleSidebar unavailable; keeping default layout');
        }
        return;
      }
      if (isCollapsed()) {
        collapsedByUs = false;
        return;
      }
      try {
        layout.toggleSidebar();
        collapsedByUs = true;
      } catch {
        collapsedByUs = false;
        return;
      }
      if (typeof MutationObserver !== 'undefined' && document.body) {
        const collapsedEl = document.querySelector('[data-sidebar-collapsed]');
        let sawCollapsed = Boolean(collapsedEl);
        observer = new MutationObserver(() => {
          const nowCollapsed = isCollapsed();
          if (nowCollapsed) {
            sawCollapsed = true;
          } else if (sawCollapsed && collapsedByUs) {
            // User manually re-expanded the DSH sidebar while inside Workspace.
            collapsedByUs = false;
            observer?.disconnect();
            observer = null;
          }
        });
        if (collapsedEl) {
          observer.observe(collapsedEl, { attributes: true, attributeFilter: ['data-sidebar-collapsed'] });
        } else {
          observer.observe(document.body, { attributes: true, subtree: true, attributeFilter: ['data-sidebar-collapsed'] });
        }
      }
    }

    function leave() {
      observer?.disconnect();
      observer = null;
      if (!collapsedByUs) return;
      collapsedByUs = false;
      const layout = getLayout();
      if (typeof layout?.toggleSidebar === 'function' && isCollapsed()) {
        try {
          layout.toggleSidebar();
        } catch {
          // ignore
        }
      }
    }

    return { enter, leave };
  }

  function sidebarWidthFrom(value) {
    const width = Number(value);
    if (!Number.isFinite(width) || width <= 0) return DEFAULT_SIDEBAR_WIDTH;
    return Math.max(MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, Math.round(width)));
  }

  function readSidebarWidth() {
    try {
      return sidebarWidthFrom(window.localStorage.getItem(SIDEBAR_WIDTH_KEY));
    } catch {
      return DEFAULT_SIDEBAR_WIDTH;
    }
  }

  function writeSidebarWidth(width) {
    try {
      if (typeof localStorage !== 'undefined') localStorage.setItem(SIDEBAR_WIDTH_KEY, String(width));
    } catch {
      // ignore
    }
  }

  function pickDirectory() {
    try {
      const uiWs = typeof ctx?.get === 'function' ? ctx.get('uiWorkspace') : ctx?.uiWorkspace;
      if (typeof uiWs?.pickDirectory === 'function') return Promise.resolve(uiWs.pickDirectory()).catch(() => null);
    } catch {
      // ignore
    }
    return Promise.resolve(null);
  }

  let cachedWorkspaceCss = '';
  function getWorkspaceCss() {
    if (!cachedWorkspaceCss) cachedWorkspaceCss = sharedPanelCss('.dacw-root') + WORKSPACE_CSS;
    return cachedWorkspaceCss;
  }

  function panelModeFor(width) {
    if (width < 720) return 'narrow';
    if (width < 960) return 'medium';
    return 'wide';
  }

  function WorkspacePage({
    locale,
    stream,
    terminals,
    connected,
    disconnectedSince,
    activeTerminalId,
    onSelectTerminal,
    onBackToCenter,
    onGoToHistory,
    lastKnownTerminal,
  }) {
    const rootRef = React.useRef(null);
    const sidebarRef = React.useRef(null);
    const tabsRef = React.useRef(null);
    const stopResizeRef = React.useRef(null);
    const agentListRef = React.useRef(null);
    const terminalHandleRef = React.useRef(null);
    const cancelCloseRef = React.useRef(null);

    const [panelMode, setPanelMode] = React.useState('wide');
    const [sidebarWidth, setSidebarWidth] = React.useState(readSidebarWidth);
    const [sidebarCollapsed, setSidebarCollapsed] = React.useState(false);
    const [drawerOpen, setDrawerOpen] = React.useState(false);
    const [selectedSpaceKey, setSelectedSpaceKey] = React.useState(null);
    const [agentScope, setAgentScope] = React.useState('all'); // 'all' | 'current'
    const [otherOpen, setOtherOpen] = React.useState(false);
    const [alwaysDark, setAlwaysDark] = React.useState(themeMod.readAlwaysDark);
    const [themeTick, setThemeTick] = React.useState(0);
    const [nowMs, setNowMs] = React.useState(Date.now());
    const [catalog, setCatalog] = React.useState({ agents: [], projects: [] });
    const [menuOpen, setMenuOpen] = React.useState(false);
    const [createModal, setCreateModal] = React.useState(null); // null | { projectPath, agentId, error, code, busy }
    const [renameModal, setRenameModal] = React.useState(null); // null | { id, title, error, busy }
    const [closeConfirm, setCloseConfirm] = React.useState(null); // null | { terminal, error, busy }
    const [termError, setTermError] = React.useState('');
    const [liveAnnouncement, setLiveAnnouncement] = React.useState('');
    const [resizing, setResizing] = React.useState(false);
    const [copiedPath, setCopiedPath] = React.useState(false);
    const copyTimerRef = React.useRef(null);

    const createPresence = usePresence(createModal, 160);
    const renamePresence = usePresence(renameModal, 160);
    const closePresence = usePresence(closeConfirm, 160);
    const prevStatesRef = React.useRef(new Map());

    const isMac = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform || navigator.userAgent || '');
    const isNarrow = panelMode === 'narrow';
    const isMedium = panelMode === 'medium';
    const effectiveRail = !isNarrow && sidebarCollapsed;

    // Auto-collapse DSH left sidebar when entering Workspace; restore on leave/unmount.
    React.useEffect(() => {
      const ctrl = createSidebarAutoCollapse(ctx);
      ctrl.enter();
      return () => ctrl.leave();
    }, []);

    // Measure Workspace panel width breakpoint only (avoid per-pixel React re-renders and forced reflow).
    React.useEffect(() => {
      const el = rootRef.current;
      if (!el || typeof ResizeObserver === 'undefined') return;
      const applyWidth = (w) => {
        if (w > 0) {
          const next = panelModeFor(w);
          setPanelMode((prev) => (prev === next ? prev : next));
        }
      };
      applyWidth(el.clientWidth);
      const ro = new ResizeObserver((entries) => {
        const entry = entries[entries.length - 1];
        const w = entry?.contentRect?.width || el.clientWidth;
        applyWidth(w);
      });
      ro.observe(el);
      return () => ro.disconnect();
    }, []);

    // Collapse to rail automatically when entering medium width range.
    React.useEffect(() => {
      if (isMedium) setSidebarCollapsed(true);
      else if (!isNarrow) setSidebarCollapsed(false);
    }, [isMedium, isNarrow]);

    // Subscribe to DSH theme changes and body attribute/style changes.
    React.useEffect(() => {
      const bump = () => setThemeTick((n) => n + 1);
      // The first render precedes mounting and can only read body-level tokens.
      bump();
      const off = typeof ctx?.on === 'function' ? ctx.on('theme/change', bump) : null;
      let mo = null;
      if (typeof MutationObserver !== 'undefined' && typeof document !== 'undefined' && document.body) {
        mo = new MutationObserver(bump);
        mo.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme', 'style', 'class'] });
      }
      return () => {
        off?.();
        mo?.disconnect();
      };
    }, []);

    React.useEffect(() => {
      if (connected || !disconnectedSince) return;
      const timer = setTimeout(() => setNowMs(Date.now()), Math.max(0, disconnectedSince + 10000 - Date.now()));
      return () => clearTimeout(timer);
    }, [connected, disconnectedSince]);

    // Periodic 30s tick for elapsed working durations (idle when no terminal is working).
    const hasWorkingTerminal = terminals.some((t) => t.status?.state === 'working');
    React.useEffect(() => {
      if (!hasWorkingTerminal) return;
      const id = setInterval(() => setNowMs(Date.now()), 30_000);
      return () => clearInterval(id);
    }, [hasWorkingTerminal]);

    const loadCatalog = React.useCallback(() => {
      workspaceApi.catalog().then((res) => {
        setCatalog({ agents: res.agents || [], projects: res.projects || [] });
      }).catch((error) => setTermError(error.message));
    }, []);

    React.useEffect(() => {
      loadCatalog();
    }, [loadCatalog]);

    // Resolve live theme (DSH theme + optional fixed-dark terminal override).
    const resolvedTheme = React.useMemo(() => {
      let dshTheme;
      try {
        const svc = typeof ctx?.get === 'function' ? ctx.get('theme') : ctx?.theme;
        dshTheme = svc?.getTheme?.();
      } catch {
        console.warn('[workspace] Theme service unavailable, using DSH CSS variables');
      }
      return themeMod.resolveTerminalTheme({ alwaysDark, rootEl: rootRef.current, dshTheme });
    }, [alwaysDark, themeTick]);

    const { activeSpaces, otherSpaces, spaceNameByKey } = React.useMemo(() => {
      const spaces = buildSpaces(terminals, catalog.projects, locale);
      return { ...spaces, spaceNameByKey: new Map(spaces.activeSpaces.map((s) => [s.key, s.displayName])) };
    }, [terminals, catalog.projects, locale]);
    const activeTerminal = activeTerminalId ? terminals.find((t) => t.id === activeTerminalId) || null : null;

    // Keep Space selection synced when selecting a terminal.
    const activeTermSpaceKey = activeTerminal ? (comparablePath(activeTerminal.projectPath) || '::unknown') : null;
    const currentSpaceKey = activeTermSpaceKey || selectedSpaceKey || activeSpaces[0]?.key || otherSpaces[0]?.key || null;
    const currentSpace = activeSpaces.find((s) => s.key === currentSpaceKey)
      || otherSpaces.find((s) => s.key === currentSpaceKey)
      || activeSpaces[0]
      || null;

    const sortedAllAgents = React.useMemo(() => sortAgents(terminals), [terminals]);

    const displayedAgents = React.useMemo(() => (
      agentScope === 'current' && currentSpaceKey
        ? sortedAllAgents.filter((t) => (comparablePath(t.projectPath) || '::unknown') === currentSpaceKey)
        : sortedAllAgents
    ), [sortedAllAgents, agentScope, currentSpaceKey]);

    const topBarSpaceKey = activeTermSpaceKey || currentSpaceKey;
    const topBarSpace = activeSpaces.find((s) => s.key === topBarSpaceKey)
      || otherSpaces.find((s) => s.key === topBarSpaceKey)
      || currentSpace;
    const topBarTabs = React.useMemo(() => (
      topBarSpaceKey
        ? terminals.filter((t) => (comparablePath(t.projectPath) || '::unknown') === topBarSpaceKey)
        : []
    ), [terminals, topBarSpaceKey]);

    // Keep a keyboard/sidebar selection visible even when the tab strip overflows.
    React.useLayoutEffect(() => {
      const strip = tabsRef.current;
      const tab = strip?.querySelector('.dacw-tab-wrap.is-selected');
      if (!tab) return;
      const reveal = () => tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      reveal();
      if (typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver(reveal);
      observer.observe(strip);
      return () => observer.disconnect();
    }, [activeTerminalId, topBarSpaceKey, topBarTabs.length]);

    // Announce ONLY 'blocked' and 'error' transitions via aria-live="polite" (Section 6.6).
    React.useEffect(() => {
      const prevMap = prevStatesRef.current;
      let announcement = '';
      for (const term of terminals) {
        const nextState = term.status?.state || 'unknown';
        const prevState = prevMap.get(term.id);
        if (prevState !== undefined && prevState !== nextState && (nextState === 'blocked' || nextState === 'error')) {
          announcement = tr(locale, `live.${nextState}`, {
            title: term.title,
            detail: agentSubtitle(term, locale, Date.now()),
          });
        }
        prevMap.set(term.id, nextState);
      }
      for (const id of [...prevMap.keys()]) {
        if (!terminals.some((t) => t.id === id)) prevMap.delete(id);
      }
      if (announcement) setLiveAnnouncement(announcement);
    }, [terminals, locale]);

    // Mark 'done' / 'notified' seen when terminal is displayed and window is focused & foreground (Section 5.3).
    React.useEffect(() => {
      if (!activeTerminal) return;
      const needsSeen = activeTerminal.status?.state === 'done' || activeTerminal.notified === true;
      if (!needsSeen) return;
      const revision = activeTerminal.status?.revision;
      if (!revision) return;
      const maybeMarkSeen = () => {
        if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
        if (typeof document !== 'undefined' && typeof document.hasFocus === 'function' && !document.hasFocus()) return;
        workspaceApi.seen(activeTerminal.id, revision).catch(() => {});
      };
      maybeMarkSeen();
      if (typeof window !== 'undefined') {
        window.addEventListener('focus', maybeMarkSeen);
        document.addEventListener('visibilitychange', maybeMarkSeen);
        return () => {
          window.removeEventListener('focus', maybeMarkSeen);
          document.removeEventListener('visibilitychange', maybeMarkSeen);
        };
      }
    }, [activeTerminal?.id, activeTerminal?.status?.state, activeTerminal?.status?.revision, activeTerminal?.notified]);

    // Default focus on Cancel button in destructive close confirm dialog (Section 6.5).
    React.useEffect(() => {
      if (closeConfirm) cancelCloseRef.current?.focus();
    }, [closeConfirm]);

    // Close overflow menu on outside click.
    React.useEffect(() => {
      if (!menuOpen || typeof document === 'undefined') return;
      const onClick = () => setMenuOpen(false);
      document.addEventListener('click', onClick);
      return () => document.removeEventListener('click', onClick);
    }, [menuOpen]);

    // Dismiss active dialogs, menus, or narrow drawer on Escape without stealing Escape from the terminal.
    React.useEffect(() => {
      if (typeof window === 'undefined') return;
      const hasOverlay = Boolean(menuOpen || createModal || renameModal || closeConfirm || (isNarrow && drawerOpen));
      if (!hasOverlay) return;
      const onEscape = (event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        if (menuOpen) {
          setMenuOpen(false);
        } else if (closeConfirm && !closeConfirm.busy) {
          setCloseConfirm(null);
        } else if (renameModal && !renameModal.busy) {
          setRenameModal(null);
        } else if (createModal && !createModal.busy) {
          setCreateModal(null);
        } else if (isNarrow && drawerOpen) {
          setDrawerOpen(false);
        }
      };
      window.addEventListener('keydown', onEscape, true);
      return () => window.removeEventListener('keydown', onEscape, true);
    }, [menuOpen, createModal, renameModal, closeConfirm, isNarrow, drawerOpen]);

    React.useEffect(() => () => {
      clearTimeout(copyTimerRef.current);
      stopResizeRef.current?.();
    }, []);

    const copyProjectPath = React.useCallback(async (path) => {
      if (!path) return;
      try {
        await navigator.clipboard.writeText(path);
      } catch {
        setTermError(tr(locale, 'copyFailed'));
        return;
      }
      setCopiedPath(true);
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedPath(false), 1800);
    }, [locale]);

    const selectAgent = React.useCallback((id) => {
      setTermError('');
      if (id === activeTerminalId) terminalHandleRef.current?.focus();
      onSelectTerminal(id);
      const found = terminals.find((t) => t.id === id);
      if (found) setSelectedSpaceKey(comparablePath(found.projectPath) || '::unknown');
      if (isNarrow) setDrawerOpen(false);
    }, [terminals, onSelectTerminal, isNarrow, activeTerminalId]);

    const stepAgent = React.useCallback((delta) => {
      if (displayedAgents.length === 0) return;
      const idx = displayedAgents.findIndex((t) => t.id === activeTerminalId);
      const nextIdx = idx < 0 ? 0 : (idx + delta + displayedAgents.length) % displayedAgents.length;
      selectAgent(displayedAgents[nextIdx].id);
    }, [displayedAgents, activeTerminalId, selectAgent]);

    const jumpUrgent = React.useCallback(() => {
      const urgent = sortAgents(terminals).filter((t) => t.status?.state === 'blocked' || t.status?.state === 'error');
      if (urgent.length === 0) return;
      const idx = urgent.findIndex((t) => t.id === activeTerminalId);
      const next = urgent[(idx + 1) % urgent.length];
      selectAgent(next.id);
    }, [terminals, activeTerminalId, selectAgent]);

    const focusSidebar = React.useCallback(() => {
      if (isNarrow) setDrawerOpen(true);
      else if (sidebarCollapsed) setSidebarCollapsed(false);
      setTimeout(() => {
        const list = agentListRef.current;
        const target = list?.querySelector('[aria-current="true"]') || list?.querySelector('button');
        target?.focus();
      }, 0);
    }, [isNarrow, sidebarCollapsed]);

    // Global workspace shortcuts (Section 6.6).
    const handleWorkspaceShortcut = React.useCallback((event) => {
      if (event.defaultPrevented || closeConfirm || createModal || renameModal) return false;
      const mod = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      if (!mod || !event.shiftKey || event.altKey) return false;
      const code = event.code;
      if (code === 'BracketLeft') {
        event.preventDefault();
        stepAgent(-1);
        return true;
      }
      if (code === 'BracketRight') {
        event.preventDefault();
        stepAgent(1);
        return true;
      }
      if (code === 'KeyU') {
        event.preventDefault();
        jumpUrgent();
        return true;
      }
      if (code === 'KeyE') {
        event.preventDefault();
        focusSidebar();
        return true;
      }
      return false;
    }, [stepAgent, jumpUrgent, focusSidebar, isMac, closeConfirm, createModal, renameModal]);

    React.useEffect(() => {
      if (typeof window === 'undefined') return;
      const onKeyDown = (event) => {
        handleWorkspaceShortcut(event);
      };
      window.addEventListener('keydown', onKeyDown, true);
      return () => window.removeEventListener('keydown', onKeyDown, true);
    }, [handleWorkspaceShortcut]);

    const openCreateDialog = React.useCallback((initialProjectPath) => {
      loadCatalog();
      const defaultPath = initialProjectPath || currentSpace?.path || catalog.projects[0]?.path || '';
      const defaultAgent = catalog.agents.find((a) => a.detected)?.id || catalog.agents[0]?.id || '';
      setCreateModal({ projectPath: defaultPath, agentId: defaultAgent, error: '', code: '', busy: false });
    }, [loadCatalog, currentSpace, catalog]);

    // Sync default selections in createModal once catalog arrives.
    React.useEffect(() => {
      if (!createModal) return;
      if (!createModal.projectPath && catalog.projects.length > 0) {
        setCreateModal((prev) => (prev ? { ...prev, projectPath: catalog.projects[0].path } : null));
      }
      if (!createModal.agentId && catalog.agents.length > 0) {
        const preferred = catalog.agents.find((a) => a.detected)?.id || catalog.agents[0].id;
        setCreateModal((prev) => (prev ? { ...prev, agentId: preferred } : null));
      }
    }, [catalog, createModal]);

    async function handleBrowseProject() {
      const picked = await pickDirectory();
      if (!picked) return;
      try {
        await fetch('/api/dsh-agent-history/projects/open', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { accept: 'application/json', 'content-type': 'application/json' },
          body: JSON.stringify({ path: picked }),
        });
        loadCatalog();
        setCreateModal((prev) => (prev ? { ...prev, projectPath: picked, error: '', code: '' } : null));
      } catch (error) {
        setCreateModal((prev) => (prev ? { ...prev, error: error?.message || String(error) } : null));
      }
    }

    async function handleCreateSubmit(event) {
      event.preventDefault();
      if (!createModal || createModal.busy) return;
      if (!createModal.projectPath || !createModal.agentId) return;
      setCreateModal((prev) => (prev ? { ...prev, busy: true, error: '', code: '' } : null));
      try {
        const dims = terminalHandleRef.current?.getDimensions?.() || { cols: 100, rows: 30 };
        const result = await workspaceApi.create(createModal.agentId, createModal.projectPath, dims.cols, dims.rows);
        setCreateModal(null);
        setSelectedSpaceKey(comparablePath(createModal.projectPath));
        onSelectTerminal(result.id);
      } catch (error) {
        setCreateModal((prev) => (prev ? {
          ...prev,
          busy: false,
          code: error?.code || '',
          error: error?.code === 'limitReached'
            ? tr(locale, 'limitReached')
            : error?.code === 'cwdMissing'
              ? tr(locale, 'cwdMissing', { path: prev.projectPath })
              : (error?.message || String(error)),
        } : null));
      }
    }

    async function executeClose(term) {
      try {
        await workspaceApi.close(term.id);
        setCreateModal((prev) => prev?.code === 'limitReached' ? { ...prev, error: '', code: '' } : prev);
        setCloseConfirm(null);
        if (activeTerminalId === term.id) {
          const remaining = sortAgents(terminals.filter((t) => t.id !== term.id));
          onSelectTerminal(remaining[0]?.id || null);
        }
      } catch (error) {
        setCloseConfirm({ terminal: term, error: tr(locale, 'closeFailed', { error: error?.message || String(error) }), busy: false });
      }
    }

    function requestClose(term) {
      if (!term) return;
      const state = term.status?.state || 'unknown';
      if (term.process !== 'exited' && CONFIRM_CLOSE_STATES.has(state)) {
        setCloseConfirm({ terminal: term, error: '', busy: false });
      } else {
        void executeClose(term);
      }
    }

    async function handleRenameSubmit(event) {
      event.preventDefault();
      if (!renameModal || renameModal.busy) return;
      const title = renameModal.title.trim();
      if (!title || title.length > 80) return;
      setRenameModal((prev) => (prev ? { ...prev, busy: true, error: '' } : null));
      try {
        await workspaceApi.rename(renameModal.id, title);
        setRenameModal(null);
      } catch (error) {
        setRenameModal((prev) => (prev ? { ...prev, busy: false, error: error?.message || String(error) } : null));
      }
    }

    async function handleResumeFromBanner(info) {
      if (!info) return;
      try {
        const dims = terminalHandleRef.current?.getDimensions?.() || { cols: 100, rows: 30 };
        if (info.sessionId) {
          const res = await workspaceApi.resume(info.sessionId, dims.cols, dims.rows);
          onSelectTerminal(res.id);
        } else if (info.agentId && info.projectPath) {
          const res = await workspaceApi.create(info.agentId, info.projectPath, dims.cols, dims.rows);
          onSelectTerminal(res.id);
        }
      } catch (error) {
        setTermError(error?.code === 'cwdMissing'
          ? tr(locale, 'cwdMissing', { path: info.projectPath || '' })
          : (error?.message || String(error)));
      }
    }

    function toggleAlwaysDark() {
      const next = !alwaysDark;
      setAlwaysDark(next);
      themeMod.writeAlwaysDark(next);
    }

    function startResizeSidebar(event) {
      if (isNarrow || effectiveRail) return;
      event.preventDefault();
      stopResizeRef.current?.();
      const startX = event.clientX;
      const startW = sidebarWidth;
      let lastW = startW;
      let dragRafId = 0;
      setResizing(true);
      const applyDomWidth = () => {
        dragRafId = 0;
        if (sidebarRef.current) sidebarRef.current.style.width = `${lastW}px`;
      };
      const onMove = (e) => {
        lastW = Math.max(MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, Math.round(startW + (e.clientX - startX))));
        if (!dragRafId) {
          if (typeof requestAnimationFrame === 'function') {
            dragRafId = requestAnimationFrame(applyDomWidth);
          } else {
            applyDomWidth();
          }
        }
      };
      const onUp = () => {
        stopResizeRef.current?.();
        setResizing(false);
        setSidebarWidth(lastW);
        writeSidebarWidth(lastW);
      };
      stopResizeRef.current = () => {
        if (dragRafId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(dragRafId);
        dragRafId = 0;
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        stopResizeRef.current = null;
      };
      window.addEventListener('pointercancel', onUp);
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    }

    function onAgentListKeyDown(event, index) {
      const buttons = agentListRef.current?.querySelectorAll('button.dacw-agent-row');
      if (!buttons || buttons.length === 0) return;
      const last = buttons.length - 1;
      const next = {
        ArrowUp: index === 0 ? last : index - 1,
        ArrowDown: index === last ? 0 : index + 1,
        Home: 0,
        End: last,
      }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      buttons[next]?.focus();
    }

    function onTopTabKeyDown(event, index, tab) {
      const list = event.currentTarget.closest('[role="tablist"]');
      const tabs = list?.querySelectorAll('[role="tab"]');
      if (!tabs || tabs.length === 0) return;
      if (event.key === 'Delete') {
        event.preventDefault();
        requestClose(tab);
        return;
      }
      const last = tabs.length - 1;
      const next = {
        ArrowLeft: index === 0 ? last : index - 1,
        ArrowRight: index === last ? 0 : index + 1,
        Home: 0,
        End: last,
      }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      tabs[next]?.focus();
    }

    const showReconnectBtn = !connected && disconnectedSince > 0 && (nowMs - disconnectedSince) >= 10_000;
    const isRestartedTerminal = connected && Boolean(activeTerminalId) && !activeTerminal && lastKnownTerminal?.id === activeTerminalId;
    const selectedCreateAgent = catalog.agents.find((a) => a.id === createModal?.agentId);
    const statusColors = resolvedTheme.statusColors;

    const sidebarContent = effectiveRail
      ? h('aside', { className: 'dacw-sidebar is-rail', 'aria-label': tr(locale, 'agents') },
          h('div', { className: 'dacw-side-head is-rail' },
            h('button', {
              type: 'button', className: 'dacw-icon-btn', title: tr(locale, 'expandSidebar'),
              'aria-label': tr(locale, 'expandSidebar'), onClick: () => setSidebarCollapsed(false),
            }, h(UiIcon, { name: 'sidebar' })),
          ),
          h('div', { className: 'dacw-rail-list', ref: agentListRef },
            sortedAllAgents.map((term, idx) => {
              const st = term.status?.state || 'unknown';
              const stLabel = tr(locale, `status.${st}`);
              return h('button', {
                key: term.id,
                type: 'button',
                className: `dacw-agent-row dacw-rail-item${term.id === activeTerminalId ? ' is-selected' : ''}`,
                'aria-current': term.id === activeTerminalId ? 'true' : undefined,
                title: `${term.title} · ${stLabel}`,
                'aria-label': `${term.title} · ${stLabel}`,
                onClick: () => selectAgent(term.id),
                onKeyDown: (e) => onAgentListKeyDown(e, idx),
              }, h(StatusIcon, { state: st, color: statusColors[st], label: stLabel, notified: term.notified }));
            }),
          ),
          h('div', { className: 'dacw-rail-foot' },
            h('button', {
              type: 'button', className: 'dacw-icon-btn', title: tr(locale, 'newSession'),
              'aria-label': tr(locale, 'newSession'), onClick: () => openCreateDialog(),
            }, h(UiIcon, { name: 'plus' })),
            h('button', {
              type: 'button', className: 'dacw-icon-btn', title: tr(locale, 'backToCenter'),
              'aria-label': tr(locale, 'backToCenter'), onClick: onBackToCenter,
            }, h(UiIcon, { name: 'arrowLeft' })),
          ),
        )
      : h('aside', {
          ref: sidebarRef,
          className: `dacw-sidebar${isNarrow ? ' is-drawer' : ''}`,
          style: isNarrow ? undefined : { width: `${sidebarWidth}px` },
          'aria-label': tr(locale, 'spaces'),
        },
          h('div', { className: 'dacw-side-head' },
            h('button', {
              type: 'button', className: 'dacw-back-btn', onClick: onBackToCenter,
              'aria-label': tr(locale, 'backToCenter'), title: tr(locale, 'backToCenter'),
            },
            h(UiIcon, { name: 'arrowLeft' }),
            h('span', null, tr(locale, 'backToCenter'))),
            h('button', {
              type: 'button', className: 'dacw-icon-btn',
              title: isNarrow ? tr(locale, 'close') : tr(locale, 'collapseSidebar'),
              'aria-label': isNarrow ? tr(locale, 'close') : tr(locale, 'collapseSidebar'),
              onClick: () => (isNarrow ? setDrawerOpen(false) : setSidebarCollapsed(true)),
            }, h(UiIcon, { name: isNarrow ? 'close' : 'sidebar' })),
          ),
          h('div', { className: 'dacw-spaces-section' },
            h('div', { className: 'dacw-section-head' },
              h('span', { className: 'dacw-section-title' }, tr(locale, 'spaces')),
              h('button', {
                type: 'button', className: 'dacw-icon-btn is-sm', title: tr(locale, 'newSession'),
                'aria-label': tr(locale, 'newSession'), onClick: () => openCreateDialog(),
              }, h(UiIcon, { name: 'plus', size: 14 })),
            ),
            h('div', { className: 'dacw-spaces-list' },
              activeSpaces.map((space) => {
                const selected = currentSpaceKey === space.key;
                const st = space.topState || 'unknown';
                return h('button', {
                  key: space.key,
                  type: 'button',
                  className: `dacw-space-row${selected ? ' is-selected' : ''}`,
                  title: space.path || space.displayName,
                  'aria-current': selected ? 'true' : undefined,
                  onClick: () => {
                    setSelectedSpaceKey(space.key);
                    const sorted = sortAgents(space.terminals);
                    if (sorted[0]) selectAgent(sorted[0].id);
                  },
                },
                h(UiIcon, { name: 'folder' }),
                h('span', { className: 'dacw-space-name' }, space.displayName),
                h('span', { className: 'dacw-space-meta' },
                  h(StatusIcon, { state: st, color: statusColors[st], label: tr(locale, `status.${st}`) }),
                  h('span', { className: 'dacw-count' }, String(space.runningCount))),
                );
              }),
              otherSpaces.length > 0
                ? h('div', { className: 'dacw-other-projects' },
                    h('button', {
                      type: 'button', className: 'dacw-other-toggle', 'aria-expanded': otherOpen,
                      onClick: () => setOtherOpen((v) => !v),
                    },
                    h(UiIcon, { name: otherOpen ? 'chevronDown' : 'chevronSmallRight', size: 14 }),
                    h('span', null, `${tr(locale, 'otherProjects')} (${otherSpaces.length})`)),
                    otherOpen ? otherSpaces.map((space) => h('button', {
                      key: space.key,
                      type: 'button',
                      className: `dacw-space-row is-quiet${currentSpaceKey === space.key ? ' is-selected' : ''}`,
                      title: space.path,
                      onClick: () => {
                        setSelectedSpaceKey(space.key);
                        openCreateDialog(space.path);
                      },
                    },
                    h('span', { className: 'dacw-space-name' }, space.displayName),
                    h('span', { className: 'dacw-space-add', 'aria-hidden': true }, h(UiIcon, { name: 'plus', size: 14 })))) : null,
                  )
                : null,
            ),
          ),
          h('div', { className: 'dacw-agents-section' },
            h('div', { className: 'dacw-section-head' },
              h('span', { className: 'dacw-section-title' }, tr(locale, 'agents')),
              h('div', { className: 'dacw-scope-toggle', role: 'group', 'aria-label': tr(locale, 'agents') },
                h('button', {
                  type: 'button', 'aria-pressed': agentScope === 'all', className: agentScope === 'all' ? 'is-active' : '',
                  onClick: () => setAgentScope('all'),
                }, tr(locale, 'scopeAll')),
                h('button', {
                  type: 'button', 'aria-pressed': agentScope === 'current', className: agentScope === 'current' ? 'is-active' : '',
                  onClick: () => setAgentScope('current'),
                }, tr(locale, 'scopeCurrent')),
              ),
            ),
            h('div', { className: 'dacw-agents-list', ref: agentListRef },
              displayedAgents.map((term, idx) => {
                const st = term.status?.state || 'unknown';
                const stLabel = tr(locale, `status.${st}`);
                const termSpaceName = agentScope === 'all' && activeSpaces.length > 1
                  ? spaceNameByKey.get(comparablePath(term.projectPath) || '::unknown')
                  : null;
                const line2 = agentDetail(term, locale, nowMs, termSpaceName);
                return h('button', {
                  key: term.id,
                  type: 'button',
                  title: [term.title, line2, term.projectPath].filter(Boolean).join('\n'),
                  className: `dacw-agent-row${term.id === activeTerminalId ? ' is-selected' : ''}`,
                  'aria-current': term.id === activeTerminalId ? 'true' : undefined,
                  onClick: () => selectAgent(term.id),
                  onKeyDown: (e) => onAgentListKeyDown(e, idx),
                },
                h('div', { className: 'dacw-agent-line1' },
                  h(StatusIcon, { state: st, color: statusColors[st], label: stLabel, notified: term.notified }),
                  h('span', { className: 'dacw-agent-title' }, term.title),
                  h('span', { className: 'dacw-agent-state' }, stLabel),
                ),
                h('div', { className: 'dacw-agent-line2' }, line2));
              }),
            ),
          ),
        );

    const activeState = activeTerminal?.status?.state || 'unknown';
    const activeStateLabel = tr(locale, `status.${activeState}`);
    const activeSubtext = activeTerminal ? agentSubtitle(activeTerminal, locale, nowMs) : '';
    const modPrefix = isMac ? '⌘⇧' : 'Ctrl+Shift+';

    return h('div', { style: { '--dacw-error': statusColors.error, '--dacw-done': statusColors.done }, className: `dacw-root${resolvedTheme.uiDark ? ' is-dark' : ''}${resizing ? ' is-resizing' : ''}`, ref: rootRef },
      h('style', null, getWorkspaceCss()),
      h('div', { className: 'dacw-sr-only', role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' }, liveAnnouncement),

      !isNarrow ? sidebarContent : null,
      !isNarrow && !effectiveRail
        ? h('div', {
            className: `dacw-resizer${resizing ? ' is-dragging' : ''}`, role: 'separator', 'aria-orientation': 'vertical',
            onPointerDown: startResizeSidebar,
          })
        : null,

      isNarrow && drawerOpen
        ? h('div', { className: 'dacw-drawer-backdrop', onClick: () => setDrawerOpen(false) },
            h('div', { className: 'dacw-drawer-panel', onClick: (e) => e.stopPropagation() }, sidebarContent))
        : null,

      h('div', { className: 'dacw-main' },
        h('header', { className: `dacw-topbar${isNarrow ? ' is-leading-cleared' : effectiveRail ? ' is-rail-cleared' : ''}` },
          isNarrow
            ? h('button', {
                type: 'button', className: 'dacw-icon-btn', title: tr(locale, 'openSidebar'),
                'aria-label': tr(locale, 'openSidebar'), onClick: () => setDrawerOpen(true),
              }, h(UiIcon, { name: 'menu' }))
            : null,
          h('span', { className: 'dacw-top-space', title: topBarSpace?.path || '' },
            topBarSpace?.displayName || tr(locale, 'allSpaces')),
          topBarTabs.length ? h('span', { className: 'dacw-top-sep', 'aria-hidden': true }) : null,
          h('div', { className: 'dacw-top-tabs', ref: tabsRef, role: 'tablist', 'aria-label': tr(locale, 'agents') },
            topBarTabs.map((tab, idx) => {
              const st = tab.status?.state || 'unknown';
              const stLabel = tr(locale, `status.${st}`);
              const selected = tab.id === activeTerminalId;
              return h('div', { key: tab.id, className: `dacw-tab-wrap${selected ? ' is-selected' : ''}`, role: 'presentation' },
                h('button', {
                  type: 'button',
                  role: 'tab',
                  'aria-selected': selected,
                  tabIndex: selected ? 0 : -1,
                  className: 'dacw-tab-btn',
                  title: `${tab.title} · ${stLabel}`,
                  onClick: () => selectAgent(tab.id),
                  onKeyDown: (e) => onTopTabKeyDown(e, idx, tab),
                },
                h(StatusIcon, { state: st, color: statusColors[st], label: stLabel, notified: tab.notified }),
                h('span', { className: 'dacw-tab-label' }, tab.title)),
                h('button', {
                  type: 'button',
                  className: 'dacw-tab-close',
                  tabIndex: -1,
                  title: tr(locale, 'closeTerminal'),
                  'aria-label': `${tr(locale, 'closeTerminal')} · ${tab.title}`,
                  onClick: () => requestClose(tab),
                }, h(UiIcon, { name: 'close', size: 12 })),
              );
            }),
          ),
          h('button', {
            type: 'button', className: 'dacw-icon-btn', title: tr(locale, 'newSession'),
            'aria-label': tr(locale, 'newSession'), onClick: () => openCreateDialog(topBarSpace?.path),
          }, h(UiIcon, { name: 'plus' })),
          h('div', { className: 'dacw-menu-anchor' },
            h('button', {
              type: 'button', className: 'dacw-icon-btn', title: tr(locale, 'moreActions'),
              'aria-label': tr(locale, 'moreActions'), 'aria-expanded': menuOpen,
              onClick: (e) => { e.stopPropagation(); setMenuOpen((v) => !v); },
            }, h(UiIcon, { name: 'more' })),
            menuOpen
              ? h('div', { className: 'dacw-menu', role: 'menu', onClick: (e) => e.stopPropagation() },
                  activeTerminal ? h('button', {
                    type: 'button', role: 'menuitem',
                    onClick: () => {
                      setMenuOpen(false);
                      setRenameModal({ id: activeTerminal.id, title: activeTerminal.title, error: '', busy: false });
                    },
                  }, tr(locale, 'rename')) : null,
                  h('button', {
                    type: 'button', role: 'menuitemcheckbox', 'aria-checked': alwaysDark,
                    onClick: () => { toggleAlwaysDark(); setMenuOpen(false); },
                  }, h('span', null, tr(locale, 'alwaysDark')),
                  h('span', { className: 'dacw-check' }, alwaysDark ? h(UiIcon, { name: 'check', size: 14 }) : null)),
                  activeTerminal?.projectPath ? h('button', {
                    type: 'button', role: 'menuitem',
                    onClick: () => {
                      setMenuOpen(false);
                      copyProjectPath(activeTerminal.projectPath);
                    },
                  }, tr(locale, 'copyPath')) : null,
                  activeTerminal ? h('button', {
                    type: 'button', role: 'menuitem', className: 'is-danger',
                    onClick: () => { setMenuOpen(false); requestClose(activeTerminal); },
                  }, tr(locale, 'closeTerminal')) : null,
                  h('div', { className: 'dacw-menu-sep', role: 'separator' }),
                  h('div', { className: 'dacw-menu-shortcuts', 'aria-label': tr(locale, 'shortcuts') },
                    h('div', { className: 'dacw-shortcut-row' },
                      h('span', null, tr(locale, 'shortcutSwitch')),
                      h('span', { className: 'dacw-keycaps' }, h('kbd', null, `${modPrefix}[`), h('kbd', null, `${modPrefix}]`))),
                    h('div', { className: 'dacw-shortcut-row' },
                      h('span', null, tr(locale, 'shortcutUrgent')),
                      h('kbd', null, `${modPrefix}U`)),
                    h('div', { className: 'dacw-shortcut-row' },
                      h('span', null, tr(locale, 'shortcutSidebar')),
                      h('kbd', null, `${modPrefix}E`)),
                  ),
                )
              : null,
          ),
        ),

        !connected
          ? h('div', { className: 'dacw-banner', role: 'status' },
              h('span', null, tr(locale, 'disconnected')),
              showReconnectBtn
                ? h('button', { type: 'button', className: 'dacw-btn', onClick: () => stream.reconnectNow() }, tr(locale, 'reconnectNow'))
                : null)
          : null,

        termError
          ? h('div', { className: 'dacw-banner is-error', role: 'alert' },
              h('span', null, termError),
              h('button', { type: 'button', className: 'dacw-btn', onClick: () => setTermError('') }, tr(locale, 'close')))
          : null,

        h('div', {
          className: `dacw-stage${alwaysDark ? ' is-fixed-dark' : ''}`,
          style: activeTerminal ? { background: resolvedTheme.terminal.background } : undefined,
        },
          terminals.length === 0 && !isRestartedTerminal
            ? h('div', { className: 'dacw-empty' },
                h('span', { className: 'dacw-empty-icon' }, h(UiIcon, { name: 'terminal', size: 24 })),
                h('div', { className: 'dacw-empty-title' }, tr(locale, 'noTerminalsTitle')),
                h('div', { className: 'dacw-empty-hint' }, tr(locale, 'noTerminalsHint')),
                h('div', { className: 'dacw-empty-actions' },
                  h('button', { type: 'button', className: 'dacw-btn is-primary', onClick: () => openCreateDialog() }, tr(locale, 'newSession')),
                  h('button', { type: 'button', className: 'dacw-btn', onClick: onGoToHistory }, tr(locale, 'fromHistory')),
                ))
            : isRestartedTerminal
              ? h('div', { className: 'dacw-empty' },
                  h('div', { className: 'dacw-empty-title' }, tr(locale, 'dshRestarted')),
                  h('div', { className: 'dacw-empty-hint' }, lastKnownTerminal.title || ''),
                  h('div', { className: 'dacw-empty-actions' },
                    h('button', { type: 'button', className: 'dacw-btn is-primary', onClick: () => handleResumeFromBanner(lastKnownTerminal) }, tr(locale, 'resumeSession')),
                    h('button', { type: 'button', className: 'dacw-btn', onClick: () => onSelectTerminal(terminals[0]?.id || null) }, tr(locale, 'close')),
                  ))
              : h(TerminalView, {
                  stream,
                  terminalId: activeTerminal?.id || null,
                  terminalInfo: activeTerminal,
                  visible: Boolean(activeTerminal),
                  theme: resolvedTheme.terminal,
                  locale,
                  onError: setTermError,
                  onShortcut: handleWorkspaceShortcut,
                  handleRef: terminalHandleRef,
                  createRenderer,
                }),
        ),

        activeTerminal?.process === 'exited'
          ? h('div', { className: 'dacw-banner', role: 'status' },
              h('span', null,
                activeTerminal.exitCode === 127
                  ? tr(locale, 'commandNotFound', { command: activeTerminal.agentName || activeTerminal.agentId })
                  : activeTerminal.exitCode === 0
                    ? tr(locale, 'exitedNormally')
                    : activeTerminal.exitCode === 130
                      ? tr(locale, 'exitedInterrupted')
                      : tr(locale, 'exitedWithCode', { code: activeTerminal.exitCode ?? '?' })),
              h('div', { className: 'dacw-banner-actions' },
                h('button', { type: 'button', className: 'dacw-btn is-primary', onClick: () => handleResumeFromBanner(activeTerminal) }, tr(locale, 'resumeSession')),
                h('button', { type: 'button', className: 'dacw-btn', onClick: () => executeClose(activeTerminal) }, tr(locale, 'close')),
              ))
          : null,

        h('footer', { className: 'dacw-statusbar' },
          activeTerminal
            ? [
                h('span', { key: 'l', className: 'dacw-status-left' },
                  h(StatusIcon, { state: activeState, color: statusColors[activeState], label: activeStateLabel, notified: activeTerminal.notified }),
                  h('strong', { className: 'dacw-status-agent' }, activeTerminal.agentName),
                  h('span', { className: 'dacw-status-text', title: activeSubtext }, activeSubtext || activeStateLabel)),
                activeTerminal.projectPath
                  ? h('button', {
                      key: 'r',
                      type: 'button',
                      className: `dacw-status-path-btn${copiedPath ? ' is-copied' : ''}`,
                      title: `${activeTerminal.projectPath} (${tr(locale, 'copyPath')})`,
                      onClick: () => copyProjectPath(activeTerminal.projectPath),
                    },
                    h('span', null, copiedPath ? tr(locale, 'pathCopied') : compactHomePath(activeTerminal.projectPath)),
                    h(UiIcon, { name: copiedPath ? 'check' : 'copy', size: 14 }))
                  : null,
              ]
            : null,
        ),
      ),

      // Create Session Modal (Section 6.4)
      createPresence.value
        ? h('div', {
            className: `dacw-modal-backdrop${createPresence.exiting ? ' dshp-exit-fade' : ''}`,
            onClick: () => { if (!createPresence.value.busy) setCreateModal(null); },
          },
          h('form', {
            className: `dacw-dialog${createPresence.exiting ? ' dshp-exit-pop' : ''}`,
            role: 'dialog', 'aria-modal': 'true', 'aria-label': tr(locale, 'newSession'),
            onClick: (e) => e.stopPropagation(),
            onSubmit: handleCreateSubmit,
          },
          h('div', { className: 'dacw-dialog-title' }, tr(locale, 'newSession')),
          h('div', { className: 'dacw-field' },
            h('div', { className: 'dacw-field-head' },
              h('label', { htmlFor: 'dacw-create-project' }, tr(locale, 'selectProject')),
              h('button', { type: 'button', className: 'dacw-link-btn', onClick: handleBrowseProject }, tr(locale, 'openFolder')),
            ),
            catalog.projects.length === 0
              ? h('div', { className: 'dacw-field-hint' }, tr(locale, 'noProjects'))
              : h('select', {
                  id: 'dacw-create-project',
                  className: 'dacw-select',
                  value: createPresence.value.projectPath || '',
                  onChange: (e) => setCreateModal((prev) => (prev ? { ...prev, projectPath: e.target.value, error: '', code: '' } : null)),
                }, catalog.projects.map((p) => h('option', { key: p.path, value: p.path }, `${p.name} — ${compactHomePath(p.path)}`))),
          ),
          h('div', { className: 'dacw-field' },
            h('label', null, tr(locale, 'selectAgent')),
            catalog.agents.length === 0
              ? h('div', { className: 'dacw-field-hint' }, tr(locale, 'noAgents'))
              : h('div', { className: 'dacw-agent-picker', role: 'radiogroup', 'aria-label': tr(locale, 'selectAgent') },
                  catalog.agents.map((agent) => h('button', {
                    key: agent.id,
                    type: 'button',
                    role: 'radio',
                    'aria-checked': createPresence.value.agentId === agent.id,
                    className: `dacw-agent-opt${createPresence.value.agentId === agent.id ? ' is-selected' : ''}`,
                    onClick: () => setCreateModal((prev) => (prev ? { ...prev, agentId: agent.id, error: '', code: '' } : null)),
                  },
                  h('span', { className: 'dacw-agent-opt-name' }, agent.name),
                  !agent.detected ? h('span', { className: 'dacw-agent-opt-note' }, tr(locale, 'notDetected')) : null)),
                ),
          ),
          createPresence.value.error
            ? h('div', { className: 'dacw-dialog-error', role: 'alert' },
                h('div', null, createPresence.value.error),
                createPresence.value.code === 'limitReached'
                  ? h('div', { className: 'dacw-limit-list' },
                      terminals.filter((t) => t.process !== 'exited').map((t) => h('div', { key: t.id, className: 'dacw-limit-row' },
                        h('span', null, `${t.title} · ${t.agentName}`),
                        h('button', {
                          type: 'button', className: 'dacw-btn',
                          onClick: () => requestClose(t),
                        }, tr(locale, 'close')))))
                  : null)
            : null,
          h('div', { className: 'dacw-dialog-foot' },
            h('button', { type: 'button', className: 'dacw-btn', disabled: createPresence.value.busy, onClick: () => setCreateModal(null) }, tr(locale, 'cancel')),
            h('button', {
              type: 'submit', className: 'dacw-btn is-primary',
              disabled: createPresence.value.busy || !createPresence.value.projectPath || !createPresence.value.agentId,
            }, selectedCreateAgent ? tr(locale, 'startAgent', { agent: selectedCreateAgent.name }) : tr(locale, 'newSession')),
          )))
        : null,

      // Rename Modal
      renamePresence.value
        ? h('div', {
            className: `dacw-modal-backdrop${renamePresence.exiting ? ' dshp-exit-fade' : ''}`,
            onClick: () => { if (!renamePresence.value.busy) setRenameModal(null); },
          },
          h('form', {
            className: `dacw-dialog${renamePresence.exiting ? ' dshp-exit-pop' : ''}`,
            role: 'dialog', 'aria-modal': 'true', 'aria-label': tr(locale, 'renameTitle'),
            onClick: (e) => e.stopPropagation(),
            onSubmit: handleRenameSubmit,
          },
          h('div', { className: 'dacw-dialog-title' }, tr(locale, 'renameTitle')),
          h('input', {
            type: 'text', className: 'dacw-input', maxLength: 80, autoFocus: true,
            value: renamePresence.value.title,
            placeholder: tr(locale, 'renamePlaceholder'),
            onChange: (e) => setRenameModal((prev) => (prev ? { ...prev, title: e.target.value, error: '' } : null)),
          }),
          renamePresence.value.error ? h('div', { className: 'dacw-dialog-error', role: 'alert' }, renamePresence.value.error) : null,
          h('div', { className: 'dacw-dialog-foot' },
            h('button', { type: 'button', className: 'dacw-btn', disabled: renamePresence.value.busy, onClick: () => setRenameModal(null) }, tr(locale, 'cancel')),
            h('button', { type: 'submit', className: 'dacw-btn is-primary', disabled: renamePresence.value.busy || !renamePresence.value.title.trim() }, tr(locale, 'saveName')),
          )))
        : null,

      // Close Confirmation / Failure Retry Modal (Section 6.5)
      closePresence.value
        ? h('div', {
            className: `dacw-modal-backdrop${closePresence.exiting ? ' dshp-exit-fade' : ''}`,
            onClick: () => { if (!closePresence.value.busy) setCloseConfirm(null); },
          },
          h('div', {
            className: `dacw-dialog${closePresence.exiting ? ' dshp-exit-pop' : ''}`,
            role: 'alertdialog', 'aria-modal': 'true', 'aria-label': tr(locale, 'closeConfirmTitle'),
            onClick: (e) => e.stopPropagation(),
          },
          h('div', { className: 'dacw-dialog-title' }, tr(locale, 'closeConfirmTitle')),
          h('div', { className: 'dacw-dialog-body' }, closePresence.value.terminal.title),
          h('div', { className: 'dacw-dialog-body' },
            closePresence.value.error || tr(locale, 'closeConfirmBody')),
          h('div', { className: 'dacw-dialog-foot' },
            h('button', {
              ref: cancelCloseRef, type: 'button', className: 'dacw-btn',
              disabled: closePresence.value.busy, onClick: () => setCloseConfirm(null),
            }, tr(locale, 'cancel')),
            h('button', {
              type: 'button', className: 'dacw-btn is-danger',
              disabled: closePresence.value.busy,
              onClick: () => {
                setCloseConfirm((prev) => (prev ? { ...prev, busy: true } : null));
                void executeClose(closePresence.value.terminal);
              },
            }, closePresence.value.error ? tr(locale, 'retry') : tr(locale, 'stopAndClose')),
          )))
        : null,
    );
  }

  const WORKSPACE_CSS = `
.dacw-root {
  position: relative; display: flex; width: 100%; height: 100%; min-width: 0; min-height: 0; overflow: hidden;
  background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary);
  font-family: var(--dsw-font-family, system-ui, sans-serif); font-size: 13px; line-height: 1.4;
}
.dacw-root :is(button, .dacw-sidebar, .dacw-side-head, .dacw-topbar, .dacw-statusbar, .dacw-dialog) { box-sizing: border-box; }
.dacw-root button { margin: 0; }
.dacw-root button svg { flex: none; }
.dacw-root :is(.dacw-spaces-list, .dacw-agents-list, .dacw-rail-list, .dacw-dialog) { scrollbar-width: thin; }
.dacw-root.is-resizing { user-select: none; cursor: col-resize; }
.dacw-sr-only {
  position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden;
  clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0;
}
.dacw-sidebar {
  display: flex; flex-direction: column; flex: none; min-width: 0; min-height: 0; height: 100%;
  background: var(--dsw-alias-bg-layer-1); border-right: 1px solid var(--dsw-alias-border-l1);
}
.dacw-sidebar.is-rail { width: 48px; align-items: center; }
.dacw-sidebar.is-drawer { width: 260px; max-width: 85vw; border-right: 1px solid var(--dsw-alias-border-l1); }
.dacw-resizer {
  width: 4px; margin-inline: -2px; cursor: col-resize; flex: none; z-index: 4; background: transparent;
  transition: background-color 120ms ease, opacity 120ms ease;
}
.dacw-resizer:hover { background: var(--dsw-alias-border-l1); }
.dacw-resizer.is-dragging { background: var(--dsw-alias-state-business-primary); opacity: 0.45; }
.dacw-drawer-backdrop {
  position: absolute; inset: 0; z-index: 20; background: rgba(0, 0, 0, 0.28); display: flex;
}
.dacw-drawer-panel { height: 100%; display: flex; }
.dacw-side-head {
  display: flex; align-items: center; justify-content: space-between; flex: none;
  height: 44px; padding: 0 8px 0 max(8px, var(--dsh-frame-leading-clearance, 0px));
  container: side-head / inline-size;
  border-bottom: 1px solid var(--dsw-alias-border-l1); gap: 4px;
}
.dacw-side-head.is-rail {
  justify-content: center; padding: 0; width: 100%;
  margin-top: min(var(--dsh-frame-leading-clearance, 0px), var(--dsh-frame-top-clearance, 48px));
}
@container side-head (max-width: 156px) {
  .dacw-back-btn span { display: none; }
  .dacw-back-btn { padding: 0 4px; }
}
.dacw-back-btn {
  appearance: none; border: 0; background: transparent; color: var(--dsw-alias-label-primary);
  display: inline-flex; align-items: center; gap: 4px; height: 28px; padding: 0 8px; border-radius: 6px;
  font: inherit; font-size: 13px; font-weight: 600; cursor: pointer; min-width: 0; white-space: nowrap;
  overflow: hidden; text-overflow: ellipsis; transition: background-color 120ms ease;
}
.dacw-back-btn:hover { background: var(--dsw-alias-interactive-bg-hover); }
.dacw-back-btn:focus-visible, .dacw-icon-btn:focus-visible, .dacw-btn:focus-visible,
.dacw-space-row:focus-visible, .dacw-agent-row:focus-visible, .dacw-tab-btn:focus-visible,
.dacw-status-path-btn:focus-visible, .dacw-other-toggle:focus-visible, .dacw-scope-toggle button:focus-visible,
.dacw-agent-opt:focus-visible, .dacw-link-btn:focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary); outline-offset: -2px;
}
.dacw-icon-btn {
  appearance: none; border: 0; background: transparent; color: var(--dsw-alias-label-secondary);
  width: 28px; height: 28px; padding: 0; border-radius: 6px; display: inline-flex; align-items: center; justify-content: center;
  cursor: pointer; font: inherit; flex: none; transition: background-color 120ms ease, color 120ms ease;
}
.dacw-icon-btn.is-sm { width: 24px; height: 24px; }
.dacw-icon-btn:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
.dacw-section-head {
  display: flex; align-items: center; justify-content: space-between; flex: none;
  padding: 12px 12px 4px 16px; gap: 8px;
}
.dacw-section-title { font-size: 13px; font-weight: 600; color: var(--dsw-alias-label-primary); }
.dacw-spaces-section {
  display: flex; flex-direction: column; flex: 0 1 auto; max-height: 40%; min-height: 0;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
}
.dacw-spaces-list { flex: 1 1 auto; overflow-y: auto; padding: 4px 8px 8px; min-height: 0; display: flex; flex-direction: column; gap: 2px; }
.dacw-space-row {
  appearance: none; border: 0; background: transparent; color: var(--dsw-alias-label-primary);
  flex: none; width: 100%; height: 32px; padding: 0 8px; border-radius: 6px;
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  cursor: pointer; font: inherit; font-size: 13px; text-align: left; position: relative;
  transition: background-color 120ms ease, color 120ms ease;
}
.dacw-space-row:hover { background: var(--dsw-alias-interactive-bg-hover); }
.dacw-space-row.is-selected { background: var(--dsw-alias-interactive-bg-active); font-weight: 500; }
.dacw-space-row > svg { color: var(--dsw-alias-label-secondary); }
.dacw-space-row.is-selected > svg { color: inherit; }
.dacw-space-row.is-quiet { color: var(--dsw-alias-label-secondary); }
.dacw-space-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; flex: 1 1 auto; }
.dacw-space-meta { display: inline-flex; align-items: center; gap: 4px; flex: none; }
.dacw-count { font-size: 12px; color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; min-width: 12px; text-align: right; }
.dacw-space-add {
  display: inline-flex; align-items: center; justify-content: center;
  color: var(--dsw-alias-label-secondary); opacity: 0; transition: opacity 120ms ease;
}
.dacw-space-row:hover .dacw-space-add, .dacw-space-row:focus-visible .dacw-space-add { opacity: 1; }
.dacw-other-projects { flex: none; margin-top: 4px; display: flex; flex-direction: column; gap: 2px; }
.dacw-other-toggle {
  appearance: none; border: 0; background: transparent; color: var(--dsw-alias-label-secondary);
  width: 100%; height: 28px; padding: 0 8px; border-radius: 6px; text-align: left;
  display: inline-flex; align-items: center; gap: 4px;
  font: inherit; font-size: 12px; cursor: pointer; transition: background-color 120ms ease, color 120ms ease;
}
.dacw-other-toggle:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
.dacw-agents-section { display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0; }
.dacw-scope-toggle {
  display: inline-flex; align-items: center; padding: 2px; gap: 2px;
  background: var(--dsw-alias-bg-base); border: 1px solid var(--dsw-alias-border-l1); border-radius: 6px;
}
.dacw-scope-toggle button {
  appearance: none; border: 0; background: transparent; color: var(--dsw-alias-label-secondary);
  height: 20px; padding: 0 8px; border-radius: 4px; font: inherit; font-size: 12px; cursor: pointer;
  display: inline-flex; align-items: center; transition: background-color 120ms ease, color 120ms ease;
}
.dacw-scope-toggle button:hover:not(.is-active) { color: var(--dsw-alias-label-primary); }
.dacw-scope-toggle button.is-active {
  background: var(--dsw-alias-interactive-bg-active); color: var(--dsw-alias-label-primary); font-weight: 500;
}
.dacw-agents-list { flex: 1 1 auto; overflow-y: auto; padding: 4px 8px 8px; min-height: 0; display: flex; flex-direction: column; gap: 2px; }
.dacw-agent-row {
  appearance: none; border: 0; background: transparent; color: var(--dsw-alias-label-primary);
  flex: none; width: 100%; height: 48px; padding: 4px 8px; border-radius: 6px;
  display: flex; flex-direction: column; justify-content: center; gap: 2px;
  cursor: pointer; font: inherit; text-align: left; transition: background-color 120ms ease;
}
.dacw-agent-row:hover { background: var(--dsw-alias-interactive-bg-hover); }
.dacw-agent-row.is-selected { background: var(--dsw-alias-interactive-bg-active); }
.dacw-agent-row.is-selected .dacw-agent-title { font-weight: 600; }
.dacw-agent-row:has(.dacw-notify-dot) .dacw-agent-state { color: var(--dsw-alias-label-primary); }
.dacw-agent-line1 { display: flex; align-items: center; gap: 8px; min-width: 0; width: 100%; }
.dacw-agent-title { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; font-weight: 500; }
.dacw-agent-state { flex: none; font-size: 12px; color: var(--dsw-alias-label-secondary); white-space: nowrap; }
.dacw-agent-line2 {
  font-size: 12px; color: var(--dsw-alias-label-secondary); padding-left: 24px;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-variant-numeric: tabular-nums;
}
.dacw-rail-list { flex: 1 1 auto; overflow-y: auto; padding: 8px 0; display: flex; flex-direction: column; align-items: center; gap: 4px; width: 100%; }
.dacw-rail-item { width: 32px; min-height: 32px; height: 32px; padding: 0; align-items: center; }
.dacw-rail-foot { flex: none; padding: 8px 0; border-top: 1px solid var(--dsw-alias-border-l1); width: 100%; display: flex; flex-direction: column; align-items: center; gap: 4px; }
.dacw-status-wrap { position: relative; display: inline-flex; align-items: center; justify-content: center; width: 16px; height: 16px; flex: none; }
.dacw-notify-dot {
  position: absolute; top: 0; right: 0; width: 5px; height: 5px; border-radius: 50%;
  background: var(--dsw-alias-state-business-primary);
}
.dacw-main { display: flex; flex-direction: column; flex: 1 1 auto; min-width: 0; min-height: 0; }
.dacw-topbar {
  container: topbar / inline-size;
  display: flex; align-items: center; flex: none; height: 44px; padding: 0 12px; gap: 8px;
  border-bottom: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-base); min-width: 0;
}
.dacw-topbar.is-leading-cleared { padding-inline-start: max(12px, var(--dsh-frame-leading-clearance, 0px)); }
.dacw-topbar.is-rail-cleared { padding-inline-start: max(12px, calc(var(--dsh-frame-leading-clearance, 0px) - 48px)); }
.dacw-top-space {
  flex: none; font-size: 13px; font-weight: 600; color: var(--dsw-alias-label-primary);
  max-width: min(180px, 24%); overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.dacw-top-sep { width: 1px; height: 16px; flex: none; background: var(--dsw-alias-border-l1); }
.dacw-top-tabs {
  display: flex; align-items: center; flex: 1 1 auto; min-width: 0; gap: 4px; overflow-x: auto;
  height: 100%; scrollbar-width: none; overscroll-behavior-x: contain;
}
.dacw-tab-wrap {
  display: inline-flex; align-items: center; flex: none; max-width: min(204px, 100%); height: 32px;
  position: relative; border-radius: 6px; padding-right: 4px; box-sizing: border-box;
}
.dacw-tab-wrap:hover { background: var(--dsw-alias-interactive-bg-hover); }
.dacw-tab-wrap.is-selected::after {
  content: ''; position: absolute; bottom: -5px; inset-inline: 4px; height: 2px;
  background: var(--dsw-alias-label-primary); border-radius: 1px;
}
.dacw-tab-btn {
  appearance: none; border: 0; background: transparent; color: var(--dsw-alias-label-secondary);
  height: 26px; padding: 0 4px 0 8px; border-radius: 6px; display: inline-flex; align-items: center; gap: 6px;
  cursor: pointer; font: inherit; font-size: 13px; min-width: 0; max-width: 176px;
  transition: color 120ms ease;
}
.dacw-tab-wrap:hover .dacw-tab-btn,
.dacw-tab-wrap.is-selected .dacw-tab-btn { color: var(--dsw-alias-label-primary); }
.dacw-tab-wrap.is-selected .dacw-tab-btn { font-weight: 600; }
.dacw-tab-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dacw-tab-close {
  appearance: none; border: 0; background: transparent; color: var(--dsw-alias-label-secondary);
  width: 20px; height: 20px; padding: 0; border-radius: 4px; cursor: pointer; font: inherit;
  display: inline-flex; align-items: center; justify-content: center; flex: none;
  opacity: 0; transition: opacity 120ms ease, color 120ms ease, background-color 120ms ease;
}
.dacw-tab-wrap.is-selected .dacw-tab-close,
.dacw-tab-wrap:hover .dacw-tab-close,
.dacw-tab-wrap:focus-within .dacw-tab-close { opacity: 0.72; }
.dacw-tab-close:hover { opacity: 1 !important; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-interactive-bg-hover); }
@container topbar (max-width: 320px) {
  .dacw-top-space, .dacw-top-sep { display: none; }
}
@container topbar (max-width: 215px) {
  .dacw-tab-wrap .dacw-tab-close { display: none; }
  .dacw-tab-btn { padding-inline: 4px; gap: 4px; }
}
.dacw-menu-anchor { position: relative; flex: none; }
.dacw-menu {
  position: absolute; top: 32px; right: 0; z-index: 30; min-width: 208px; padding: 4px;
  border-radius: 10px; border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1); display: flex; flex-direction: column; gap: 2px;
  max-height: calc(100vh - 64px); overflow: auto;
}

.dacw-menu button {
  appearance: none; border: 0; background: transparent; color: var(--dsw-alias-label-primary);
  height: 32px; padding: 0 10px; border-radius: 6px; text-align: left; font: inherit; font-size: 13px;
  cursor: pointer; display: flex; align-items: center; justify-content: space-between; gap: 12px;
  transition: background-color 120ms ease;
}
.dacw-menu button:hover { background: var(--dsw-alias-interactive-bg-hover); }
.dacw-menu button.is-danger { color: var(--dacw-error); }
.dacw-check { display: inline-flex; align-items: center; justify-content: center; width: 16px; height: 16px; color: var(--dsw-alias-label-primary); }
.dacw-menu-sep { height: 1px; margin: 4px 6px; background: var(--dsw-alias-border-l1); }
.dacw-menu-shortcuts {
  padding: 4px 10px 6px; display: flex; flex-direction: column; gap: 6px;
  font-size: 12px; color: var(--dsw-alias-label-secondary);
}
.dacw-shortcut-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.dacw-keycaps { display: inline-flex; align-items: center; gap: 4px; }
.dacw-menu-shortcuts kbd {
  font-family: var(--dsh-font-family-terminal, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 12px; line-height: 16px; height: 18px; padding: 0 4px; border-radius: 4px;
  border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-secondary); display: inline-flex; align-items: center; box-sizing: border-box;
}
.dacw-banner {
  display: flex; align-items: center; justify-content: space-between; gap: 12px; flex: none;
  flex-wrap: wrap; overflow-wrap: anywhere; padding: 8px 16px; border-bottom: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1); font-size: 13px; color: var(--dsw-alias-label-primary);
}
.dacw-banner-actions { display: inline-flex; gap: 8px; flex: none; }
.dacw-stage {
  flex: 1 1 auto; min-width: 0; min-height: 0; display: flex; flex-direction: column; overflow: hidden;
  padding: 12px 16px;
}
.dacw-stage .dac-terminal-view { flex: 1 1 auto; min-width: 0; min-height: 0; padding: 0; overflow: hidden; position: relative; }
.dacw-empty {
  margin: auto; display: flex; flex-direction: column; align-items: center; text-align: center; overflow: auto;
  gap: 8px; max-width: 380px; padding: 24px;
}
.dacw-empty-icon { color: var(--dsw-alias-label-secondary); display: inline-flex; padding: 8px; }
.dacw-empty-title { font-size: 13px; font-weight: 600; color: var(--dsw-alias-label-primary); }
.dacw-empty-hint { font-size: 12px; color: var(--dsw-alias-label-secondary); }
.dacw-empty-actions { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; margin-top: 8px; }
.dacw-statusbar {
  display: flex; align-items: center; justify-content: space-between; flex: none; height: 28px;
  padding: 0 16px; gap: 12px; border-top: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-base); font-size: 12px; color: var(--dsw-alias-label-secondary); min-width: 0;
}
.dacw-statusbar:empty { display: none; }
.dacw-status-left { display: inline-flex; align-items: center; gap: 6px; min-width: 0; flex: 1 1 auto; }
.dacw-status-agent { font-weight: 500; color: var(--dsw-alias-label-primary); white-space: nowrap; }
.dacw-status-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dacw-status-path-btn {
  appearance: none; border: 0; background: transparent; color: var(--dsw-alias-label-secondary);
  display: inline-flex; align-items: center; gap: 8px; min-width: 0;
  flex: 0 1 auto; max-width: 48%; height: 24px; padding: 0 4px; border-radius: 4px;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; cursor: pointer;
  font-family: var(--dsh-font-family-terminal, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 12px; font-variant-numeric: tabular-nums;
  transition: background-color 120ms ease, color 120ms ease;
}
.dacw-status-path-btn span { overflow: hidden; text-overflow: ellipsis; }
.dacw-status-path-btn:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
.dacw-status-path-btn.is-copied { color: var(--dacw-done); font-family: var(--dsw-font-family, system-ui, sans-serif); font-size: 12px; }
.dacw-btn {
  appearance: none; border: 1px solid var(--dsw-alias-border-l1); background: transparent;
  color: var(--dsw-alias-label-primary); height: 32px; padding: 0 12px; border-radius: 6px;
  font: inherit; font-size: 13px; cursor: pointer; display: inline-flex; align-items: center; justify-content: center;
  transition: background-color 120ms ease, border-color 120ms ease, opacity 120ms ease;
}
.dacw-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
.dacw-btn:disabled { opacity: 0.45; cursor: default; }
.dacw-btn.is-primary {
  background: var(--dsw-alias-label-primary); border-color: var(--dsw-alias-label-primary); color: var(--dsw-alias-bg-base); font-weight: 500;
}
.dacw-btn.is-primary:hover:not(:disabled) { opacity: 0.9; background: var(--dsw-alias-label-primary); }
.dacw-btn.is-danger { border-color: var(--dacw-error); color: var(--dacw-error); }
.dacw-modal-backdrop {
  position: absolute; inset: 0; z-index: 40; background: rgba(0, 0, 0, 0.34);
  display: flex; align-items: center; justify-content: center; padding: 16px;
}
.dacw-dialog {
  width: min(440px, 100%); min-width: 0; max-height: 100%; overflow: auto; background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary);
  border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; padding: 20px;
  display: flex; flex-direction: column; gap: 16px;
}
.dacw-dialog > *, .dacw-agent-opt { flex: none; }
.dacw-dialog-title { font-size: 13px; font-weight: 600; }
.dacw-dialog-body { font-size: 13px; color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; }
.dacw-dialog-foot { display: flex; justify-content: flex-end; gap: 8px; }
.dacw-field { display: flex; flex-direction: column; gap: 8px; }
.dacw-field-head { display: flex; align-items: center; justify-content: space-between; }
.dacw-field label { font-size: 12px; font-weight: 600; color: var(--dsw-alias-label-secondary); }
.dacw-field-hint { font-size: 12px; color: var(--dsw-alias-label-secondary); }
.dacw-link-btn {
  appearance: none; border: 0; background: transparent; color: var(--dsw-alias-state-business-primary);
  font: inherit; font-size: 12px; cursor: pointer; padding: 2px 6px; border-radius: 4px;
  transition: background-color 120ms ease;
}
.dacw-link-btn:hover { background: var(--dsw-alias-interactive-bg-hover); }
.dacw-select, .dacw-input {
  width: 100%; height: 36px; padding: 0 12px; border-radius: 6px; box-sizing: border-box;
  border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary); font: inherit; font-size: 13px;
}
.dacw-agent-picker { display: flex; flex-direction: column; gap: 4px; max-height: 220px; overflow-y: auto; }
.dacw-agent-opt {
  appearance: none; border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary); height: 36px; padding: 0 12px; border-radius: 6px;
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  cursor: pointer; font: inherit; font-size: 13px; text-align: left;
  transition: background-color 120ms ease, border-color 120ms ease;
}
.dacw-agent-opt:hover { background: var(--dsw-alias-interactive-bg-hover); }
.dacw-agent-opt.is-selected {
  border-color: var(--dsw-alias-state-business-primary); background: var(--dsw-alias-interactive-bg-active);
}
.dacw-agent-opt-note { font-size: 12px; color: var(--dsw-alias-label-secondary); }
.dacw-dialog-error {
  font-size: 12px; color: var(--dacw-error); overflow-wrap: anywhere; display: flex; flex-direction: column; gap: 8px;
}
.dacw-limit-list { display: flex; flex-direction: column; gap: 4px; max-height: 140px; overflow-y: auto; }
.dacw-limit-row {
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  color: var(--dsw-alias-label-primary); font-size: 12px;
}
`;

  return {
    WorkspacePage,
    StatusIcon,
    UiIcon,
    buildSpaces,
    sortAgents,
    statusRank,
    agentSubtitle,
    agentDetail,
    sidebarWidthFrom,
    tr,
    DICT,
  };
}
