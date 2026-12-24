// Serialized by build.mjs into a single DSH ModuleLoader factory.
export function createClient(require, factories, createTerminalView, createTerminalThemeModule, createWorkspaceClient, createTerminalRendererModule, loadXterm, terminalCss) {
  const React = require('react');
  const h = React.createElement;
  const panelId = 'agent-center';
  const features = ['assets', 'usage', 'history'];
  const labels = {
    zh: {
      title: 'Agent 中心', assets: '资产', usage: 'Token 用量', history: '历史对话',
      workspace: '工作台', workingCount: '{n} 进行中', blockedCount: '{n} 待操作',
      errorCount: '{n} 出错', runningCount: '{n} 运行中',
    },
    en: {
      title: 'Agent Center', assets: 'Assets', usage: 'Token Usage', history: 'History',
      workspace: 'Workspace', workingCount: '{n} working', blockedCount: '{n} waiting',
      errorCount: '{n} error', runningCount: '{n} running',
    },
  };

  const workspace = createTerminalView(React, loadXterm);
  const themeMod = createTerminalThemeModule();
  const rendererMod = typeof createTerminalRendererModule === 'function' ? createTerminalRendererModule() : null;
  const { createWorkspaceStream, api: workspaceApi } = workspace;

  function Icon({ size = 22 } = {}) {
    return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': true },
      h('path', { d: 'M4 6h16M4 12h16M4 18h16', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', opacity: 0.55 }),
      h('path', { d: 'M8 6h.01m8 6h.01m-6 6h.01', stroke: 'currentColor', strokeWidth: 4, strokeLinecap: 'round' }),
    );
  }

  function apply(ctx) {
    const memoize = (Comp) => (typeof React.memo === 'function' && typeof Comp === 'function' ? React.memo(Comp) : Comp);
    const panels = Object.fromEntries(features.map((id) => {
      const panel = factories[id](React, ctx);
      return [id, { ...panel, Page: memoize(panel.Page) }];
    }));
    const wsClient = createWorkspaceClient(React, ctx, workspace, themeMod, rendererMod?.createTerminalRenderer || null);
    const WorkspacePage = memoize(wsClient.WorkspacePage);
    const { sortAgents } = wsClient;
    const getLocale = () => panels.assets.props.t.currentLocale();
    const getLabels = () => labels[getLocale() === 'en' ? 'en' : 'zh'];
    const stream = createWorkspaceStream();
    let cachedWsShellCss = '';
    const getWsShellCss = () => cachedWsShellCss || (cachedWsShellCss = `${css}\n.dac-terminal-view { ${terminalCss} }`);

    const STATE_KEY = 'dsh-agent-center:nav';
    let rememberedNav = null;
    const readNav = () => {
      if (rememberedNav !== null) return rememberedNav;
      try {
        const raw = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(STATE_KEY) : null;
        if (raw) rememberedNav = JSON.parse(raw);
      } catch {
        rememberedNav = null;
      }
      return rememberedNav || { mode: 'manage', tab: features[0], terminalId: null };
    };
    const writeNav = (next) => {
      rememberedNav = next;
      try {
        if (typeof sessionStorage !== 'undefined') sessionStorage.setItem(STATE_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
    };

    function formatWorkspaceSummary(terminals, copy) {
      if (!terminals || terminals.length === 0) return copy.workspace;
      let blocked = 0;
      let error = 0;
      let working = 0;
      let running = 0;
      for (const term of terminals) {
        const st = term.status?.state;
        if (st === 'blocked') blocked += 1;
        else if (st === 'error') error += 1;
        else if (st === 'working') working += 1;
        if (term.process !== 'exited') running += 1;
      }
      const parts = [];
      if (working > 0) parts.push(copy.workingCount.replace('{n}', String(working)));
      if (blocked > 0) parts.push(copy.blockedCount.replace('{n}', String(blocked)));
      if (error > 0) parts.push(copy.errorCount.replace('{n}', String(error)));
      if (parts.length === 0 && running > 0) parts.push(copy.runningCount.replace('{n}', String(running)));
      return parts.length > 0 ? parts.join(' · ') : copy.workspace;
    }

    function AgentCenterPage({ useSessions } = {}) {
      const [, refreshLocale] = React.useReducer((revision) => revision + 1, 0);
      const saved = readNav();
      const [mode, setMode] = React.useState(saved.mode === 'workspace' ? 'workspace' : 'manage');
      const [activeTab, setActiveTab] = React.useState(features.includes(saved.tab) ? saved.tab : features[0]);
      const [activeTerminalId, setActiveTerminalId] = React.useState(saved.terminalId || null);
      const [terminals, setTerminals] = React.useState(stream.getLastRoster().terminals || []);
      const [connected, setConnected] = React.useState(stream.isConnected());
      const [disconnectedSince, setDisconnectedSince] = React.useState(0);
      const tablist = React.useRef(null);
      const lastKnownMapRef = React.useRef(new Map());

      React.useEffect(() => panels.assets.props.subscribeLocale(refreshLocale), []);
      React.useEffect(() => {
        tablist.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }, [activeTab, mode]);

      React.useEffect(() => {
        writeNav({ mode, tab: activeTab, terminalId: activeTerminalId });
      }, [mode, activeTab, activeTerminalId]);

      React.useEffect(() => {
        const release = stream.acquire();
        const offRoster = stream.on('roster', (data) => {
          const list = Array.isArray(data?.terminals) ? data.terminals : [];
          for (const item of list) lastKnownMapRef.current.set(item.id, item);
          setTerminals(list);
          setActiveTerminalId((current) => {
            if (current && list.some((item) => item.id === current)) return current;
            // If current was previously known and vanished after reconnect, keep it so WorkspacePage can show DSH-restarted state.
            if (current && lastKnownMapRef.current.has(current)) return current;
            return sortAgents(list)[0]?.id || null;
          });
        });
        const offConn = stream.on('connection', ({ connected: next }) => {
          setConnected(Boolean(next));
          setDisconnectedSince(next ? 0 : Date.now());
        });
        return () => {
          offRoster();
          offConn();
          release();
        };
      }, []);

      const locale = getLocale();
      const copy = getLabels();

      const openTerminal = React.useCallback(async (sessionId) => {
        const result = await workspaceApi.resume(sessionId, 100, 30);
        setActiveTerminalId(result.id);
        setMode('workspace');
        return result;
      }, []);

      const enterWorkspace = React.useCallback(() => {
        const sorted = sortAgents(terminals);
        if (sorted.length > 0) setActiveTerminalId(sorted[0].id);
        setMode('workspace');
      }, [terminals]);

      const onSelectTerminal = React.useCallback((id) => {
        if (id === null) lastKnownMapRef.current.clear();
        setActiveTerminalId(id);
      }, []);

      const onBackToCenter = React.useCallback(() => setMode('manage'), []);
      const onGoToHistory = React.useCallback(() => {
        setActiveTab('history');
        setMode('manage');
      }, []);

      function onTabKey(event, index) {
        const tabs = tablist.current?.querySelectorAll('[role="tab"]');
        if (!tabs || tabs.length === 0) return;
        const last = tabs.length - 1;
        const next = {
          ArrowLeft: index === 0 ? last : index - 1,
          ArrowRight: index === last ? 0 : index + 1,
          Home: 0,
          End: last,
        }[event.key];
        if (next === undefined) return;
        event.preventDefault();
        tabs[next].focus();
      }

      function tabProps(id, index) {
        return {
          type: 'button',
          role: 'tab',
          id: `${panelId}-tab-${id}`,
          'aria-controls': `${panelId}-panel-${id}`,
          'aria-selected': activeTab === id,
          tabIndex: activeTab === id ? 0 : -1,
          onClick: () => setActiveTab(id),
          onKeyDown: (event) => onTabKey(event, index),
        };
      }

      if (mode === 'workspace') {
        const lastKnown = activeTerminalId ? lastKnownMapRef.current.get(activeTerminalId) || null : null;
        return h('div', { className: 'dac-root' },
          h('style', null, getWsShellCss()),
          h(WorkspacePage, {
            locale,
            stream,
            terminals,
            connected,
            disconnectedSince,
            activeTerminalId,
            onSelectTerminal,
            onBackToCenter,
            onGoToHistory,
            lastKnownTerminal: lastKnown,
          }),
        );
      }

      const hasError = terminals.some((t) => t.status?.state === 'error');
      const hasUrgent = hasError || terminals.some((t) => t.status?.state === 'blocked');
      const summaryText = formatWorkspaceSummary(terminals, copy);

      return h('div', { className: 'dac-root' },
        h('style', null, css),
        h('div', { className: 'dac-top' },
          h('div', { className: 'dac-title' }, copy.title),
          h('div', { className: 'dac-tabs', role: 'tablist', 'aria-label': copy.title, ref: tablist },
            features.map((id, index) => h('button', { key: id, ...tabProps(id, index) }, copy[id])),
          ),
          h('button', {
            type: 'button',
            className: `dac-ws-entry${hasUrgent ? ' has-urgent' : ''}`,
            onClick: enterWorkspace,
          },
          hasUrgent ? h('span', { className: `dac-ws-dot${hasError ? ' is-error' : ''}`, 'aria-hidden': true }) : null,
          h('span', null, summaryText)),
        ),
        features.map((id) => {
          const { Page, props } = panels[id];
          return h('section', {
            key: id,
            className: 'dac-panel',
            role: 'tabpanel',
            id: `${panelId}-panel-${id}`,
            'aria-labelledby': `${panelId}-tab-${id}`,
            hidden: activeTab !== id,
          }, activeTab === id
            ? h(Page, { ...props, useSessions, ...(id === 'history' ? { openTerminal } : {}) }) : null);
        }),
      );
    }

    ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
      name: 'sidebar.panellist', id: panelId, order: 20, label: () => getLabels().title,
    }, Icon)), 'agent-center: sidebar');
    ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({
      name: 'main', key: panelId,
    }, AgentCenterPage)), 'agent-center: main');
  }

  const css = `
.dac-root {
  display: flex; flex-direction: column; height: 100%; min-height: 0; overflow: hidden;
  background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary);
  font-family: var(--dsw-font-family, system-ui, sans-serif);
}
.dac-top {
  display: flex; align-items: center; flex: none; min-height: 44px; min-width: 0;
  padding-inline: 16px; gap: 16px; border-bottom: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1, var(--dsw-alias-bg-base));
}
.dac-title { flex: none; font-size: 13px; font-weight: 600; white-space: nowrap; }
.dac-tabs { display: flex; flex: 1 1 auto; align-self: stretch; gap: 4px; min-width: 0; overflow-x: auto; }
.dac-tabs button {
  appearance: none; flex: none; padding: 0 12px; border: 0; border-radius: 0;
  background: transparent; color: var(--dsw-alias-label-secondary);
  cursor: pointer; font: inherit; font-size: 13px; white-space: nowrap;
  transition: background-color 120ms ease, color 120ms ease;
}
.dac-tabs button[aria-selected="true"] {
  color: var(--dsw-alias-label-primary); box-shadow: inset 0 -2px currentColor; font-weight: 600;
}
.dac-tabs button:hover { background: var(--dsw-alias-interactive-bg-hover); }
.dac-tabs button:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary); outline-offset: -3px; }
.dac-ws-entry {
  appearance: none; flex: none; border: 1px solid var(--dsw-alias-border-l1); border-radius: 6px;
  background: transparent; color: var(--dsw-alias-label-primary); height: 28px; padding: 0 12px;
  font: inherit; font-size: 12px; font-variant-numeric: tabular-nums; cursor: pointer;
  display: inline-flex; align-items: center; gap: 6px; white-space: nowrap;
  transition: background-color 120ms ease, border-color 120ms ease;
}
.dac-ws-entry:hover { background: var(--dsw-alias-interactive-bg-hover); }
.dac-ws-entry:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary); outline-offset: -2px; }
.dac-ws-dot { width: 6px; height: 6px; border-radius: 50%; background: #8a6100; flex: none; }
.dac-ws-dot.is-error { background: #c4322b; }
[data-ds-dark-theme] .dac-ws-dot { background: #e3b965; }
[data-ds-dark-theme] .dac-ws-dot.is-error { background: #f2777a; }
.dac-panel { flex: 1 1 auto; min-height: 0; min-width: 0; }
`;

  return { inject: ['slots', 'locale', 'layout'], apply };
}
