import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runOmegaNight } from '../src/omega/orchestrator.js';
import { createStateStore } from '../src/pipeline/state.js';

const PATCH = { status: 'PATCH_READY_FOR_VERIFICATION', worktreePath: '/tmp', baseCommit: 'abc', changedFiles: [] };

async function setup(deps = {}, config = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'omega-recovery-'));
  const calls = { analyzer: 0, fixer: 0 };
  const s = {
    calls,
    config: { label: 'agent-ready', issueLimit: 5, maxAttempts: 3, reportsDir: path.join(dir, 'reports'), github: { repository: 'o/r', baseBranch: 'main' }, pr: { enabled: false }, delivery: { enabled: false }, verify: {}, sonar: {}, ...config },
    deps: {
      github: {},
      analyzer: async () => { calls.analyzer += 1; return { action: 'fix' }; },
      fixer: async () => { calls.fixer += 1; return PATCH; },
      verify: async () => ({ status: 'passed', summary: 'ok' }),
      sonarGate: async () => ({ status: 'passed' }),
      ...deps
    },
    store: createStateStore(path.join(dir, 'state.json'))
  };
  s.night = (numbers = [1], resume = true) => runOmegaNight({ config: s.config, deps: s.deps, store: s.store, resume, issues: numbers.map((number) => ({ number, title: `issue ${number}` })) });
  return s;
}

test('a failed analysis never reaches the Fixer', async () => {
  const s = await setup({ analyzer: async () => { throw new Error('model down'); } });
  const out = await s.night();
  assert.equal(s.calls.fixer, 0);
  assert.equal(out.state.issues[1].status, 'in_progress');
});

test('rate limits do not use up fix attempts', async () => {
  let limited = true;
  const s = await setup({ fixer: async () => (limited ? { status: 'RATE_LIMITED' } : PATCH) }, { maxAttempts: 1 });
  await s.night();
  const second = await s.night();
  assert.equal(second.state.issues[1].status, 'in_progress');
  limited = false;
  const out = await s.night();
  assert.equal(out.state.issues[1].status, 'completed');
});

test('a resumed run leaves finished issues alone', async () => {
  const s = await setup();
  s.deps.analyzer = async (issue) => {
    s.calls.analyzer += 1;
    if (issue.number === 2) throw new Error('model down');
    return { action: 'needs_human' };
  };
  await s.night([1, 2]);
  const before = s.calls.analyzer;
  const out = await s.night([1, 2]);
  assert.equal(out.state.issues[1].status, 'needs_human');
  assert.equal(s.calls.analyzer, before + 1);
  assert.equal(s.calls.fixer, 0);
});

test('a crash in one stage leaves the run unfinished so it can resume', async () => {
  let broken = true;
  const s = await setup({ analyzer: async () => ({ action: 'fix' }), verify: async () => { if (broken) throw new Error('disk full'); return { status: 'passed', summary: 'ok' }; } });
  const first = await s.night([1, 2]);
  assert.equal(first.interrupted, true);
  assert.equal(first.state.finished, false);
  broken = false;
  const out = await s.night([1, 2]);
  assert.equal(out.state.issues[1].status, 'completed');
  assert.equal(out.state.issues[2].status, 'completed');
});

test('a crash before any issue is saved does not mark the run finished', async () => {
  const s = await setup();
  const broken = { number: 1, get title() { throw new Error('bad issue'); } };
  const out = await runOmegaNight({ config: s.config, deps: s.deps, store: s.store, issues: [broken] });
  assert.equal(out.interrupted, true);
  assert.match(String(out.crash?.message), /bad issue|failed/i);
});
