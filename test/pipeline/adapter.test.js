import test from 'node:test';
import assert from 'node:assert/strict';
import { mapFixerStatus, normalizeModelAttempts, toReportTask, deriveRunStatus, buildSnapshot } from '../../src/pipeline/adapter.js';
import { validateRunSnapshot } from '../../src/reporting/index.js';
import { newRunState } from '../../src/pipeline/state.js';

test('Fixer statuses map to report statuses; unknown means failed', () => {
  assert.equal(mapFixerStatus('PATCH_READY_FOR_VERIFICATION'), 'in_progress');
  assert.equal(mapFixerStatus('NEEDS_HUMAN'), 'needs_human');
  for (const s of ['FAILED', 'TIMED_OUT', 'RATE_LIMITED', 'weird', undefined]) assert.equal(mapFixerStatus(s), 'failed');
  assert.equal(mapFixerStatus('REPORT_ONLY'), 'skipped');
});

test('model attempts are normalised and never upgraded to success', () => {
  const now = new Date('2026-12-20T01:00:00Z');
  const out = normalizeModelAttempts([
    { provider: 'google', model: 'g', outcome: 'rate_limit' },
    { provider: 'groq', model: 'l', status: 'banana', timestamp: 'not a date' },
    { outcome: 'success', timestamp: '2026-12-20T00:00:00+05:30' },
    null
  ], now);
  assert.equal(out.length, 3);
  assert.equal(out[0].outcome, 'rate_limited');
  assert.equal(out[1].outcome, 'failed');
  assert.equal(out[1].timestamp, now.toISOString());
  assert.equal(out[2].provider, 'unknown');
});

test('a task with no evidence carries no verification, tests or sonar', () => {
  const t = toReportTask({ issueNumber: 3, title: 'T', status: 'in_progress' });
  assert.deepEqual(Object.keys(t).sort(), ['issueNumber', 'status', 'taskId', 'title']);
});

test('run status is derived honestly', () => {
  const s = (...x) => x.map((status) => ({ status }));
  assert.equal(deriveRunStatus([]), 'completed');
  assert.equal(deriveRunStatus(s('completed', 'completed')), 'completed');
  assert.equal(deriveRunStatus(s('completed', 'failed')), 'partial');
  assert.equal(deriveRunStatus(s('failed', 'needs_human')), 'needs_human');
  assert.equal(deriveRunStatus(s('failed', 'failed')), 'failed');
  assert.equal(deriveRunStatus(s('completed'), { interrupted: true }), 'interrupted');
});

test('snapshots built from state always pass the reporter validator', () => {
  const state = newRunState({ runId: 'r1', repository: 'o/r', now: new Date('2026-12-20T00:00:00Z') });
  state.events.push({ timestamp: '2026-12-20T00:00:01.000Z', agent: 'pipeline', event: 'x', status: 'completed' });
  state.issues[1] = {
    issueNumber: 1, title: 'A', status: 'completed', decision: { problem: 'p' },
    changedFiles: ['a.js', { path: 'b.js', status: 'MODIFIED' }],
    verification: { status: 'passed', summary: 's' }, tests: { passed: 1, failed: 0, skipped: 0 },
    sonar: { qualityGate: 'unavailable', detail: 'down' },
    modelAttempts: normalizeModelAttempts([{ provider: 'g', model: 'm', outcome: 'success' }]),
    error: { code: 'c', message: 'm' }, pr: { number: 2, url: 'u', draft: true }
  };
  const snap = buildSnapshot(state, { now: new Date('2026-12-20T00:05:00Z') });
  assert.deepEqual(validateRunSnapshot(snap), { ok: true, errors: [] });
  state.resumes = 2;
  assert.equal(buildSnapshot(state).runId, 'r1-resume2');
});
