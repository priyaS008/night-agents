import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const IDENTITY = {
  GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 't@example.com'
};

const GIT_BIN = process.env.GIT_BINARY || 'git';

export function git(cwd, ...args) {
  const env = { ...process.env, ...IDENTITY };
  delete env.GIT_DIR;
  return execFileSync(GIT_BIN, args, { cwd, encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/** A throwaway repo: a bare "origin" plus a clone with one commit on main. */
export async function makeRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'na-repo-'));
  const origin = path.join(root, 'origin.git');
  const clone = path.join(root, 'clone');
  fs.mkdirSync(origin);
  git(origin, 'init', '--bare', '-b', 'main');
  fs.mkdirSync(path.join(clone, 'app'), { recursive: true });
  git(clone, 'init', '-b', 'main');
  fs.writeFileSync(path.join(clone, 'app/app.js'), 'function a() {\n  return 1;\n}\n');
  fs.writeFileSync(path.join(clone, 'index.html'), '<!doctype html><title>x</title>\n');
  git(clone, 'add', '.');
  git(clone, 'commit', '-m', 'init');
  git(clone, 'remote', 'add', 'origin', origin);
  git(clone, 'push', '-u', 'origin', 'main');
  return { root, origin, clone };
}

export async function makeWorktree(repo, name) {
  const worktreePath = path.join(repo.root, 'wts', name);
  git(repo.clone, 'worktree', 'add', '-b', name, worktreePath, 'main');
  return { worktreePath, baseCommit: git(worktreePath, 'rev-parse', 'HEAD') };
}

/** Complete config for tests. Top-level keys in `overrides` replace the defaults whole. */
export function baseConfig(repo, overrides = {}) {
  const root = repo?.root ?? os.tmpdir();
  return {
    repoPath: repo?.clone,
    label: 'agent-ready',
    issueLimit: 5,
    maxAttempts: 3,
    stateFile: path.join(root, 'state.json'),
    reportsDir: path.join(root, 'reports'),
    worktreeRoot: path.join(root, 'worktrees'),
    github: { repository: 'o/r', token: 'ghp_testtoken1234567890', baseBranch: 'main' },
    pr: { enabled: true, branchPrefix: 'night-agents/', base: 'main', gitAuth: 'none', gitName: 'Night Agents', gitEmail: 'na@example.com', markReady: false },
    verify: { testCommand: null, testTimeoutMs: 60000, maxChangedFiles: 10, blockedPaths: ['^\\.env', '^\\.github/'] },
    sonar: { enabled: false },
    fixer: {},
    analyzer: {},
    ...overrides
  };
}

import { createWorktree } from '../../src/pipeline/worktree.js';
import { run } from '../../src/pipeline/exec.js';

/**
 * A Fixer that follows the real contract but is driven by a script.
 * steps[n] is either { status, message } (returned as-is) or { edit: (worktreePath) => void, files: [...] }.
 * The last step repeats if the Fixer is called more often than there are steps.
 */
export function scriptedFixer(config, steps) {
  const calls = [];
  const fn = async ({ issue, feedback, attemptNo }) => {
    calls.push({ issue: issue.number, feedback, attemptNo });
    const step = steps[Math.min(calls.filter((c) => c.issue === issue.number).length - 1, steps.length - 1)];
    const attempts = [{ provider: 'google', model: 'gemini-test', outcome: 'success', timestamp: new Date().toISOString() }];
    if (step.status) return { status: step.status, message: step.message, attempts };
    const wt = await createWorktree({ config, name: `issue-${issue.number}-a${attemptNo}-${calls.length}`, run });
    await step.edit(wt.worktreePath);
    return { status: 'PATCH_READY_FOR_VERIFICATION', ...wt, changedFiles: step.files.map((p) => ({ path: p, status: 'MODIFIED' })), attempts };
  };
  fn.calls = calls;
  return fn;
}

export function fakeGithub() {
  const log = [];
  return {
    log,
    findOpenPr: async () => log.find((l) => l[0] === 'create') && { number: 11, url: 'http://pr/11', nodeId: 'PR_11', draft: true },
    createDraftPr: async (a) => { log.push(['create', a]); return { number: 11, url: 'http://pr/11', nodeId: 'PR_11', draft: true }; },
    updatePr: async (n, a) => { log.push(['update', n, a]); },
    markReady: async (id) => { log.push(['ready', id]); return { number: 11, isDraft: false }; },
    listIssues: async () => [{ number: 1, title: 'Change return value', body: 'a() should return 2', labels: ['agent-ready'] }]
  };
}
