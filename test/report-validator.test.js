import test from 'node:test';
import assert from 'node:assert/strict';
import { validateRunSnapshot } from '../src/reporting/report-validator.js';

const validSnapshot = () => ({
  runId: 'run-001',
  repository: { owner: 'example-org', name: 'example-repo' },
  startedAt: '2026-12-19T10:00:00Z',
  status: 'completed',
  tasks: [
    {
      taskId: 'task-001',
      status: 'completed'
    }
  ]
});

const isValid = (snapshot) => validateRunSnapshot(snapshot).ok;
const errorsOf = (snapshot) => validateRunSnapshot(snapshot).errors;

test('accepts a valid completed snapshot', () => {
  assert.deepEqual(validateRunSnapshot(validSnapshot()), {
    ok: true,
    errors: []
  });
});

test('accepts a valid partial snapshot', () => {
  const snapshot = validSnapshot();
  snapshot.status = 'partial';
  assert.equal(isValid(snapshot), true);
});

test('accepts repository fullName format', () => {
  const snapshot = validSnapshot();
  snapshot.repository = { fullName: 'example-org/example-repo' };
  assert.equal(isValid(snapshot), true);
});

test('rejects a missing runId', () => {
  const snapshot = validSnapshot();
  delete snapshot.runId;
  assert.ok(errorsOf(snapshot).some((error) => error.includes('runId')));
});

test('rejects an invalid repository', () => {
  const snapshot = validSnapshot();
  snapshot.repository = { owner: 'example-org' };
  assert.ok(errorsOf(snapshot).some((error) => error.includes('repository')));
});

test('rejects invalid ISO date values', () => {
  const snapshot = validSnapshot();
  snapshot.startedAt = 'not-a-date';
  assert.ok(errorsOf(snapshot).some((error) => error.includes('startedAt')));
});

test('rejects finishedAt earlier than startedAt', () => {
  const snapshot = validSnapshot();
  snapshot.finishedAt = '2026-12-18T10:00:00Z';
  assert.ok(errorsOf(snapshot).some((error) => error.includes('finishedAt')));
});

test('rejects an invalid run status', () => {
  const snapshot = validSnapshot();
  snapshot.status = 'unknown';
  assert.ok(errorsOf(snapshot).some((error) => error.includes('status')));
});

test('rejects null, arrays, dates and class instances as snapshots', () => {
  class CustomSnapshot {
    constructor() {
      Object.assign(this, validSnapshot());
    }
  }

  for (const value of [null, [], new Date(), new CustomSnapshot()]) {
    assert.equal(isValid(value), false);
  }
});

test('rejects malformed task records', () => {
  const snapshot = validSnapshot();
  snapshot.tasks = [null];
  assert.equal(isValid(snapshot), false);
});

test('rejects invalid task status', () => {
  const snapshot = validSnapshot();
  snapshot.tasks[0].status = 'unknown';
  assert.ok(errorsOf(snapshot).some((error) => error.includes('status')));
});

test('rejects negative test counts', () => {
  const snapshot = validSnapshot();
  snapshot.tasks[0].tests = { passed: 2, failed: -1 };
  assert.equal(isValid(snapshot), false);
});

test('rejects invalid verification status', () => {
  const snapshot = validSnapshot();
  snapshot.tasks[0].verification = { status: 'invalid_status' };
  assert.equal(isValid(snapshot), false);
});

test('rejects invalid Sonar quality gate status', () => {
  const snapshot = validSnapshot();
  snapshot.tasks[0].sonar = { qualityGate: 'invalid_status' };
  assert.equal(isValid(snapshot), false);
});

test('rejects invalid model outcome', () => {
  const snapshot = validSnapshot();
  snapshot.tasks[0].modelAttempts = [{
    provider: 'google',
    model: 'gemini-test',
    outcome: 'unknown',
    timestamp: '2026-12-19T10:05:00Z'
  }];
  assert.equal(isValid(snapshot), false);
});

test('rejects malformed model attempt timestamp', () => {
  const snapshot = validSnapshot();
  snapshot.tasks[0].modelAttempts = [{
    provider: 'google',
    model: 'gemini-test',
    outcome: 'success',
    timestamp: 'invalid'
  }];
  assert.equal(isValid(snapshot), false);
});

test('rejects malformed event records', () => {
  const snapshot = validSnapshot();
  snapshot.events = [{
    timestamp: 'invalid',
    agent: 'worker',
    event: 'task_finished',
    status: 'completed'
  }];
  assert.equal(isValid(snapshot), false);
});

test('accepts valid changed-file path strings and objects', () => {
  const snapshot = validSnapshot();
  snapshot.tasks[0].changedFiles = [
    'src/index.js',
    { path: 'test/index.test.js', status: 'modified' }
  ];
  assert.equal(isValid(snapshot), true);
});

test('rejects invalid changed-file paths', () => {
  const snapshot = validSnapshot();
  snapshot.tasks[0].changedFiles = ['', { path: '' }];
  assert.equal(isValid(snapshot), false);
});

test('does not mutate the input snapshot', () => {
  const snapshot = validSnapshot();
  const original = structuredClone(snapshot);

  validateRunSnapshot(snapshot);

  assert.deepEqual(snapshot, original);
});

test('does not infer PASS when verification is missing', () => {
  const snapshot = validSnapshot();

  assert.equal(isValid(snapshot), true);
  assert.equal('verification' in snapshot.tasks[0], false);
});

test('does not infer PASS when Sonar result is missing', () => {
  const snapshot = validSnapshot();

  assert.equal(isValid(snapshot), true);
  assert.equal('sonar' in snapshot.tasks[0], false);
});

test('rejects an invalid hour in ISO date-time', () => {
  const snapshot = validSnapshot();
  snapshot.startedAt = '2026-12-19T25:00:00Z';
  assert.equal(isValid(snapshot), false);
});

test('rejects invalid minutes and seconds in ISO date-time', () => {
  const invalidValues = [
    '2026-12-19T10:60:00Z',
    '2026-12-19T10:00:60Z'
  ];

  for (const value of invalidValues) {
    const snapshot = validSnapshot();
    snapshot.startedAt = value;
    assert.equal(isValid(snapshot), false);
  }
});

test('rejects invalid timezone offsets in ISO date-time', () => {
  const invalidValues = [
    '2026-12-19T10:00:00+25:00',
    '2026-12-19T10:00:00+05:60'
  ];

  for (const value of invalidValues) {
    const snapshot = validSnapshot();
    snapshot.startedAt = value;
    assert.equal(isValid(snapshot), false);
  }
});

test('continues to accept valid timezone offsets', () => {
  const snapshot = validSnapshot();
  snapshot.startedAt = '2026-12-19T10:00:00+05:30';
  assert.equal(isValid(snapshot), true);
});
