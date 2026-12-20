import { MODEL_OUTCOMES } from '../reporting/index.js';

/** How the Fixer's own statuses translate into report task statuses. */
export const FIXER_STATUS_MAP = Object.freeze({
  PATCH_READY_FOR_VERIFICATION: 'in_progress', // becomes completed only after the gates pass
  NEEDS_HUMAN: 'needs_human',
  FAILED: 'failed',
  TIMED_OUT: 'failed',
  RATE_LIMITED: 'failed',
  REPORT_ONLY: 'skipped'
});

export function mapFixerStatus(status) {
  return FIXER_STATUS_MAP[String(status ?? '').toUpperCase()] ?? 'failed';
}

const OUTCOME_ALIASES = Object.freeze({
  ok: 'success',
  succeeded: 'success',
  timeout: 'failed',
  timed_out: 'failed',
  error: 'failed',
  quota: 'quota_exhausted',
  quota_exceeded: 'quota_exhausted',
  rate_limit: 'rate_limited',
  too_many_requests: 'rate_limited'
});

/** Turns the Fixer's model attempts into the reporter's modelAttempts shape. Never invents a success. */
export function normalizeModelAttempts(attempts, now = new Date()) {
  if (!Array.isArray(attempts)) return [];
  return attempts
    .filter((a) => a && typeof a === 'object')
    .map((a) => {
      const raw = String(a.outcome ?? a.status ?? '').toLowerCase();
      const outcome = MODEL_OUTCOMES.includes(raw) ? raw : OUTCOME_ALIASES[raw] ?? 'failed';
      const when = a.timestamp ? new Date(a.timestamp) : now;
      return {
        provider: String(a.provider ?? 'unknown'),
        model: String(a.model ?? 'unknown'),
        outcome,
        timestamp: (Number.isNaN(when.getTime()) ? now : when).toISOString()
      };
    });
}

export function normalizeChangedFiles(files) {
  return (files ?? [])
    .map((f) => (typeof f === 'string' ? { path: f } : { path: f?.path, ...(f?.status ? { status: String(f.status) } : {}) }))
    .filter((f) => typeof f.path === 'string' && f.path.trim() !== '');
}

/**
 * Converts the pipeline's saved record for one issue into a reporter task.
 * Fields stay absent when there is no evidence for them.
 */
export function toReportTask(rec) {
  const task = {
    taskId: `issue-${rec.issueNumber}`,
    status: rec.status,
    issueNumber: rec.issueNumber,
    title: rec.title || `Issue #${rec.issueNumber}`
  };

  if (rec.decision && typeof rec.decision === 'object') task.decision = rec.decision;

  const files = normalizeChangedFiles(rec.changedFiles);
  if (files.length) task.changedFiles = files;

  if (rec.verification?.status) {
    task.verification = { status: rec.verification.status, ...(rec.verification.summary ? { summary: rec.verification.summary } : {}) };
  }
  if (rec.tests && typeof rec.tests === 'object') task.tests = rec.tests;

  if (rec.sonar?.qualityGate) {
    task.sonar = {
      qualityGate: rec.sonar.qualityGate,
      ...(rec.sonar.dashboardUrl ? { dashboardUrl: rec.sonar.dashboardUrl } : {}),
      ...(rec.sonar.detail ? { detail: rec.sonar.detail } : {})
    };
  }

  if (rec.modelAttempts?.length) task.modelAttempts = rec.modelAttempts;
  if (rec.error?.code && rec.error?.message) task.error = { code: rec.error.code, message: rec.error.message };
  if (rec.pr?.url) task.pullRequest = { number: rec.pr.number, url: rec.pr.url, draft: rec.pr.draft };

  return task;
}

/** Overall run status from the task statuses. */
export function deriveRunStatus(tasks, { interrupted = false } = {}) {
  if (interrupted) return 'interrupted';
  if (tasks.length === 0) return 'completed';
  const done = tasks.filter((t) => t.status === 'completed').length;
  if (done === tasks.length) return 'completed';
  if (done > 0) return 'partial';
  if (tasks.some((t) => t.status === 'needs_human')) return 'needs_human';
  if (tasks.every((t) => t.status === 'skipped')) return 'completed';
  return 'failed';
}

/** Builds a snapshot the reporter accepts from the saved run state. */
export function buildSnapshot(state, { interrupted = false, now = new Date() } = {}) {
  const tasks = Object.values(state.issues).map(toReportTask);
  const reportRunId = state.resumes ? `${state.runId}-resume${state.resumes}` : state.runId;
  return {
    runId: reportRunId,
    repository: { fullName: state.repository },
    startedAt: state.startedAt,
    finishedAt: now.toISOString(),
    status: deriveRunStatus(tasks, { interrupted }),
    tasks,
    events: state.events
  };
}
