import test from 'node:test';
import assert from 'node:assert/strict';
import { createAnalyzer } from '../src/analyzer/index.js';
import { createRouter } from '../src/llm/router.js';

const mk = (script) => {
  const router = createRouter({ providers: [{ name: 'gemini', kind: 'gemini', apiKey: 'k', model: 'm' }, { name: 'groq', kind: 'openai', apiKey: 'k', baseUrl: 'http://x', model: 'm' }], fetchImpl: script, rounds: 1 });
  return createAnalyzer({ getRouter: () => router, listFiles: () => ['a.js', 'b.js', '.env'], readFile: () => 'code', env: { FIXER_REPO_PATH: '/r' } });
};
const reply = (url, obj) => { const t = JSON.stringify(obj); return { ok: true, status: 200, headers: new Headers(), text: async () => JSON.stringify(url.includes('googleapis') ? { candidates: [{ content: { parts: [{ text: t }] } }] } : { choices: [{ message: { content: t } }] }) }; };

test('analyzer returns a fix and never allows files that were not listed', async () => {
  const analyze = mk(async (url, init) => {
    const prompt = init.body;
    if (/Pick the 1 to/.test(prompt)) return reply(url, { files: ['a.js', '.env', 'ghost.js'] });
    if (/Analysis A/.test(prompt)) return reply(url, { chosen: 'B', problem: 'p', suggestedFix: 'do it', otherIssues: [], allowedFiles: ['a.js', 'zzz.js'] });
    return reply(url, { mainProblem: 'p', suggestedFix: 'fix', otherIssues: [] });
  });
  const out = await analyze({ issue: { number: 7, title: 't', body: 'b' } });
  assert.equal(out.action, 'fix');
  assert.deepEqual(out.allowedFiles, ['a.js']);
  assert.equal(out.chosen, 'B');
});

test('analyzer survives a 429 on Gemini by using Groq', async () => {
  const analyze = mk(async (url, init) => {
    if (url.includes('googleapis')) return { ok: false, status: 429, headers: new Headers(), text: async () => 'RESOURCE_EXHAUSTED' };
    if (/Pick the 1 to/.test(init.body)) return reply(url, { files: ['a.js'] });
    if (/Analysis A/.test(init.body)) return reply(url, { chosen: 'A', suggestedFix: 'x' });
    return reply(url, { mainProblem: 'p', suggestedFix: 'fix' });
  });
  const out = await analyze({ issue: { number: 1, title: 't', body: '' } });
  assert.equal(out.action, 'fix');
  assert.ok(out.analysis.failovers.some((f) => f.startsWith('gemini:')));
});

test('analyzer needs a human when every provider fails or the issue is empty', async () => {
  const analyze = mk(async () => ({ ok: false, status: 500, headers: new Headers(), text: async () => 'down' }));
  assert.equal((await analyze({ issue: { number: 1, title: 't' } })).action, 'needs_human');
  assert.equal((await analyze({ issue: { number: 2, title: '', body: '' } })).action, 'needs_human');
});
