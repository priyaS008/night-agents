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

// Builds a fresh worktree, applies one change, inspects it and always cleans up.
async function inspectAfter(change, allowedFiles, action) {
  const f = await makeFixture();

  try {
    await change((...parts) => path.join(f.worktreePath, ...parts));

    return await inspectCandidatePatch({
      worktreePath: f.worktreePath,
      baseCommit: f.baseCommit,
      decisionPayload: decision(allowedFiles, action)
    });
  } finally {
    await cleanFixture(f);
  }
}

const writes = (parts, content) => at => fs.writeFile(at(...parts), content);

function assertNeedsHuman(result) {
  assert.equal(result.ok, false);
  assert.equal(result.status, 'NEEDS_HUMAN');
}

function assertReady(result) {
  assert.equal(result.ok, true);
  assert.equal(result.status, 'PATCH_READY_FOR_VERIFICATION');
}

function assertChanged(result, filePath, status) {
  assertReady(result);
  assert.ok(
    result.changedFiles.some(file => file.path === filePath && file.status === status)
  );
}

describe('inspectCandidatePatch', () => {
  test('returns NO_CHANGE for an unchanged worktree', async () => {
    const result = await inspectAfter(() => {}, ['src/app.js']);

    assert.equal(result.ok, true);
    assert.equal(result.status, 'NO_CHANGE');
    assert.deepEqual(result.changedFiles, []);
  });

  test('accepts an approved modified file', async () => {
    const change = writes(['src', 'app.js'], 'console.log("fixed");\n');
    const result = await inspectAfter(change, ['src/app.js']);

    assertReady(result);
    assert.deepEqual(result.changedFiles, [{ path: 'src/app.js', status: 'MODIFIED' }]);
  });

  test('rejects a modified file outside the allowlist', async () => {
    const change = writes(['src', 'other.js'], 'unauthorized change\n');

    assertNeedsHuman(await inspectAfter(change, ['src/app.js']));
  });

  test('accepts a new approved untracked file', async () => {
    const change = writes(['src', 'new.js'], 'export const value = 1;\n');

    assertChanged(await inspectAfter(change, ['src/new.js']), 'src/new.js', 'ADDED');
  });

  test('accepts deletion of an approved file for verifier review', async () => {
    const change = at => fs.rm(at('src', 'app.js'));

    assertChanged(await inspectAfter(change, ['src/app.js']), 'src/app.js', 'DELETED');
  });

  test('rejects ignored .env files', async () => {
    const change = writes(['.env'], 'SECRET=test-value\n');

    assertNeedsHuman(await inspectAfter(change, ['.env']));
  });

  test('rejects report-only decisions', async () => {
    const change = writes(['src', 'app.js'], 'change\n');

    assertNeedsHuman(await inspectAfter(change, ['src/app.js'], 'report'));
  });

  test('rejects a symlinked changed file', async () => {
    const change = at => fs.symlink(at('src', 'app.js'), at('src', 'link.js'));

    assertNeedsHuman(await inspectAfter(change, ['src/link.js']));
  });
});
