import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { resolveAllowedFile } from '../src/fixer/allowed-files.js';

describe('resolveAllowedFile', () => {
  const fixturesParent = path.resolve(process.cwd(), 'test');
  let fixturesDir;

  before(async () => {
    fixturesDir = await fs.mkdtemp(
      path.join(fixturesParent, 'allowed-files-fixtures-')
    );

    // Setup valid file & directories
    await fs.mkdir(path.join(fixturesDir, 'src'), { recursive: true });
    await fs.writeFile(path.join(fixturesDir, 'src', 'app.js'), 'console.log("hello");');
    await fs.mkdir(path.join(fixturesDir, '.github', 'workflows'), {
      recursive: true
    });
    await fs.writeFile(
      path.join(fixturesDir, '.github', 'workflows', 'ci.yml'),
      'name: CI\\n'
    );

    // Directory target test
    await fs.mkdir(path.join(fixturesDir, 'src', 'somedir'), { recursive: true });

    // Symlinks
    // Symlinked parent directory: symlink-dir -> src
    try {
      await fs.symlink(path.join(fixturesDir, 'src'), path.join(fixturesDir, 'symlink-dir'), 'dir');
    } catch {}

    // Symlinked file target: symlink-file.js -> src/app.js
    try {
      await fs.symlink(path.join(fixturesDir, 'src', 'app.js'), path.join(fixturesDir, 'src', 'symlink-file.js'));
    } catch {}
  });

  after(async () => {
    if (fixturesDir) {
      await fs.rm(fixturesDir, { recursive: true, force: true });
    }
  });

  const baseValidPayload = {
    issueNumber: 10,
    chosen: 'A',
    problem: 'Some issue',
    suggestedFix: 'Fix it',
    otherIssues: [],
    allowedFiles: ['src/app.js'],
    action: 'fix'
  };

  test('valid approved file', async () => {
    const result = await resolveAllowedFile({
      workspaceRoot: fixturesDir,
      decisionPayload: baseValidPayload,
      requestedPath: 'src/app.js'
    });
    assert.equal(result.ok, true);
    assert.equal(result.relativePath, 'src/app.js');
    assert.equal(result.absolutePath, path.join(fixturesDir, 'src', 'app.js'));
  });

  test('allows .github/workflows/ci.yml', async () => {
    const relativePath = '.github/workflows/ci.yml';
    const payload = {
      ...baseValidPayload,
      allowedFiles: [relativePath]
    };

    const result = await resolveAllowedFile({
      workspaceRoot: fixturesDir,
      decisionPayload: payload,
      requestedPath: relativePath
    });

    assert.equal(result.ok, true);
    assert.equal(result.relativePath, relativePath);
    assert.equal(
      result.absolutePath,
      path.join(fixturesDir, '.github', 'workflows', 'ci.yml')
    );
  });

  test('unapproved file', async () => {
    const result = await resolveAllowedFile({
      workspaceRoot: fixturesDir,
      decisionPayload: baseValidPayload,
      requestedPath: 'src/unapproved.js'
    });
    assert.equal(result.ok, false);
    assert.equal(result.status, 'NEEDS_HUMAN');
    assert.ok(result.errors.some(e => e.includes('not in decision.allowedFiles')));
  });

  test('report-only decision', async () => {
    const payload = {
      ...baseValidPayload,
      action: 'report',
      allowedFiles: ['src/app.js']
    };
    const result = await resolveAllowedFile({
      workspaceRoot: fixturesDir,
      decisionPayload: payload,
      requestedPath: 'src/app.js'
    });
    assert.equal(result.ok, false);
    assert.equal(result.status, 'NEEDS_HUMAN');
    assert.ok(result.errors.some(e => e.includes('not accepted for fix')));
  });

  test('invalid decision', async () => {
    const payload = {
      ...baseValidPayload,
      chosen: 'INVALID'
    };
    const result = await resolveAllowedFile({
      workspaceRoot: fixturesDir,
      decisionPayload: payload,
      requestedPath: 'src/app.js'
    });
    assert.equal(result.ok, false);
    assert.equal(result.status, 'NEEDS_HUMAN');
    assert.ok(result.errors.length > 0);
  });

  test('missing final file (new file creation allowed when parent exists)', async () => {
    const payload = {
      ...baseValidPayload,
      allowedFiles: ['src/new-file.js']
    };
    const result = await resolveAllowedFile({
      workspaceRoot: fixturesDir,
      decisionPayload: payload,
      requestedPath: 'src/new-file.js'
    });
    assert.equal(result.ok, true);
    assert.equal(result.relativePath, 'src/new-file.js');
    assert.equal(result.absolutePath, path.join(fixturesDir, 'src', 'new-file.js'));
  });

  test('missing parent directory', async () => {
    const payload = {
      ...baseValidPayload,
      allowedFiles: ['missing-parent/new-file.js']
    };
    const result = await resolveAllowedFile({
      workspaceRoot: fixturesDir,
      decisionPayload: payload,
      requestedPath: 'missing-parent/new-file.js'
    });
    assert.equal(result.ok, false);
    assert.equal(result.status, 'NEEDS_HUMAN');
    assert.ok(result.errors.some(e => e.includes('Parent directory component does not exist')));
  });

  test('directory target', async () => {
    const payload = {
      ...baseValidPayload,
      allowedFiles: ['src/somedir']
    };
    const result = await resolveAllowedFile({
      workspaceRoot: fixturesDir,
      decisionPayload: payload,
      requestedPath: 'src/somedir'
    });
    assert.equal(result.ok, false);
    assert.equal(result.status, 'NEEDS_HUMAN');
    assert.ok(result.errors.some(e => e.includes('is a directory')));
  });

  test('symlinked parent', async () => {
    const payload = {
      ...baseValidPayload,
      allowedFiles: ['symlink-dir/app.js']
    };
    const result = await resolveAllowedFile({
      workspaceRoot: fixturesDir,
      decisionPayload: payload,
      requestedPath: 'symlink-dir/app.js'
    });
    assert.equal(result.ok, false);
    assert.equal(result.status, 'NEEDS_HUMAN');
    assert.ok(result.errors.some(e => e.includes('is a symbolic link')));
  });

  test('symlinked target', async () => {
    const payload = {
      ...baseValidPayload,
      allowedFiles: ['src/symlink-file.js']
    };
    const result = await resolveAllowedFile({
      workspaceRoot: fixturesDir,
      decisionPayload: payload,
      requestedPath: 'src/symlink-file.js'
    });
    assert.equal(result.ok, false);
    assert.equal(result.status, 'NEEDS_HUMAN');
    assert.ok(result.errors.some(e => e.includes('is a symbolic link')));
  });

  test('protected paths', async () => {
    const protectedFiles = [
      '.git/config',
      '.tirion/workspace.json',
      'node_modules/pkg/index.js',
      'secrets/token.txt',
      'credentials/key.json',
      '.env',
      '.env.production',
      'src/server.key',
      'src/cert.pem',
      'src/app.secret',
      'debug.log',
      'logs/test.txt',
      'src/logs/debug.txt',
      'src/server.p12',
      'src/server.pfx'
    ];

    for (const file of protectedFiles) {
      const payload = {
        ...baseValidPayload,
        allowedFiles: [file]
      };
      const result = await resolveAllowedFile({
        workspaceRoot: fixturesDir,
        decisionPayload: payload,
        requestedPath: file
      });
      assert.equal(result.ok, false, `Expected ${file} to be blocked as protected`);
      assert.equal(result.status, 'NEEDS_HUMAN');
      assert.ok(result.errors.some(e => e.includes('protected')));
    }
  });

  test('paths outside the workspace', async () => {
    // If decision contract allowedFiles was somehow bypassed or if path resolution attempts breakout
    const payload = {
      ...baseValidPayload,
      allowedFiles: ['src/app.js']
    };
    // requestedPath not in allowedFiles
    const result = await resolveAllowedFile({
      workspaceRoot: fixturesDir,
      decisionPayload: payload,
      requestedPath: '../outside.js'
    });
    assert.equal(result.ok, false);
    assert.equal(result.status, 'NEEDS_HUMAN');
  });
});
