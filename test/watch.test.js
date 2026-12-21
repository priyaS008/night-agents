import { test } from 'node:test';
import assert from 'node:assert/strict';
import { watchQueue } from '../src/pipeline/watch.js';

const config = { label: 'agent-ready', issueLimit: 5 };
const issue = (number) => ({ number, title: `Issue ${number}`, body: '', labels: ['agent-ready'] });
const finished = (...numbers) => ({
  state: { issues: Object.fromEntries(numbers.map((n) => [n, { status: 'completed' }])) },
  snapshot: {}
});

function harness({ queue, runCycle, maxFailures, stopAfterSleeps = 3 }) {
  const logs = [];
  let sleeps = 0;
  return {
    logs,
    options: {
      config,
      github: { listIssues: async () => queue() },
      log: (m) => logs.push(m),
      runCycle,
      maxFailures,
      intervalMin: 1,
      sleep: async () => { sleeps += 1; },
      shouldStop: () => sleeps >= stopAfterSleeps
    }
  };
}

test('does not work on an empty queue and keeps checking', async () => {
  let ran = 0;
  const h = harness({ queue: () => [], runCycle: async () => { ran += 1; return finished(); } });
  const out = await watchQueue(h.options);
  assert.equal(ran, 0);
  assert.equal(out.cycles, 3);
  assert.equal(out.exitCode, 0);
});

test('never repeats an issue that already reached a final status', async () => {
  const seen = [];
  const h = harness({
    queue: () => [issue(1), issue(2)],
    runCycle: async (todo) => { seen.push(todo.map((i) => i.number)); return finished(...todo.map((i) => i.number)); }
  });
  await watchQueue(h.options);
  assert.deepEqual(seen, [[1, 2]]);
});

test('a failed cycle is logged and the watch carries on', async () => {
  let calls = 0;
  const h = harness({
    queue: () => [issue(7)],
    runCycle: async () => { calls += 1; if (calls === 1) throw new Error('boom'); return finished(7); }
  });
  const out = await watchQueue(h.options);
  assert.equal(calls, 2);
  assert.equal(out.exitCode, 0);
  assert.ok(h.logs.some((l) => /Cycle 1 failed: boom/.test(l)));
});

test('stops with a failure code after too many failures in a row', async () => {
  const h = harness({
    queue: () => [issue(9)],
    runCycle: async () => { throw new Error('always'); },
    maxFailures: 3,
    stopAfterSleeps: 99
  });
  const out = await watchQueue(h.options);
  assert.equal(out.exitCode, 1);
  assert.equal(out.cycles, 3);
});

test('stops when the time limit is reached', async () => {
  let clock = 0;
  const h = harness({ queue: () => [], runCycle: async () => finished(), stopAfterSleeps: 99 });
  const out = await watchQueue({ ...h.options, maxHours: 1, now: () => clock, sleep: async () => { clock += 40 * 60_000; } });
  assert.equal(out.cycles, 2);
});
