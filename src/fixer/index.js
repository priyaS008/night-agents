import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { runFixer as runCandidates, resolveProfiles } from '../../run-fixer.js';
import { modelFor } from './coding-worker.js';
import { oneLine } from '../llm/redact.js';

try { process.loadEnvFile(); } catch {}

const KNOWN = new Set([
  'PATCH_READY_FOR_VERIFICATION', 'NEEDS_HUMAN', 'FAILED',
  'TIMED_OUT', 'RATE_LIMITED', 'REPORT_ONLY'
]);

const GIT_BIN = process.env.GIT_BINARY || 'git';

function git(cwd, args) {
  return execFileSync(GIT_BIN, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function findWorktree(r) {
  const c = r.worktreePath ?? r.worktree?.path ?? r.worktree ?? r.workspacePath ?? r.path ?? r.cwd;
  return typeof c === 'string' ? c : null;
}

function readChangedFiles(worktree, baseCommit) {
  const out = new Set();
  try {
    for (const line of git(worktree, ['status', '--porcelain']).split('\n')) {
      if (line.trim()) out.add(line.slice(3).trim().replace(/^"|"$/g, ''));
    }
    if (baseCommit) {
      for (const f of git(worktree, ['diff', '--name-only', baseCommit]).split('\n')) {
        if (f.trim()) out.add(f.trim());
      }
    }
  } catch { /* handled by caller if empty */ }
  return [...out];
}

export async function runFixer({ issue, decision, feedback, attemptNo, config } = {}) {
  const repositoryPath = process.env.FIXER_REPO_PATH;
  const worktreeRoot = process.env.FIXER_WORKTREE_ROOT;
  if (!repositoryPath || !worktreeRoot) {
    return { status: 'NEEDS_HUMAN', message: 'Set FIXER_REPO_PATH and FIXER_WORKTREE_ROOT in .env' };
  }

  const baseRef = config?.github?.baseBranch || process.env.FIXER_BASE_REF || 'main';

  const payload = {
    ...(decision || {}),
    issueNumber: decision?.issueNumber ?? issue?.number,
    title: decision?.title ?? issue?.title,
    body: decision?.body ?? issue?.body,
    ...(feedback ? { verifierFeedback: feedback, attemptNo } : {})
  };

  let r;
  try {
    r = await runCandidates({
      decision: payload,
      feedback,
      repositoryPath: path.resolve(repositoryPath),
      worktreeRoot: path.resolve(worktreeRoot),
      profiles: Array.isArray(config?.fixer?.profiles) && config.fixer.profiles.length ? config.fixer.profiles : resolveProfiles(),
      baseRef
    });
  } catch (err) {
    return { status: 'FAILED', message: `Fixer crashed: ${err?.message || err}` };
  }

  // Report what really happened per candidate. A candidate that produced a patch is a success for the
  // model call; whether the patch is good is decided later by the Verifier.
  const outcomeOf = (st) => (st === 'PATCH_READY_FOR_VERIFICATION' ? 'success' : st === 'RATE_LIMITED' ? 'rate_limited' : 'failed');
  const attempts = (r.attempts ?? []).map(a => ({
    provider: a.providerProfile || 'google',
    model: modelFor(a.providerProfile || 'google'),
    outcome: outcomeOf(a.status),
    timestamp: new Date().toISOString()
  }));
  const status = KNOWN.has(r.status) ? r.status : 'FAILED';
  const message = oneLine((Array.isArray(r.errors) ? r.errors.join('; ') : r.errors) || r.message || '', 480) || undefined;

  if (status !== 'PATCH_READY_FOR_VERIFICATION') {
    return { status, attempts, message };
  }

  const worktreePath = findWorktree(r);
  if (!worktreePath) {
    return {
      status: 'FAILED', attempts,
      message: `Patch ready but no worktree path found. Fixer returned keys: ${Object.keys(r).join(', ')}`
    };
  }

  let baseCommit = r.baseCommit;
  if (!baseCommit) {
    try { baseCommit = git(path.resolve(repositoryPath), ['rev-parse', baseRef]); } catch {}
  }

  const changedFiles = (r.changedFiles && r.changedFiles.length)
    ? r.changedFiles
    : readChangedFiles(worktreePath, baseCommit);

  if (!changedFiles.length) {
    return { status: 'FAILED', attempts, message: 'Fixer said patch ready but no changed files were found' };
  }

  return { status, worktreePath, baseCommit, changedFiles, attempts, message };
}
