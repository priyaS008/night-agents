import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createLogger } from '../src/util/logger.js';

test('logger prints and appends timestamped lines, and hides secrets', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'logger-'));
  const printed = [];
  const now = () => new Date('2026-12-22T01:02:03.000Z');
  const log = createLogger({ dir, secrets: ['supersecret'], now, sink: (l) => printed.push(l) });
  log('hello supersecret');
  log('second line');

  assert.equal(path.basename(log.file), 'night-2026-12-22.log');
  const text = await fs.readFile(log.file, 'utf8');
  assert.equal(text, '2026-12-22T01:02:03.000Z hello ***\n2026-12-22T01:02:03.000Z second line\n');
  assert.equal(printed.length, 2);
});

test('a second logger on the same day appends, so a restart is visible in one file', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'logger-'));
  const now = () => new Date('2026-12-22T05:00:00.000Z');
  createLogger({ dir, now, sink: () => {} })('before restart');
  createLogger({ dir, now, sink: () => {} })('after restart');
  const text = await fs.readFile(path.join(dir, 'night-2026-12-22.log'), 'utf8');
  assert.match(text, /before restart\n.*after restart\n/);
});
