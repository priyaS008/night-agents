import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadConfig, validateConfig, DEFAULTS } from '../../src/pipeline/config.js';
import { createStateStore, newRunState, isTerminal } from '../../src/pipeline/state.js';
import { defaultAnalyzer, loadFixer } from '../../src/pipeline/plugins.js';
import { run, redact, needsShell, shellQuote } from '../../src/pipeline/exec.js';
import { main } from '../../src/main.js';

const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'na-cfg-'));

test('config: file, environment secrets and defaults combine; secrets prefer the environment', async () => {
  const d = await tmp();
  await fs.writeFile(path.join(d, 'c.json'), JSON.stringify({ github: { repository: 'a/b', token: 'from-file-1234' }, maxAttempts: 2, sonar: { enabled: true, projectKey: 'k' } }));
  const c = loadConfig({ file: 'c.json', cwd: d, env: { GITHUB_TOKEN: 'ghp_fromenv123456', SONAR_TOKEN: 'sq', SONAR_HOST_URL: 'http://s' } });
  assert.equal(c.github.token, 'ghp_fromenv123456');
  assert.equal(c.maxAttempts, 2);
  assert.equal(c.pr.branchPrefix, 'night-agents/');
  assert.equal(c.sonar.host, 'http://s');
  assert.equal(path.isAbsolute(c.stateFile), true);
  assert.deepEqual(validateConfig(c), []);
  assert.equal(DEFAULTS.pr.markReady, false);
});

test('config: problems are listed together, and a bad file is a clear error', async () => {
  const c = loadConfig({ env: {}, overrides: { maxAttempts: 0, sonar: { enabled: true }, pr: { branchPrefix: 'main' } } });
  const errors = validateConfig(c);
  assert.ok(errors.length >= 5, errors.join('\n'));
  assert.ok(errors.some((e) => /GitHub token/.test(e)));
  assert.ok(errors.some((e) => /branchPrefix/.test(e)));
  const d = await tmp();
  await fs.writeFile(path.join(d, 'bad.json'), '{nope');
  assert.throws(() => loadConfig({ file: 'bad.json', cwd: d }), /not valid JSON/);
  assert.throws(() => loadConfig({ file: 'missing.json', cwd: d }), /Cannot read config/);
});

test('state: atomic save and load, corrupt files are set aside', async () => {
  const d = await tmp();
  const store = createStateStore(path.join(d, 'sub/state.json'));
  assert.equal(await store.load(), null);
  const s = newRunState({ runId: 'x', repository: 'o/r' });
  s.issues[1] = { status: 'completed' };
  await store.save(s);
  assert.deepEqual((await store.load()).issues, { 1: { status: 'completed' } });
  assert.deepEqual((await fs.readdir(path.join(d, 'sub'))).filter((n) => n.endsWith('.tmp')), []);
  await fs.writeFile(path.join(d, 'sub/state.json'), '{broken');
  assert.equal(await store.load(), null);
  assert.equal((await fs.readdir(path.join(d, 'sub'))).some((n) => n.includes('.corrupt-')), true);
  assert.equal(isTerminal({ status: 'in_progress' }), false);
  assert.equal(isTerminal({ status: 'needs_human' }), true);
});

test('exec: run never throws; redact hides tokens', async () => {
  assert.equal((await run(process.execPath, ['-e', 'console.log("hi")'])).stdout.trim(), 'hi');
  assert.equal((await run('no-such-binary-xyz')).code, -1);
  const slow = await run(process.execPath, ['-e', 'setTimeout(()=>{}, 5000)'], { timeoutMs: 100 });
  assert.equal(slow.timedOut, true);
  const out = redact('push https://x:ghp_abcdefghij1234567890@github.com secret=hunter22', ['hunter22']);
  assert.ok(!out.includes('ghp_abc') && !out.includes('hunter22'));
});

test('plugins: default analyzer is deterministic; missing Fixer module gives a clear error', async () => {
  const d = await defaultAnalyzer({ number: 4, title: 'T', body: 'details', labels: ['report-only'] });
  assert.equal(d.action, 'report_only');
  assert.match(d.problem, /^T\. details/);
  await assert.rejects(loadFixer({ fixer: {} }, '.'), /No Fixer configured/);
  const dir = await tmp();
  await fs.writeFile(path.join(dir, 'fx.mjs'), 'export async function runFixer(i){ return { status: "NEEDS_HUMAN", seen: i.attemptNo, hasConfig: !!i.config }; }');
  const fixer = await loadFixer({ fixer: { module: 'fx.mjs', export: 'runFixer' } }, dir);
  assert.deepEqual(await fixer({ attemptNo: 2 }), { status: 'NEEDS_HUMAN', seen: 2, hasConfig: true });
  await assert.rejects(loadFixer({ fixer: { module: 'fx.mjs', export: 'nope' } }, dir), /does not export/);
});

test('main: --help works, and a missing token is reported instead of crashing', async () => {
  const lines = [];
  assert.equal(await main(['--help'], { log: (m) => lines.push(m) }), 0);
  assert.match(lines.join('\n'), /--resume/);
  const out = [];
  const code = await main([], { cwd: await tmp(), env: {}, log: (m) => out.push(m) });
  assert.equal(code, 1);
  assert.match(out.join('\n'), /GitHub token missing/);
});

test('exec on Windows: .exe files run directly even with spaces in the path; .cmd tools use a quoted shell', () => {
  assert.equal(needsShell('C:\\Program Files\\nodejs\\node.exe', 'win32'), false);
  assert.equal(needsShell('git', 'win32'), false);
  assert.equal(needsShell('node', 'win32'), false);
  for (const c of ['npm', 'npx', 'sonar-scanner', 'C:\\tools\\sonar scanner\\bin\\sonar-scanner.bat']) assert.equal(needsShell(c, 'win32'), true, c);
  assert.equal(needsShell('npm', 'linux'), false);
  assert.equal(shellQuote('simple'), 'simple');
  assert.equal(shellQuote('C:\\Users\\Some One\\x'), '"C:\\Users\\Some One\\x"');
  assert.equal(shellQuote('say "hi"'), '"say \\"hi\\""');
  assert.equal(shellQuote(''), '""');
});
