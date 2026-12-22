import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runOmegaNight } from '../src/omega/orchestrator.js';
import { createStateStore } from '../src/pipeline/state.js';

test('omega stage-level execution and restart without calling Fixer twice for verified fix', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'omega-stages-'));
  const config = {
    label: 'agent-ready',
    issueLimit: 5,
    maxAttempts: 3,
    reportsDir: path.join(dir, 'reports'),
    github: { repository: 'o/r', baseBranch: 'main' },
    pr: { enabled: false },
    verify: {},
    sonar: {}
  };

  let fixerCalls = 0;
  const deps = {
    github: {
      listIssues: async () => [{ number: 42, title: 'Fix bug', body: 'fix it' }]
    },
    analyzer: async () => ({ problem: 'bug', action: 'fix' }),
    fixer: async () => {
      fixerCalls += 1;
      return { status: 'PATCH_READY_FOR_VERIFICATION', worktreePath: dir, baseCommit: 'abc', changedFiles: [] };
    },
    verify: async () => ({ status: 'passed', summary: 'all passed' }),
    sonarGate: async () => ({ status: 'passed', detail: 'ok' })
  };

  const store = createStateStore(path.join(dir, 'state.json'));

  // First run stops after the fix is verified, before publishing.
  let stop = false;
  deps.shouldStop = () => stop;
  deps.sonarGate = async () => { stop = true; return { status: 'passed', detail: 'ok' }; };

  const res1 = await runOmegaNight({ config, deps, store, issues: [{ number: 42, title: 'Fix bug' }] });
  assert.equal(res1.state.issues[42].stage, 'fixed_and_verified');
  assert.equal(res1.state.finished, false);
  assert.equal(fixerCalls, 1);

  // Restart from the saved state
  stop = false;
  const loadedStore = createStateStore(path.join(dir, 'state.json'));
  const res2 = await runOmegaNight({ config, deps, store: loadedStore, issues: [{ number: 42, title: 'Fix bug' }], resume: true });
  assert.equal(res2.state.issues[42].status, 'completed');
  assert.equal(res2.state.issues[42].stage, 'published');
  assert.equal(fixerCalls, 1, 'Fixer must not be called again for a verified fix');
});
