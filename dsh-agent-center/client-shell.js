// Serialized by build.mjs into a single DSH ModuleLoader factory.
export function createClient(require, factories, createTerminalView, loadXterm, terminalCss) {
  const React = require('react');
  const h = React.createElement;
  const panelId = 'agent-center';
  const features = ['assets', 'usage', 'history'];
  const labels = {
    zh: {
      title: 'Agent 中心', assets: '资产', usage: 'Token 用量', history: '历史对话',
      starting: '启动中', running: '进行中', working: '进行中', blocked: '待操作',
      error: '出错', done: '已完成', unknown: '未上报', idle: '空闲', exited: '已退出',
      close: '关闭终端', exitCode: '退出码', disconnected: '连接已中断，任务仍在运行。正在重连…',
    },
    en: {
      title: 'Agent Center', assets: 'Assets', usage: 'Token Usage', history: 'History',
      starting: 'Starting', running: 'Working', working: 'Working', blocked: 'Needs input',
      error: 'Error', done: 'Done', unknown: 'No status', idle: 'Idle', exited: 'Exited',
      close: 'Close terminal', exitCode: 'Exit code', disconnected: 'Connection lost; tasks are still running. Reconnecting…',
    },
  };
  const statusPaths = {
    blocked: 'M8 3a5 5 0 1 0 0 10V3z',
    error: 'M4.5 4.5l7 7m0-7-7 7',
    done: 'M3.5 8.5l3 3 6-6.5',
    working: 'M8 3.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 1 0 0-9z',
    starting: 'M8 3.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 1 0 0-9z',
    unknown: 'M4 8h8',
    idle: 'M8 3.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 1 0 0-9z',
    exited: 'M4.5 4.5h7v7h-7z',
  };
  const workspace = createTerminalView(React, loadXterm);
  const { TerminalView, createWorkspaceStream, api: workspaceApi } = workspace;

  function Icon({ size = 22 } = {}) {
    return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': true },
      h('path', { d: 'M4 6h16M4 12h16M4 18h16', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', opacity: 0.55 }),
      h('path', { d: 'M8 6h.01m8 6h.01m-6 6h.01', stroke: 'currentColor', strokeWidth: 4, strokeLinecap: 'round' }),
    );
  }

  function apply(ctx) {
    const panels = Object.fromEntries(features.map((id) => [id, factories[id](React, ctx)]));
    const getLabels = () => labels[panels.assets.props.t.currentLocale()];
    const stream = createWorkspaceStream();
    const activeStorageKey = 'dsh-agent-center:active';
    let rememberedActive = null;
    const readRememberedActive = () => {
      if (rememberedActive !== null) return rememberedActive;
      try {
        rememberedActive = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(activeStorageKey) : null;
      } catch {
        rememberedActive = null;
      }
      return rememberedActive;
    };
    const writeRememberedActive = (value) => {
      rememberedActive = value;
      try {
        if (typeof sessionStorage !== 'undefined') {
          if (value) sessionStorage.setItem(activeStorageKey, value);
          else sessionStorage.removeItem(activeStorageKey);
        }
      } catch {
        // ignore
      }
    };

    function AgentCenterPage({ useSessions } = {}) {
      const [, refreshLocale] = React.useReducer((revision) => revision + 1, 0);
      const initialSaved = readRememberedActive();
      const [active, setActiveState] = React.useState(features.includes(initialSaved) ? initialSaved : features[0]);
      const [terminals, setTerminals] = React.useState(stream.getLastRoster().terminals || []);
      const [connected, setConnected] = React.useState(stream.isConnected());
      const [termError, setTermError] = React.useState('');
      const tablist = React.useRef(null);
      const userSwitched = React.useRef(false);
      const pendingRestore = React.useRef(
        typeof initialSaved === 'string' && initialSaved.startsWith('terminal:')
          ? initialSaved.slice('terminal:'.length)
          : null,
      );

      React.useEffect(() => panels.assets.props.subscribeLocale(refreshLocale), []);
      React.useEffect(() => {
        tablist.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }, [active]);
      React.useEffect(() => {
        const release = stream.acquire();
        const offRoster = stream.on('roster', (data) => {
          const list = Array.isArray(data?.terminals) ? data.terminals : [];
          setTerminals(list);
          const wanted = pendingRestore.current;
          if (wanted) {
            pendingRestore.current = null;
            if (!userSwitched.current) {
              if (list.some((item) => item.id === wanted)) {
                setActiveState(`terminal-${wanted}`);
              } else {
                writeRememberedActive(features[0]);
              }
            }
          }
        });
        const offConn = stream.on('connection', ({ connected: next }) => setConnected(Boolean(next)));
        return () => {
          offRoster();
          offConn();
          release();
        };
      }, []);

      React.useEffect(() => {
        if (features.includes(active)) {
          if (!pendingRestore.current) writeRememberedActive(active);
          return;
        }
        if (active.startsWith('terminal-')) {
          pendingRestore.current = null;
          writeRememberedActive(`terminal:${active.slice('terminal-'.length)}`);
        }
      }, [active]);

      const copy = getLabels();
      const setActive = React.useCallback((nextId) => {
        pendingRestore.current = null;
        userSwitched.current = true;
        setTermError('');
        setActiveState(nextId);
      }, []);

      const activeTerminalId = active.startsWith('terminal-') ? active.slice('terminal-'.length) : null;
      const activeTerminal = activeTerminalId ? terminals.find((entry) => entry.id === activeTerminalId) || null : null;

      async function openTerminal(sessionId) {
        const result = await workspaceApi.resume(sessionId, 100, 30);
        setActive(`terminal-${result.id}`);
        return result;
      }

      function closeTerminal(id) {
        const tabId = `terminal-${id}`;
        if (active === tabId) {
          setActive('history');
          tablist.current?.querySelector('#agent-center-tab-history')?.focus();
        }
        workspaceApi.close(id).catch((error) => {
          setTermError(error?.message || String(error));
        });
      }

      function onTabKey(event, index) {
        const tabs = tablist.current.querySelectorAll('[role="tab"]');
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

      function tabProps(id, index, rawTerminalId) {
        return {
          type: 'button',
          role: 'tab',
          id: `${panelId}-tab-${id}`,
          'aria-controls': `${panelId}-panel-${id}`,
          'aria-selected': active === id,
          tabIndex: active === id ? 0 : -1,
          onClick: () => setActive(id),
          onKeyDown: (event) => {
            if (rawTerminalId && event.key === 'Delete') {
              event.preventDefault();
              closeTerminal(rawTerminalId);
            } else {
              onTabKey(event, index);
            }
          },
        };
      }

      return h('div', { className: 'dac-root' },
        h('style', null, css + (terminals.length || activeTerminalId ? `.dac-terminal-view { ${terminalCss} }` : '')),
        h('div', { className: 'dac-top' },
          h('div', { className: 'dac-title' }, copy.title),
          h('div', { className: 'dac-tabs', role: 'tablist', 'aria-label': copy.title, ref: tablist },
            features.map((id, index) => h('button', { key: id, ...tabProps(id, index, null) }, copy[id])),
            terminals.map((term, index) => {
              const st = term.status?.state || 'unknown';
              const tabId = `terminal-${term.id}`;
              const label = copy[st] || copy.unknown;
              return h('div', { className: 'dac-terminal-tab', key: term.id, role: 'presentation' },
                h('button', {
                  ...tabProps(tabId, features.length + index, term.id),
                  className: 'dac-terminal-title',
                  title: `${term.title} · ${label}`,
                  'aria-label': `${term.title} · ${label}`,
                },
                h('svg', {
                  className: `dac-terminal-status is-${st}`, 'aria-hidden': true, viewBox: '0 0 16 16',
                }, h('path', {
                  d: statusPaths[st] || statusPaths.unknown,
                  stroke: 'currentColor',
                  strokeWidth: 1.5,
                  fill: st === 'working' || st === 'blocked' ? 'currentColor' : 'none',
                  strokeDasharray: st === 'starting' ? '2 2' : undefined,
                  strokeLinecap: 'round',
                  strokeLinejoin: 'round',
                })),
                h('span', null, term.title)),
                h('button', {
                  type: 'button', className: 'dac-terminal-close', tabIndex: -1,
                  title: copy.close, 'aria-label': `${copy.close} · ${term.title}`,
                  onClick: () => closeTerminal(term.id),
                }, '×'),
              );
            }),
          ),
        ),
        features.map((id) => {
          const { Page, props } = panels[id];
          return h('section', {
            key: id,
            className: 'dac-panel',
            role: 'tabpanel',
            id: `${panelId}-panel-${id}`,
            'aria-labelledby': `${panelId}-tab-${id}`,
            hidden: active !== id,
          }, active === id || (id === 'history' && active.startsWith('terminal-'))
            ? h(Page, { ...props, useSessions, ...(id === 'history' ? { openTerminal } : {}) }) : null);
        }),
        activeTerminalId
          ? h('section', {
            className: 'dac-panel dac-terminal',
            role: 'tabpanel',
            id: `${panelId}-panel-terminal-${activeTerminalId}`,
            'aria-labelledby': `${panelId}-tab-terminal-${activeTerminalId}`,
          },
          h(TerminalView, {
            stream,
            terminalId: activeTerminalId,
            terminalInfo: activeTerminal,
            visible: true,
            onError: setTermError,
          }),
          !connected ? h('div', { className: 'dac-terminal-notice', role: 'status' }, copy.disconnected) : null,
          termError ? h('div', { className: 'dac-terminal-notice', role: 'alert' }, termError) : null,
          activeTerminal?.process === 'exited'
            ? h('div', { className: 'dac-terminal-notice', role: 'status' },
              activeTerminal.exitCode == null ? copy.exited : `${copy.exited} · ${copy.exitCode} ${activeTerminal.exitCode}`)
            : null)
          : null,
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
  display: flex; align-items: center; flex: none; min-height: 40px; min-width: 0;
  padding-inline: 14px; gap: 14px; border-bottom: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1, var(--dsw-alias-bg-base));
}
.dac-title { flex: none; font-size: 12px; font-weight: 650; white-space: nowrap; }
.dac-tabs { display: flex; flex: 1 1 auto; align-self: stretch; gap: 4px; min-width: 0; overflow-x: auto; }
.dac-tabs button {
  appearance: none; flex: none; padding: 0 10px; border: 0; border-radius: 0;
  background: transparent; color: var(--dsw-alias-label-secondary);
  cursor: pointer; font: inherit; font-size: 12px; white-space: nowrap;
}
.dac-tabs button[aria-selected="true"] {
  color: var(--dsw-alias-label-primary); box-shadow: inset 0 -2px currentColor; font-weight: 650;
}
.dac-tabs button:hover { background: var(--dsw-alias-interactive-bg-hover); }
.dac-tabs button:focus-visible { outline: 2px solid currentColor; outline-offset: -3px; }
.dac-panel { flex: 1 1 auto; min-height: 0; min-width: 0; }
.dac-terminal-tab { display: flex; flex: none; max-width: 210px; }
.dac-terminal-tab:first-of-type { margin-inline-start: auto; }
.dac-tabs .dac-terminal-title { display: flex; flex: 1 1 auto; align-items: center; gap: 6px; min-width: 0; }
.dac-terminal-title span { overflow: hidden; text-overflow: ellipsis; }
.dac-tabs .dac-terminal-close { padding: 0 6px; font-size: 15px; }
.dac-terminal-status { width: 14px; height: 14px; flex: none; color: var(--dsw-alias-label-tertiary, #818895); }
.dac-terminal-status.is-blocked { color: #8a6100; }
.dac-terminal-status.is-error { color: #c4322b; }
.dac-terminal-status.is-done { color: #1a7f4b; }
.dac-terminal-status.is-working { color: #2f62d9; }
.dac-terminal { display: flex; flex-direction: column; height: 100%; background: #151517; color: #f1f3f7; }
.dac-terminal-view { flex: 1 1 auto; min-width: 0; min-height: 0; padding: 12px 16px; overflow: hidden; }
.dac-terminal-notice { flex: none; padding: 6px 12px; border-top: 1px solid #383d44; font-size: 12px; overflow-wrap: anywhere; }
`;

  return { inject: ['slots', 'locale'], apply };
}
