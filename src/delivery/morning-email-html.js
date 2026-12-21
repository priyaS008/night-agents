const COLORS = { good: '#22c55e', warn: '#eab308', bad: '#f87171', muted: '#9ca3af', text: '#e5e7eb' };
const MONO = 'font-family:Consolas,Menlo,monospace;font-size:12px;';
const MAX_EVENTS = 30;

const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ENTITIES[c]);

function clock(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'time not recorded';
  const time = date.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' });
  return `${time} IST`;
}

function duration(snapshot) {
  const ms = Date.parse(snapshot.finishedAt) - Date.parse(snapshot.startedAt);
  if (!Number.isFinite(ms)) return 'not recorded';
  const minutes = Math.floor(ms / 60000);
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

const line = (text, color = COLORS.text) =>
  `<p style="margin:6px 0;color:${color};">&#9642; ${text}</p>`;

const heading = text =>
  `<p style="${MONO}margin:22px 0 8px;color:${COLORS.warn};letter-spacing:1px;">${text}</p>`;

function checkColor(status) {
  if (status === 'passed') return COLORS.good;
  if (status === 'failed') return COLORS.bad;
  return COLORS.warn;
}

function step(label, status) {
  const value = status ?? 'not recorded';
  return `${label}: <span style="color:${checkColor(value)};">${esc(value.replaceAll('_', ' '))}</span>`;
}

function prLink(pr) {
  if (!pr?.url?.startsWith('https://github.com/')) return 'Pull request: none recorded';
  const kind = pr.draft ? 'Draft PR' : 'PR';
  return `<a href="${esc(pr.url)}" style="color:${COLORS.warn};">${kind} #${esc(pr.number)}: review it</a>`;
}

function taskBlock(task) {
  const attempts = task.modelAttempts?.length;
  const chain = [
    `Result: ${esc(task.status.replaceAll('_', ' '))}${attempts ? `, Tirion fixer model attempts: ${attempts}` : ''}`,
    step('Tests and verify', task.verification?.status),
    step('SonarQube', task.sonar?.qualityGate),
    prLink(task.pullRequest)
  ].join(' &rarr; ');
  const error = task.error ? line(esc(task.error.message), COLORS.bad) : '';
  return `<div style="margin:0 0 14px;"><p style="margin:0;color:${COLORS.text};"><b>Issue #${esc(task.issueNumber)}: ${esc(task.title)}</b></p>
<p style="${MONO}margin:4px 0;color:${COLORS.muted};">${chain}</p>${error}</div>`;
}

function sonarSummary(tasks) {
  const count = status => tasks.filter(t => t.sonar?.qualityGate === status).length;
  const passed = count('passed');
  const failed = count('failed');
  if (tasks.length && passed === tasks.length) return line('SonarQube quality gate: Passed', COLORS.good);
  if (failed) return line(`SonarQube quality gate: failed on ${failed} of ${tasks.length}`, COLORS.bad);
  return line(`SonarQube quality gate: passed on ${passed} of ${tasks.length}`, COLORS.warn);
}

function eventList(events, empty) {
  if (!events.length) return line(empty, COLORS.muted);
  return events
    .map(e => `<p style="${MONO}margin:3px 0;color:${COLORS.muted};">${clock(e.timestamp)} [${esc(e.agent)}] ${esc(e.event)} &rarr; ${esc(e.status)}</p>`)
    .join('');
}

/** Builds the HTML morning email. Shows only what the snapshot records. */
export function buildEmailHtml(snapshot) {
  const tasks = snapshot.tasks ?? [];
  const events = snapshot.events ?? [];
  const count = status => tasks.filter(t => t.status === status).length;
  const prs = tasks.filter(t => t.pullRequest?.url).length;
  const needs = count('needs_human') + count('failed');
  const recovery = events.filter(e => /resume|recover|restart|crash|interrupt/i.test(e.event));

  return `<div style="background:#0b0b16;padding:16px;font-family:Arial,sans-serif;font-size:14px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:640px;margin:0 auto;background:#12111c;border:1px solid #2a2838;"><tr><td style="padding:20px;">
<p style="${MONO}margin:0 0 14px;color:${COLORS.warn};">&#9728; MORNING REPORT &middot; ${clock(snapshot.finishedAt)}</p>
<p style="margin:0 0 10px;color:${COLORS.text};font-size:18px;"><b>Good morning. Here is what happened while you were away:</b></p>
<p style="${MONO}color:${COLORS.muted};">${esc(snapshot.repository?.fullName)} &middot; ran ${duration(snapshot)} &middot; status: ${esc(snapshot.status)}<br>run ${esc(snapshot.runId)}</p>
${line(`${tasks.length} issues worked on: ${count('completed')} completed, ${count('failed')} failed`)}
${sonarSummary(tasks)}
${line(`Needs you: ${needs} issue(s) to check, ${prs} pull request(s) to review`, COLORS.warn)}
${heading('EACH ISSUE')}
${tasks.map(taskBlock).join('') || line('No issues were processed.', COLORS.muted)}
${heading('STOPS AND RECOVERY')}
${eventList(recovery.slice(-MAX_EVENTS), 'No stop or recovery events recorded.')}
${heading(`TIMELINE (last ${Math.min(events.length, MAX_EVENTS)} of ${events.length} events)`)}
${eventList(events.slice(-MAX_EVENTS), 'No events recorded.')}
<p style="color:${COLORS.muted};margin:22px 0 0;">Nothing is merged automatically. Check every diff before merging.</p>
</td></tr></table></div>`;
}
