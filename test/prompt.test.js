import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { executeFixAttempt, buildTirionArgs, buildRepairPrompt } from '../src/fixer/coding-worker.js';

const run = promisify(execFile);

test('prompt includes file content and the configured request budget', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'prompt-test-'));
  const repo = path.join(root, 'repo');
  const wt = path.join(root, 'wt');
  await fs.mkdir(repo); await fs.mkdir(wt);
  const g = (...a) => run('git', a, { cwd: repo });
  await g('init', '-b', 'main');
  await g('config', 'user.name', 't'); await g('config', 'user.email', 't@e.invalid');
  await fs.writeFile(path.join(repo, 'a.js'), 'const MARKER_LINE = 1;\n');
  await g('add', '.'); await g('commit', '-m', 'init');

  const cmd = path.join(root, 'mock-tirion');
  const dump = path.join(root, 'args.json');
  await fs.writeFile(cmd, `#!/usr/bin/env node
const fs = require('node:fs');
const chunks = [];
process.stdin.on('data', (chunk) => chunks.push(chunk));
process.stdin.on('end', () => {
  fs.writeFileSync(${JSON.stringify(dump)}, JSON.stringify({
    args: process.argv.slice(2),
    stdin: Buffer.concat(chunks).toString('utf8')
  }));
});
`);
  await fs.chmod(cmd, 0o755);

  try {
    await executeFixAttempt({
      repositoryPath: repo, baseRef: 'main', worktreeRoot: wt, taskId: 'p1',
      decisionPayload: { issueNumber: 1, chosen: 'A', problem: 'p', suggestedFix: 'f',
        otherIssues: [], allowedFiles: ['a.js'], action: 'fix' },
      providerProfile: 'google', tirionCommand: cmd, timeoutMs: 30000
    });
    const captured = JSON.parse(await fs.readFile(dump, 'utf8'));
    const args = captured.args;
    const prompt = captured.stdin;
    assert.match(prompt, /MARKER_LINE/);
    assert.equal(args[args.indexOf('--prompt') + 1], '-');
    assert.equal(args[args.indexOf('--max-model-requests') + 1], '6');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('Tirion gets no shell tool and is told to read before patching', () => {
  const args = buildTirionArgs({});
  assert.equal(args[args.indexOf('--deny-tool') + 1], 'shell');
  assert.equal(args[args.indexOf('--shell-sandbox') + 1], 'required');
  const prompt = buildRepairPrompt({ issueNumber: 1 }, []);
  assert.match(prompt, /Do not run shell commands or tests/);
  assert.match(prompt, /read_slice before you patch/);
});
