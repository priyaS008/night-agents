import { publishRunReport } from '../reporting/index.js';
import { processIssues } from './pipeline.js';
import { buildSnapshot } from './adapter.js';
import { addEvent, newRunState } from './state.js';

/**
 * One full night: fetch issues, run each through the pipeline, always publish a report.
 *
 * - Progress is saved after every step. With resume=true an unfinished run continues:
 *   issues that already reached a final status are not repeated.
 * - If the run is stopped (shouldStop) or crashes, a report with status "interrupted"
 *   is still written. The resumed run publishes under "<runId>-resumeN" so it never
 *   collides with the earlier report.
 */
export async function runNight({ config, deps, store, issues, resume = false, runId, now = () => new Date() }) {
  let state = resume ? await store.load() : null;
  if (state && !state.finished) {
    state.resumes = (state.resumes ?? 0) + 1;
    addEvent(state, { agent: 'pipeline', event: `resumed run ${state.runId}`, status: 'in_progress', now: now() });
  } else {
    const stamp = now().toISOString().replace(/[-:.]/g, '').replace('T', '-').slice(0, 15);
    state = newRunState({ runId: runId ?? `run-${stamp}`, repository: config.github.repository, now: now() });
    addEvent(state, { agent: 'pipeline', event: 'run started', status: 'in_progress', now: now() });
  }
  const save = () => store.save(state);
  const allDeps = { ...deps, save };
  await save();

  let crash;
  try {
    const todo = issues ?? await deps.github.listIssues({ label: config.label, limit: config.issueLimit });
    await processIssues({ issues: todo, config, deps: allDeps, state });
  } catch (err) {
    crash = err;
    addEvent(state, { agent: 'pipeline', event: `crashed: ${String(err.message).slice(0, 200)}`, status: 'failed', now: now() });
  }

  const stopped = Boolean(deps.shouldStop?.());
  const unfinished = Object.values(state.issues).some((i) => i.status === 'in_progress');
  const interrupted = Boolean(crash) || stopped || unfinished;

  if (!interrupted) {
    state.finished = true;
    state.finishedAt = now().toISOString();
  }
  addEvent(state, {
    agent: 'pipeline',
    event: interrupted ? 'run interrupted' : 'run finished',
    status: interrupted ? 'interrupted' : 'completed',
    now: now()
  });
  await save();

  const snapshot = buildSnapshot(state, { interrupted, now: now() });
  let report;
  let reportError;
  try {
    report = await publishRunReport(snapshot, { outputDir: config.reportsDir });
    if (!report.ok) reportError = new Error(`Report snapshot rejected: ${report.errors.join('; ')}`);
  } catch (err) {
    reportError = err;
  }

  return { state, snapshot, report, reportError, crash, interrupted };
}
