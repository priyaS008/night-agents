import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { executeFixAttempt } from '../src/fixer/coding-worker.js';

const execFileAsync = promisify(execFile);

const decisionPayload = {
  issueNumber: 42,
  chosen: 'A',
  problem: 'The function returns the wrong value.',
  suggestedFix: 'Change the return value to 2.',
  otherIssues: [],
  allowedFiles: ['src/app.js'],
  action: 'fix'
};

async function createFixture(mode) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'coding-worker-test-'));
  const repositoryPath = path.join(root, 'repo');
  const worktreeRoot = path.join(root, 'worktrees');
  const tirionCommand = path.join(root, 'mock-tirion');

  await fs.mkdir(path.join(repositoryPath, 'src'), { recursive: true });
  await fs.mkdir(worktreeRoot);

  async function git(...args) {
    return execFileAsync('git', args, { cwd: repositoryPath });
  }

  await git('init', '-b', 'main');
  await git('config', 'user.name', 'Fixer Test');
  await git('config', 'user.email', 'fixer-test@example.invalid');

  await fs.writeFile(
    path.join(repositoryPath, 'src/app.js'),
    'export const answer = 1;\n'
  );
  await fs.writeFile(
    path.join(repositoryPath, 'README.md'),
    '# Test repository\n'
  );

  await git('add', 'src/app.js', 'README.md');
  await git('commit', '-m', 'Initial test commit');

  const mockScript = `#!/usr/bin/env node
const fs = require('node:fs');

const mode = ${JSON.stringify(mode)};

if (mode === 'rate-limit') {
  process.stderr.write('429 rate limit exceeded', () => process.exit(1));
} else {
  if (mode === 'modify') {
    fs.writeFileSync('src/app.js', 'export const answer = 2;\\n');
  }

  if (mode === 'unauthorized') {
    fs.writeFileSync('README.md', '# Unauthorized change\\n');
  }

  process.stdout.write('Mock Tirion completed');
}
`;

  await fs.writeFile(tirionCommand, mockScript);
  await fs.chmod(tirionCommand, 0o755);

  return {
    root,
    repositoryPath,
    worktreeRoot,
    tirionCommand
  };
}

test('executeFixAttempt returns a patch for an approved change', async () => {
  const fixture = await createFixture('modify');

  try {
    const result = await executeFixAttempt({
      ...fixture,
      taskId: 'test-valid',
      baseRef: 'main',
      decisionPayload,
      providerProfile: 'google',
      timeoutMs: 30000
    });

    assert.equal(result.ok, true);
    assert.equal(result.status, 'PATCH_READY_FOR_VERIFICATION');
    assert.equal(result.issueNumber, 42);
    assert.equal(result.providerProfile, 'google');
    assert.deepEqual(result.changedFiles, [
      { path: 'src/app.js', status: 'MODIFIED' }
    ]);
    assert.match(result.baseCommit, /^[a-f0-9]{40}$/);
    assert.match(result.workerOutput, /Mock Tirion completed/);
  } finally {
    await fs.rm(fixture.root, { recursive: true, force: true });
  }
});

test('executeFixAttempt rejects a change outside the approved files', async () => {
  const fixture = await createFixture('unauthorized');

  try {
    const result = await executeFixAttempt({
      ...fixture,
      taskId: 'test-unauthorized',
      baseRef: 'main',
      decisionPayload,
      providerProfile: 'google',
      timeoutMs: 30000
    });

    assert.equal(result.ok, false);
    assert.equal(result.status, 'NEEDS_HUMAN');
    assert.ok(result.errors.length > 0);
  } finally {
    await fs.rm(fixture.root, { recursive: true, force: true });
  }
});

test('executeFixAttempt never launches Tirion for a report-only decision', async () => {
  const reportDecision = {
    ...decisionPayload,
    action: 'report',
    allowedFiles: []
  };

  const result = await executeFixAttempt({
    repositoryPath: '/does/not/exist',
    baseRef: 'main',
    worktreeRoot: '/does/not/exist',
    taskId: 'test-report',
    decisionPayload: reportDecision,
    providerProfile: 'unsupported',
    tirionCommand: '/does/not/exist'
  });

  assert.equal(result.ok, true);
  assert.equal(result.status, 'REPORT_ONLY');
  assert.equal(result.shouldFix, false);
  assert.equal(result.issueNumber, 42);
});

test('executeFixAttempt classifies provider rate limits', async () => {
  const fixture = await createFixture('rate-limit');

  try {
    const result = await executeFixAttempt({
      ...fixture,
      taskId: 'test-rate-limit',
      baseRef: 'main',
      decisionPayload,
      providerProfile: 'google',
      timeoutMs: 30000
    });

    assert.equal(result.ok, false);
    assert.equal(result.status, 'RATE_LIMITED');
    assert.ok(result.errors.length > 0);
  } finally {
    await fs.rm(fixture.root, { recursive: true, force: true });
  }
});

test('executeFixAttempt rejects an unsupported provider before creating a worktree', async () => {
  const fixture = await createFixture('modify');

  try {
    const result = await executeFixAttempt({
      ...fixture,
      taskId: 'test-bad-provider',
      baseRef: 'main',
      decisionPayload,
      providerProfile: 'unknown-provider',
      timeoutMs: 30000
    });

    assert.equal(result.ok, false);
    assert.equal(result.status, 'NEEDS_HUMAN');
    assert.match(result.errors[0], /Unsupported provider profile/);
  } finally {
    await fs.rm(fixture.root, { recursive: true, force: true });
  }
});
