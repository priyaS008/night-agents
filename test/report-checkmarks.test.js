import test from 'node:test';
import assert from 'node:assert/strict';
import { generateMarkdownReport } from '../src/reporting/index.js';

const T = '2026-12-19T10:00:00Z';
const base = (tasks) => ({
  runId: 'run-ck',
  repository: { fullName: 'o/r' },
  startedAt: T,
  finishedAt: '2026-12-19T10:10:00Z',
  status: 'partial',
  tasks
});
const gen = (tasks) => generateMarkdownReport(base(tasks), { generatedAt: T });

const green = {
  taskId: 'a', status: 'completed', title: 'Good',
  verification: { status: 'passed' },
  tests: { passed: 5, failed: 0, skipped: 0 },
  sonar: { qualityGate: 'passed' }
};

test('fully evidenced task is Ready for review with green checks', () => {
  const report = gen([green]);
  assert.match(report, /\| ✅ \| Good \(a\) \| Ready for review \|/);
  assert.match(report, /Ready for review: \*\*1 of 1\*\*/);
  assert.match(report, /- ✅ Verification: passed/);
});

test('completed task with no evidence is never green', () => {
  const report = gen([{ taskId: 'b', status: 'completed' }]);
  assert.match(report, /\| ❔ \| b \| Evidence missing \|/);
  assert.match(report, /Ready for review: \*\*0 of 1\*\*/);
  assert.doesNotMatch(report, /Ready for review \|/);
});

test('failed evidence overrides completed status', () => {
  const report = gen([{ ...green, taskId: 'c', sonar: { qualityGate: 'failed' } }]);
  assert.match(report, /\| ❌ \| Good \(c\) \| Failed checks \|/);
});

test('zero passed tests is not treated as a pass', () => {
  const report = gen([{ ...green, taskId: 'd', tests: { passed: 0, failed: 0 } }]);
  assert.match(report, /Evidence missing/);
});

test('needs_human, in_progress and skipped get their own icons', () => {
  const report = gen([
    { taskId: 'e', status: 'needs_human' },
    { taskId: 'f', status: 'in_progress' },
    { taskId: 'g', status: 'skipped' }
  ]);
  assert.match(report, /\| ⚠️ \| e \| Needs human \|/);
  assert.match(report, /\| ⏳ \| f \| In progress \|/);
  assert.match(report, /\| ⏭️ \| g \| Skipped \|/);
});

test('pipes in titles cannot break the task board table', () => {
  const report = gen([{ ...green, taskId: 'h', title: 'a | b' }]);
  assert.match(report, /a \\\| b \(h\)/);
});

test('empty run shows no task board rows', () => {
  const report = gen([]);
  assert.match(report, /### Task board\n\nNo task records were provided\./);
});
