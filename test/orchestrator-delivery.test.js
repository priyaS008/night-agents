import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runOmegaNight } from '../src/omega/orchestrator.js';
import { createStateStore } from '../src/pipeline/state.js';

async function setup(extraDeps = {}, configExtra = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'omega-'));
  const config = { label: 'agent-ready', issueLimit: 5, maxAttempts: 1, reportsDir: path.join(dir, 'reports'), github: { repository: 'o/r', baseBranch: 'main' }, pr: { enabled: false }, verify: {}, sonar: {}, ...configExtra };
  const deps = { github: { listIssues: async () => [] }, analyzer: async () => ({}), fixer: async () => ({}), run: async () => ({}), ...extraDeps };
  return { dir, config, deps, store: createStateStore(path.join(dir, 'state.json')) };
}

test('delivery receives the real snapshot, report path and reports dir; evidence is in the report and result', async () => {
  let args;
  const s = await setup({ deliverMorningReport: async (a) => { args = a; return { runId: a.snapshot.runId, email: { status: 'sent', messageId: '<1>' }, voiceNote: { status: 'skipped' } }; } });
  const out = await runOmegaNight({ config: s.config, deps: s.deps, store: s.store, issues: [] });
  assert.equal(args.snapshot.runId, out.snapshot.runId);
  assert.equal(args.reportPath, out.report.reportPath);
  assert.equal(args.reportsDir, s.config.reportsDir);
  assert.equal(out.morningDelivery.email.status, 'sent');
  assert.equal(out.omega.morningDelivery.email.messageId, '<1>');
  const saved = JSON.parse(await fs.readFile(out.omega.reportPath, 'utf8'));
  assert.equal(saved.morningDelivery.email.status, 'sent');
});

test('a delivery crash cannot discard the NightWatch report or crash Omega', async () => {
  const s = await setup({ deliverMorningReport: async () => { throw new Error('smtp exploded'); } });
  const out = await runOmegaNight({ config: s.config, deps: s.deps, store: s.store, issues: [] });
  assert.equal(out.report.ok, true);
  assert.equal(out.morningDelivery.email.status, 'failed');
  assert.match(out.morningDelivery.email.error, /smtp exploded/);
  await fs.access(out.report.reportPath);
});

test('delivery can be switched off in config', async () => {
  let called = false;
  const s = await setup({ deliverMorningReport: async () => { called = true; return {}; } }, { delivery: { enabled: false } });
  const out = await runOmegaNight({ config: s.config, deps: s.deps, store: s.store, issues: [] });
  assert.equal(called, false);
  assert.equal(out.morningDelivery, null);
});
