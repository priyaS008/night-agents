import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runVerifier, parseTestCounts } from '../../src/pipeline/verifier.js';
import { baseConfig } from './helpers.js';

async function dir(files) {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), 'na-ver-'));
  for (const [name, text] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(d, name)), { recursive: true });
    await fs.writeFile(path.join(d, name), text);
  }
  return d;
}
const verify = (worktreePath, changedFiles, config = baseConfig()) => runVerifier({ worktreePath, changedFiles, config });

test('valid JS passes; no test command means tests are not recorded', async () => {
  const d = await dir({ 'app/app.js': 'function a() { return 2; }\n' });
  const r = await verify(d, [{ path: 'app/app.js' }]);
  assert.equal(r.status, 'passed');
  assert.equal(r.tests, undefined);
  assert.match(r.summary, /no tests were run/);
});

test('syntax error fails with the file and message as feedback', async () => {
  const d = await dir({ 'app/app.js': 'function a( { return 2;\n' });
  const r = await verify(d, ['app/app.js']);
  assert.equal(r.status, 'failed');
  assert.match(r.feedback, /app\/app\.js/);
});

test('ES module syntax in a plain folder is accepted', async () => {
  const d = await dir({ 'app/app.js': "import x from './y.js';\nexport const a = x;\n" });
  assert.equal((await verify(d, ['app/app.js'])).status, 'passed');
});

test('invalid JSON fails, deleted files are skipped, HTML is not parsed', async () => {
  const d = await dir({ 'a.json': '{bad', 'index.html': '<p>' });
  assert.equal((await verify(d, ['a.json'])).status, 'failed');
  assert.equal((await verify(d, ['gone.js', 'index.html'])).status, 'passed');
});

test('guards: no files, too many files, protected paths', async () => {
  const d = await dir({});
  assert.equal((await verify(d, [])).status, 'failed');
  const many = Array.from({ length: 11 }, (_, i) => `f${i}.txt`);
  assert.match((await verify(d, many)).summary, /limit 10/);
  const r = await verify(d, ['.env']);
  assert.equal(r.status, 'failed');
  assert.match(r.summary, /protected/);
});

test('test command: counts are read, failures send output back', async () => {
  const d = await dir({
    'app.js': 'x\n'.replace('x', 'const a = 1;'),
    'ok.js': "console.log('# pass 4\\n# fail 0\\n# skipped 1');",
    'bad.js': "console.log('not ok 1 - boom\\n# pass 1\\n# fail 1\\n# skipped 0'); process.exit(1);"
  });
  let r = await verify(d, ['app.js'], baseConfig(undefined, { verify: { testCommand: [process.execPath, 'ok.js'] } }));
  assert.equal(r.status, 'passed');
  assert.deepEqual(r.tests, { passed: 4, failed: 0, skipped: 1 });

  r = await verify(d, ['app.js'], baseConfig(undefined, { verify: { testCommand: [process.execPath, 'bad.js'] } }));
  assert.equal(r.status, 'failed');
  assert.equal(r.tests.failed, 1);
  assert.match(r.feedback, /not ok 1 - boom/);
});

test('a test command that cannot start is unavailable, never a pass', async () => {
  const d = await dir({ 'app.js': 'const a = 1;\n' });
  const r = await verify(d, ['app.js'], baseConfig(undefined, { verify: { testCommand: ['definitely-not-a-command-xyz'] } }));
  assert.equal(r.status, 'unavailable');
});

test('package.json with the default npm placeholder is not treated as a test suite', async () => {
  const d = await dir({ 'app.js': 'const a = 1;\n', 'package.json': JSON.stringify({ scripts: { test: 'echo "Error: no test specified" && exit 1' } }) });
  assert.equal((await verify(d, ['app.js'])).status, 'passed');
});

test('parseTestCounts understands node:test and jest output', () => {
  assert.deepEqual(parseTestCounts('# tests 5\n# pass 4\n# fail 1\n# skipped 0'), { passed: 4, failed: 1, skipped: 0 });
  assert.deepEqual(parseTestCounts('Tests:       1 failed, 2 passed, 3 total'), { passed: 2, failed: 1, skipped: 0 });
  assert.equal(parseTestCounts('nothing here'), undefined);
});
