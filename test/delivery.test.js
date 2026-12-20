import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { deliverMorningReport } from '../src/delivery/morning-delivery.js';

const snapshot = { runId: 'run-1', status: 'completed', tasks: [] };
const env = { GMAIL_USER: 'a@gmail.com', GMAIL_APP_PASSWORD: 'abcd efgh ijkl mnop', MORNING_REPORT_EMAIL_TO: 'b@x.com' };
const tmp = async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'deliv-'));
  const reportPath = path.join(dir, 'r.md');
  await fs.writeFile(reportPath, '# report');
  return { dir, reportPath };
};
const transport = (sendMail) => () => ({ sendMail });

test('sends once, strips spaces from the app password, records messageId', async () => {
  const { dir, reportPath } = await tmp();
  let auth; let sent = 0;
  const out = await deliverMorningReport({ snapshot, reportPath, reportsDir: dir, env, createTransport: (o) => { auth = o.auth; return { sendMail: async () => { sent += 1; return { messageId: '<m1>', accepted: ['b@x.com'] }; } }; } });
  assert.equal(out.email.status, 'sent');
  assert.equal(out.email.messageId, '<m1>');
  assert.equal(auth.pass, 'abcdefghijklmnop');
  assert.equal(out.voiceNote.status, 'skipped');
  assert.equal(sent, 1);
});

test('same run is never emailed twice', async () => {
  const { dir, reportPath } = await tmp();
  let sent = 0;
  const createTransport = transport(async () => { sent += 1; return { messageId: '<m>', accepted: ['b@x.com'] }; });
  await deliverMorningReport({ snapshot, reportPath, reportsDir: dir, env, createTransport });
  const again = await deliverMorningReport({ snapshot, reportPath, reportsDir: dir, env, createTransport });
  assert.equal(again.email.status, 'already_sent');
  assert.equal(sent, 1);
});

test('a crash mid-send is not resent; a failure can be retried', async () => {
  const { dir, reportPath } = await tmp();
  await fs.mkdir(path.join(dir, 'delivery'), { recursive: true });
  await fs.writeFile(path.join(dir, 'delivery', 'delivery-run-1.json'), JSON.stringify({ runId: 'run-1', email: { status: 'sending' } }));
  let sent = 0;
  const createTransport = transport(async () => { sent += 1; return { messageId: '<m>', accepted: ['b@x.com'] }; });
  const out = await deliverMorningReport({ snapshot, reportPath, reportsDir: dir, env, createTransport });
  assert.equal(out.email.status, 'unconfirmed');
  assert.equal(sent, 0);

  const d2 = (await tmp()).dir;
  const failing = await deliverMorningReport({ snapshot, reportPath, reportsDir: d2, env, createTransport: transport(async () => { throw new Error('Invalid login abcdefghijklmnop'); }) });
  assert.equal(failing.email.status, 'failed');
  assert.ok(!failing.email.error.includes('abcdefghijklmnop'));
  const retry = await deliverMorningReport({ snapshot, reportPath, reportsDir: d2, env, createTransport });
  assert.equal(retry.email.status, 'sent');
});

test('missing Gmail settings are reported honestly, nothing claimed as sent', async () => {
  const { dir, reportPath } = await tmp();
  const out = await deliverMorningReport({ snapshot, reportPath, reportsDir: dir, env: {} });
  assert.equal(out.email.status, 'not_configured');
  assert.match(out.email.error, /GMAIL_USER/);
});

test('rejects an invalid snapshot', async () => {
  await assert.rejects(deliverMorningReport({ snapshot: {}, reportsDir: os.tmpdir() }), TypeError);
});
