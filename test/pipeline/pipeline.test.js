import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { processIssue } from '../../src/pipeline/pipeline.js';
import { newRunState } from '../../src/pipeline/state.js';
import { defaultAnalyzer } from '../../src/pipeline/plugins.js';
import { run } from '../../src/pipeline/exec.js';
import { makeRepo, baseConfig, git, scriptedFixer, fakeGithub } from './helpers.js';

const issue = { number: 1, title: 'Change return value', body: 'a() should return 2', labels: [] };
const edit = (value) => async (wt) => fs.writeFile(path.join(wt, 'app/app.js'), `function a() {\n  return ${value};\n}\n`);
const good = { edit: edit(2), files: ['app/app.js'] };
const broken = { edit: async (wt) => fs.writeFile(path.join(wt, 'app/app.js'), 'function a( {\n'), files: ['app/app.js'] };

async function setup(overrides = {}) {
  const repo = await makeRepo();
  const config = baseConfig(repo, overrides);
  return { repo, config, state: newRunState({ runId: 'r', repository: 'o/r' }), github: fakeGithub() };
}
const go = (ctx, fixer, extra = {}) =>
  processIssue({ issue, config: ctx.config, state: ctx.state, deps: { analyzer: defaultAnalyzer, fixer, github: ctx.github, run, ...extra } });

test('happy path: verified patch is pushed and opened as a draft PR', async () => {
  const ctx = await setup();
  const fixer = scriptedFixer(ctx.config, [good]);
  const rec = await go(ctx, fixer);
  assert.equal(rec.status, 'completed');
  assert.equal(rec.verification.status, 'passed');
  assert.equal(rec.sonar.qualityGate, 'not_run');
  assert.deepEqual(rec.pr, { number: 11, url: 'http://pr/11', draft: true });
  assert.equal(git(ctx.repo.origin, 'show', 'night-agents/issue-1:app/app.js'), 'function a() {\n  return 2;\n}');
  const create = ctx.github.log.find((l) => l[0] === 'create')[1];
  assert.match(create.body, /SonarQube evidence is missing/);
  assert.ok(!ctx.github.log.some((l) => l[0] === 'ready'), 'must stay a draft');
  assert.equal(rec.modelAttempts[0].model, 'gemini-test');
});

test('a failed check sends its feedback back to the Fixer, and a later good patch wins', async () => {
  const ctx = await setup();
  const fixer = scriptedFixer(ctx.config, [broken, good]);
  const rec = await go(ctx, fixer);
  assert.equal(rec.status, 'completed');
  assert.equal(rec.attempts, 2);
  assert.equal(fixer.calls[0].feedback, '');
  assert.match(fixer.calls[1].feedback, /Syntax errors in your patch/);
  assert.equal(rec.error, undefined);
});

test('gives up after maxAttempts and asks for a human; nothing is pushed', async () => {
  const ctx = await setup({ maxAttempts: 3 });
  const fixer = scriptedFixer(ctx.config, [broken]);
  const rec = await go(ctx, fixer);
  assert.equal(rec.status, 'needs_human');
  assert.equal(fixer.calls.length, 3);
  assert.equal(rec.error.code, 'max_attempts');
  assert.equal(ctx.github.log.length, 0);
  assert.throws(() => git(ctx.repo.origin, 'rev-parse', 'night-agents/issue-1'));
});

test('NEEDS_HUMAN, REPORT_ONLY and RATE_LIMITED stop at once', async () => {
  for (const [status, expected] of [['NEEDS_HUMAN', 'needs_human'], ['REPORT_ONLY', 'skipped'], ['RATE_LIMITED', 'in_progress']]) {
    const ctx = await setup();
    const fixer = scriptedFixer(ctx.config, [{ status, message: 'm' }]);
    const rec = await go(ctx, fixer);
    assert.equal(rec.status, expected, status);
    assert.equal(fixer.calls.length, 1, status);
  }
});

test('FAILED and TIMED_OUT are retried', async () => {
  const ctx = await setup();
  const fixer = scriptedFixer(ctx.config, [{ status: 'TIMED_OUT', message: 'slow' }, good]);
  const rec = await go(ctx, fixer);
  assert.equal(rec.status, 'completed');
  assert.match(fixer.calls[1].feedback, /TIMED_OUT: slow/);
});

test('a crashing Fixer or analyzer marks the task failed with a code', async () => {
  let ctx = await setup();
  let rec = await go(ctx, async () => { throw new Error('boom'); });
  assert.deepEqual([rec.status, rec.error.code], ['failed', 'fixer_crashed']);

  ctx = await setup();
  rec = await go(ctx, scriptedFixer(ctx.config, [good]), { analyzer: async () => { throw new Error('no model'); } });
  assert.deepEqual([rec.status, rec.error.code], ['in_progress', 'analyzer_failed']);
});

test('analyzer can route an issue to report-only or a human', async () => {
  let ctx = await setup();
  let rec = await go(ctx, scriptedFixer(ctx.config, [good]), { analyzer: async () => ({ problem: 'p', action: 'report_only' }) });
  assert.equal(rec.status, 'skipped');
  ctx = await setup();
  rec = await go(ctx, scriptedFixer(ctx.config, [good]), { analyzer: async () => ({ problem: 'p', action: 'needs_human' }) });
  assert.equal(rec.status, 'needs_human');
});

test('SonarQube: failed gate retries with feedback; unavailable still publishes but is flagged; passed + markReady marks ready', async () => {
  let ctx = await setup();
  const gates = [{ status: 'failed', detail: 'rating', feedback: 'Remove eval' }, { status: 'passed', detail: 'ok', dashboardUrl: 'http://d' }];
  let fixer = scriptedFixer(ctx.config, [good]);
  let rec = await go(ctx, fixer, { sonarGate: async () => gates.shift() });
  assert.equal(rec.status, 'completed');
  assert.equal(fixer.calls[1].feedback, 'Remove eval');
  assert.equal(rec.sonar.qualityGate, 'passed');
  assert.ok(!ctx.github.log.some((l) => l[0] === 'ready'), 'markReady is off by default');

  ctx = await setup({ pr: { ...baseConfig().pr, markReady: true } });
  rec = await go(ctx, scriptedFixer(ctx.config, [good]), { sonarGate: async () => ({ status: 'passed', detail: 'ok' }) });
  assert.equal(rec.pr.draft, false);

  ctx = await setup({ pr: { ...baseConfig().pr, markReady: true } });
  rec = await go(ctx, scriptedFixer(ctx.config, [good]), { sonarGate: async () => ({ status: 'unavailable', detail: 'server down' }) });
  assert.equal(rec.status, 'completed');
  assert.equal(rec.sonar.qualityGate, 'unavailable');
  assert.equal(rec.pr.draft, true, 'never marked ready without a Sonar pass');
});

test('an unavailable verifier is not a pass: needs a human', async () => {
  const ctx = await setup();
  const rec = await go(ctx, scriptedFixer(ctx.config, [good]), { verify: async () => ({ status: 'unavailable', summary: 'cannot run' }) });
  assert.equal(rec.status, 'needs_human');
  assert.equal(rec.error.code, 'verifier_unavailable');
});

test('GitHub failure while publishing is recorded as publish_failed', async () => {
  const ctx = await setup();
  ctx.github.createDraftPr = async () => { throw new Error('GitHub POST failed (403)'); };
  const rec = await go(ctx, scriptedFixer(ctx.config, [good]));
  assert.deepEqual([rec.status, rec.error.code], ['failed', 'publish_failed']);
  assert.match(rec.error.message, /403/);
});

test('publishing disabled (dry run) verifies but pushes nothing', async () => {
  const ctx = await setup({ pr: { ...baseConfig().pr, enabled: false } });
  const rec = await go(ctx, scriptedFixer(ctx.config, [good]));
  assert.equal(rec.status, 'completed');
  assert.equal(rec.pr, undefined);
  assert.throws(() => git(ctx.repo.origin, 'rev-parse', 'night-agents/issue-1'));
});

test('stopping mid-issue leaves it in_progress so a resume picks it up', async () => {
  const ctx = await setup();
  const fixer = scriptedFixer(ctx.config, [good]);
  const rec = await go(ctx, fixer, { shouldStop: () => true });
  assert.equal(rec.status, 'in_progress');
  assert.equal(fixer.calls.length, 0);
});
