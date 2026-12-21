import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';

import { oneLine } from '../llm/redact.js';
import { buildEmailHtml } from './morning-email-html.js';

const execFileAsync = promisify(execFile);
const MAX_BODY_CHARS = 200_000;

function buildVoiceScript(snapshot) {
  const tasks = snapshot.tasks ?? [];
  const count = status => tasks.filter(t => t.status === status).length;

  const lines = [
    'Good morning. This is your Night Agents morning report.',
    `Repository: ${snapshot.repository?.fullName ?? 'Not recorded'}.`,
    `Run status: ${snapshot.status}.`,
    `${tasks.length} tasks were processed.`,
    `${count('completed')} completed, ${count('failed')} failed, and ${count('needs_human')} need human attention.`
  ];

  for (const task of tasks) {
    lines.push(
      `Issue ${task.issueNumber ?? 'unknown'}: ${task.title ?? 'Untitled task'}. Status: ${task.status}.`
    );

    if (task.error?.message) lines.push(`Error: ${task.error.message}`);
    if (task.sonar?.qualityGate === 'not_run') {
      lines.push('SonarQube quality gate was not run.');
    }
    if (task.verification?.status === 'unavailable') {
      lines.push('Verification was unavailable.');
    }
  }

  if (count('needs_human') > 0 || count('failed') > 0) {
    lines.push('Human attention is required. Do not merge unverified changes.');
  }

  lines.push('This report reflects recorded evidence only. Have a productive day.');
  return lines.join(' ');
}

function buildEmailSubject(snapshot) {
  return `[Night Agents] Morning Report — ${snapshot.status} — ${snapshot.runId}`;
}

async function readJson(file) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    return { unreadable: true };
  }
}

// Write to a temp file, then rename: a crash can never leave a half-written ledger.
async function writeJsonAtomic(file, value) {
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  await fs.rename(tmp, file);
}

/**
 * Sends the morning report by Gmail (and optionally makes a voice note).
 *
 * Never throws for delivery problems: the result says what really happened.
 * Email is at-most-once per snapshot.runId, tracked in reports/delivery/delivery-<runId>.json:
 *   - already "sent"                 -> not sent again (status "already_sent")
 *   - left in "sending" by a crash   -> not sent again (status "unconfirmed"); delivery is unknown
 *   - failed / not_configured        -> may be retried
 *
 * Environment: MORNING_REPORT_EMAIL_TO, GMAIL_USER, GMAIL_APP_PASSWORD.
 * Voice notes are off unless MORNING_VOICE_NOTE=1 (needs espeak-ng on PATH).
 */
export async function deliverMorningReport({
  snapshot,
  reportPath,
  reportsDir = 'reports',
  env = process.env,
  createTransport,
  now = () => new Date()
}) {
  if (!snapshot?.runId || !Array.isArray(snapshot.tasks)) {
    throw new TypeError('A valid NightWatch snapshot is required.');
  }

  const deliveryDir = path.resolve(reportsDir, 'delivery');
  await fs.mkdir(deliveryDir, { recursive: true });

  const safeId = String(snapshot.runId).replace(/[^A-Za-z0-9._-]/g, '_');
  const voicePath = path.join(deliveryDir, `morning-${safeId}.wav`);
  const deliveryPath = path.join(deliveryDir, `delivery-${safeId}.json`);

  const previous = await readJson(deliveryPath);
  if (previous?.email?.status === 'sent') {
    return {
      ...previous,
      email: { ...previous.email, status: 'already_sent' },
      deliveryPath
    };
  }
  if (previous?.email?.status === 'sending') {
    return {
      ...previous,
      email: {
        ...previous.email,
        status: 'unconfirmed',
        error: 'An earlier attempt stopped while sending, so delivery is unknown. Not sending again, to avoid a duplicate. Delete the delivery file to force a resend.'
      },
      deliveryPath
    };
  }

  const result = {
    runId: snapshot.runId,
    generatedAt: now().toISOString(),
    voiceNote: { status: 'skipped', path: null, error: null },
    email: { status: 'pending', recipient: null, messageId: null, error: null }
  };

  // Voice note: optional, local espeak-ng. Disabled by default.
  if (env.MORNING_VOICE_NOTE === '1') {
    try {
      await execFileAsync('espeak-ng', ['-w', voicePath, buildVoiceScript(snapshot)], { timeout: 120000, maxBuffer: 1024 * 1024 });
      result.voiceNote = { status: 'generated', path: voicePath, error: null };
    } catch (error) {
      result.voiceNote = { status: 'failed', path: null, error: oneLine(error.message, 300) };
    }
  }

  const recipient = (env.MORNING_REPORT_EMAIL_TO || '').trim();
  const user = (env.GMAIL_USER || '').trim();
  const appPassword = (env.GMAIL_APP_PASSWORD || '').replace(/\s/g, '');
  const secrets = [appPassword];

  if (!recipient || !user || !appPassword) {
    const missing = [
      !recipient && 'MORNING_REPORT_EMAIL_TO',
      !user && 'GMAIL_USER',
      !appPassword && 'GMAIL_APP_PASSWORD'
    ].filter(Boolean).join(', ');
    result.email = { status: 'not_configured', recipient: recipient || null, messageId: null, error: `Missing in .env: ${missing}.` };
  } else {
    // Claim the delivery BEFORE sending. If the process dies mid-send, the next run sees "sending"
    // and refuses to send a second copy.
    result.email = { status: 'sending', recipient, messageId: null, error: null };
    await writeJsonAtomic(deliveryPath, result);

    try {
      let reportText = 'The NightWatch report file was not supplied.';
      if (reportPath) {
        reportText = (await fs.readFile(reportPath, 'utf8')).slice(0, MAX_BODY_CHARS);
      }

      const factory = createTransport ?? (await import('nodemailer')).default.createTransport;
      const transporter = factory({
        host: 'smtp.gmail.com',
        port: 465,
        secure: true,
        connectionTimeout: 15_000,
        greetingTimeout: 15_000,
        socketTimeout: 30_000,
        auth: { user, pass: appPassword }
      });

      const attachments = [];
      if (result.voiceNote.status === 'generated') {
        attachments.push({ filename: path.basename(voicePath), path: voicePath, contentType: 'audio/wav' });
      }

      const sent = await transporter.sendMail({
        from: user,
        to: recipient,
        subject: buildEmailSubject(snapshot),
        text: reportText,
        html: buildEmailHtml(snapshot),
        attachments
      });

      const accepted = Array.isArray(sent?.accepted) ? sent.accepted.length : 1;
      if (!accepted) throw new Error('The mail server accepted no recipients.');
      result.email = { status: 'sent', recipient, messageId: sent?.messageId ?? null, error: null };
    } catch (error) {
      result.email = { status: 'failed', recipient, messageId: null, error: oneLine(error?.message, 300, secrets) };
    }
  }

  result.finishedAt = now().toISOString();
  try {
    await writeJsonAtomic(deliveryPath, result);
  } catch (error) {
    result.ledgerError = oneLine(error.message, 200);
  }

  return { ...result, deliveryPath };
}
