// Serialized by build.mjs into a single DSH ModuleLoader factory.
export function createClient(require, factories) {
  const React = require('react');
  const h = React.createElement;
  const panelId = 'agent-center';
  const features = ['assets', 'usage', 'history'];
  const labels = {
    zh: { title: 'Agent 中心', assets: '资产', usage: 'Token 用量', history: '历史对话' },
    en: { title: 'Agent Center', assets: 'Assets', usage: 'Token Usage', history: 'History' },
  };

  function Icon({ size = 22 } = {}) {
    return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': true },
      h('path', { d: 'M4 6h16M4 12h16M4 18h16', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', opacity: 0.55 }),
      h('path', { d: 'M8 6h.01m8 6h.01m-6 6h.01', stroke: 'currentColor', strokeWidth: 4, strokeLinecap: 'round' }),
    );
  }

  function apply(ctx) {
    const panels = Object.fromEntries(features.map((id) => [id, factories[id](React, ctx)]));
    const getLabels = () => labels[panels.assets.props.t.currentLocale()];

    function AgentCenterPage({ useSessions } = {}) {
      const [, refreshLocale] = React.useReducer((revision) => revision + 1, 0);
      const [active, setActive] = React.useState(features[0]);
      const tablist = React.useRef(null);
      React.useEffect(() => panels.assets.props.subscribeLocale(refreshLocale), []);
      const copy = getLabels();

      function onTabKey(event, index) {
        const last = features.length - 1;
        const next = {
          ArrowLeft: index === 0 ? last : index - 1,
          ArrowRight: index === last ? 0 : index + 1,
          Home: 0,
          End: last,
        }[event.key];
        if (next === undefined) return;
        event.preventDefault();
        tablist.current.children[next].focus();
      }

      return h('div', { className: 'dac-root' },
        h('style', null, css),
        h('div', { className: 'dac-top' },
          h('div', { className: 'dac-title' }, copy.title),
          h('div', { className: 'dac-tabs', role: 'tablist', 'aria-label': copy.title, ref: tablist },
            features.map((id, index) => h('button', {
              key: id,
              type: 'button',
              role: 'tab',
              id: `${panelId}-tab-${id}`,
              'aria-controls': `${panelId}-panel-${id}`,
              'aria-selected': active === id,
              tabIndex: active === id ? 0 : -1,
              onClick: () => setActive(id),
              onKeyDown: (event) => onTabKey(event, index),
            }, copy[id])),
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
          }, active === id ? h(Page, { ...props, useSessions }) : null);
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
  display: flex; align-items: center; flex: none; min-height: 40px; min-width: 0;
  padding-inline: 14px; gap: 14px; border-bottom: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1, var(--dsw-alias-bg-base));
}
.dac-title { flex: none; font-size: 12px; font-weight: 650; white-space: nowrap; }
.dac-tabs { display: flex; align-self: stretch; gap: 4px; min-width: 0; overflow-x: auto; }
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
`;

  return { inject: ['slots', 'locale'], apply };
}
