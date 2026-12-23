import { validateRunSnapshot, isISODateTime } from './report-validator.js';
import { TASK_STATUSES, CHECK_STATUSES } from './report-schema.js';

/**
 * Escapes text before placing it in Markdown.
 * @param {unknown} value
 * @returns {string}
 */
function escapeText(value) {
  return String(value)
    .replace(/\r?\n/g, '<br>')
    .replace(/\|/g, '\\|')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Formats a value as safe inline code.
 * @param {unknown} value
 * @returns {string}
 */
function inlineCode(value) {
  const text = String(value)
    .replace(/\\/g, '\\\\')
    .replace(/`/g, '\\`')
    .replace(/\r?\n/g, ' ');

  return `\`${text}\``;
}

/**
 * Returns a report timestamp supplied by the caller or the current time.
 * @param {object} options
 * @returns {string}
 */
function getGeneratedAt(options) {
  const generatedAt = options.generatedAt ?? new Date().toISOString();

  if (!isISODateTime(generatedAt)) {
    throw new TypeError('generatedAt must be a valid ISO 8601 date-time.');
  }

  return generatedAt;
}

/**
 * Checkmark icon for a task, run or check status.
 * Missing or unknown evidence never gets a green check.
 * @param {unknown} status
 * @returns {string}
 */
function statusIcon(status) {
  switch (status) {
    case 'passed':
    case 'completed':
    case 'success':
      return '✅';
    case 'failed':
      return '❌';
    case 'needs_human':
    case 'blocked':
      return '⚠️';
    case 'in_progress':
      return '⏳';
    case 'skipped':
      return '⏭️';
    default:
      return '❔';
  }
}

/**
 * Decides one verdict per task from recorded evidence only.
 * Green requires completed status plus passed verification, passed Sonar
 * gate and recorded tests with at least one pass and no failures.
 * @param {object} task
 * @returns {{icon: string, label: string}}
 */
function taskVerdict(task) {
  const failedEvidence =
    task.status === 'failed' ||
    task.verification?.status === 'failed' ||
    task.sonar?.qualityGate === 'failed' ||
    (task.tests?.failed ?? 0) > 0;

  if (failedEvidence) return { icon: '❌', label: 'Failed checks' };
  if (task.status === 'needs_human') return { icon: '⚠️', label: 'Needs human' };
  if (task.status === 'in_progress') return { icon: '⏳', label: 'In progress' };
  if (task.status === 'skipped') return { icon: '⏭️', label: 'Skipped' };

  const ready =
    task.status === 'completed' &&
    task.verification?.status === 'passed' &&
    task.sonar?.qualityGate === 'passed' &&
    (task.tests?.passed ?? 0) > 0;

  return ready
    ? { icon: '✅', label: 'Ready for review' }
    : { icon: '❔', label: 'Evidence missing' };
}

/**
 * Compact test cell for the task board.
 * @param {object|undefined} tests
 * @returns {string}
 */
function testCell(tests) {
  if (tests === undefined) return '❔ Not recorded';
  const part = (key, icon) => `${tests[key] ?? '?'} ${icon}`;
  return `${part('passed', '✅')} / ${part('failed', '❌')} / ${part('skipped', '⏭️')}`;
}

/**
 * Formats a task's test counts without inventing missing values.
 * @param {object|undefined} tests
 * @returns {string}
 */
function formatTestResults(tests) {
  if (tests === undefined) return 'Not recorded';

  return ['passed', 'failed', 'skipped']
    .map((key) => `${key}: ${tests[key] ?? 'Not recorded'}`)
    .join(', ');
}

/**
 * Generates a Markdown section for an individual task.
 * @param {object} task
 * @param {number} index
 * @returns {string[]}
 */
/**
 * Formats a recorded GitHub pull request link without trusting arbitrary URLs.
 * @param {object|undefined} pullRequest
 * @returns {string}
 */
function formatPullRequest(pullRequest) {
  if (!pullRequest || typeof pullRequest !== 'object') return 'Not recorded';

  const number = pullRequest.number;
  const url = pullRequest.url;
  const validUrl = typeof url === 'string' &&
    /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/\d+\/?$/i.test(url);

  if (!Number.isInteger(number) || number <= 0 || !validUrl) {
    return 'Link unavailable (invalid PR metadata)';
  }

  const state = pullRequest.draft === true ? ' — draft' : '';
  return `[#${number}](${url})${state}`;
}

function renderTask(task, index) {
  const verdict = taskVerdict(task);
  const lines = [
    `### ${index + 1}. ${escapeText(task.taskId)}`,
    `- ${verdict.icon} Verdict: **${verdict.label}**`,
    `- ${statusIcon(task.status)} Status: **${escapeText(task.status)}**`,
    `- Issue number: ${task.issueNumber ?? 'Not recorded'}`,
    `- Pull request: ${formatPullRequest(task.pullRequest)}`,
    `- Title: ${task.title === undefined ? 'Not recorded' : escapeText(task.title)}`,
    `- ${statusIcon(task.verification?.status)} Verification: ${task.verification?.status ?? 'Not recorded'}`,
    `- ${task.tests === undefined ? '❔' : (task.tests.failed ?? 0) > 0 ? '❌' : (task.tests.passed ?? 0) > 0 ? '✅' : '❔'} Tests: ${formatTestResults(task.tests)}`,
    `- ${statusIcon(task.sonar?.qualityGate)} Sonar quality gate: ${task.sonar?.qualityGate ?? 'Not recorded'}`
  ];

  if (task.decision !== undefined) {
    lines.push(`- Decision metadata: ${inlineCode(JSON.stringify(task.decision))}`);
  } else {
    lines.push('- Decision metadata: Not recorded');
  }

  lines.push('', '**Changed files:**');

  if (!task.changedFiles || task.changedFiles.length === 0) {
    lines.push('- Not recorded');
  } else {
    for (const file of task.changedFiles) {
      if (typeof file === 'string') {
        lines.push(`- ${inlineCode(file)}`);
      } else {
        const status = file.status === undefined
          ? ''
          : ` — ${escapeText(file.status)}`;

        lines.push(`- ${inlineCode(file.path)}${status}`);
      }
    }
  }

  lines.push('', '**Model attempts:**');

  if (!task.modelAttempts || task.modelAttempts.length === 0) {
    lines.push('- Not recorded');
  } else {
    for (const attempt of task.modelAttempts) {
      lines.push(
        `- ${statusIcon(attempt.outcome)} Provider: ${escapeText(attempt.provider)}; ` +
        `Model: ${escapeText(attempt.model)}; ` +
        `Outcome: **${escapeText(attempt.outcome)}**; ` +
        `Timestamp: ${inlineCode(attempt.timestamp)}`
      );
    }
  }

  if (task.error !== undefined) {
    lines.push(
      '',
      '**Error:**',
      `- Code: ${escapeText(task.error.code)}`,
      `- Message: ${escapeText(task.error.message)}`
    );
  }

  return lines;
}


/**
 * Formats the duration using the recorded start and finish timestamps.
 * @param {object} snapshot
 * @returns {string}
 */
function formatRunDuration(snapshot) {
  if (snapshot.finishedAt === undefined) return 'Not recorded';

  const seconds = Math.floor(
    (Date.parse(snapshot.finishedAt) - Date.parse(snapshot.startedAt)) / 1000
  );
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainingSeconds = seconds % 60;

  return hours > 0
    ? `${hours}h ${minutes}m`
    : minutes > 0
      ? `${minutes}m ${remainingSeconds}s`
      : `${remainingSeconds}s`;
}

/**
 * Creates the concise, evidence-based NightWatch morning handover.
 * @param {object} snapshot
 * @param {string} generatedAt
 * @returns {string[]}
 */
function renderMorningBrief(snapshot, generatedAt) {
  const tasks = snapshot.tasks;
  const count = (status) => tasks.filter((task) => task.status === status).length;
  const verdicts = tasks.map(taskVerdict);

  const hasFailedEvidence = tasks.some((task) =>
    task.status === 'failed' ||
    task.verification?.status === 'failed' ||
    task.sonar?.qualityGate === 'failed' ||
    (task.tests?.failed ?? 0) > 0
  );

  const headlines = {
    completed: '🌙 Night shift complete',
    partial: '🌗 Partial night shift',
    failed: '⚠️ Night shift failed',
    interrupted: '⏸️ Night shift interrupted',
    needs_human: '🙋 Human attention required'
  };

  const headline =
    snapshot.status === 'completed' && hasFailedEvidence
      ? '⚠️ Night shift completed with issues'
      : headlines[snapshot.status] ?? 'Night shift report';

  const lines = [
    '## 🌅 NightWatch — Morning Brief',
    '',
    `> ${headline} · ${escapeText(snapshot.status)}`,
    '',
    '### At a glance',
    `- Repository: ${inlineCode(snapshot.repository.fullName ?? `${snapshot.repository.owner}/${snapshot.repository.name}`)}`,
    `- Run: ${inlineCode(snapshot.runId)}`,
    `- Duration: **${formatRunDuration(snapshot)}**`,
    `- Ready for review: **${verdicts.filter((verdict) => verdict.icon === '✅').length} of ${tasks.length}**`,
    `- Tasks: **${tasks.length} total** · ${count('completed')} completed · ${count('failed')} failed · ${count('needs_human')} need human input · ${count('in_progress')} in progress · ${count('skipped')} skipped`,
    '',
  ];

  lines.push('### Task board', '');

  if (tasks.length === 0) {
    lines.push('No task records were provided.');
  } else {
    lines.push(
      '| | Task | Verdict | Tests | Verify | Sonar | Files | Pull request |',
      '|---|---|---|---|---|---|---|---|'
    );

    tasks.forEach((task, index) => {
      const verdict = verdicts[index];
      const name = task.title === undefined
        ? escapeText(task.taskId)
        : `${escapeText(task.title)} (${escapeText(task.taskId)})`;
      const files = task.changedFiles === undefined
        ? 'Not recorded'
        : String(task.changedFiles.length);

      lines.push(
        `| ${verdict.icon} | ${name} | ${verdict.label} | ${testCell(task.tests)} | ` +
        `${statusIcon(task.verification?.status)} ${escapeText(task.verification?.status ?? 'Not recorded')} | ` +
        `${statusIcon(task.sonar?.qualityGate)} ${escapeText(task.sonar?.qualityGate ?? 'Not recorded')} | ${files} | ${formatPullRequest(task.pullRequest)} |`
      );
    });
  }

  lines.push('', '### What got done', '');

  const completed = tasks.filter((task) => task.status === 'completed');

  if (completed.length === 0) {
    lines.push('No tasks are recorded as completed.');
  } else {
    for (const task of completed) {
      const label = task.title === undefined
        ? inlineCode(task.taskId)
        : `${escapeText(task.title)} (${inlineCode(task.taskId)})`;
      const fileCount = task.changedFiles?.length;
      const fileNote = fileCount === undefined
        ? ''
        : ` · ${fileCount} changed file${fileCount === 1 ? '' : 's'} recorded`;
      lines.push(`- ${label}${fileNote}`);
    }
  }

  const attention = [];

  for (const task of tasks) {
    const label = task.title === undefined
      ? inlineCode(task.taskId)
      : `${escapeText(task.title)} (${inlineCode(task.taskId)})`;

    const add = (reason) => attention.push(`- ${label}: ${reason}`);

    if (task.status === 'failed') add('task failed');
    if (task.status === 'needs_human') add('human action required');
    if (task.status === 'in_progress') add('task remains in progress');

    if (task.verification?.status === undefined) {
      add('verification evidence not recorded');
    } else if (task.verification.status !== 'passed') {
      add(`verification status: ${escapeText(task.verification.status)}`);
    }

    if (task.sonar?.qualityGate === undefined) {
      add('SonarQube quality-gate evidence not recorded');
    } else if (task.sonar.qualityGate !== 'passed') {
      add(`SonarQube quality gate: ${escapeText(task.sonar.qualityGate)}`);
    }

    if (task.tests === undefined) add('test counts not recorded');

    for (const attempt of task.modelAttempts ?? []) {
      if (attempt.outcome !== 'success') {
        add(`model attempt ${escapeText(attempt.provider)}/${escapeText(attempt.model)}: ${escapeText(attempt.outcome)}`);
      }
    }
  }

  lines.push('', '### Needs your attention', '');

  if (attention.length === 0) {
    lines.push('No task-level attention items were identified in the supplied evidence.');
  } else {
    lines.push(...attention);
  }

  lines.push('', '### Quality snapshot', '');

  const testSummary = ['passed', 'failed', 'skipped'].map((key) => {
    const recorded = tasks.filter((task) => task.tests?.[key] !== undefined);
    const total = recorded.reduce((sum, task) => sum + task.tests[key], 0);
    return `${key}: ${recorded.length ? total : 'not recorded'} (${recorded.length}/${tasks.length} tasks recorded)`;
  });

  lines.push(`- Test counts: ${testSummary.join(' · ')}`);

  for (const [label, getStatus] of [
    ['Verification', (task) => task.verification?.status],
    ['SonarQube quality gate', (task) => task.sonar?.qualityGate]
  ]) {
    const recorded = tasks.map(getStatus).filter((status) => status !== undefined);
    const breakdown = CHECK_STATUSES.values
      .map((status) => {
        const amount = recorded.filter((value) => value === status).length;
        return amount ? `${status}: ${amount}` : null;
      })
      .filter(Boolean);

    lines.push(
      `- ${label}: ${recorded.length}/${tasks.length} tasks recorded` +
      (breakdown.length ? ` · ${breakdown.join(' · ')}` : '')
    );
  }

  const notableEvents = (snapshot.events ?? []).filter((event) =>
    ['failed', 'interrupted', 'needs_human', 'resumed', 'recovered'].includes(event.status.toLowerCase()) ||
    /resume|recover|restart|crash|interrupt|fail/i.test(event.event)
  );

  lines.push('', '### Recovery and notable events', '');

  if (notableEvents.length === 0) {
    lines.push(snapshot.events?.length
      ? 'No failure or recovery events were identified in the supplied event records.'
      : 'No execution events were supplied.');
  } else {
    for (const event of notableEvents) {
      lines.push(
        `- ${inlineCode(event.timestamp)} · ${escapeText(event.agent)}: ` +
        `${escapeText(event.event)} — ${escapeText(event.status)}`
      );
    }
  }

  lines.push(
    '',
    `- Report generated at: ${inlineCode(generatedAt)}`,
    '',
    '> Evidence note: this brief reflects only the supplied execution snapshot. Missing evidence is not a pass. No recorded recovery event does not prove that no interruption occurred.'
  );

  return lines;
}

/**
 * Generates an evidence-based Markdown report from a validated run snapshot.
 *
 * This function does not write files, call external services, modify the
 * snapshot, or infer successful outcomes from missing evidence.
 *
 * @param {unknown} snapshot
 * @param {{generatedAt?: string}} options
 * @returns {string}
 * @throws {TypeError} When the snapshot or report timestamp is invalid.
 */
export function generateMarkdownReport(snapshot, options = {}) {
  if (
    options === null ||
    typeof options !== 'object' ||
    Array.isArray(options)
  ) {
    throw new TypeError('options must be an object.');
  }

  const validation = validateRunSnapshot(snapshot);

  if (!validation.ok) {
    throw new TypeError(
      `Cannot generate report from an invalid snapshot:\n- ${validation.errors.join('\n- ')}`
    );
  }

  const generatedAt = getGeneratedAt(options);
  const repository = snapshot.repository.fullName ??
    `${snapshot.repository.owner}/${snapshot.repository.name}`;

  const tasks = snapshot.tasks;
  const lines = [
    '# Night Agents — Execution Report',
    '',
    ...renderMorningBrief(snapshot, generatedAt),
    '',
    '## Detailed execution report',
    '',
    '## Run overview',
    `- Run ID: ${inlineCode(snapshot.runId)}`,
    `- Repository: ${inlineCode(repository)}`,
    `- Run status: **${escapeText(snapshot.status)}**`,
    `- Started at: ${inlineCode(snapshot.startedAt)}`,
    `- Finished at: ${snapshot.finishedAt ? inlineCode(snapshot.finishedAt) : 'Not recorded'}`,
    `- Report generated at: ${inlineCode(generatedAt)}`,
    '',
    '## Task summary',
    `- Total tasks: **${tasks.length}**`
  ];

  for (const status of TASK_STATUSES) {
    const count = tasks.filter((task) => task.status === status).length;
    lines.push(`- ${escapeText(status)}: ${count}`);
  }

  lines.push('', '## Task details', '');

  if (tasks.length === 0) {
    lines.push('No task records were provided.', '');
  } else {
    tasks.forEach((task, index) => {
      lines.push(...renderTask(task, index), '');
    });
  }

  lines.push('## Execution events', '');

  if (!snapshot.events || snapshot.events.length === 0) {
    lines.push('No execution events were recorded.');
  } else {
    for (const event of snapshot.events) {
      lines.push(
        `- ${inlineCode(event.timestamp)} — ` +
        `Agent: ${escapeText(event.agent)}; ` +
        `Event: ${escapeText(event.event)}; ` +
        `Status: **${escapeText(event.status)}**`
      );
    }
  }

  lines.push(
    '',
    '---',
    '',
    '*This report reflects the supplied execution snapshot. ' +
    'Missing evidence is not interpreted as a successful result.*'
  );

  return `${lines.join('\n').trimEnd()}\n`;
}
