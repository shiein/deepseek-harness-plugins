import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTerminalThemeModule } from '../terminal-theme.js';
import { createWorkspaceClient } from '../client.js';

const themeMod = createTerminalThemeModule();

const stubReact = {
  createElement: (type, props, ...children) => ({ type, props, children }),
  useState: (v) => [v, () => {}],
  useEffect: () => {},
  useRef: (v) => ({ current: v }),
  useCallback: (fn) => fn,
};

const wsClient = createWorkspaceClient(
  stubReact,
  {},
  { TerminalView: () => null, api: {} },
  themeMod,
  null,
);

test('terminal theme palettes satisfy WCAG contrast targets and alwaysDark override', () => {
  for (let i = 0; i < 16; i += 1) {
    assert.ok(
      themeMod.contrastRatio(themeMod.ANSI_LIGHT[i], '#ffffff') >= 4.5,
      `light ANSI ${i} (${themeMod.ANSI_LIGHT[i]}) must have >= 4.5:1 against #ffffff`,
    );
    const minDark = i === 0 ? 3.0 : 4.5;
    assert.ok(
      themeMod.contrastRatio(themeMod.ANSI_DARK[i], '#151517') >= minDark,
      `dark ANSI ${i} (${themeMod.ANSI_DARK[i]}) must have >= ${minDark}:1 against #151517`,
    );
  }
  for (const state of ['blocked', 'error', 'done', 'working']) {
    assert.ok(
      themeMod.contrastRatio(themeMod.STATUS_COLORS.light[state], '#ffffff') >= 4.5,
      `light status ${state} contrast >= 4.5:1`,
    );
    assert.ok(
      themeMod.contrastRatio(themeMod.STATUS_COLORS.dark[state], '#151517') >= 4.5,
      `dark status ${state} contrast >= 4.5:1`,
    );
  }

  const fixedDark = themeMod.resolveTerminalTheme({ alwaysDark: true });
  assert.equal(fixedDark.terminal.dark, true);
  assert.equal(fixedDark.terminal.background, '#151517');
  assert.equal(fixedDark.terminal.foreground, '#f1f3f7');
  assert.deepEqual(fixedDark.terminal.ansi, themeMod.ANSI_DARK);
});

test('buildSpaces groups by comparablePath, disambiguates duplicate folder names, rolls up highest priority status, and separates other projects', () => {
  const terminals = [
    {
      id: 't1', projectPath: '/work/team-a/api', projectName: 'api', agentName: 'Claude Code',
      process: 'running', startedAt: 100, status: { state: 'working', since: 200 },
    },
    {
      id: 't2', projectPath: '/work/team-a/api/', projectName: 'api', agentName: 'Devin',
      process: 'running', startedAt: 110, status: { state: 'blocked', kind: 'permission', since: 300 },
    },
    {
      id: 't3', projectPath: '/work/team-a/api', projectName: 'api', agentName: 'Grok',
      process: 'exited', exitCode: 0, startedAt: 50, exitedAt: 150, status: { state: 'exited', since: 150 },
    },
    {
      id: 't4', projectPath: '/work/team-b/api', projectName: 'api', agentName: 'Grok',
      process: 'running', startedAt: 90, status: { state: 'error', since: 400 },
    },
  ];
  const catalogProjects = [
    { path: '/work/team-a/api', name: 'api', opened: true, lastActiveAt: 100 },
    { path: '/work/other-repo', name: 'other-repo', opened: true, lastActiveAt: 50 },
  ];

  const { activeSpaces, otherSpaces } = wsClient.buildSpaces(terminals, catalogProjects, 'zh');
  assert.equal(activeSpaces.length, 2);
  assert.equal(otherSpaces.length, 1);
  assert.equal(otherSpaces[0].displayName, 'other-repo');

  // team-b/api had more recent activity (400 > 300) so it comes first.
  assert.equal(activeSpaces[0].displayName, 'team-b/api');
  assert.equal(activeSpaces[0].topState, 'error');
  assert.equal(activeSpaces[0].runningCount, 1);

  assert.equal(activeSpaces[1].displayName, 'team-a/api');
  assert.equal(activeSpaces[1].topState, 'blocked');
  assert.equal(activeSpaces[1].runningCount, 2, 'exited terminal does not count toward runningCount');
});

test('sortAgents orders by exact Section 5.1 priority and agentSubtitle formats all states cleanly', () => {
  const states = ['exited', 'idle', 'unknown', 'starting', 'working', 'done', 'error', 'blocked'];
  const list = states.map((state, i) => ({
    id: `id-${i}`,
    agentId: 'codex',
    agentName: 'Codex',
    process: state === 'exited' ? 'exited' : 'running',
    status: { state, since: 1000 },
  }));
  const sorted = wsClient.sortAgents(list).map((t) => t.status.state);
  assert.deepEqual(sorted, ['blocked', 'error', 'done', 'working', 'starting', 'unknown', 'idle', 'exited']);

  const cmdMissing = wsClient.agentSubtitle({
    agentId: 'codex', agentName: 'Codex', process: 'exited', exitCode: 127, status: { state: 'error' },
  }, 'zh', 5000);
  assert.match(cmdMissing, /找不到命令 Codex/);

  const perm = wsClient.agentSubtitle({
    agentName: 'Grok', process: 'running', status: { state: 'blocked', kind: 'permission', message: 'npm test' },
  }, 'zh', 5000);
  assert.equal(perm, '等待授权：npm test');
});

test('workspace i18n zh/en dictionaries have exact key parity and UiIcon renders unified SVGs', () => {
  const zhKeys = Object.keys(wsClient.DICT.zh).sort();
  const enKeys = Object.keys(wsClient.DICT.en).sort();
  assert.deepEqual(zhKeys, enKeys, 'zh and en DICT keys must match identically');
  for (const name of ['plus', 'close', 'more', 'arrowLeft', 'chevronLeft', 'chevronRight', 'chevronDown', 'chevronSmallRight', 'check', 'menu']) {
    const icon = wsClient.UiIcon({ name });
    assert.equal(icon.type, 'svg');
    assert.ok(icon.children[0], `UiIcon(${name}) must render SVG geometry`);
  }
});

test('a missing sidebar preference uses 260 px and saved widths stay within bounds', () => {
  assert.equal(wsClient.sidebarWidthFrom(null), 260);
  assert.equal(wsClient.sidebarWidthFrom('invalid'), 260);
  assert.equal(wsClient.sidebarWidthFrom('278'), 278);
  assert.equal(wsClient.sidebarWidthFrom('120'), 220);
  assert.equal(wsClient.sidebarWidthFrom('400'), 360);
});

test('agent details prioritize actionable information and avoid repeating the status label', () => {
  const term = { agentName: 'Devin', status: { state: 'blocked', kind: 'permission', message: 'npm test' } };
  assert.equal(wsClient.agentDetail(term, 'zh', 0, 'project'), 'Devin · 等待授权：npm test');
  term.status = { state: 'idle' };
  assert.equal(wsClient.agentDetail(term, 'zh', 0, 'project'), 'Devin · project');
  term.status = { state: 'working', progress: 0, message: 'build' };
  assert.equal(wsClient.agentDetail(term, 'zh', 0, 'project'), 'Devin · 0% · build');
});
