import fs from 'node:fs/promises';
import path from 'node:path';
import { run as defaultRun, tail } from './exec.js';

const JS_EXT = new Set(['.js', '.mjs', '.cjs']);
const DEFAULT_NPM_TEST = /no test specified/i;

export function pathOf(file) {
  return typeof file === 'string' ? file : file?.path;
}

/** Test runners print totals differently; support node:test (TAP) and Jest-style lines. */
export function parseTestCounts(output) {
  const text = String(output ?? '');

  const tap = (name) => {
    const m = text.match(new RegExp(`^#\\s*${name}\\s+(\\d+)`, 'm'));
    return m ? Number(m[1]) : undefined;
  };
  const pass = tap('pass');
  const fail = tap('fail');
  if (pass !== undefined || fail !== undefined) {
    return { passed: pass ?? 0, failed: fail ?? 0, skipped: tap('skipped') ?? 0 };
  }

  const jest = text.match(/^Tests:[ \t]+(\S.*)$/m);
  if (jest) {
    const n = (label) => {
      const m = jest[1].match(new RegExp(`(\\d+)\\s+${label}`));
      return m ? Number(m[1]) : 0;
    };
    return { passed: n('passed'), failed: n('failed'), skipped: n('skipped') };
  }
  return undefined;
}

async function detectTestCommand(worktreePath, configured) {
  if (Array.isArray(configured) && configured.length > 0) return configured;
  try {
    const pkg = JSON.parse(await fs.readFile(path.join(worktreePath, 'package.json'), 'utf8'));
    const script = pkg?.scripts?.test;
    if (typeof script === 'string' && script.trim() && !DEFAULT_NPM_TEST.test(script)) {
      return ['npm', 'test'];
    }
  } catch {
    // No package.json, or unreadable: there is simply no test command to run.
  }
  return null;
}

async function checkSyntax(worktreePath, rel, run) {
  const full = path.join(worktreePath, rel);
  let source;
  try {
    source = await fs.readFile(full, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return { rel, skipped: true }; // deleted file
    return { rel, ok: false, message: err.message };
  }

  const ext = path.extname(rel).toLowerCase();

  if (ext === '.json') {
    try {
      JSON.parse(source);
      return { rel, ok: true };
    } catch (err) {
      return { rel, ok: false, message: `Invalid JSON: ${err.message}` };
    }
  }

  if (JS_EXT.has(ext)) {
    let r = await run(process.execPath, ['--check', full], { cwd: worktreePath, timeoutMs: 30_000 });
    if (r.code !== 0 && /import statement|Unexpected token 'export'|import\.meta/.test(r.stderr ?? '')) {
      // Browser code is often an ES module even in a folder without "type": "module".
      r = await run(process.execPath, ['--input-type=module', '--check'], {
        cwd: worktreePath, timeoutMs: 30_000, input: source
      });
    }
    if (r.code === 0) return { rel, ok: true };
    return { rel, ok: false, message: tail(r.stderr || r.error || 'syntax check failed', 8) };
  }

  return { rel, skipped: true };
}

/**
 * Checks a patch without ever editing code.
 * Returns { status, summary, feedback?, tests?, checks[] } where status is one of
 * passed | failed | unavailable. Nothing is inferred: tests are only reported when a test
 * command really ran and its counts could be read.
 */
export async function runVerifier({ worktreePath, changedFiles, config, run = defaultRun }) {
  const v = config.verify ?? {};
  const files = (changedFiles ?? []).map(pathOf).filter(Boolean);
  const checks = [];

  if (files.length === 0) {
    return { status: 'failed', summary: 'The patch changed no files.', feedback: 'Your patch changed no files. Make the change the issue asks for.', checks };
  }

  const max = v.maxChangedFiles ?? 10;
  if (files.length > max) {
    return {
      status: 'failed',
      summary: `The patch changed ${files.length} files (limit ${max}).`,
      feedback: `You changed ${files.length} files but the limit is ${max}. Make a smaller, focused change.`,
      checks
    };
  }

  const blocked = (v.blockedPaths ?? []).map((p) => new RegExp(p));
  const hit = files.find((f) => blocked.some((re) => re.test(f)));
  if (hit) {
    return {
      status: 'failed',
      summary: `The patch touched a protected path: ${hit}.`,
      feedback: `Do not modify ${hit}. It is a protected path.`,
      checks
    };
  }

  // 1. Syntax of changed files.
  const syntaxFailures = [];
  let syntaxChecked = 0;
  for (const rel of files) {
    const r = await checkSyntax(worktreePath, rel, run);
    if (r.skipped) continue;
    syntaxChecked += 1;
    if (!r.ok) syntaxFailures.push(r);
  }
  checks.push({ name: 'syntax', checked: syntaxChecked, failed: syntaxFailures.length });

  if (syntaxFailures.length > 0) {
    const detail = syntaxFailures.map((f) => `${f.rel}: ${f.message}`).join('\n');
    return {
      status: 'failed',
      summary: `Syntax check failed in ${syntaxFailures.length} file(s).`,
      feedback: `Syntax errors in your patch:\n${detail}`,
      checks
    };
  }

  // 2. The project's own tests, if it has any.
  const command = await detectTestCommand(worktreePath, v.testCommand);
  if (!command) {
    return {
      status: 'passed',
      summary: `Syntax OK for ${syntaxChecked} file(s). The project has no test command, so no tests were run.`,
      checks
    };
  }

  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT; // otherwise a nested "node --test" reports nothing when we run inside one
  const [cmd, ...args] = command;
  const r = await run(cmd, args, { cwd: worktreePath, env, timeoutMs: v.testTimeoutMs ?? 300_000 });
  const output = `${r.stdout ?? ''}\n${r.stderr ?? ''}`;
  const tests = parseTestCounts(output);
  checks.push({ name: 'tests', command: command.join(' '), code: r.code });

  if (r.error && r.code === -1) {
    return { status: 'unavailable', summary: `Test command could not start: ${r.error}`, checks };
  }
  if (r.timedOut) {
    return {
      status: 'failed',
      summary: 'Tests timed out.',
      feedback: 'The test command timed out. Check for an infinite loop or a hanging call.',
      tests,
      checks
    };
  }
  if (r.code !== 0 || (tests && tests.failed > 0)) {
    return {
      status: 'failed',
      summary: tests ? `Tests failed (${tests.failed} failing).` : `Test command exited with code ${r.code}.`,
      feedback: `Tests failed. Last output:\n${tail(output, 40)}`,
      tests,
      checks
    };
  }

  return {
    status: 'passed',
    summary: tests
      ? `Syntax OK and ${tests.passed} test(s) passed.`
      : 'Syntax OK and the test command exited 0 (counts could not be read).',
    tests,
    checks
  };
}
