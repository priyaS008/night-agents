import test from 'node:test';
import assert from 'node:assert/strict';
import { withEventLog } from '../../src/pipeline/event-log.js';

function fakeStore(initial = null) {
  let saved = initial;
  return {
    async load() { return saved; },
    async save(state) { saved = state; }
  };
}

const ev = (agent, event, status) => ({ agent, event, status });

test('logs each new event once, in order', async () => {
  const lines = [];
  const store = withEventLog(fakeStore(), (l) => lines.push(l));
  await store.save({ runId: 'a', events: [ev('analyzer', 'analyze', 'done')] });
  await store.save({ runId: 'a', events: [ev('analyzer', 'analyze', 'done'), ev('fixer', 'fix', 'done')] });
  assert.deepEqual(lines, ['[analyzer] analyze -> done', '[fixer] fix -> done']);
});

test('a resumed run does not repeat old events', async () => {
  const lines = [];
  const old = { runId: 'a', finished: false, events: [ev('analyzer', 'analyze', 'done')] };
  const store = withEventLog(fakeStore(old), (l) => lines.push(l));
  const loaded = await store.load();
  assert.equal(loaded, old);
  await store.save({ ...old, events: [...old.events, ev('fixer', 'fix', 'done')] });
  assert.deepEqual(lines, ['[fixer] fix -> done']);
});

test('a new run starts logging from its first event', async () => {
  const lines = [];
  const finished = { runId: 'a', finished: true, events: [ev('analyzer', 'analyze', 'done')] };
  const store = withEventLog(fakeStore(finished), (l) => lines.push(l));
  await store.load();
  await store.save({ runId: 'b', events: [ev('analyzer', 'analyze', 'failed')] });
  assert.deepEqual(lines, ['[analyzer] analyze -> failed']);
});

test('missing state or missing events does not crash', async () => {
  const lines = [];
  const store = withEventLog(fakeStore(), (l) => lines.push(l));
  assert.equal(await store.load(), null);
  const noEvents = { runId: 'c', finished: false };
  const store2 = withEventLog(fakeStore(noEvents), (l) => lines.push(l));
  await store2.load();
  await store2.save(noEvents);
  assert.deepEqual(lines, []);
});