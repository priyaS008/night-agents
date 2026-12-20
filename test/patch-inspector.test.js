import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { createFixWorktree } from '../src/fixer/worktree-manager.js';
import { inspectCandidatePatch } from '../src/fixer/patch-inspector.js';

const execFileAsync = promisify(execFile);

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
    path.join(process.cwd(), 'test', 'patch-inspector-')
  );

  const repositoryPath = path.join(tempRoot, 'repository');
  const worktreeRoot = path.join(tempRoot, 'worktrees');

  await fs.mkdir(repositoryPath);
  await fs.mkdir(worktreeRoot);
  await fs.mkdir(path.join(repositoryPath, 'src'));

  await gitInit(repositoryPath);

  await fs.writeFile(
    path.join(repositoryPath, '.gitignore'),
    '.env\n*.log\n'
  );

  await fs.writeFile(
    path.join(repositoryPath, 'src', 'app.js'),
    'console.log("original");\n'
  );

  await fs.writeFile(
    path.join(repositoryPath, 'src', 'other.js'),
    'console.log("other");\n'
  );

  await git(repositoryPath, ['add', '.']);
  await git(repositoryPath, ['commit', '-m', 'test baseline']);

  const baseCommit = await git(repositoryPath, ['rev-parse', 'HEAD']);

  const worktreeResult = await createFixWorktree({
    repositoryPath,
    baseRef: baseCommit,
    worktreeRoot,
    taskId: 'patch-test'
  });

  assert.equal(worktreeResult.ok, true, JSON.stringify(worktreeResult));

  return {
    tempRoot,
    repositoryPath,
    worktreePath: worktreeResult.worktreePath,
    baseCommit
  };
}

async function gitInit(repositoryPath) {
  await execFileAsync('git', ['init', '-b', 'main', repositoryPath]);
  await git(repositoryPath, ['config', 'user.name', 'Patch Inspector Test']);
  await git(repositoryPath, [
    'config',
    'user.email',
    'patch-test@example.invalid'
  ]);
}

function decision(allowedFiles, action = 'fix') {
  return {
    issueNumber: 42,
    chosen: 'A',
    problem: 'Test problem',
    suggestedFix: 'Test suggested fix',
    otherIssues: [],
    allowedFiles,
    action
  };
}

async function cleanFixture(fixture) {
  if (fixture?.tempRoot) {
    await fs.rm(fixture.tempRoot, {
      recursive: true,
      force: true
    });
  }
}

describe('inspectCandidatePatch', () => {
  test('returns NO_CHANGE for an unchanged worktree', async () => {
    const f = await makeFixture();

    try {
      const result = await inspectCandidatePatch({
        worktreePath: f.worktreePath,
        baseCommit: f.baseCommit,
        decisionPayload: decision(['src/app.js'])
      });

      assert.equal(result.ok, true);
      assert.equal(result.status, 'NO_CHANGE');
      assert.deepEqual(result.changedFiles, []);
    } finally {
      await cleanFixture(f);
    }
  });

  test('accepts an approved modified file', async () => {
    const f = await makeFixture();

    try {
      await fs.writeFile(
        path.join(f.worktreePath, 'src', 'app.js'),
        'console.log("fixed");\n'
      );

      const result = await inspectCandidatePatch({
        worktreePath: f.worktreePath,
        baseCommit: f.baseCommit,
        decisionPayload: decision(['src/app.js'])
      });

      assert.equal(result.ok, true);
      assert.equal(result.status, 'PATCH_READY_FOR_VERIFICATION');
      assert.deepEqual(result.changedFiles, [
        { path: 'src/app.js', status: 'MODIFIED' }
      ]);
    } finally {
      await cleanFixture(f);
    }
  });

  test('rejects a modified file outside the allowlist', async () => {
    const f = await makeFixture();

    try {
      await fs.writeFile(
        path.join(f.worktreePath, 'src', 'other.js'),
        'unauthorized change\n'
      );

      const result = await inspectCandidatePatch({
        worktreePath: f.worktreePath,
        baseCommit: f.baseCommit,
        decisionPayload: decision(['src/app.js'])
      });

      assert.equal(result.ok, false);
      assert.equal(result.status, 'NEEDS_HUMAN');
    } finally {
      await cleanFixture(f);
    }
  });

  test('accepts a new approved untracked file', async () => {
    const f = await makeFixture();

    try {
      await fs.writeFile(
        path.join(f.worktreePath, 'src', 'new.js'),
        'export const value = 1;\n'
      );

      const result = await inspectCandidatePatch({
        worktreePath: f.worktreePath,
        baseCommit: f.baseCommit,
        decisionPayload: decision(['src/new.js'])
      });

      assert.equal(result.ok, true);
      assert.equal(result.status, 'PATCH_READY_FOR_VERIFICATION');
      assert.ok(
        result.changedFiles.some(file =>
          file.path === 'src/new.js' && file.status === 'ADDED'
        )
      );
    } finally {
      await cleanFixture(f);
    }
  });

  test('accepts deletion of an approved file for verifier review', async () => {
    const f = await makeFixture();

    try {
      await fs.rm(path.join(f.worktreePath, 'src', 'app.js'));

      const result = await inspectCandidatePatch({
        worktreePath: f.worktreePath,
        baseCommit: f.baseCommit,
        decisionPayload: decision(['src/app.js'])
      });

      assert.equal(result.ok, true);
      assert.equal(result.status, 'PATCH_READY_FOR_VERIFICATION');
      assert.ok(
        result.changedFiles.some(file =>
          file.path === 'src/app.js' && file.status === 'DELETED'
        )
      );
    } finally {
      await cleanFixture(f);
    }
  });

  test('rejects ignored .env files', async () => {
    const f = await makeFixture();

    try {
      await fs.writeFile(
        path.join(f.worktreePath, '.env'),
        'SECRET=test-value\n'
      );

      const result = await inspectCandidatePatch({
        worktreePath: f.worktreePath,
        baseCommit: f.baseCommit,
        decisionPayload: decision(['.env'])
      });

      assert.equal(result.ok, false);
      assert.equal(result.status, 'NEEDS_HUMAN');
    } finally {
      await cleanFixture(f);
    }
  });

  test('rejects report-only decisions', async () => {
    const f = await makeFixture();

    try {
      await fs.writeFile(
        path.join(f.worktreePath, 'src', 'app.js'),
        'change\n'
      );

      const result = await inspectCandidatePatch({
        worktreePath: f.worktreePath,
        baseCommit: f.baseCommit,
        decisionPayload: decision(['src/app.js'], 'report')
      });

      assert.equal(result.ok, false);
      assert.equal(result.status, 'NEEDS_HUMAN');
    } finally {
      await cleanFixture(f);
    }
  });

  test('rejects a symlinked changed file', async () => {
    const f = await makeFixture();

    try {
      await fs.symlink(
        path.join(f.worktreePath, 'src', 'app.js'),
        path.join(f.worktreePath, 'src', 'link.js')
      );

      const result = await inspectCandidatePatch({
        worktreePath: f.worktreePath,
        baseCommit: f.baseCommit,
        decisionPayload: decision(['src/link.js'])
      });

      assert.equal(result.ok, false);
      assert.equal(result.status, 'NEEDS_HUMAN');
    } finally {
      await cleanFixture(f);
    }
  });
});
