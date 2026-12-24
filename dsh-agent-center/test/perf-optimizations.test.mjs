import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { listFilesRecursive, localDay, readJsonl } from '../features/history/host/scan-utils.js';
import { FingerprintCache } from '../features/history/host/fingerprint-cache.js';
import { getProviderById, loadProviders } from '../features/history/host/providers/index.js';
import { resolveExecutableAsync } from '../features/history/host/launch.js';
import { createInstructions } from '../features/assets/host/instructions.js';
import { createSkills } from '../features/assets/host/skills.js';
import { readFrontmatterIfExists } from '../features/assets/host/shared.js';
import { priceFor, pricingTable } from '../features/usage/host/pricing.js';
import { createTerminalRendererModule } from '../features/workspace/terminal-renderer.js';

test('listFilesRecursive supports parallel walk and pre-stat nameFilter', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-perf-list-'));
  try {
    for (let d = 0; d < 8; d += 1) {
      const sub = join(root, `dir-${d}`);
      await mkdir(sub, { recursive: true });
      await Promise.all([
        writeFile(join(sub, `keep-${d}.json`), '{"ok":1}'),
        writeFile(join(sub, `skip-${d}.json`), '{"ok":0}'),
        writeFile(join(sub, `other-${d}.txt`), 'txt'),
      ]);
    }
    const visitedNames = [];
    const listed = await listFilesRecursive(root, {
      exts: ['.json'],
      nameFilter: (name) => {
        visitedNames.push(name);
        return name.startsWith('keep-');
      },
      concurrency: 8,
    });
    assert.equal(listed.length, 8);
    assert.ok(listed.every((f) => f.path.includes('keep-')));
    assert.equal(visitedNames.length, 16);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('readJsonl handles multi-MB single line, CRLF, BOM, and early stop on false return', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-perf-jsonl-'));
  try {
    const file = join(root, 'big.jsonl');
    const bigPayload = 'x'.repeat(2 * 1024 * 1024);
    const lines = [
      `\uFEFF{"n":1,"data":"${bigPayload}"}\r\n`,
      '{"n":2}\r\n',
      '{"n":3}\r\n',
      '{"n":4}\r\n',
    ];
    await writeFile(file, lines.join(''), 'utf8');

    const seen = [];
    const t0 = performance.now();
    await readJsonl(file, (line) => {
      seen.push(JSON.parse(line).n);
      if (seen.length === 2) return false;
    });
    const elapsedMs = performance.now() - t0;
    assert.deepEqual(seen, [1, 2]);
    assert.ok(elapsedMs < 2000, `expected fast O(N) readJsonl, took ${elapsedMs.toFixed(1)}ms`);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('FingerprintCache skips disk rewrite when clean and detects external modification', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-perf-cache-'));
  try {
    const filePath = join(root, 'scan-cache.json');
    const versions = { alpha: 1 };

    const first = new FingerprintCache({ filePath, providerVersions: versions, rowsKey: 'sessions' });
    await first.load();
    first.set('alpha', '/tmp/a.jsonl', '10:100', [{ id: 's1' }]);
    first.prune(['alpha']);
    await first.save();

    const oldTime = new Date(Date.now() - 60_000);
    await utimes(filePath, oldTime, oldTime);
    const beforeStat = await stat(filePath);

    // Reload from warm/disk and touch without mutations: save() must skip disk write.
    const second = new FingerprintCache({ filePath, providerVersions: versions, rowsKey: 'sessions' });
    await second.load();
    assert.deepEqual(second.get('alpha', '/tmp/a.jsonl', '10:100'), [{ id: 's1' }]);
    second.prune(['alpha']);
    await second.save();
    const afterCleanStat = await stat(filePath);
    assert.equal(Math.round(afterCleanStat.mtimeMs), Math.round(beforeStat.mtimeMs));

    // External modification must invalidate the in-memory warm cache.
    const modified = JSON.stringify({
      format: 1,
      savedAt: Date.now(),
      providers: { alpha: { cacheVersion: 1, files: { '/tmp/b.jsonl': { fp: '20:200', sessions: [{ id: 's2' }] } } } },
    });
    await writeFile(filePath, modified, 'utf8');
    const third = new FingerprintCache({ filePath, providerVersions: versions, rowsKey: 'sessions' });
    await third.load();
    assert.deepEqual(third.get('alpha', '/tmp/b.jsonl', '20:200'), [{ id: 's2' }]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('localDay cache stays exact across day boundaries', () => {
  const d1 = new Date(2026, 1, 28, 23, 59, 59, 999).getTime();
  const d2 = new Date(2026, 2, 1, 0, 0, 0, 0).getTime();
  const d3 = new Date(2026, 2, 1, 12, 30, 0, 0).getTime();
  assert.equal(localDay(d1), '2026-02-28');
  assert.equal(localDay(d2), '2026-03-01');
  assert.equal(localDay(d3), '2026-03-01');
  assert.equal(localDay(d1), '2026-02-28');
});

test('History loadProviders caches registry and getProviderById resolves in O(1)', async () => {
  const first = await loadProviders();
  const second = await loadProviders();
  assert.equal(first, second);
  const claude = await getProviderById('claude-code');
  assert.equal(claude?.meta?.id, 'claude-code');
  assert.equal(await getProviderById('nonexistent-agent-xyz'), null);
});

test('resolveExecutableAsync locates binary in custom PATH without throwing', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-perf-bin-'));
  try {
    const binName = process.platform === 'win32' ? 'fake-agent-cli.cmd' : 'fake-agent-cli';
    const full = join(root, binName);
    await writeFile(full, '#!/bin/sh\necho ok\n', 'utf8');
    const found = await resolveExecutableAsync('fake-agent-cli', { PATH: root });
    assert.equal(found, full);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('Assets instructions direct resolveCandidate validates depth/skip/dot rules without full scan', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-perf-inst-'));
  try {
    const ws = join(root, 'ws');
    await mkdir(join(ws, 'pkg', 'sub'), { recursive: true });
    await mkdir(join(ws, 'pkg', 'sub', 'deep'), { recursive: true });
    await mkdir(join(ws, 'venv'), { recursive: true });
    await mkdir(join(ws, '.hidden'), { recursive: true });
    await writeFile(join(ws, 'pkg', 'sub', 'AGENTS.md'), '# sub\n', 'utf8');
    await writeFile(join(ws, 'pkg', 'sub', 'deep', 'AGENTS.md'), '# too deep\n', 'utf8');
    await writeFile(join(ws, 'venv', 'AGENTS.md'), '# skipped\n', 'utf8');
    await writeFile(join(ws, '.hidden', 'AGENTS.md'), '# hidden\n', 'utf8');

    const inst = createInstructions({
      homes: {
        dshHome: join(root, 'dsh'),
        agentsHome: join(root, 'agents'),
        claudeHome: join(root, 'claude'),
        windsurfHome: join(root, 'windsurf'),
        devinHome: join(root, 'devin'),
      },
    });
    const ok = await inst.read({ scope: 'workspace', workspace: ws, path: join(ws, 'pkg', 'sub', 'AGENTS.md') });
    assert.equal(ok.instruction.content, '# sub\n');
    await assert.rejects(
      inst.read({ scope: 'workspace', workspace: ws, path: join(ws, 'pkg', 'sub', 'deep', 'AGENTS.md') }),
      { code: 'forbidden' },
    );
    await assert.rejects(
      inst.read({ scope: 'workspace', workspace: ws, path: join(ws, 'venv', 'AGENTS.md') }),
      { code: 'forbidden' },
    );
    await assert.rejects(
      inst.read({ scope: 'workspace', workspace: ws, path: join(ws, '.hidden', 'AGENTS.md') }),
      { code: 'forbidden' },
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('Assets readFrontmatterIfExists slices large SKILL.md and targeted skills.read rejects traversal', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-perf-skill-'));
  try {
    const ws = join(root, 'ws');
    const skillDir = join(ws, '.dsh', 'skills', 'big-skill');
    await mkdir(skillDir, { recursive: true });
    const hugeBody = 'body line\n'.repeat(8000); // ~80 KB
    const skillFile = join(skillDir, 'SKILL.md');
    await writeFile(skillFile, `---\nname: big-skill\ndescription: Fast frontmatter\n---\n${hugeBody}`, 'utf8');

    const prefix = await readFrontmatterIfExists(skillFile, 4096);
    assert.ok(prefix && prefix.length <= 4096);
    assert.ok(prefix.includes('Fast frontmatter'));

    const skills = createSkills({
      homes: {
        dshHome: join(root, 'dsh'),
        agentsHome: join(root, 'agents'),
        claudeHome: join(root, 'claude'),
        windsurfHome: join(root, 'windsurf'),
        devinHome: join(root, 'devin'),
      },
    });
    const listed = await skills.list({ workspace: ws });
    assert.equal(listed.skills.length, 1);
    assert.equal(listed.skills[0].description, 'Fast frontmatter');

    const full = await skills.read({ scope: 'workspace', workspace: ws, name: 'big-skill' });
    assert.ok(full.skill.body.length > 70_000);

    await assert.rejects(
      skills.read({ scope: 'workspace', workspace: ws, name: '../escape' }),
      { code: 'not_found' },
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('Usage priceFor memoizes default and custom override tables independently', () => {
  const p1 = priceFor('claude-sonnet-4-20250514');
  const p2 = priceFor('claude-sonnet-4-20250514');
  assert.ok(p1 && p1 === p2);
  const custom = pricingTable({ 'claude-sonnet-4': { input: 99, output: 199 } });
  const c1 = priceFor('claude-sonnet-4-20250514', custom.table);
  assert.equal(c1?.input, 99);
  assert.notEqual(priceFor('claude-sonnet-4-20250514')?.input, 99);
});

test('Workspace glyph atlas emoji filter skips box-drawing/arrows and detects real emoji', () => {
  const mod = createTerminalRendererModule();
  assert.equal(mod.mightBeColorEmoji('─'.codePointAt(0), '─'), false);
  assert.equal(mod.mightBeColorEmoji('→'.codePointAt(0), '→'), false);
  assert.equal(mod.mightBeColorEmoji('■'.codePointAt(0), '■'), false);
  assert.equal(mod.mightBeColorEmoji('😀'.codePointAt(0), '😀'), true);
  assert.equal(mod.mightBeColorEmoji('🚀'.codePointAt(0), '🚀'), true);
});
