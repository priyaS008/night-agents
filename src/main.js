#!/usr/bin/env node
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { loadConfig, validateConfig } from './pipeline/config.js';
import { createGitHubClient } from './pipeline/github.js';
import { createStateStore } from './pipeline/state.js';
import { loadAnalyzer, loadFixer } from './pipeline/plugins.js';
import { runOmegaNight } from './omega/orchestrator.js';
import { run } from './pipeline/exec.js';

const HELP = `Night Agents pipeline

Usage: node src/main.js [options]

  --config <file>   JSON config file (default: night-agents.config.json if it exists)
  --issues 1,2      Work only these issue numbers instead of the label queue
  --resume          Continue the last unfinished run instead of starting a new one
  --dry-run         Fix and verify, but do not push or open pull requests
  --help            Show this help

Secrets come from the environment: GITHUB_TOKEN, SONAR_TOKEN, SONAR_HOST_URL.
`;

export async function main(argv = process.argv.slice(2), { cwd = process.cwd(), env = process.env, log = console.log } = {}) {
  const { values } = parseArgs({
    args: argv,
    options: {
      config: { type: 'string' },
      issues: { type: 'string' },
      resume: { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
      help: { type: 'boolean', default: false }
    }
  });
  if (values.help) { log(HELP); return 0; }

  const { existsSync } = await import('node:fs');
  // Read secrets from .env next to package.json. Variables already set in the shell win.
  if (env === process.env && existsSync(path.join(cwd, '.env'))) {
    try { process.loadEnvFile(path.join(cwd, '.env')); } catch { /* older Node: set variables in the shell instead */ }
  }
  const configFile = values.config ?? (existsSync(path.join(cwd, 'night-agents.config.json')) ? 'night-agents.config.json' : undefined);
  const config = loadConfig({ file: configFile, env, cwd, overrides: values['dry-run'] ? { pr: { enabled: false } } : {} });

  const problems = validateConfig(config);
  if (problems.length) {
    log(`Config problems:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    return 1;
  }

  const github = createGitHubClient({ token: config.github.token, repository: config.github.repository });
  let issues;
  if (values.issues) {
    const numbers = values.issues.split(',').map((n) => Number(n.trim()));
    if (numbers.some((n) => !Number.isInteger(n) || n <= 0)) { log('--issues must be positive whole numbers, e.g. --issues 1,2'); return 1; }
    issues = [];
    for (const n of numbers) {
      const i = await github.getIssue(n);
      issues.push({ number: i.number, title: i.title, body: i.body ?? '', url: i.html_url, labels: (i.labels ?? []).map((l) => l.name ?? l) });
    }
  }

  // Ctrl+C finishes the current step, writes an "interrupted" report, and keeps the saved progress.
  let stop = false;
  process.once('SIGINT', () => { stop = true; log('Stopping after the current step. Press Ctrl+C again to force quit.'); process.once('SIGINT', () => process.exit(130)); });

  const deps = {
    github,
    run,
    analyzer: await loadAnalyzer(config, cwd),
    fixer: await loadFixer(config, cwd),
    shouldStop: () => stop
  };

  const result = await runOmegaNight({
    config,
    deps,
    store: createStateStore(config.stateFile),
    issues,
    resume: values.resume,
    log
  });

  const counts = {};
  for (const t of result.snapshot.tasks) counts[t.status] = (counts[t.status] ?? 0) + 1;
  log(`Run ${result.snapshot.runId}: ${result.snapshot.status}  ${JSON.stringify(counts)}`);
  if (result.report?.ok) log(`Report: ${result.report.reportPath}`);
  if (result.crash) log(`Run crashed: ${result.crash.message}. Progress is saved; re-run with --resume.`);
  if (result.reportError) log(`Report could not be written: ${result.reportError.message}`);
  const mail = result.morningDelivery?.email;
  if (mail) log(`Morning email: ${mail.status}${mail.error ? ` (${mail.error})` : ''}`);
  return result.crash || result.reportError ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => { process.exitCode = code; }, (err) => { console.error(err.message); process.exitCode = 1; });
}
