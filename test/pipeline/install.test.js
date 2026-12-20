import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { install } from '../../scripts/install.mjs';

const SOURCE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
// Inside an already-installed project the package README has been renamed, so there is no pristine source to install from.
const skip = fs.existsSync(path.join(SOURCE, 'README.md')) ? false : 'not running from the pipeline source folder';

function fakeProject(extra = {}) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'na-inst-'));
  fs.mkdirSync(path.join(d, 'src/fixer'), { recursive: true });
  fs.mkdirSync(path.join(d, 'test'), { recursive: true });
  fs.writeFileSync(path.join(d, 'src/fixer/index.js'), '// the real fixer\n');
  fs.writeFileSync(path.join(d, 'test/fixer.test.js'), '// fixer test\n');
  fs.writeFileSync(path.join(d, 'package.json'), JSON.stringify({ name: 'night-agents', scripts: { test: 'node --test test/fixer.test.js' }, ...extra }));
  return d;
}

test('install merges files, keeps the Fixer, backs up main.js, patches package.json and .gitignore', { skip }, () => {
  const d = fakeProject();
  fs.writeFileSync(path.join(d, 'src/main.js'), '// my own main\n');
  fs.writeFileSync(path.join(d, '.gitignore'), 'node_modules');
  install({ source: SOURCE, target: d, log: () => {} });

  assert.equal(fs.readFileSync(path.join(d, 'src/fixer/index.js'), 'utf8'), '// the real fixer\n');
  assert.equal(fs.readFileSync(path.join(d, 'test/fixer.test.js'), 'utf8'), '// fixer test\n');
  assert.equal(fs.readFileSync(path.join(d, 'src/main.js.bak'), 'utf8'), '// my own main\n');
  for (const f of ['src/pipeline/runner.js', 'src/reporting/index.js', 'test/pipeline/helpers.js', 'scripts/demo.mjs', 'night-agents.config.example.json', 'PIPELINE_README.md']) {
    assert.ok(fs.existsSync(path.join(d, f)), f);
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(d, 'package.json'), 'utf8'));
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.scripts.test, 'node --test test/fixer.test.js', 'the existing test script must be left alone');
  assert.equal(pkg.scripts['test:pipeline'], 'node scripts/test-pipeline.mjs');
  assert.equal(pkg.scripts.night, 'node src/main.js');
  assert.match(fs.readFileSync(path.join(d, '.gitignore'), 'utf8'), /^node_modules\n\.night-agents\//);
});

test('install is safe to run twice and refuses a folder that is not night-agents', { skip }, () => {
  const d = fakeProject();
  install({ source: SOURCE, target: d, log: () => {} });
  const before = fs.readFileSync(path.join(d, 'package.json'), 'utf8');
  const lines = [];
  install({ source: SOURCE, target: d, log: (m) => lines.push(m) });
  assert.equal(fs.readFileSync(path.join(d, 'package.json'), 'utf8'), before);
  assert.ok(!lines.some((l) => /backed up|updated package/.test(l)), lines.join('\n'));
  assert.throws(() => install({ source: SOURCE, target: os.tmpdir(), log: () => {} }), /does not look like/);
});

test('install repairs a project that an earlier installer switched to "node --test"', { skip }, () => {
  const d = fakeProject();
  const pkgPath = path.join(d, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  pkg.scripts = { test: 'node --test', 'test:previous': 'node --test test/fixer.test.js' };
  fs.writeFileSync(pkgPath, JSON.stringify(pkg));
  install({ source: SOURCE, target: d, log: () => {} });
  const fixed = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  assert.equal(fixed.scripts.test, 'node --test test/fixer.test.js');
  assert.equal(fixed.scripts['test:previous'], undefined);
});
