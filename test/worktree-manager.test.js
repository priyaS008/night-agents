import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createFixWorktree } from '../src/fixer/worktree-manager.js';

const execFileAsync = promisify(execFile);
const testDirectory = path.resolve(process.cwd(), 'test');

async function git(repo, args) {
  const { stdout } = await execFileAsync(
    'git',
    ['-C', repo, ...args],
    { encoding: 'utf8' }
  );
  return stdout.trim();
}

async function makeFixture() {
  const tempRoot = await fs.mkdtemp(
    path.join(testDirectory, 'worktree-manager-')
  );

  const repositoryPath = path.join(tempRoot, 'repository');
  const worktreeRoot = path.join(tempRoot, 'worktrees');

  await fs.mkdir(repositoryPath);
  await fs.mkdir(worktreeRoot);

  await execFileAsync('git', ['init', '-b', 'main', repositoryPath]);
  await git(repositoryPath, ['config', 'user.name', 'Fixer Test']);
  await git(repositoryPath, ['config', 'user.email', 'fixer-test@example.invalid']);

  await fs.writeFile(
    path.join(repositoryPath, 'README.md'),
    'Original repository\n'
  );

  await git(repositoryPath, ['add', 'README.md']);
  await git(repositoryPath, ['commit', '-m', 'test baseline']);

  const baseCommit = await git(repositoryPath, ['rev-parse', 'HEAD']);

  return {
    tempRoot,
    repositoryPath,
    worktreeRoot,
    baseCommit,
    cleanup: () => fs.rm(tempRoot, { recursive: true, force: true })
  };
}

describe('createFixWorktree', () => {
  test('creates a valid detached worktree', async () => {
    const f = await makeFixture();

    try {
      const result = await createFixWorktree({
        repositoryPath: f.repositoryPath,
        baseRef: 'main',
        worktreeRoot: f.worktreeRoot,
        taskId: 'task-001'
      });

      assert.equal(result.ok, true);
      assert.equal(result.status, 'READY');
      assert.equal(result.baseCommit, f.baseCommit);

      assert.equal(
        await git(result.worktreePath, ['rev-parse', 'HEAD']),
        f.baseCommit
      );

      assert.equal(
        await git(result.worktreePath, ['rev-parse', '--abbrev-ref', 'HEAD']),
        'HEAD'
      );

      assert.equal(
        await fs.stat(result.worktreePath).then(s => s.isDirectory()),
        true
      );
    } finally {
      await f.cleanup();
    }
  });

  test('rejects an invalid repository', async () => {
    const f = await makeFixture();

    try {
      const result = await createFixWorktree({
        repositoryPath: f.worktreeRoot,
        baseRef: 'main',
        worktreeRoot: path.join(f.tempRoot, 'other'),
        taskId: 'task-002'
      });

      assert.equal(result.ok, false);
      assert.equal(result.status, 'NEEDS_HUMAN');
    } finally {
      await f.cleanup();
    }
  });

  test('rejects an invalid base reference', async () => {
    const f = await makeFixture();

    try {
      const result = await createFixWorktree({
        repositoryPath: f.repositoryPath,
        baseRef: 'missing-reference-123',
        worktreeRoot: f.worktreeRoot,
        taskId: 'task-003'
      });

      assert.equal(result.ok, false);
    } finally {
      await f.cleanup();
    }
  });

  test('rejects a missing worktree root', async () => {
    const f = await makeFixture();

    try {
      const result = await createFixWorktree({
        repositoryPath: f.repositoryPath,
        baseRef: 'main',
        worktreeRoot: path.join(f.tempRoot, 'missing'),
        taskId: 'task-004'
      });

      assert.equal(result.ok, false);
    } finally {
      await f.cleanup();
    }
  });

  test('rejects worktree root inside source repository', async () => {
    const f = await makeFixture();

    try {
      const inside = path.join(f.repositoryPath, 'worktrees');
      await fs.mkdir(inside);

      const result = await createFixWorktree({
        repositoryPath: f.repositoryPath,
        baseRef: 'main',
        worktreeRoot: inside,
        taskId: 'task-005'
      });

      assert.equal(result.ok, false);
    } finally {
      await f.cleanup();
    }
  });

  test('rejects a symlinked worktree root', async () => {
    const f = await makeFixture();

    try {
      const realRoot = path.join(f.tempRoot, 'real-worktrees');
      const linkRoot = path.join(f.tempRoot, 'linked-worktrees');

      await fs.mkdir(realRoot);
      await fs.symlink(realRoot, linkRoot, 'dir');

      const result = await createFixWorktree({
        repositoryPath: f.repositoryPath,
        baseRef: 'main',
        worktreeRoot: linkRoot,
        taskId: 'task-006'
      });

      assert.equal(result.ok, false);
    } finally {
      await f.cleanup();
    }
  });

  test('rejects unsafe task identifiers', async () => {
    const f = await makeFixture();

    try {
      const result = await createFixWorktree({
        repositoryPath: f.repositoryPath,
        baseRef: 'main',
        worktreeRoot: f.worktreeRoot,
        taskId: '../escape'
      });

      assert.equal(result.ok, false);
    } finally {
      await f.cleanup();
    }
  });

  test('does not modify the source repository', async () => {
    const f = await makeFixture();

    try {
      const originalHead = await git(f.repositoryPath, ['rev-parse', 'HEAD']);

      const result = await createFixWorktree({
        repositoryPath: f.repositoryPath,
        baseRef: 'main',
        worktreeRoot: f.worktreeRoot,
        taskId: 'task-008'
      });

      assert.equal(result.ok, true);
      assert.equal(
        await git(f.repositoryPath, ['rev-parse', 'HEAD']),
        originalHead
      );

      assert.equal(
        await git(f.repositoryPath, ['status', '--porcelain']),
        ''
      );
    } finally {
      await f.cleanup();
    }
  });
});
