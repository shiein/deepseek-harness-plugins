import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addUsage, mergeCells } from '../host/cells.js';
import { estimateCellCost, hasPrice, pricingTable, PRICES } from '../host/pricing.js';

test('profile overrides add and replace rates; invalid entries are reported, not applied', () => {
  const { table, applied, invalid } = pricingTable({
    'my-local-model': { input: 1, output: 2 },
    'Claude-Sonnet-4-5': { input: 10, output: 20, cacheRead: 1 },
    broken: { input: -1, output: 2 },
    'no-output': { input: 1 },
    'bad-fast': { input: 1, output: 1, fast: { input: 'x', output: 1 } },
  });
  assert.deepEqual(applied.sort(), ['claude-sonnet-4-5', 'my-local-model']);
  assert.deepEqual(invalid.sort(), ['bad-fast', 'broken', 'no-output']);
  assert.equal(hasPrice('my-local-model'), false, 'the built-in table is untouched');
  assert.equal(hasPrice('my-local-model', table), true);
  const cell = { model: 'claude-sonnet-4-5-20250929', input: 1_000_000, output: 1_000_000, cacheRead: 1_000_000 };
  assert.equal(estimateCellCost(cell, table), 10 + 20 + 1);
  assert.equal(estimateCellCost(cell), PRICES['claude-sonnet-4-5'].input + PRICES['claude-sonnet-4-5'].output + PRICES['claude-sonnet-4-5'].cacheRead);
  assert.equal(estimateCellCost({ ...cell, costUsd: 0.5 }, table), 0.5, 'reported cost passes through');
  assert.deepEqual(pricingTable('nope').invalid, ['(prices must be an object)']);
});

test('estimate only unreported tokens through per-file and cross-file merges', () => {
  const { table } = pricingTable({ 'test-model': { input: 2, output: 8, cacheRead: 1, cacheWrite: 4 } });
  const base = { model: 'test-model', day: '2026-11-30', project: '/work' };
  const perFile = new Map();
  addUsage(perFile, { ...base, input: 1_000_000, cacheRead: 1_000_000, costUsd: 3 });
  addUsage(perFile, { ...base, input: 1_000_000 });
  const merged = mergeCells([
    ...perFile.values(),
    { ...base, output: 500_000, messages: 1 },
    { ...base, cacheWrite: 1_000_000, costUsd: 0, messages: 1 },
  ]);
  assert.equal(merged.length, 1);
  assert.equal(estimateCellCost(merged[0], table), 9);

  const unpriced = [];
  assert.equal(estimateCellCost(merged[0], {}, (model) => unpriced.push(model)), 3);
  assert.deepEqual(unpriced, ['test-model']);
});
