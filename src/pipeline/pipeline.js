import { run as defaultRun } from './exec.js';
import { runVerifier } from './verifier.js';
import { runSonarGate } from './sonar.js';
import { commitAndPush, branchFor, draftPullRequest } from './publisher.js';
import { addEvent, isTerminal } from './state.js';
import { mapFixerStatus, normalizeChangedFiles, normalizeModelAttempts } from './adapter.js';

/**
 * Fixer contract (what deps.fixer must be):
 *   async fixer({ issue, decision, feedback, attemptNo }) =>
 *     { status, worktreePath, baseCommit, changedFiles, attempts, message }
 *   status: PATCH_READY_FOR_VERIFICATION | NEEDS_HUMAN | FAILED | TIMED_OUT | RATE_LIMITED | REPORT_ONLY
 *
 * Analyzer contract (deps.analyzer):
 *   async analyzer(issue) => { problem, action?: 'fix' | 'report_only' | 'needs_human', ... }
 */

const fail = (rec, code, message) => {
  rec.error = { code, message: String(message).slice(0, 500) };
};

// Stages that mean the Fixer has already produced a verified patch.
const AFTER_FIX = new Set(['fixed_and_verified', 'published']);

export async function analyzeIssue({ issue, config, deps, state }) {
  const {
    analyzer, save = async () => {}, now = () => new Date()
  } = deps;

  const rec = (state.issues[issue.number] ??= {
    issueNumber: issue.number, title: issue.title, status: 'in_progress', attempts: 0, modelAttempts: []
  });
  // A restart must never undo finished work.
  if (AFTER_FIX.has(rec.stage)) return rec;
  rec.status = 'in_progress';
  delete rec.error;

  const note = async (agent, event, status) => {
    addEvent(state, { agent, event: `${event} (issue #${issue.number})`, status, now: now() });
    await save();
  };
  const finish = async (status, agent, event) => {
    rec.status = status;
    await note(agent, event, status);
    return rec;
  };

  const retryLater = (agent, event) => {
    rec.retries = (rec.retries ?? 0) + 1;
    const giveUp = rec.retries > (config.maxTransientRetries ?? 12);
    return finish(giveUp ? 'failed' : 'in_progress', agent, giveUp ? `${event}, giving up` : `${event}, will retry`);
  };

  if (!rec.decision) {
    try {
      rec.decision = await analyzer(issue);
    } catch (err) {
      fail(rec, 'analyzer_failed', err.message);
      return retryLater('analyzer', 'analysis failed');
    }
    await note('analyzer', 'problem statement written', 'completed');
  }
  const action = rec.decision?.action ?? 'fix';
  if (action === 'report_only') return finish('skipped', 'analyzer', 'marked report-only');
  if (action === 'needs_human') return finish('needs_human', 'analyzer', 'needs human input');

  rec.stage = 'analyzed';
  await save();
  return rec;
}

export async function fixAndVerifyIssue({ issue, config, deps, state }) {
  const {
    fixer, save = async () => {}, shouldStop = () => false,
    run = defaultRun, verify = runVerifier, sonarGate = runSonarGate, now = () => new Date()
  } = deps;

  const rec = state.issues[issue.number];
  // No 'analyzed' stage means the analysis failed, so there is nothing to fix yet.
  if (!rec || rec.status !== 'in_progress' || rec.stage !== 'analyzed') return rec;

  const note = async (agent, event, status) => {
    addEvent(state, { agent, event: `${event} (issue #${issue.number})`, status, now: now() });
    await save();
  };
  const finish = async (status, agent, event) => {
    rec.status = status;
    await note(agent, event, status);
    return rec;
  };

  const retryLater = (agent, event) => {
    rec.retries = (rec.retries ?? 0) + 1;
    const giveUp = rec.retries > (config.maxTransientRetries ?? 12);
    return finish(giveUp ? 'failed' : 'in_progress', agent, giveUp ? `${event}, giving up` : `${event}, will retry`);
  };

  let feedback = rec.feedback ?? '';
  let attemptNo = rec.attempts || 0;

  for (; attemptNo < config.maxAttempts; ) {
    if (shouldStop()) {
      await note('pipeline', 'stopped before next attempt', 'interrupted');
      rec.attempts = attemptNo;
      rec.feedback = feedback;
      await save();
      return rec;
    }
    attemptNo += 1;
    rec.attempts = attemptNo;

    let fixed;
    try {
      fixed = await fixer({ issue, decision: rec.decision, feedback, attemptNo });
    } catch (err) {
      fail(rec, 'fixer_crashed', err.message);
      return finish('failed', 'fixer', `attempt ${attemptNo} crashed`);
    }
    rec.modelAttempts.push(...normalizeModelAttempts(fixed?.attempts, now()));
    await note('fixer', `attempt ${attemptNo}: ${fixed?.status ?? 'no status'}`, mapFixerStatus(fixed?.status));

    const status = String(fixed?.status ?? '').toUpperCase();
    if (status === 'NEEDS_HUMAN') { fail(rec, 'needs_human', fixed.message ?? 'The Fixer needs human input.'); return finish('needs_human', 'fixer', 'needs human input'); }
    if (status === 'REPORT_ONLY') return finish('skipped', 'fixer', 'report only');
    if (status === 'RATE_LIMITED') { fail(rec, 'rate_limited', fixed.message ?? 'Model rate limit reached.'); rec.attempts = attemptNo - 1; return retryLater('fixer', 'rate limited'); }
    if (status !== 'PATCH_READY_FOR_VERIFICATION') {
      feedback = fixed?.message ? `Your previous attempt ended with ${status || 'no status'}: ${fixed.message}` : `Your previous attempt ended with ${status || 'no status'}. Try again.`;
      rec.feedback = feedback;
      fail(rec, status.toLowerCase() || 'fixer_failed', fixed?.message ?? `Fixer ended with ${status || 'no status'}.`);
      await save();
      continue;
    }

    rec.changedFiles = normalizeChangedFiles(fixed.changedFiles);
    rec.worktreePath = fixed.worktreePath;
    rec.baseCommit = fixed.baseCommit;

    // Verifier.
    const verification = await verify({ worktreePath: fixed.worktreePath, changedFiles: rec.changedFiles, config, run });
    rec.verification = { status: verification.status, summary: verification.summary };
    if (verification.tests) rec.tests = verification.tests; else delete rec.tests;
    await note('verifier', `attempt ${attemptNo}: ${verification.summary}`, verification.status);

    if (verification.status === 'unavailable') {
      fail(rec, 'verifier_unavailable', verification.summary);
      return finish('needs_human', 'verifier', 'could not run checks');
    }
    if (verification.status !== 'passed') {
      feedback = verification.feedback ?? verification.summary;
      rec.feedback = feedback;
      fail(rec, 'verification_failed', verification.summary);
      await save();
      continue;
    }

    // SonarQube.
    const sonar = await sonarGate({ worktreePath: fixed.worktreePath, config, issueNumber: issue.number, attemptNo });
    rec.sonar = { qualityGate: sonar.status, dashboardUrl: sonar.dashboardUrl, detail: sonar.detail };
    await note('sonar', `attempt ${attemptNo}: ${sonar.detail ?? sonar.status}`, sonar.status);
    if (sonar.status === 'failed') {
      feedback = sonar.feedback ?? sonar.detail;
      rec.feedback = feedback;
      fail(rec, 'quality_gate_failed', sonar.detail);
      await save();
      continue;
    }

    delete rec.error;
    delete rec.feedback;
    rec.stage = 'fixed_and_verified';
    await save();
    return rec;
  }

  const last = rec.error?.message ?? 'The checks did not pass.';
  fail(rec, 'max_attempts', `Gave up after ${config.maxAttempts} attempts. Last problem: ${last}`);
  return finish('needs_human', 'pipeline', `gave up after ${config.maxAttempts} attempts`);
}

export async function publishIssue({ issue, config, deps, state }) {
  const {
    github, save = async () => {}, now = () => new Date()
  } = deps;

  const rec = state.issues[issue.number];
  if (!rec || rec.status !== 'in_progress' || rec.stage !== 'fixed_and_verified') return rec;

  const note = async (agent, event, status) => {
    addEvent(state, { agent, event: `${event} (issue #${issue.number})`, status, now: now() });
    await save();
  };
  const finish = async (status, agent, event) => {
    rec.status = status;
    await note(agent, event, status);
    return rec;
  };

  if (!config.pr?.enabled) {
    rec.stage = 'published';
    return finish('completed', 'pipeline', 'patch verified (publishing disabled)');
  }

  const { changedFiles, worktreePath, decision, attempts: attemptNo } = rec;
  const verification = { ...rec.verification, ...(rec.tests ? { tests: rec.tests } : {}) };
  const sonar = { status: rec.sonar?.qualityGate, dashboardUrl: rec.sonar?.dashboardUrl, detail: rec.sonar?.detail };
  try {
    const branch = branchFor(config, issue.number);
    const pushed = await commitAndPush({ run: deps.run ?? defaultRun, config, worktreePath, issue, changedFiles });
    rec.branch = pushed.branch;
    rec.commit = pushed.commit;
    const pr = await draftPullRequest({
      github, config, issue, decision, changedFiles,
      branch, verification, sonar, attemptNo,
      note: sonar?.status === 'passed' ? undefined : '**SonarQube evidence is missing for this patch. A human should check quality before merging.**'
    });
    rec.pr = { number: pr.number, url: pr.url, draft: pr.draft };
    await note('publisher', `draft PR #${pr.number} opened`, 'completed');

    if (config.pr.markReady && sonar?.status === 'passed' && verification?.status === 'passed') {
      const ready = await github.markReady(pr.nodeId);
      rec.pr.draft = ready?.isDraft ?? false;
      await note('publisher', `PR #${pr.number} marked ready`, 'completed');
    }
  } catch (err) {
    fail(rec, 'publish_failed', err.message);
    return finish('failed', 'publisher', 'publishing failed');
  }

  try {
    await github.addLabels?.(issue.number, [config.doneLabel ?? 'agent-done']);
    await github.removeLabel?.(issue.number, config.label);
  } catch (err) {
    await note('publisher', `labels not updated: ${String(err.message).slice(0, 200)}`, 'failed');
  }

  rec.stage = 'published';
  return finish('completed', 'pipeline', 'patch verified and published');
}

/**
 * Runs one issue through: analyze -> fix -> verify -> SonarQube -> publish.
 * A failed check sends its feedback back to the Fixer, up to config.maxAttempts times.
 * The record in state.issues[n] is updated in place and saved after every step.
 */
export async function processIssue({ issue, config, deps, state }) {
  const analyzed = await analyzeIssue({ issue, config, deps, state });
  if (analyzed.status !== 'in_progress' || !analyzed.stage) return analyzed;
  const fixed = await fixAndVerifyIssue({ issue, config, deps, state });
  if (fixed.status !== 'in_progress' || fixed.stage !== 'fixed_and_verified') return fixed;
  return publishIssue({ issue, config, deps, state });
}

/** Convenience used by main.js and tests. Skips issues that already reached a final status. */
export async function processIssues({ issues, config, deps, state }) {
  for (const issue of issues) {
    if (deps.shouldStop?.()) break;
    if (isTerminal(state.issues[issue.number])) continue;
    await processIssue({ issue, config, deps, state });
  }
}
