import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

// Probe the self-contained browser factory without exposing private helpers to DSH.
const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8');
let factory;
runInNewContext(source.replace("inject: ['slots'],", "inject: ['slots'], graphDiff, EN, ZH,"), {
  window: { __ModuleLoader__: { load(plugin) { factory = plugin.factory; } } },
});
const { graphDiff, EN, ZH } = factory(() => ({}));

test('client warning keys and interpolations agree in both locales', () => {
  assert.deepEqual(Object.keys(EN).sort(), Object.keys(ZH).sort());
  const fields = text => (text.match(/\{\w+\}/g) ?? []).sort();
  for (const key of Object.keys(EN)) assert.deepEqual(fields(EN[key]), fields(ZH[key]), key);
  const host = readFileSync(new URL('../index.js', import.meta.url), 'utf8');
  const warnings = [...host.matchAll(/warnings\.push\(\{ code: '([^']+)'/g)];
  assert.ok(warnings.length > 0);
  for (const [, code] of warnings) assert.ok(ZH['warning_' + code], code);
});

test('same-name flow steps survive id changes, reordering and state changes', () => {
  const start = { id: 'a', name: '审批', evidence: { file: 'manager.ts' }, after: '等待复核' };
  const end = { id: 'b', name: '审批', evidence: { file: 'finance.ts' }, after: '已付款' };
  const base = { nodes: [start, end], edges: [{ from: 'a', to: 'b', kind: 'flow', state: 'pending' }] };
  const next = {
    nodes: [{ ...end, id: 'x' }, { ...start, id: 'y' }],
    edges: [{ from: 'y', to: 'x', kind: 'flow', state: 'pending' }],
  };
  for (const entries of Object.values(graphDiff(base, next))) assert.equal(entries.length, 0);
  next.nodes[1].after = '等待确认';
  next.edges[0].state = 'confirm';
  const diff = graphDiff(base, next);
  assert.equal(diff.changedNodes.length, 1);
  assert.equal(diff.changedNodes[0].changes[0].before, '等待复核');
  assert.equal(diff.addedEdges[0].state, 'confirm');
  assert.equal(diff.removedEdges[0].state, 'pending');
});
