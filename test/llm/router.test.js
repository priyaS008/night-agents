import test from 'node:test';
import assert from 'node:assert/strict';
import { createRouter, buildProviders, classify, parseJson } from '../../src/llm/router.js';

const res = (status, body, headers = {}) => ({ ok: status < 400, status, headers: new Headers(headers), text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });
const gemini = (text) => res(200, { candidates: [{ content: { parts: [{ text }] } }] });
const openai = (text) => res(200, { choices: [{ message: { content: text } }] });
const P = [
  { name: 'gemini', kind: 'gemini', apiKey: 'AIzaFAKEFAKEFAKEFAKEFAKEFAKE', model: 'm1' },
  { name: 'groq', kind: 'openai', apiKey: 'gsk_FAKEFAKEFAKEFAKEFAKEFAKE', baseUrl: 'http://x/v1', model: 'm2' }
];

test('429 on the first provider moves to the next one', async () => {
  const calls = [];
  const router = createRouter({ providers: P, fetchImpl: async (url) => { calls.push(url); return url.includes('googleapis') ? res(429, 'RESOURCE_EXHAUSTED') : openai('{"a":1}'); } });
  const out = await router.completeJson({});
  assert.equal(out.provider, 'groq');
  assert.deepEqual(out.value, { a: 1 });
  assert.equal(out.attempts[0].outcome, 'rate_limited');
  assert.equal(calls.length, 2);
});

test('a provider on cooldown is skipped on the next call', async () => {
  let t = 0; let geminiCalls = 0;
  const router = createRouter({ providers: P, now: () => t, fetchImpl: async (url) => { if (url.includes('googleapis')) { geminiCalls += 1; return res(429, 'x'); } return openai('{}'); } });
  await router.completeJson({});
  await router.completeJson({});
  assert.equal(geminiCalls, 1);
  t = 120_000;
  await router.completeJson({});
  assert.equal(geminiCalls, 2);
});

test('bad JSON from one provider falls through to the next', async () => {
  const router = createRouter({ providers: P, fetchImpl: async (url) => (url.includes('googleapis') ? gemini('not json at all') : openai('{"ok":true}')) });
  const out = await router.completeJson({});
  assert.equal(out.provider, 'groq');
});

test('all providers failing raises RouterError without leaking keys', async () => {
  const router = createRouter({ providers: P, rounds: 1, fetchImpl: async () => res(500, 'boom AIzaFAKEFAKEFAKEFAKEFAKEFAKE') });
  await assert.rejects(router.complete({ prompt: 'x' }), (e) => e.name === 'RouterError' && !/AIza|gsk_/.test(e.message) && e.attempts.length === 2);
});

test('waits for the soonest cooldown, then succeeds', async () => {
  let t = 0; let n = 0; const slept = [];
  const router = createRouter({
    providers: [P[0]], now: () => t, sleep: async (ms) => { slept.push(ms); t += ms; },
    fetchImpl: async () => (++n === 1 ? res(429, 'retry in 10s') : gemini('done'))
  });
  const out = await router.complete({ prompt: 'x' });
  assert.equal(out.text, 'done');
  assert.ok(slept[0] >= 10_000 && slept[0] < 12_000);
});

test('auth failure disables that provider permanently', async () => {
  let g = 0;
  const router = createRouter({ providers: P, fetchImpl: async (url) => { if (url.includes('googleapis')) { g += 1; return res(401, 'bad key'); } return openai('{}'); } });
  await router.completeJson({}); await router.completeJson({});
  assert.equal(g, 1);
  assert.ok(router.status()[0].disabled);
});

test('no providers configured gives a clear error', async () => {
  await assert.rejects(createRouter({ providers: [] }).complete({ prompt: 'x' }), /No LLM provider is configured/);
});

test('buildProviders honours keys and order', () => {
  const list = buildProviders({ GEMINI_API_KEY: 'a', GROQ_API_KEY: 'b' });
  assert.deepEqual(list.map((p) => p.name), ['gemini', 'groq', 'gemini-2']);
  assert.deepEqual(buildProviders({ GROQ_API_KEY: 'b' }).map((p) => p.name), ['groq']);
  assert.deepEqual(buildProviders({ GEMINI_API_KEY: 'a', GROQ_API_KEY: 'b', LLM_PROVIDER_ORDER: 'groq,gemini' }).map((p) => p.name), ['groq', 'gemini']);
});

test('classify and parseJson basics', () => {
  assert.equal(classify(429, 'quota PerDay').kind, 'quota_exhausted');
  assert.equal(classify(429, '').kind, 'rate_limited');
  assert.equal(classify(401, '').kind, 'auth');
  assert.deepEqual(parseJson('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(parseJson('Sure! {"a":2} done'), { a: 2 });
});
