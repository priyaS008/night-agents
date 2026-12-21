import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { run as defaultRun, redact, tail } from './exec.js';
import { stripTrailingSlashes } from '../util/common.js';

const defaultWait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function parseReportTask(text) {
  const out = {};
  for (const line of String(text).split('\n')) {
    const i = line.indexOf('=');
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

function describeCondition(c) {
  const wants = c.comparator === 'LT' ? 'at least' : 'at most';
  return `${c.metricKey}: actual ${c.actualValue} must be ${wants} ${c.errorThreshold}`;
}

/**
 * Runs the SonarQube scanner on a worktree and reads the quality gate.
 *
 * Statuses:
 *   not_run      Sonar is not configured.
 *   passed       the quality gate is OK.
 *   failed       the gate is in ERROR: the patch is at fault; feedback goes back to the Fixer.
 *   unavailable  the scanner or server had a problem: that is not the patch's fault,
 *                and it is never treated as a pass.
 */
export async function runSonarGate({
  worktreePath,
  config,
  issueNumber,
  attemptNo,
  run = defaultRun,
  fetchImpl = globalThis.fetch,
  wait = defaultWait,
  pollMs = 2000
}) {
  const sonar = config.sonar ?? {};
  if (!sonar.enabled) return { status: 'not_run', detail: 'SonarQube is not enabled.' };
  const host = stripTrailingSlashes(String(sonar.host));
  const secrets = [sonar.token];
  const unavailable = (detail) => ({ status: 'unavailable', detail: redact(detail, secrets) });

  const timeoutMs = sonar.timeoutMs ?? 600_000;
  const deadline = Date.now() + timeoutMs;

  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), `sonar-i${issueNumber}-a${attemptNo}-`));
  try {
    const args = [
      `-Dsonar.projectKey=${sonar.projectKey}`,
      `-Dsonar.host.url=${host}`,
      '-Dsonar.sources=.',
      '-Dsonar.scm.disabled=true',
      `-Dsonar.working.directory=${workDir}`
    ];
    // SonarQube Cloud needs the organization; a self-hosted server does not.
    if (sonar.organization) args.push(`-Dsonar.organization=${sonar.organization}`);
    // The token goes in the environment, never on the command line.
    const env = { ...process.env, SONAR_TOKEN: sonar.token };

    const scan = await run(sonar.scannerCommand || 'sonar-scanner', args, { cwd: worktreePath, env, timeoutMs });
    if (scan.timedOut) return unavailable(`Scanner timed out after ${timeoutMs} ms.`);
    if (scan.error) return unavailable(`Scanner could not run: ${scan.error}`);
    if (scan.code !== 0) {
      return unavailable(`Scanner exited with code ${scan.code}: ${tail(scan.stderr || scan.stdout, 10)}`);
    }

    let task;
    try {
      task = parseReportTask(await fs.readFile(path.join(workDir, 'report-task.txt'), 'utf8'));
    } catch {
      return unavailable('Scanner finished but wrote no report-task.txt.');
    }
    if (!task.ceTaskId) return unavailable('report-task.txt has no ceTaskId.');

    const headers = { Authorization: `Basic ${Buffer.from(`${sonar.token}:`).toString('base64')}` };
    const api = async (pathAndQuery) => {
      const res = await fetchImpl(`${host}${pathAndQuery}`, { headers });
      if (!res.ok) throw new Error(`SonarQube answered HTTP ${res.status} for ${pathAndQuery.split('?')[0]}`);
      return res.json();
    };

    // Wait for the server to finish processing the analysis.
    let analysisId;
    for (;;) {
      const { task: ce } = await api(`/api/ce/task?id=${encodeURIComponent(task.ceTaskId)}`);
      if (ce?.status === 'SUCCESS') { analysisId = ce.analysisId; break; }
      if (ce?.status === 'FAILED' || ce?.status === 'CANCELED') {
        return unavailable(`SonarQube analysis ${String(ce.status).toLowerCase()}.`);
      }
      if (Date.now() > deadline) return unavailable('Timed out waiting for SonarQube to process the analysis.');
      await wait(pollMs);
    }

    const { projectStatus } = await api(`/api/qualitygates/project_status?analysisId=${encodeURIComponent(analysisId)}`);
    const dashboardUrl = task.dashboardUrl;

    if (projectStatus?.status === 'OK') {
      return { status: 'passed', dashboardUrl, detail: 'Quality gate passed.' };
    }

    if (projectStatus?.status === 'ERROR') {
      const failing = (projectStatus.conditions ?? []).filter((c) => c.status === 'ERROR').map(describeCondition);
      let issueLines = [];
      try {
        const found = await api(
          `/api/issues/search?componentKeys=${encodeURIComponent(sonar.projectKey)}` +
          '&resolved=false&severities=BLOCKER,CRITICAL,MAJOR&ps=10'
        );
        const prefix = `${sonar.projectKey}:`;
        issueLines = (found.issues ?? []).map((i) => {
          const file = String(i.component ?? '').replace(prefix, '');
          return `${i.severity} ${file}${i.line ? `:${i.line}` : ''} ${i.message}`;
        });
      } catch {
        // The gate result alone is enough feedback if the issue list cannot be read.
      }
      const feedback = redact([
        'SonarQube quality gate failed.',
        ...failing,
        ...(issueLines.length ? ['Top issues:', ...issueLines] : [])
      ].join('\n'), secrets);
      return { status: 'failed', dashboardUrl, detail: failing.join('; ') || 'Quality gate failed.', feedback };
    }

    return unavailable(`Unexpected quality gate state: ${projectStatus?.status ?? 'none'}.`);
  } catch (err) {
    return unavailable(err.message);
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}
