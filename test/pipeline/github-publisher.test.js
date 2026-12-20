import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createGitHubClient } from '../../src/pipeline/github.js';
import { commitAndPush, branchFor, buildPrBody, draftPullRequest } from '../../src/pipeline/publisher.js';
import { run } from '../../src/pipeline/exec.js';
import { makeRepo, makeWorktree, baseConfig, git } from './helpers.js';

const res = (body, status = 200) => ({ ok: status < 400, status, text: async () => (body === undefined ? '' : JSON.stringify(body)) });

test('listIssues filters out pull requests and maps fields', async () => {
  const seen = [];
  const gh = createGitHubClient({
    token: 'tok', repository: 'o/r', wait: async () => {},
    fetchImpl: async (url, init) => { seen.push({ url, init }); return res([{ number: 1, title: 'a', body: null, html_url: 'u', labels: [{ name: 'agent-ready' }] }, { number: 2, pull_request: {}, title: 'pr' }]); }
  });
  const issues = await gh.listIssues({ label: 'agent-ready', limit: 5 });
  assert.deepEqual(issues, [{ number: 1, title: 'a', body: '', url: 'u', labels: ['agent-ready'] }]);
  assert.match(seen[0].url, /labels=agent-ready/);
  assert.equal(seen[0].init.headers.Authorization, 'Bearer tok');
});

test('errors carry status and message; temporary 503 is retried; network errors are retried', async () => {
  let n = 0;
  const gh = createGitHubClient({
    token: 't', repository: 'o/r', wait: async () => {},
    fetchImpl: async () => {
      n += 1;
      if (n === 1) {
        throw new Error('ECONNRESET');
      }
      if (n === 2) {
        return res({}, 503);
      }
      return res({ full_name: 'o/r' });
    }
  });
  assert.equal((await gh.getRepository()).full_name, 'o/r');
  assert.equal(n, 3);

  const bad = createGitHubClient({ token: 't', repository: 'o/r', wait: async () => {}, fetchImpl: async () => res({ message: 'Not Found' }, 404) });
  await assert.rejects(bad.getIssue(5), (e) => e.status === 404 && /Not Found/.test(e.message));
});

test('createDraftPr sends draft:true and falls back to the existing PR on 422', async () => {
  const bodies = [];
  const gh = createGitHubClient({
    token: 't', repository: 'o/r', wait: async () => {},
    fetchImpl: async (url, init) => {
      if (init.method === 'POST') { bodies.push(JSON.parse(init.body)); return res({ message: 'Validation Failed' }, 422); }
      return res([{ number: 7, html_url: 'http://pr/7', node_id: 'PR_7', draft: true }]);
    }
  });
  const pr = await gh.createDraftPr({ branch: 'night-agents/issue-1', base: 'main', title: 't', body: 'b' });
  assert.equal(bodies[0].draft, true);
  assert.equal(pr.number, 7);
});

test('markReady uses the GraphQL mutation and surfaces GraphQL errors', async () => {
  let sent;
  let gh = createGitHubClient({ token: 't', repository: 'o/r', wait: async () => {}, fetchImpl: async (url, init) => { sent = { url, body: JSON.parse(init.body) }; return res({ data: { markPullRequestReadyForReview: { pullRequest: { number: 7, isDraft: false } } } }); } });
  const r = await gh.markReady('PR_7');
  assert.match(sent.url, /graphql$/);
  assert.equal(sent.body.variables.id, 'PR_7');
  assert.equal(r.isDraft, false);

  gh = createGitHubClient({ token: 't', repository: 'o/r', wait: async () => {}, fetchImpl: async () => res({ errors: [{ message: 'no permission' }] }) });
  await assert.rejects(gh.markReady('x'), /no permission/);
});

test('commitAndPush commits only approved files and force-pushes the pipeline branch to origin', async () => {
  const repo = await makeRepo();
  const wt = await makeWorktree(repo, 'issue-1-test');
  await fs.writeFile(path.join(wt.worktreePath, 'app/app.js'), 'function a() {\n  return 99;\n}\n');
  await fs.writeFile(path.join(wt.worktreePath, 'stray.txt'), 'must not be committed');
  const config = baseConfig(repo);

  const out = await commitAndPush({ run, config, worktreePath: wt.worktreePath, issue: { number: 1, title: 'Remove arrows' }, changedFiles: [{ path: 'app/app.js', status: 'MODIFIED' }] });
  assert.equal(out.branch, 'night-agents/issue-1');
  assert.equal(git(repo.origin, 'rev-parse', 'night-agents/issue-1'), out.commit);
  assert.deepEqual(git(repo.origin, 'show', '--name-only', '--format=', out.commit).split('\n'), ['app/app.js']);
  assert.match(git(repo.origin, 'log', '-1', '--format=%s', out.commit), /fix: Remove arrows \(#1\)/);

  // A second attempt overwrites the same branch (force), still only that branch.
  const wt2 = await makeWorktree(repo, 'issue-1-test2');
  await fs.writeFile(path.join(wt2.worktreePath, 'app/app.js'), 'function a() {\n  return 100;\n}\n');
  const again = await commitAndPush({ run, config, worktreePath: wt2.worktreePath, issue: { number: 1, title: 'Remove arrows' }, changedFiles: ['app/app.js'] });
  assert.equal(git(repo.origin, 'rev-parse', 'night-agents/issue-1'), again.commit);
  assert.equal(git(repo.origin, 'rev-parse', 'main'), wt.baseCommit);
});

test('commitAndPush refuses unsafe paths, empty changes and foreign branches', async () => {
  const repo = await makeRepo();
  const wt = await makeWorktree(repo, 'issue-1-neg');
  const config = baseConfig(repo);
  const issue = { number: 1, title: 't' };
  await assert.rejects(commitAndPush({ run, config, worktreePath: wt.worktreePath, issue, changedFiles: ['../x'] }), /Unsafe/);
  await assert.rejects(commitAndPush({ run, config, worktreePath: wt.worktreePath, issue, changedFiles: [] }), /No changed files/);
  await assert.rejects(commitAndPush({ run, config, worktreePath: wt.worktreePath, issue, changedFiles: ['app/app.js'] }), /Nothing staged/);
  assert.throws(() => branchFor({ pr: { branchPrefix: 'night-agents/' } }, 1) && (() => { throw new Error('ok'); })(), /ok/);
  await assert.rejects(commitAndPush({ run, config: { ...config, pr: { ...config.pr, branchPrefix: 'main' } }, worktreePath: wt.worktreePath, issue, changedFiles: ['app/app.js'] }), /Refusing to push/);
});

test('failed push error text never contains the token', async () => {
  const repo = await makeRepo();
  const wt = await makeWorktree(repo, 'issue-1-tok');
  await fs.writeFile(path.join(wt.worktreePath, 'app/app.js'), 'const z = 1;\n');
  git(repo.clone, 'remote', 'set-url', 'origin', path.join(repo.root, 'does-not-exist.git'));
  const config = baseConfig(repo, { pr: { enabled: true, branchPrefix: 'night-agents/', gitAuth: 'token', gitName: 'n', gitEmail: 'e@x' } });
  await assert.rejects(
    commitAndPush({ run, config, worktreePath: wt.worktreePath, issue: { number: 1, title: 't' }, changedFiles: ['app/app.js'] }),
    (e) => /git push failed/.test(e.message) && !e.message.includes(config.github.token)
  );
});

test('draftPullRequest creates once, then updates the existing PR on later attempts', async () => {
  const calls = [];
  const github = {
    findOpenPr: async () => (calls.length ? { number: 3, url: 'u', nodeId: 'n', draft: true } : undefined),
    createDraftPr: async (a) => { calls.push(['create', a]); return { number: 3, url: 'u', nodeId: 'n', draft: true }; },
    updatePr: async (n, a) => calls.push(['update', n, a])
  };
  const args = { github, config: baseConfig(), issue: { number: 1, title: 'T' }, decision: { problem: 'p' }, changedFiles: [{ path: 'a.js' }], branch: 'night-agents/issue-1', verification: { status: 'passed', summary: 's' }, attemptNo: 1 };
  await draftPullRequest(args);
  await draftPullRequest({ ...args, attemptNo: 2 });
  assert.equal(calls[0][0], 'create');
  assert.equal(calls[1][0], 'update');
  assert.match(calls[0][1].body, /Fixes #1/);
  assert.match(calls[0][1].body, /Review before merging/);
  assert.match(buildPrBody({ issue: { number: 1 }, decision: { problem: 'p' }, changedFiles: ['x'], verification: { status: 'failed' }, attemptNo: 3, note: '**Needs a human.**' }), /Needs a human/);
});
