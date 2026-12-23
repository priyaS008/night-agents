// Merges the pipeline into an existing night-agents project (the current folder).
// Safe to run twice. Files it would overwrite are saved as <name>.bak first.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const OWNED_DIRS = ['src/pipeline', 'src/reporting']; // fully ours: replaced without backup

function sameFile(a, b) {
  if (!fs.existsSync(a) || !fs.existsSync(b)) return false;
  return fs.readFileSync(a).equals(fs.readFileSync(b));
}

function copyFile(from, to, { backup, log, root }) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  if (fs.existsSync(to)) {
    if (sameFile(from, to)) return;
    if (backup) {
      fs.copyFileSync(to, `${to}.bak`);
      log(`  backed up ${path.relative(root, to)} -> ${path.basename(to)}.bak`);
    }
  }
  fs.copyFileSync(from, to);
}

function copyTree(fromDir, toDir, opts) {
  for (const entry of fs.readdirSync(fromDir, { withFileTypes: true })) {
    const from = path.join(fromDir, entry.name);
    const to = path.join(toDir, entry.name);
    if (entry.isDirectory()) copyTree(from, to, opts);
    else copyFile(from, to, opts);
  }
}

export function install({ source, target, log = console.log }) {
  const major = Number(process.versions.node.split('.')[0]);
  if (major < 20) throw new Error(`Node 20 or newer is required (you have ${process.versions.node}).`);

  const pkgPath = path.join(target, 'package.json');
  if (!fs.existsSync(pkgPath) || !fs.existsSync(path.join(target, 'src'))) {
    throw new Error(`${target} does not look like the night-agents folder (no package.json or src). Run this from inside night-agents.`);
  }

  log(`Installing into ${target}`);
  const base = { log, root: target };

  for (const dir of OWNED_DIRS) copyTree(path.join(source, dir), path.join(target, dir), { ...base, backup: false });
  copyFile(path.join(source, 'src/main.js'), path.join(target, 'src/main.js'), { ...base, backup: true });
  copyTree(path.join(source, 'test'), path.join(target, 'test'), { ...base, backup: true });
  copyTree(path.join(source, 'scripts'), path.join(target, 'scripts'), { ...base, backup: true });
  copyFile(path.join(source, 'night-agents.config.example.json'), path.join(target, 'night-agents.config.example.json'), { ...base, backup: true });
  copyFile(path.join(source, 'README.md'), path.join(target, 'PIPELINE_README.md'), { ...base, backup: true });

  // package.json: only the lines the pipeline needs.
  const original = fs.readFileSync(pkgPath, 'utf8');
  const pkg = JSON.parse(original);
  const changes = [];
  if (pkg.type !== 'module') { pkg.type = 'module'; changes.push('type: module'); }
  pkg.scripts ??= {};
  if (pkg.scripts.test && pkg.scripts.test !== 'node --test' && !pkg.scripts['test:previous']) {
    pkg.scripts['test:previous'] = pkg.scripts.test;
  }
  // Earlier versions of this installer replaced "test"; put the original back.
  if (pkg.scripts['test:previous'] && pkg.scripts.test === 'node --test') {
    pkg.scripts.test = pkg.scripts['test:previous'];
    delete pkg.scripts['test:previous'];
    changes.push('restored your original scripts.test');
  }
  const wanted = {
    'test:pipeline': 'node scripts/test-pipeline.mjs',
    night: 'node src/main.js',
    'night:dry': 'node src/main.js --dry-run',
    'night:demo': 'node scripts/demo.mjs',
    'night:check': 'node scripts/check.mjs'
  };
  for (const [k, v] of Object.entries(wanted)) {
    if (pkg.scripts[k] !== v) { pkg.scripts[k] = v; changes.push(`scripts.${k}`); }
  }
  if (!pkg.engines?.node) { pkg.engines = { ...pkg.engines, node: '>=20' }; changes.push('engines.node'); }
  if (changes.length) {
    fs.writeFileSync(`${pkgPath}.bak`, original);
    fs.writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
    log(`  updated package.json (${changes.join(', ')}); old copy saved as package.json.bak`);
  }

  // Keep run data out of git.
  const ignore = path.join(target, '.gitignore');
  const existing = fs.existsSync(ignore) ? fs.readFileSync(ignore, 'utf8') : '';
  const add = ['.night-agents/', 'reports/', 'night-agents.config.json', '*.bak'].filter((l) => !existing.split(/\r?\n/).includes(l));
  if (add.length) {
    fs.appendFileSync(ignore, `${existing && !existing.endsWith('\n') ? '\n' : ''}${add.join('\n')}\n`);
    log(`  added to .gitignore: ${add.join(', ')}`);
  }

  log('\nDone. Next:');
  log('  1. npm run test:pipeline');
  log('  2. copy night-agents.config.example.json to night-agents.config.json and set github.repository');
  log('  3. connect your Fixer (see PIPELINE_README.md)');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    install({ source: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), target: process.cwd() });
  } catch (err) {
    console.error(`Install failed: ${err.message}`);
    process.exitCode = 1;
  }
}
