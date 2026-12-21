#!/usr/bin/env node
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { loadConfig, validateConfig } from './pipeline/config.js';
import { createGitHubClient } from './pipeline/github.js';
import { createStateStore } from './pipeline/state.js';
import { withEventLog } from './pipeline/event-log.js';
import { loadAnalyzer, loadFixer } from './pipeline/plugins.js';
import { runOmegaNight } from './omega/orchestrator.js';
import { deliverMorningReport } from './delivery/morning-delivery.js';
import { watchQueue } from './pipeline/watch.js';
import { createLogger, secretsFromEnv } from './util/logger.js';
import { run } from './pipeline/exec.js';

const HELP = `Night Agents pipeline

Usage: node src/main.js [options]

  --config <file>   JSON config file (default: night-agents.config.json if it exists)
  --issues 1,2      Work only these issue numbers instead of the label queue
  --watch           Keep running: check for new issues every few minutes until stopped
  --interval <min>  Minutes between checks in --watch mode (default 5)
  --max-hours <h>   Stop --watch mode after this many hours (default: run until Ctrl+C)
  --no-resume       Start fresh instead of continuing an unfinished run
  --resume          Continue the last unfinished run (this is already the default)
  --dry-run         Fix and verify, but do not push or open pull requests
  --help            Show this help

An unfinished run is always continued automatically, so killing the process and starting
it again picks up from the last saved step. Every line is also written to runs/.
Secrets come from the environment: GITHUB_TOKEN, SONAR_TOKEN, SONAR_HOST_URL.
`;

function summarize(result, log) {
  const counts = {};
  for (const t of result.snapshot.tasks) counts[t.status] = (counts[t.status] ?? 0) + 1;
  log(`Run ${result.snapshot.runId}: ${result.snapshot.status}  ${JSON.stringify(counts)}`);
  if (result.report?.ok) log(`Report: ${result.report.reportPath}`);
  if (result.crash) log(`Run crashed: ${result.crash.message}. Progress is saved and the next cycle resumes it.`);
  if (result.reportError) log(`Report could not be written: ${result.reportError.message}`);
  const mail = result.morningDelivery?.email;
  if (mail) log(`Morning email: ${mail.status}${mail.error ? ` (${mail.error})` : ''}`);
}

/** Reads and checks --interval and --max-hours. */
function readWatchSettings(values) {
  const intervalMin = values.interval === undefined ? 5 : Number(values.interval);
  const maxHours = values['max-hours'] === undefined ? 0 : Number(values['max-hours']);
  let error;
  if (!Number.isFinite(intervalMin) || intervalMin <= 0) error = '--interval must be a positive number of minutes.';
  else if (!Number.isFinite(maxHours) || maxHours < 0) error = '--max-hours must be zero or a positive number.';
  else if (values.watch && values.issues) error = 'Use either --watch or --issues, not both.';
  return { intervalMin, maxHours, error };
}

/** Sends the single morning email when a watch ends. A delivery problem never changes the exit code. */
async function sendFinalEmail({ config, result, log }) {
  if (!result?.snapshot || config.delivery?.enabled === false) return;
  try {
    const sent = await deliverMorningReport({
      snapshot: result.snapshot,
      reportPath: result.report?.ok ? result.report.reportPath : undefined,
      reportsDir: config.reportsDir
    });
    log(`Morning email: ${sent?.email?.status ?? 'unknown'}`);
  } catch (err) {
    log(`Morning email failed: ${String(err.message).slice(0, 200)}`);
  }
}

export async function main(argv = process.argv.slice(2), { cwd = process.cwd(), env = process.env, log: injectedLog } = {}) {
  const { values } = parseArgs({
    args: argv,
    options: {
      config: { type: 'string' },
      issues: { type: 'string' },
      watch: { type: 'boolean', default: false },
      interval: { type: 'string' },
      'max-hours': { type: 'string' },
      resume: { type: 'boolean', default: false },
      'no-resume': { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
      help: { type: 'boolean', default: false }
    }
  });
  if (values.help) { (injectedLog ?? console.log)(HELP); return 0; }

  const { existsSync } = await import('node:fs');
  // Read secrets from .env next to package.json. Variables already set in the shell win.
  if (env === process.env && existsSync(path.join(cwd, '.env'))) {
    try { process.loadEnvFile(path.join(cwd, '.env')); } catch { /* older Node: set variables in the shell instead */ }
  }
  const configFile = values.config ?? (existsSync(path.join(cwd, 'night-agents.config.json')) ? 'night-agents.config.json' : undefined);
  const config = loadConfig({ file: configFile, env, cwd, overrides: values['dry-run'] ? { pr: { enabled: false } } : {} });

  // Tests inject their own log. A real run logs to the console and to runs/.
  const log = injectedLog ?? createLogger({ dir: config.runsDir, secrets: [config.github.token, config.sonar.token, ...secretsFromEnv(env)] });

  const problems = validateConfig(config);
  if (problems.length) {
    log(`Config problems:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    return 1;
  }

  const watchSettings = readWatchSettings(values);
  if (watchSettings.error) { log(watchSettings.error); return 1; }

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
  const store = withEventLog(createStateStore(config.stateFile), log);
  // Restarting after a crash or a killed process continues where it stopped, unless told not to.
  const resume = !values['no-resume'];

  if (!values.watch) {
    const result = await runOmegaNight({ config, deps, store, issues, resume, log });
    summarize(result, log);
    return result.crash || result.reportError ? 1 : 0;
  }

  // Watch mode: poll the label queue until stopped, so the agents can run unattended for hours.
  // Emails are off per cycle: one morning email is sent when the watch ends.
  const cycleConfig = { ...config, delivery: { ...config.delivery, enabled: false } };
  log(`Log file: ${log.file ?? '(console only)'}`);
  const watched = await watchQueue({
    config,
    github,
    log,
    shouldStop: () => stop,
    intervalMin: watchSettings.intervalMin,
    maxHours: watchSettings.maxHours,
    runCycle: async (todo) => {
      const result = await runOmegaNight({ config: cycleConfig, deps, store, issues: todo, resume, log });
      summarize(result, log);
      return result;
    }
  });

  await sendFinalEmail({ config, result: watched.lastResult, log });
  return watched.exitCode;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => { process.exitCode = code; }, (err) => { console.error(err.message); process.exitCode = 1; });
}