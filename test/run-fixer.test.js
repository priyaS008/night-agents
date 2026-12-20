import test from 'node:test';
import assert from 'node:assert/strict';
import { runFixer, resolveProfiles } from '../run-fixer.js';
import { classifyProviderFailure } from '../src/fixer/coding-worker.js';

const decision = { issueNumber: 3, problem: 'p', suggestedFix: 'f', allowedFiles: ['a.js'], action: 'fix' };
const base = { decision, repositoryPath: '/r', worktreeRoot: '/w', sleep: async () => {}, cleanup: async () => {} };

test('rate-limited profile falls through to the next and cleans up', async () => {
  const cleaned = []; const seen = [];
  const out = await runFixer({
    ...base, profiles: ['google', 'google-2', 'groq'], cleanup: async (x) => cleaned.push(x.worktreePath),
    attempt: async ({ providerProfile }) => { seen.push(providerProfile); return providerProfile === 'groq' ? { ok: true, status: 'PATCH_READY_FOR_VERIFICATION', worktreePath: '/w/ok' } : { ok: false, status: 'RATE_LIMITED', errors: ['429'], worktreePath: `/w/${providerProfile}` }; }
  });
  assert.equal(out.status, 'PATCH_READY_FOR_VERIFICATION');
  assert.deepEqual(seen.slice(0, 3), ['google', 'google-2', 'groq']);
  assert.deepEqual(cleaned, ['/w/google', '/w/google-2']);
});

test('waits and retries only the rate-limited profiles', async () => {
  let n = 0; let slept = 0;
  const out = await runFixer({ ...base, profiles: ['google'], sleep: async () => { slept += 1; }, attempt: async () => (++n === 1 ? { ok: false, status: 'RATE_LIMITED', errors: ['429'] } : { ok: true, status: 'PATCH_READY_FOR_VERIFICATION' }) });
  assert.equal(out.status, 'PATCH_READY_FOR_VERIFICATION');
  assert.equal(slept, 1);
});

test('profile missing from Tirion is skipped, not retried', async () => {
  let groq = 0;
  const out = await runFixer({ ...base, profiles: ['groq', 'google'], attempt: async ({ providerProfile }) => { if (providerProfile === 'groq') { groq += 1; return { ok: false, status: 'PROVIDER_UNAVAILABLE', errors: ['profile groq is not defined in the admitted settings'] }; } return { ok: false, status: 'RATE_LIMITED', errors: ['429'] }; }, rateLimitRounds: 1 });
  assert.equal(groq, 1);
  assert.equal(out.status, 'RATE_LIMITED');
});

test('feedback reaches every attempt and non-retryable results stop the chain', async () => {
  const got = [];
  const out = await runFixer({ ...base, feedback: 'tests failed', profiles: ['google', 'groq'], attempt: async (a) => { got.push(a.feedback); return { ok: false, status: 'NEEDS_HUMAN', errors: ['x'] }; } });
  assert.deepEqual(got, ['tests failed']);
  assert.equal(out.status, 'NEEDS_HUMAN');
});

test('profiles and failure classification', () => {
  assert.deepEqual(resolveProfiles({ FIXER_PROFILES: 'google, groq' }), ['google', 'groq']);
  assert.deepEqual(resolveProfiles({}), ['google', 'google-2', 'groq']);
  assert.equal(classifyProviderFailure('429 Too Many Requests'), 'RATE_LIMITED');
  assert.equal(classifyProviderFailure('profile x is not defined in the admitted settings'), 'PROVIDER_UNAVAILABLE');
  assert.equal(classifyProviderFailure('syntax error'), null);
});

import { envForProfile } from '../run-fixer.js';
import { buildProviders } from '../src/llm/router.js';

test('each part uses its own Gemini key and Tirion never borrows the shared ones', () => {
  const g1 = envForProfile('google', { TIRION_GEMINI_KEY: 'T1', GEMINI_API_KEY: 'shared', GEMINI_API_KEY_2: 'shared2' });
  assert.equal(g1.TIRION_GEMINI_KEY, 'T1'); assert.equal(g1.GEMINI_API_KEY, 'T1');
  const g2 = envForProfile('google-2', { TIRION_GEMINI_KEY_2: 'T2', TIRION_GEMINI_KEY: 'T1', GEMINI_API_KEY_2: 'shared2' });
  assert.equal(g2.TIRION_GEMINI_KEY_2, 'T2'); assert.equal(g2.GEMINI_API_KEY, 'T2'); assert.equal(g2.TIRION_GEMINI_KEY, '');
  const none = envForProfile('google', { GEMINI_API_KEY: 'shared' });
  assert.equal(none.GEMINI_API_KEY, ''); assert.equal(none.TIRION_GEMINI_KEY, '');
  assert.equal(envForProfile('groq', { GROQ_API_KEY: 'g' }).TIRION_GROQ_KEY, 'g');
  const env = { GEMINI_API_KEY: 'shared', ANALYZER_PICKER_GEMINI_KEY: 'pick', ANALYZER_DECISION_GEMINI_KEY_2: 'dec2' };
  assert.equal(buildProviders(env, { prefix: 'ANALYZER_PICKER' }).find((p) => p.name === 'gemini').apiKey, 'pick');
  assert.equal(buildProviders(env, { prefix: 'ANALYZER_ANALYSIS' }).find((p) => p.name === 'gemini').apiKey, 'shared');
  assert.equal(buildProviders(env, { prefix: 'ANALYZER_DECISION' }).find((p) => p.name === 'gemini-2').apiKey, 'dec2');
});
