import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildLaunchPlan, copyableCommand, resumeDirectory } from '../host/launch.js';

const plan = { kind: 'cli', command: 'codex', args: ['resume', "it's"], cwd: '/work/my proj', display: "codex resume it's" };

test('buildLaunchPlan substitutes session id and cwd for CLI agents and supports DSH sessions', () => {
  const cli = buildLaunchPlan(
    { id: 'claude-code', name: 'Claude Code', resume: { kind: 'cli', command: 'claude', args: ['--resume', '{id}'] } },
    { id: 'claude-code:abc', agentId: 'claude-code', nativeId: 'abc', projectPath: '/work/app' },
  );
  assert.deepEqual(cli, {
    kind: 'cli',
    command: 'claude',
    args: ['--resume', 'abc'],
    cwd: '/work/app',
    display: 'claude --resume abc',
  });
  const dsh = buildLaunchPlan(
    { id: 'deepseek-harness', name: 'DSH', resume: { kind: 'dsh' } },
    { id: 'deepseek-harness:s1', agentId: 'deepseek-harness', nativeId: 's1', projectPath: '/work/app' },
  );
  assert.equal(dsh.kind, 'dsh');
  assert.equal(dsh.sessionId, 's1');
});

test('a session whose project folder is gone is refused by resumeDirectory with cwdMissing', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'ah-launch-'));
  try {
    await assert.rejects(
      resumeDirectory({ ...plan, cwd: join(dataDir, 'deleted-project') }),
      (error) => error?.code === 'cwdMissing',
    );
    await assert.rejects(
      resumeDirectory({ ...plan, cwd: import.meta.filename }),
      (error) => error?.code === 'cwdMissing',
      'a file is not a project folder',
    );
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('copyableCommand quotes metacharacters and keeps safe words bare', { skip: process.platform === 'win32' }, () => {
  assert.equal(copyableCommand(plan), "cd '/work/my proj' && codex resume 'it'\\''s'");
});
