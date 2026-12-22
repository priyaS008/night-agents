import fs from 'node:fs/promises';
import path from 'node:path';
import {
  createOmega,
  defineWorkflow,
  inputStep,
  tool,
  toolStep,
  outputStep
} from '@future-agi/omega-core';

import { deliverMorningReport } from '../delivery/morning-delivery.js';
import { analyzeIssue, fixAndVerifyIssue, publishIssue } from '../pipeline/pipeline.js';
import { runVerifier } from '../pipeline/verifier.js';
import { runSonarGate } from '../pipeline/sonar.js';
import { run as defaultRun } from '../pipeline/exec.js';
import { buildSnapshot } from '../pipeline/adapter.js';
import { addEvent, newRunState } from '../pipeline/state.js';

function safeJson(value) {
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return String(value);
  }
}

/**
 * Omega orchestrates the existing Night Agents runtime.
 * runNight remains responsible for persistent state, recovery,
 * pipeline execution and the NightWatch report.
 */
export async function runOmegaNight({
  config,
  deps,
  store,
  issues: providedIssues,
  resume = false,
  runId,
  log = () => {},
  now = () => new Date()
}) {
  if (!config || !deps || !store) {
    throw new TypeError('config, deps and store are required');
  }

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
  const allDeps = {
    run: defaultRun,
    verify: runVerifier,
    sonarGate: runSonarGate,
    ...deps,
    save
  };

  await save();

  const events = [];
  const startedAt = now().toISOString();

  let todo;
  try {
    todo = providedIssues ?? await allDeps.github.listIssues({ label: config.label, limit: config.issueLimit });
  } catch (err) {
    addEvent(state, { agent: 'pipeline', event: `crashed: ${String(err.message).slice(0, 200)}`, status: 'failed', now: now() });
    await save();
    throw err;
  }

  const analyzeTool = tool({
    name: 'analyze_issues',
    description: 'Analyze all issues in the batch.',
    inputSchema: { type: 'object', properties: { issues: { type: 'array' } }, required: ['issues'], additionalProperties: false },
    execute: async ({ issues }) => {
      for (const issue of issues) {
        if (allDeps.shouldStop?.()) break;
        const rec = state.issues[issue.number];
        if (rec && (rec.status === 'completed' || rec.status === 'skipped' || rec.stage === 'analyzed' || rec.stage === 'fixed_and_verified' || rec.stage === 'published')) {
          continue;
        }
        await analyzeIssue({ issue, config, deps: allDeps, state });
      }
      return safeJson({ status: 'completed' });
    }
  });

  const fixVerifyTool = tool({
    name: 'fix_and_verify_issues',
    description: 'Fix and verify all issues in the batch.',
    inputSchema: { type: 'object', properties: { issues: { type: 'array' } }, required: ['issues'], additionalProperties: false },
    execute: async ({ issues }) => {
      for (const issue of issues) {
        if (allDeps.shouldStop?.()) break;
        const rec = state.issues[issue.number];
        if (!rec || rec.status === 'completed' || rec.status === 'skipped' || rec.status === 'needs_human' || rec.stage === 'fixed_and_verified' || rec.stage === 'published' || (rec.verification && rec.verification.status === 'passed')) {
          continue;
        }
        await fixAndVerifyIssue({ issue, config, deps: allDeps, state });
      }
      return safeJson({ status: 'completed' });
    }
  });

  const publishTool = tool({
    name: 'publish_issues',
    description: 'Publish verified issues in the batch.',
    inputSchema: { type: 'object', properties: { issues: { type: 'array' } }, required: ['issues'], additionalProperties: false },
    execute: async ({ issues }) => {
      for (const issue of issues) {
        if (allDeps.shouldStop?.()) break;
        const rec = state.issues[issue.number];
        if (!rec || rec.status === 'completed' || rec.status === 'skipped' || rec.status === 'needs_human' || rec.stage === 'published') {
          continue;
        }
        if (rec.verification?.status === 'passed' && (rec.sonar?.qualityGate === 'passed' || rec.sonar?.qualityGate === 'not_run' || rec.sonar?.qualityGate === 'unavailable')) {
          await publishIssue({ issue, config, deps: allDeps, state });
        }
      }
      return safeJson({ status: 'completed' });
    }
  });

  const workflow = defineWorkflow({
    id: 'night-agents-execution',
    name: 'Night Agents Execution',
    description: 'Stage-level Omega orchestration of Night Agents.',
    version: '2.0.0',
    steps: [
      inputStep('input'),
      toolStep('analyzer-stage', analyzeTool, { inputFrom: 'input' }),
      toolStep('fix-verify-stage', fixVerifyTool, { inputFrom: 'input' }),
      toolStep('publisher-stage', publishTool, { inputFrom: 'input' }),
      outputStep('output')
    ]
  });

  const app = createOmega({ tools: [analyzeTool, fixVerifyTool, publishTool] });

  let run;
  let thrownError;

  try {
    run = await app.runWorkflow(
      workflow,
      { issues: todo },
      {
        onEvent: event => {
          try {
            events.push(safeJson(event));
          } catch {}
        }
      }
    );
  } catch (error) {
    thrownError = error;
  }

  const stopped = Boolean(allDeps.shouldStop?.());
  const unfinished = Object.values(state.issues).some((i) => i.status === 'in_progress');
  const interrupted = Boolean(thrownError) || stopped || unfinished;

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

  let morningDelivery = null;
  if (snapshot && config.delivery?.enabled !== false) {
    const deliver = allDeps.deliverMorningReport ?? deliverMorningReport;
    try {
      morningDelivery = safeJson(await deliver({
        snapshot,
        reportPath: report?.ok ? report.reportPath : undefined,
        reportsDir: config.reportsDir ?? 'reports'
      }));
    } catch (error) {
      morningDelivery = {
        runId: snapshot.runId ?? null,
        email: { status: 'failed', recipient: null, messageId: null, error: String(error?.message ?? error).slice(0, 300) },
        voiceNote: { status: 'skipped', path: null, error: null }
      };
    }
    log(`Morning delivery: email ${morningDelivery.email?.status ?? 'unknown'}`);
  }

  const endedAt = now().toISOString();

  const omegaReport = {
    reportType: 'omega_execution_report',
    schemaVersion: '1.0.0',
    startedAt,
    endedAt,
    status: thrownError ? 'failed' : run?.status ?? 'unknown',
    workflowId: run?.workflowId ?? 'night-agents-execution',
    runId: run?.id ?? null,
    traceId: run?.traceId ?? null,
    supersteps: run?.supersteps ?? null,
    steps: safeJson(run?.steps ?? []),
    checkpoints: safeJson(run?.checkpoints ?? []),
    events,
    output: safeJson(run?.output ?? null),
    morningDelivery,
    error: thrownError ? { message: String(thrownError.message).slice(0, 1000) } : null
  };

  const reportsDir = path.resolve(config.reportsDir ?? 'reports');
  await fs.mkdir(reportsDir, { recursive: true });

  const reportPath = path.join(
    reportsDir,
    `omega-${run?.id ?? `failed-${Date.now()}`}.json`
  );

  await fs.writeFile(
    reportPath,
    `${JSON.stringify(omegaReport, null, 2)}\n`,
    { encoding: 'utf8', flag: 'wx' }
  );

  log(`Omega workflow: ${omegaReport.status}`);
  log(`Omega execution report: ${reportPath}`);

  if (thrownError) {
    thrownError.omegaReportPath = reportPath;
    throw thrownError;
  }

  return {
    state,
    snapshot,
    report,
    reportError,
    crash: thrownError,
    interrupted,
    morningDelivery,
    omega: { run, report: omegaReport, reportPath, morningDelivery }
  };
}
