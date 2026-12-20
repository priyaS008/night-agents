import { redact, tail } from './exec.js';
import { pathOf } from './verifier.js';

const PROTECTED_BRANCHES = new Set(['main', 'master', 'develop', 'trunk', 'HEAD']);

export function branchFor(config, issueNumber) {
  return `${config.pr.branchPrefix}issue-${issueNumber}`;
}

/** The pipeline may only ever push to its own namespaced branch. */
function assertSafeBranch(config, branch) {
  const prefix = config.pr?.branchPrefix ?? '';
  const ok =
    /^[A-Za-z0-9._-]+\/$/.test(prefix) &&
    branch.startsWith(prefix) &&
    !PROTECTED_BRANCHES.has(branch);
  if (!ok) throw new Error(`Refusing to push to branch "${branch}": it is outside the pipeline namespace.`);
}

function assertSafePath(p) {
  if (
    typeof p !== 'string' || p === '' || p.startsWith('/') || p.startsWith('-') ||
    /^[A-Za-z]:/.test(p) || p.split(/[\\/]/).includes('..') || p.includes('\0')
  ) {
    throw new Error(`Unsafe path in changed files: ${JSON.stringify(p)}`);
  }
}

/**
 * Commits exactly the approved files and force-pushes the pipeline's own branch to origin.
 * Anything else the Fixer left in the worktree is not committed.
 */
export async function commitAndPush({ run, config, worktreePath, issue, changedFiles }) {
  const secrets = [config.github?.token];
  const branch = branchFor(config, issue.number);
  assertSafeBranch(config, branch); // before touching git at all

  const files = (changedFiles ?? []).map(pathOf);
  if (files.length === 0) throw new Error('No changed files to commit.');
  files.forEach(assertSafePath);

  const git = async (args, opts = {}) => {
    const r = await run('git', args, { cwd: worktreePath, timeoutMs: 120_000, ...opts });
    if (r.code !== 0) {
      const what = args.find((a) => !a.startsWith('-') && !a.includes('=')) ?? 'command';
      throw new Error(redact(`git ${what} failed: ${tail(r.stderr || r.error || r.stdout, 6)}`, secrets));
    }
    return r.stdout.trim();
  };

  await git(['add', '-A', '--', ...files]);

  const staged = await git(['diff', '--cached', '--name-only']);
  if (!staged) throw new Error('Nothing staged to commit.');

  const message = `fix: ${issue.title} (#${issue.number})`;
  await git([
    '-c', `user.name=${config.pr.gitName}`,
    '-c', `user.email=${config.pr.gitEmail}`,
    'commit', '--no-verify', '-m', message
  ]);
  const commit = await git(['rev-parse', 'HEAD']);

  const authArgs = [];
  if (config.pr.gitAuth === 'token' && config.github?.token) {
    const basic = Buffer.from(`x-access-token:${config.github.token}`).toString('base64');
    authArgs.push('-c', `http.extraheader=Authorization: Basic ${basic}`);
  }
  await git([...authArgs, 'push', '--force', 'origin', `HEAD:refs/heads/${branch}`], { timeoutMs: 180_000 });

  return { branch, commit };
}

export function buildPrBody({ issue, decision, changedFiles, verification, sonar, attemptNo, note }) {
  const files = (changedFiles ?? []).map((f) => `- \`${pathOf(f)}\``).join('\n') || '- (none recorded)';
  const lines = [
    `Fixes #${issue.number}`,
    '',
    '## Problem',
    decision?.problem ?? issue.title ?? '(no problem statement recorded)',
    '',
    '## Changed files',
    files,
    '',
    '## Checks',
    `- Verifier: **${verification?.status ?? 'not recorded'}**${verification?.summary ? ` — ${verification.summary}` : ''}`,
    `- SonarQube: **${sonar?.status ?? 'not recorded'}**${sonar?.detail ? ` — ${sonar.detail}` : ''}`,
    `- Fixer attempt: ${attemptNo ?? 1}`,
    ''
  ];
  if (note) lines.push(note, '');
  lines.push(
    '---',
    '_Opened as a draft by Night Agents. **Review before merging.** A missing or unavailable check is not a pass._'
  );
  return lines.join('\n');
}

/** Creates the draft PR on the first attempt; later attempts update the same PR. */
export async function draftPullRequest({
  github, config, issue, decision, changedFiles, branch, verification, sonar, attemptNo, note
}) {
  const title = `fix: ${issue.title} (#${issue.number})`;
  const body = buildPrBody({ issue, decision, changedFiles, verification, sonar, attemptNo, note });

  const existing = await github.findOpenPr({ branch });
  if (existing) {
    await github.updatePr(existing.number, { title, body });
    return existing;
  }
  return github.createDraftPr({ branch, base: config.pr?.base ?? 'main', title, body });
}
