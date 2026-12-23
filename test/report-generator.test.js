import test from 'node:test';
import assert from 'node:assert/strict';
import { generateMarkdownReport } from '../src/reporting/report-generator.js';

const GENERATED_AT = '2026-12-19T11:00:00Z';

const validSnapshot = () => ({
  runId: 'run-100',
  repository: {
    owner: 'example-org',
    name: 'night-agents'
  },
  startedAt: '2026-12-19T10:00:00Z',
  finishedAt: '2026-12-19T10:20:00Z',
  status: 'completed',
  tasks: [
    {
      taskId: 'task-001',
      title: 'Fix issue handling',
      status: 'completed',
      issueNumber: 42,
      changedFiles: ['src/worker.js'],
      verification: { status: 'passed' },
      tests: { passed: 12, failed: 0, skipped: 1 },
      sonar: { qualityGate: 'passed' },
      modelAttempts: [
        {
          provider: 'google',
          model: 'gemini-test',
          outcome: 'success',
          timestamp: '2026-12-19T10:05:00Z'
        }
      ]
    },
    {
      taskId: 'task-002',
      status: 'in_progress'
    }
  ],
  events: [
    {
      timestamp: '2026-12-19T10:05:00Z',
      agent: 'worker',
      event: 'task_started',
      status: 'in_progress'
    }
  ]
});

const generate = (snapshot, options = {}) =>
  generateMarkdownReport(snapshot, {
    generatedAt: GENERATED_AT,
    ...options
  });

test('generates a Markdown execution report', () => {
  const report = generate(validSnapshot());

  assert.match(report, /^# Night Agents — Execution Report/m);
  assert.match(report, /## Run overview/);
  assert.match(report, /## Task summary/);
  assert.match(report, /## Task details/);
  assert.match(report, /## Execution events/);
});

test('includes run identity and timestamps', () => {
  const report = generate(validSnapshot());

  assert.match(report, /run-100/);
  assert.match(report, /example-org\/night-agents/);
  assert.match(report, /2026-12-19T10:00:00Z/);
  assert.match(report, /2026-12-19T10:20:00Z/);
  assert.match(report, /2026-12-19T11:00:00Z/);
});

test('includes task totals and status counts', () => {
  const report = generate(validSnapshot());

  assert.match(report, /Total tasks: \*\*2\*\*/);
  assert.match(report, /completed: 1/);
  assert.match(report, /in_progress: 1/);
});

test('includes verification, test and Sonar evidence', () => {
  const report = generate(validSnapshot());

  assert.match(report, /Verification: \*\*passed\*\*|Verification: passed/);
  assert.match(report, /passed: 12, failed: 0, skipped: 1/);
  assert.match(report, /Sonar quality gate: \*\*passed\*\*|Sonar quality gate: passed/);
});

test('includes changed files and model attempt evidence', () => {
  const report = generate(validSnapshot());

  assert.match(report, /src\/worker\.js/);
  assert.match(report, /Provider: google/);
  assert.match(report, /Model: gemini-test/);
  assert.match(report, /Outcome: \*\*success\*\*/);
});

test('includes recorded execution events', () => {
  const report = generate(validSnapshot());

  assert.match(report, /task_started/);
  assert.match(report, /Agent: worker/);
});

test('shows missing verification and Sonar evidence as not recorded', () => {
  const snapshot = validSnapshot();
  snapshot.tasks[0].verification = undefined;
  snapshot.tasks[0].sonar = undefined;

  const report = generate(snapshot);

  assert.match(report, /Verification: Not recorded/);
  assert.match(report, /Sonar quality gate: Not recorded/);
});

test('shows missing test counts and model attempts as not recorded', () => {
  const snapshot = validSnapshot();
  delete snapshot.tasks[0].tests;
  delete snapshot.tasks[0].modelAttempts;

  const report = generate(snapshot);

  assert.match(report, /Tests: Not recorded/);
  assert.match(report, /\*\*Model attempts:\*\*\n- Not recorded/);
});

test('does not mutate the original snapshot', () => {
  const snapshot = validSnapshot();
  const original = structuredClone(snapshot);

  generate(snapshot);

  assert.deepEqual(snapshot, original);
});

test('rejects an invalid execution snapshot', () => {
  const snapshot = validSnapshot();
  snapshot.runId = '';

  assert.throws(
    () => generate(snapshot),
    /Cannot generate report from an invalid snapshot/
  );
});

test('rejects an invalid report-generation timestamp', () => {
  assert.throws(
    () => generate(validSnapshot(), { generatedAt: 'invalid-date' }),
    /generatedAt must be a valid ISO 8601 date-time/
  );
});

test('rejects invalid options', () => {
  assert.throws(
    () => generateMarkdownReport(validSnapshot(), null),
    /options must be an object/
  );

  assert.throws(
    () => generateMarkdownReport(validSnapshot(), []),
    /options must be an object/
  );
});

test('handles snapshots with no tasks or events', () => {
  const snapshot = validSnapshot();
  snapshot.tasks = [];
  snapshot.events = [];

  const report = generate(snapshot);

  assert.match(report, /Total tasks: \*\*0\*\*/);
  assert.match(report, /No task records were provided/);
  assert.match(report, /No execution events were recorded/);
});

test('places the NightWatch Morning Brief before technical details', () => {
  const report = generate(validSnapshot());

  assert.ok(
    report.indexOf('## 🌅 NightWatch — Morning Brief') <
    report.indexOf('## Detailed execution report')
  );
  assert.match(report, /## Detailed execution report/);
});

test('shows the run headline, duration and task totals', () => {
  const report = generate(validSnapshot());

  assert.match(report, /🌙 Night shift complete/);
  assert.match(report, /Duration: \*\*20m 0s\*\*/);
  assert.match(report, /2 total/);
  assert.match(report, /1 completed/);
  assert.match(report, /1 in progress/);
});

test('identifies failed tasks and quality problems for human attention', () => {
  const snapshot = validSnapshot();

  snapshot.tasks[1].status = 'failed';
  snapshot.tasks[1].verification = { status: 'failed' };
  snapshot.tasks[1].sonar = { qualityGate: 'failed' };
  snapshot.tasks[1].modelAttempts = [{
    provider: 'groq',
    model: 'test-model',
    outcome: 'quota_exhausted',
    timestamp: '2026-12-19T10:15:00Z'
  }];

  const report = generate(snapshot);

  assert.match(report, /`task-002`: task failed/);
  assert.match(report, /Night shift completed with issues/);
  assert.match(report, /verification status: failed/);
  assert.match(report, /SonarQube quality gate: failed/);
  assert.match(report, /quota_exhausted/);
});

test('shows quality evidence coverage and recorded test totals', () => {
  const report = generate(validSnapshot());

  assert.match(report, /passed: 12/);
  assert.match(report, /failed: 0/);
  assert.match(report, /skipped: 1/);
  assert.match(report, /Verification: 1\/2 tasks recorded/);
  assert.match(report, /SonarQube quality gate: 1\/2 tasks recorded/);
});

test('highlights recorded recovery events', () => {
  const snapshot = validSnapshot();

  snapshot.events.push({
    timestamp: '2026-12-19T10:15:00Z',
    agent: 'recovery-agent',
    event: 'run_recovered',
    status: 'completed'
  });

  const report = generate(snapshot);

  assert.match(report, /Recovery and notable events/);
  assert.match(report, /run_recovered/);
  assert.match(report, /recovery-agent/);
});

test('does not claim recovery when no recovery evidence is recorded', () => {
  const report = generate(validSnapshot());

  assert.match(
    report,
    /No failure or recovery events were identified/
  );
  assert.match(
    report,
    /No recorded recovery event does not prove that no interruption occurred/
  );
});

test('includes recorded draft pull request links in the task board and details', () => {
  const snapshot = validSnapshot();
  snapshot.tasks[0].pullRequest = {
    number: 17,
    url: 'https://github.com/example-org/night-agents/pull/17',
    draft: true
  };

  const report = generate(snapshot);

  assert.match(report, /\[#17\]\(https:\/\/github\.com\/example-org\/night-agents\/pull\/17\)/);
  assert.match(report, /Pull request: .*draft/);
});

test('does not render unsafe or invalid pull request URLs as links', () => {
  const snapshot = validSnapshot();
  snapshot.tasks[0].pullRequest = {
    number: 17,
    url: 'javascript:alert(1)',
    draft: true
  };

  const report = generate(snapshot);

  assert.match(report, /Link unavailable \(invalid PR metadata\)/);
  assert.doesNotMatch(report, /\]\(javascript:/);
});
