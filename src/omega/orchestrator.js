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

import { runNight } from '../pipeline/runner.js';
import { deliverMorningReport } from '../delivery/morning-delivery.js';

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
  issues,
  resume = false,
  log = () => {}
}) {
  if (!config || !deps || !store) {
    throw new TypeError('config, deps and store are required');
  }

  const events = [];
  let nightResult;
  const startedAt = new Date().toISOString();

  const nightTool = tool({
    name: 'execute_night_agents',
    description:
      'Run the existing Night Agents pipeline with persistent state, recovery and NightWatch reporting.',
    inputSchema: {
      type: 'object',
      properties: {
        issues: {
          type: 'array',
          items: { type: 'object' }
        },
        useQueue: { type: 'boolean' },
        resume: { type: 'boolean' }
      },
      required: ['issues', 'useQueue', 'resume'],
      additionalProperties: false
    },
    execute: async ({ issues: selectedIssues, useQueue, resume: shouldResume }) => {
      nightResult = await runNight({
        config,
        deps,
        store,
        issues: useQueue ? undefined : selectedIssues,
        resume: shouldResume
      });

      return safeJson({
        snapshot: nightResult.snapshot,
        report: nightResult.report
          ? {
              ok: nightResult.report.ok,
              reportPath: nightResult.report.reportPath
            }
          : null,
        crash: nightResult.crash
          ? { message: nightResult.crash.message }
          : null,
        reportError: nightResult.reportError
          ? { message: nightResult.reportError.message }
          : null
      });
    }
  });

  const workflow = defineWorkflow({
    id: 'night-agents-execution',
    name: 'Night Agents Execution',
    description:
      'Omega orchestration of Night Agents with persistent pipeline execution and evidence reporting.',
    version: '1.0.0',
    steps: [
      inputStep('input'),
      toolStep('night-agents-runtime', nightTool, {
        inputFrom: 'input'
      }),
      outputStep('output')
    ]
  });

  const app = createOmega({ tools: [nightTool] });

  let run;
  let thrownError;

  try {
    run = await app.runWorkflow(
      workflow,
      {
        issues: issues ?? [],
        useQueue: issues === undefined,
        resume: Boolean(resume)
      },
      {
        onEvent: event => {
          try {
            events.push(safeJson(event));
          } catch {
            // Evidence logging must not interrupt the execution.
          }
        }
      }
    );
  } catch (error) {
    thrownError = error;
  }

  // Morning delivery. Runs only when runNight() produced a snapshot, and can never crash Omega
  // or discard the NightWatch report: any error is recorded as evidence instead.
  let morningDelivery = null;
  if (nightResult?.snapshot && config.delivery?.enabled !== false) {
    const deliver = deps.deliverMorningReport ?? deliverMorningReport;
    try {
      morningDelivery = safeJson(await deliver({
        snapshot: nightResult.snapshot,
        reportPath: nightResult.report?.ok ? nightResult.report.reportPath : undefined,
        reportsDir: config.reportsDir ?? 'reports'
      }));
    } catch (error) {
      morningDelivery = {
        runId: nightResult.snapshot.runId ?? null,
        email: { status: 'failed', recipient: null, messageId: null, error: String(error?.message ?? error).slice(0, 300) },
        voiceNote: { status: 'skipped', path: null, error: null }
      };
    }
    log(`Morning delivery: email ${morningDelivery.email?.status ?? 'unknown'}`);
  }

  const endedAt = new Date().toISOString();

  const report = {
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
    error: thrownError
      ? { message: String(thrownError.message).slice(0, 1000) }
      : null
  };

  const reportsDir = path.resolve(config.reportsDir ?? 'reports');
  await fs.mkdir(reportsDir, { recursive: true });

  const reportPath = path.join(
    reportsDir,
    `omega-${run?.id ?? `failed-${Date.now()}`}.json`
  );

  await fs.writeFile(
    reportPath,
    `${JSON.stringify(report, null, 2)}\n`,
    { encoding: 'utf8', flag: 'wx' }
  );

  log(`Omega workflow: ${report.status}`);
  log(`Omega execution report: ${reportPath}`);

  if (thrownError) {
    thrownError.omegaReportPath = reportPath;
    throw thrownError;
  }

  if (!nightResult) {
    throw new Error('Omega finished without returning a Night Agents result.');
  }

  // Preserve the original runNight() return contract for main.js.
  return {
    ...nightResult,
    morningDelivery,
    omega: { run, report, reportPath, morningDelivery }
  };
}
