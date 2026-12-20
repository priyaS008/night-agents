import fs from 'node:fs/promises';
import path from 'node:path';
import { run as defaultRun, tail } from './exec.js';

/**
 * Creates an isolated git worktree for one fix attempt, branching from the base branch.
 * The user's main checkout is never edited.
 * Returns { worktreePath, baseCommit }.
 */
export async function createWorktree({ config, name, run = defaultRun }) {
  const git = async (args) => {
    const r = await run('git', args, { cwd: config.repoPath, timeoutMs: 120_000 });
    if (r.code !== 0) throw new Error(`git ${args[0]} failed: ${tail(r.stderr || r.error, 6)}`);
    return r.stdout.trim();
  };

  await fs.mkdir(config.worktreeRoot, { recursive: true });
  const worktreePath = path.join(config.worktreeRoot, name);
  const base = config.pr?.base ?? 'main';

  // Best effort: pick up the latest base branch. A repo with no remote just skips this.
  await run('git', ['fetch', 'origin', base], { cwd: config.repoPath, timeoutMs: 120_000 });
  const hasRemote = (await run('git', ['rev-parse', '--verify', `origin/${base}`], { cwd: config.repoPath })).code === 0;
  const startPoint = hasRemote ? `origin/${base}` : base;

  await git(['worktree', 'add', '--force', '-B', `wt/${name}`, worktreePath, startPoint]);
  const baseCommit = await run('git', ['rev-parse', 'HEAD'], { cwd: worktreePath });
  return { worktreePath, baseCommit: baseCommit.stdout.trim() };
}

export async function removeWorktree({ config, worktreePath, run = defaultRun }) {
  await run('git', ['worktree', 'remove', '--force', worktreePath], { cwd: config.repoPath });
}
