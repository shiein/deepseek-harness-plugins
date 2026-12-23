// Serialized by build.mjs into a single DSH ModuleLoader factory.
export function createClient(require, factories, createTerminalPanel, loadXterm, terminalCss) {
  const React = require('react');
  const h = React.createElement;
  const panelId = 'agent-center';
  const features = ['assets', 'usage', 'history'];
  const labels = {
    zh: {
      title: 'Agent 中心', assets: '资产', usage: 'Token 用量', history: '历史对话',
      idle: '未运行', running: '运行中', closed: '已关闭', unknown: '状态未知',
      close: '关闭终端', exitCode: '退出码', disconnected: '终端连接中断', truncated: '部分终端输出已超出保留上限',
    },
    en: {
      title: 'Agent Center', assets: 'Assets', usage: 'Token Usage', history: 'History',
      idle: 'Inactive', running: 'Running', closed: 'Closed', unknown: 'Status unknown',
      close: 'Close terminal', exitCode: 'Exit code', disconnected: 'Terminal disconnected', truncated: 'Some terminal output exceeded the retention limit',
    },
  };
  const statusPaths = {
    idle: 'M5 4v8M11 4v8',
    running: 'M5 3.5 12 8l-7 4.5z',
    closed: 'M4.5 4.5l7 7m0-7-7 7',
    unknown: 'M4 8h8',
  };
  const TerminalPanel = createTerminalPanel(React, loadXterm);

  function Icon({ size = 22 } = {}) {
    return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': true },
      h('path', { d: 'M4 6h16M4 12h16M4 18h16', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', opacity: 0.55 }),
      h('path', { d: 'M8 6h.01m8 6h.01m-6 6h.01', stroke: 'currentColor', strokeWidth: 4, strokeLinecap: 'round' }),
    );
  }

  function apply(ctx) {
    const panels = Object.fromEntries(features.map((id) => [id, factories[id](React, ctx)]));
    const getLabels = () => labels[panels.assets.props.t.currentLocale()];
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
        // ignore storage errors
      }
    };

    function AgentCenterPage({ useSessions } = {}) {
      const [, refreshLocale] = React.useReducer((revision) => revision + 1, 0);
      const initialSaved = readRememberedActive();
      const [active, setActiveState] = React.useState(features.includes(initialSaved) ? initialSaved : features[0]);
      const [terminals, setTerminals] = React.useState([]);
      const tablist = React.useRef(null);
      const sequence = React.useRef(0);
      const handles = React.useRef(new Map());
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
        if (features.includes(active)) {
          if (!pendingRestore.current) writeRememberedActive(active);
          return;
        }
        const current = terminals.find((entry) => entry.id === active);
        if (current?.terminalId) {
          pendingRestore.current = null;
          writeRememberedActive(`terminal:${current.terminalId}`);
        }
      }, [active, terminals]);
      React.useEffect(() => {
        let cancelled = false;
        const wantedTerminalId = pendingRestore.current;
        TerminalPanel.list().then((result) => {
          if (cancelled) return;
          pendingRestore.current = null;
          const listed = Array.isArray(result?.terminals) ? result.terminals : [];
          if (listed.length === 0) {
            if (wantedTerminalId && !userSwitched.current) writeRememberedActive(features[0]);
            return;
          }
          setTerminals((tabs) => {
            const next = [...tabs];
            for (const item of listed) {
              if (next.some((entry) => entry.terminalId === item.id)) continue;
              if (item.status !== 'closed' && next.some((entry) => !entry.terminalId && entry.sessionId === item.sessionId)) {
                continue;
              }
              next.push({
                id: `terminal-${item.id}`,
                terminalId: item.id,
                sessionId: item.sessionId || '',
                title: item.title || item.projectPath || item.sessionId || getLabels().title,
                projectPath: item.projectPath || '',
                cols: item.cols,
                rows: item.rows,
                status: item.status || 'idle',
              });
            }
            return next;
          });
          if (wantedTerminalId && !userSwitched.current) {
            if (listed.some((item) => item.id === wantedTerminalId)) {
              setActiveState(`terminal-${wantedTerminalId}`);
            } else {
              writeRememberedActive(features[0]);
            }
          }
        }).catch((error) => {
          pendingRestore.current = null;
          if (!cancelled) console.warn('[agent-center] terminal list failed', error);
        });
        return () => { cancelled = true; };
      }, []);
      const copy = getLabels();
      const setActive = React.useCallback((nextId) => {
        pendingRestore.current = null;
        userSwitched.current = true;
        setActiveState(nextId);
      }, []);
      const updateStatus = React.useCallback((id, status) => {
        setTerminals((tabs) => {
          const tab = tabs.find((entry) => entry.id === id);
          return tab && tab.status !== status ? tabs.map((entry) => entry === tab ? { ...tab, status } : entry) : tabs;
        });
      }, []);
      const attachTerminal = React.useCallback((id, terminalId) => {
        setTerminals((tabs) => {
          const duplicate = tabs.find((entry) => entry.id !== id && entry.terminalId === terminalId);
          if (duplicate) return tabs.filter((entry) => entry.id !== id);
          const tab = tabs.find((entry) => entry.id === id);
          return tab && tab.terminalId !== terminalId
            ? tabs.map((entry) => (entry === tab ? { ...tab, terminalId } : entry))
            : tabs;
        });
      }, []);
      const registerHandle = React.useCallback((id, handle) => {
        if (handle) handles.current.set(id, handle);
        else handles.current.delete(id);
      }, []);

      function openTerminal(sessionId, title) {
        const existing = terminals.find((tab) => tab.sessionId === sessionId && tab.status !== 'closed' && (tab.terminalId || tab.status !== 'idle'));
        if (existing) {
          setActive(existing.id);
          return;
        }
        const id = `terminal-${++sequence.current}`;
        setTerminals((tabs) => [{ id, terminalId: null, sessionId, title, status: 'starting' }, ...tabs]);
        setActive(id);
      }

      function closeTerminal(id) {
        const target = terminals.find((tab) => tab.id === id);
        const handle = handles.current.get(id);
        handles.current.delete(id);
        setTerminals((tabs) => tabs.filter((tab) => tab.id !== id));
        if (active === id) {
          setActive('history');
          tablist.current?.querySelector('#agent-center-tab-history')?.focus();
        }
        Promise.resolve(target?.terminalId || handle?.terminalId || handle?.started)
          .then((hostId) => hostId && TerminalPanel.close(hostId))
          .catch((error) => {
            console.warn('[agent-history] terminal close failed', error);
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

      function tabProps(id, index) {
        return {
          type: 'button',
          role: 'tab',
          id: `${panelId}-tab-${id}`,
          'aria-controls': `${panelId}-panel-${id}`,
          'aria-selected': active === id,
          tabIndex: active === id ? 0 : -1,
          onClick: () => setActive(id),
          onKeyDown: (event) => {
            if (index >= features.length && event.key === 'Delete') {
              event.preventDefault();
              closeTerminal(id);
            } else {
              onTabKey(event, index);
            }
          },
        };
      }

      return h('div', { className: 'dac-root' },
        h('style', null, css + (terminals.length ? `.dac-terminal-view { ${terminalCss} }` : '')),
        h('div', { className: 'dac-top' },
          h('div', { className: 'dac-title' }, copy.title),
          h('div', { className: 'dac-tabs', role: 'tablist', 'aria-label': copy.title, ref: tablist },
            features.map((id, index) => h('button', { key: id, ...tabProps(id, index) }, copy[id])),
            terminals.map((tab, index) => {
              const status = tab.status === 'starting' ? 'idle' : tab.status;
              return h('div', { className: 'dac-terminal-tab', key: tab.id, role: 'presentation' },
                h('button', {
                  ...tabProps(tab.id, features.length + index),
                  className: 'dac-terminal-title',
                  title: `${tab.title} · ${copy[status]}`,
                  'aria-label': `${tab.title} · ${copy[status]}`,
                },
                h('svg', {
                  className: `dac-terminal-status is-${status}`, 'aria-hidden': true, viewBox: '0 0 16 16',
                }, h('path', { d: statusPaths[status], stroke: 'currentColor', strokeWidth: 1.65, fill: status === 'running' ? 'currentColor' : 'none', strokeLinecap: 'round', strokeLinejoin: 'round' })),
                h('span', null, tab.title)),
                h('button', {
                  type: 'button', className: 'dac-terminal-close', tabIndex: -1,
                  title: copy.close, 'aria-label': `${copy.close} · ${tab.title}`,
                  onClick: () => closeTerminal(tab.id),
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
        terminals.map((tab) => h('section', {
          key: tab.id,
          className: 'dac-panel',
          role: 'tabpanel',
          id: `${panelId}-panel-${tab.id}`,
          'aria-labelledby': `${panelId}-tab-${tab.id}`,
          hidden: active !== tab.id,
        }, h(TerminalPanel, {
          tab, visible: active === tab.id, onStatus: updateStatus, onAttach: attachTerminal, registerHandle, copy,
        }))),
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
.dac-terminal-status { width: 14px; height: 14px; flex: none; color: #c38b26; }
.dac-terminal-status.is-running { color: #29965f; }
.dac-terminal-status.is-closed { color: var(--dsw-alias-label-secondary); }
.dac-terminal-status.is-unknown { color: var(--dsw-alias-label-tertiary, #818895); }
.dac-terminal { display: flex; flex-direction: column; height: 100%; background: #17191c; color: #e7eaf0; }
.dac-terminal-view { flex: 1 1 auto; min-width: 0; min-height: 0; padding: 8px 10px 4px; overflow: hidden; }
.dac-terminal-notice { flex: none; padding: 6px 10px; border-top: 1px solid #383d44; font-size: 12px; overflow-wrap: anywhere; }
`;

  return { inject: ['slots', 'locale'], apply };
}
