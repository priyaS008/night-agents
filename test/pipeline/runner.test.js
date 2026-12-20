import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { runNight } from '../../src/pipeline/runner.js';
import { createStateStore } from '../../src/pipeline/state.js';
import { defaultAnalyzer } from '../../src/pipeline/plugins.js';
import { run } from '../../src/pipeline/exec.js';
import { makeRepo, baseConfig, scriptedFixer, fakeGithub } from './helpers.js';

const issues = [
  { number: 1, title: 'Change return value', body: 'a() should return 2', labels: [] },
  { number: 2, title: 'Add comment', body: '', labels: [] }
];
const edit = (value) => async (wt) => fs.writeFile(path.join(wt, 'app/app.js'), `function a() {\n  return ${value};\n}\n`);

async function setup() {
  const repo = await makeRepo();
  const config = baseConfig(repo);
  return { repo, config, store: createStateStore(config.stateFile), github: fakeGithub() };
}

// Issue 1 gets a good patch; issue 2 is something the Fixer cannot do.
function fixerFor(config) {
  const good = scriptedFixer(config, [{ edit: edit(2), files: ['app/app.js'] }]);
  const stuck = scriptedFixer(config, [{ status: 'NEEDS_HUMAN', message: 'unclear issue' }]);
  const fn = (input) => (input.issue.number === 1 ? good(input) : stuck(input));
  fn.calls = [...good.calls, ...stuck.calls];
  fn.good = good; fn.stuck = stuck;
  return fn;
}

test('full night: one fixed, one needs a human; report is written and honest about missing evidence', async () => {
  const { config, store, github } = await setup();
  const deps = { github, run, analyzer: defaultAnalyzer, fixer: fixerFor(config) };
  const r = await runNight({ config, deps, store, issues, runId: 'night-1' });

  assert.equal(r.interrupted, false);
  assert.equal(r.snapshot.status, 'partial');
  assert.equal(r.report.ok, true);
  const md = await fs.readFile(r.report.reportPath, 'utf8');
  assert.match(md, /Change return value/);
  assert.match(md, /SonarQube quality-gate evidence not recorded|Sonar/i);
  assert.match(md, /unclear issue/);
  assert.equal((await store.load()).finished, true);
});

test('interrupt then resume: finished work is not repeated and both reports exist', async () => {
  const { config, store, github } = await setup();
  const fixer = fixerFor(config);
  let stop = false;
  const stopAfterFirst = { ...github, createDraftPr: async (a) => { stop = true; return github.createDraftPr(a); } };

  const first = await runNight({
    config, store, issues, runId: 'night-2',
    deps: { github: stopAfterFirst, run, analyzer: defaultAnalyzer, fixer, shouldStop: () => stop }
  });
  assert.equal(first.interrupted, true);
  assert.equal(first.snapshot.status, 'interrupted');
  assert.equal(first.snapshot.tasks.length, 1, 'only issue 1 was started');
  assert.equal(fixer.good.calls.length, 1);
  assert.equal((await store.load()).finished, false);

  const second = await runNight({
    config, store, issues, resume: true,
    deps: { github, run, analyzer: defaultAnalyzer, fixer }
  });
  assert.equal(second.interrupted, false);
  assert.equal(second.snapshot.runId, 'night-2-resume1');
  assert.equal(fixer.good.calls.length, 1, 'issue 1 was not fixed twice');
  assert.equal(fixer.stuck.calls.length, 1);
  assert.equal(second.snapshot.tasks.length, 2);
  assert.notEqual(first.report.reportPath, second.report.reportPath);
  assert.equal((await fs.readdir(config.reportsDir)).length, 2);
});

test('a crash still writes an interrupted report and keeps progress', async () => {
  const { config, store, github } = await setup();
  const exploding = { ...github, listIssues: async () => { throw new Error('GitHub is down'); } };
  const r = await runNight({
    config, store, runId: 'night-3',
    deps: { github: exploding, run, analyzer: defaultAnalyzer, fixer: fixerFor(config) }
  });
  assert.equal(r.crash.message, 'GitHub is down');
  assert.equal(r.snapshot.status, 'interrupted');
  assert.equal(r.report.ok, true);
  assert.match(await fs.readFile(r.report.reportPath, 'utf8'), /GitHub is down/);
});

test('no issues is a clean, completed night', async () => {
  const { config, store, github } = await setup();
  const r = await runNight({ config, store, issues: [], runId: 'night-4', deps: { github, run, analyzer: defaultAnalyzer, fixer: fixerFor(config) } });
  assert.equal(r.snapshot.status, 'completed');
  assert.equal(r.report.ok, true);
});

test('a report that cannot be written is surfaced, not swallowed', async () => {
  const { config, store, github } = await setup();
  await fs.mkdir(path.dirname(config.reportsDir), { recursive: true });
  await fs.writeFile(config.reportsDir, 'a file where the folder should be');
  const r = await runNight({ config, store, issues: [], runId: 'night-5', deps: { github, run, analyzer: defaultAnalyzer, fixer: fixerFor(config) } });
  assert.ok(r.reportError);
});
