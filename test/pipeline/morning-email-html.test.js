import test from 'node:test';
import assert from 'node:assert/strict';
import { buildEmailHtml } from '../../src/delivery/morning-email-html.js';

const base = {
  runId: 'run-1',
  repository: { fullName: 'o/r' },
  startedAt: '2026-12-21T11:00:00.000Z',
  finishedAt: '2026-12-21T17:30:00.000Z',
  status: 'partial'
};

test('email shows real statuses, escapes text and never claims a missing pass', () => {
  const html = buildEmailHtml({
    ...base,
    tasks: [
      { issueNumber: 8, title: '<script>x</script>', status: 'completed', verification: { status: 'passed' },
        sonar: { qualityGate: 'not_run' }, pullRequest: { number: 19, url: 'https://github.com/o/r/pull/19', draft: true } },
      { issueNumber: 7, title: 'b', status: 'needs_human', error: { code: 'X', message: 'timed out' } }
    ],
    events: [{ timestamp: base.startedAt, agent: 'pipeline', event: 'resumed run run-1', status: 'in_progress' }]
  });
  assert.ok(html.includes('&lt;script&gt;') && !html.includes('<script>'));
  assert.match(html, /not run/);
  assert.match(html, /passed on 0 of 2/);
  assert.match(html, /Draft PR #19/);
  assert.match(html, /6h 30m/);
  assert.match(html, /resumed run run-1/);
});

test('email handles an empty run', () => {
  const html = buildEmailHtml({ ...base, tasks: [] });
  assert.match(html, /No issues were processed/);
  assert.doesNotMatch(html, /quality gate: Passed/);
});
