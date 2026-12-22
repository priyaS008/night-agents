import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { runSonarGate } from '../../src/pipeline/sonar.js';
import { run as realRun } from '../../src/pipeline/exec.js';
import { baseConfig } from './helpers.js';

const sonarConfig = baseConfig(undefined, {
  sonar: { enabled: true, host: 'http://sonar.local:9000', token: 'squ_supersecrettoken123', projectKey: 'proj-key', scannerCommand: 'sonar-scanner', timeoutMs: 5000 }
});

/** Fake scanner: writes report-task.txt into the -Dsonar.working.directory it was given. */
function fakeScanner({ code = 0, stderr = '', writeReport = true, seen = [] } = {}) {
  return async (cmd, args, opts) => {
    seen.push({ cmd, args, opts });
    if (code === 0 && writeReport) {
      const dir = args.find((a) => a.startsWith('-Dsonar.working.directory=')).split('=')[1];
      await fs.writeFile(path.join(dir, 'report-task.txt'), 'projectKey=proj-key\nceTaskId=TASK1\ndashboardUrl=http://sonar.local:9000/dashboard?id=proj-key\n');
    }
    return { code, stdout: '', stderr, timedOut: false };
  };
}

const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });

function fakeServer({ ceStatuses = ['SUCCESS'], gate, issues } = {}) {
  const calls = [];
  const queue = [...ceStatuses];
  const fetchImpl = async (url, init) => {
    calls.push({ url, auth: init?.headers?.Authorization });
    if (url.includes('/api/ce/task')) return json({ task: { status: queue.length > 1 ? queue.shift() : queue[0], analysisId: 'AN1' } });
    if (url.includes('/api/qualitygates/project_status')) return json({ projectStatus: gate });
    if (url.includes('/api/issues/search')) return json({ issues: issues ?? [] });
    return json({}, 404);
  };
  return { fetchImpl, calls };
}

const call = (over) => runSonarGate({ worktreePath: '/tmp/wt', config: sonarConfig, issueNumber: 1, attemptNo: 1, wait: async () => {}, pollMs: 0, ...over });

test('not configured -> not_run, nothing executed', async () => {
  let ran = false;
  const r = await runSonarGate({ worktreePath: '/x', config: baseConfig(), issueNumber: 1, attemptNo: 1, run: async () => { ran = true; } });
  assert.equal(r.status, 'not_run');
  assert.equal(ran, false);
});

test('quality gate OK -> passed; token goes in env and basic auth, never in args', async () => {
  const seen = [];
  const { fetchImpl, calls } = fakeServer({ ceStatuses: ['PENDING', 'IN_PROGRESS', 'SUCCESS'], gate: { status: 'OK', conditions: [] } });
  const r = await call({ run: fakeScanner({ seen }), fetchImpl });
  assert.equal(r.status, 'passed');
  assert.match(r.dashboardUrl, /dashboard/);
  assert.equal(seen[0].opts.env.SONAR_TOKEN, 'squ_supersecrettoken123');
  assert.ok(!seen[0].args.join(' ').includes('squ_supersecrettoken123'));
  assert.ok(seen[0].args.includes('-Dsonar.scm.disabled=true'));
  assert.ok(seen[0].args.includes('-Dsonar.projectKey=proj-key'));
  assert.equal(calls[0].auth, `Basic ${Buffer.from('squ_supersecrettoken123:').toString('base64')}`);
  assert.equal(calls.filter((c) => c.url.includes('/api/ce/task')).length, 3);
});

test('quality gate ERROR -> failed with conditions and top issues as feedback', async () => {
  const { fetchImpl } = fakeServer({
    gate: { status: 'ERROR', conditions: [{ status: 'ERROR', metricKey: 'new_security_rating', comparator: 'GT', errorThreshold: '1', actualValue: '3' }, { status: 'OK', metricKey: 'x' }] },
    issues: [{ severity: 'CRITICAL', component: 'proj-key:app/app.js', line: 12, message: 'Remove this eval.' }]
  });
  const r = await call({ run: fakeScanner(), fetchImpl });
  assert.equal(r.status, 'failed');
  assert.match(r.feedback, /new_security_rating: actual 3 must be at most 1/);
  assert.match(r.feedback, /CRITICAL app\/app\.js:12 Remove this eval\./);
  assert.doesNotMatch(r.feedback, /metricKey|x:/);
});

test('scanner problems are unavailable (not the patch\'s fault), and secrets are redacted', async () => {
  let r = await call({ run: fakeScanner({ code: 1, stderr: 'ERROR: Not authorized squ_supersecrettoken123' }), fetchImpl: fakeServer().fetchImpl });
  assert.equal(r.status, 'unavailable');
  assert.doesNotMatch(r.detail, /squ_supersecrettoken123/);

  r = await call({ run: async () => ({ code: -1, error: 'spawn sonar-scanner ENOENT', stdout: '', stderr: '' }), fetchImpl: fakeServer().fetchImpl });
  assert.equal(r.status, 'unavailable');
  assert.match(r.detail, /ENOENT/);

  r = await call({ run: async () => ({ code: null, timedOut: true, stdout: '', stderr: '' }), fetchImpl: fakeServer().fetchImpl });
  assert.match(r.detail, /timed out/);

  r = await call({ run: fakeScanner({ writeReport: false }), fetchImpl: fakeServer().fetchImpl });
  assert.match(r.detail, /report-task/);
});

test('server problems and odd gate states are unavailable', async () => {
  let r = await call({ run: fakeScanner(), fetchImpl: fakeServer({ ceStatuses: ['FAILED'] }).fetchImpl });
  assert.equal(r.status, 'unavailable');

  r = await call({ run: fakeScanner(), fetchImpl: fakeServer({ gate: { status: 'NONE' } }).fetchImpl });
  assert.equal(r.status, 'unavailable');
  assert.match(r.detail, /quality gate/i);

  r = await call({ run: fakeScanner(), fetchImpl: async () => json({}, 500) });
  assert.equal(r.status, 'unavailable');

  const never = fakeServer({ ceStatuses: ['IN_PROGRESS'] });
  r = await runSonarGate({ worktreePath: '/x', config: { ...sonarConfig, sonar: { ...sonarConfig.sonar, timeoutMs: 30 } }, issueNumber: 1, attemptNo: 1, run: fakeScanner(), fetchImpl: never.fetchImpl, wait: (ms) => new Promise((res) => setTimeout(res, 20)), pollMs: 1 });
  assert.equal(r.status, 'unavailable');
  assert.match(r.detail, /Timed out/);
});

test('src + test project: real coverage report is passed to the scanner', async () => {
  const wt = await fs.mkdtemp(path.join(os.tmpdir(), 'sonar wt-'));
  try {
    await fs.mkdir(path.join(wt, 'src'));
    await fs.mkdir(path.join(wt, 'test'));
    await fs.writeFile(path.join(wt, 'package.json'), '{"type":"module"}');
    await fs.writeFile(path.join(wt, 'src', 'm.js'), 'export const one = () => 1;\n');
    await fs.writeFile(path.join(wt, 'test', 'm.test.js'), "import test from 'node:test';\nimport { one } from '../src/m.js';\ntest('one', () => one());\n");

    const seen = [];
    let lcov;
    const scanner = fakeScanner({ seen });
    const fake = async (cmd, args, opts) => {
      if (cmd === process.execPath) return realRun(cmd, args, opts);
      const arg = args.find((a) => a.startsWith('-Dsonar.javascript.lcov.reportPaths='));
      lcov = await fs.readFile(arg.slice(arg.indexOf('=') + 1), 'utf8');
      return scanner(cmd, args, opts);
    };
    const r = await call({ worktreePath: wt, run: fake, fetchImpl: fakeServer({ gate: { status: 'OK' } }).fetchImpl });
    assert.equal(r.status, 'passed');
    assert.match(lcov, /SF:src[\\/]m\.js/);
    assert.ok(seen[0].args.includes('-Dsonar.sources=src'));
    assert.ok(seen[0].args.includes('-Dsonar.tests=test'));
  } finally {
    await fs.rm(wt, { recursive: true, force: true });
  }
});

test('project without src or test folders: scans everything, no coverage arguments', async () => {
  const seen = [];
  await call({ run: fakeScanner({ seen }), fetchImpl: fakeServer({ gate: { status: 'OK' } }).fetchImpl });
  assert.equal(seen.length, 1);
  assert.ok(seen[0].args.includes('-Dsonar.sources=.'));
  assert.ok(!seen[0].args.some((a) => /sonar\.tests=|lcov/.test(a)));
});
