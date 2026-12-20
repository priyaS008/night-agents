import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeDecision } from '../src/fixer/from-analyzing.js';
import { validateDecisionPayload } from '../src/fixer/decision-contract.js';
import { runFixer } from '../run-fixer.js';

// Real shape returned by analyze() for Issue #1 (otherIssues are objects).
const analyzed = {
  issueNumber: 1, chosen: 'B', problem: 'Shorts still appear', suggestedFix: 'Filter isShort(v)',
  otherIssues: [{ description: 'Typo theme-olor', location: 'app/index.html' },
                { codeSnippet: '<meta>', issue: 'color-sheme typo' }],
  allowedFiles: ['app/app.js'], action: 'fix'
};

test('raw analyze() output is rejected by the contract', () => {
  assert.equal(validateDecisionPayload(analyzed).ok, false);
});

test('normalized analyze() output is accepted', () => {
  const v = validateDecisionPayload(normalizeDecision(analyzed));
  assert.equal(v.ok, true);
  assert.deepEqual(v.decision.otherIssues,
    ['Typo theme-olor (app/index.html)', 'color-sheme typo']);
});

test('runFixer falls back to candidate 2 on rate limit', async () => {
  const calls = [];
  const attempt = async (o) => {
    calls.push(o.providerProfile);
    return o.providerProfile === 'google'
      ? { ok: false, status: 'RATE_LIMITED', errors: ['429'] }
      : { ok: true, status: 'PATCH_READY_FOR_VERIFICATION', changedFiles: [] };
  };
  const r = await runFixer({ decision: analyzed, attempt });
  assert.deepEqual(calls, ['google', 'google-2']);
  assert.equal(r.status, 'PATCH_READY_FOR_VERIFICATION');
});

test('runFixer does not retry on a non-retryable failure', async () => {
  const calls = [];
  const attempt = async (o) => { calls.push(o.providerProfile); return { ok: false, status: 'NEEDS_HUMAN', errors: ['x'] }; };
  await runFixer({ decision: analyzed, attempt });
  assert.deepEqual(calls, ['google']);
});

test('runFixer tries candidate 2 when candidate 1 changes nothing', async () => {
  const calls = [];
  const attempt = async (o) => {
    calls.push(o.providerProfile);
    return o.providerProfile === 'google'
      ? { ok: true, status: 'NO_CHANGE', changedFiles: [] }
      : { ok: true, status: 'PATCH_READY_FOR_VERIFICATION', changedFiles: [] };
  };
  const r = await runFixer({ decision: analyzed, attempt });
  assert.deepEqual(calls, ['google', 'google-2']);
  assert.equal(r.status, 'PATCH_READY_FOR_VERIFICATION');
});

import { envForProfile } from '../run-fixer.js';
test('candidate 2 uses only its own Gemini key, never the shared ones', () => {
  const env = { GEMINI_API_KEY: 'shared', GEMINI_API_KEY_2: 'shared2', TIRION_GEMINI_KEY_2: 'k2' };
  assert.equal(envForProfile('google-2', env).GEMINI_API_KEY, 'k2');
  assert.equal(envForProfile('google', env).GEMINI_API_KEY, '');
  assert.equal(envForProfile('google-2', { GEMINI_API_KEY_2: 'shared2' }).GEMINI_API_KEY, '');
});
