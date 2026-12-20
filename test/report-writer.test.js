import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtemp, readFile, readdir, rm, access, mkdir, writeFile, utimes
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import { createHash } from 'node:crypto';
import { writeMarkdownReport } from '../src/reporting/report-writer.js';

const directories = [];

async function createTempDirectory() {
  const directory = await mkdtemp(join(tmpdir(), 'night-report-test-'));
  directories.push(directory);
  return directory;
}

after(async () => {
  await Promise.all(
    directories.map((directory) => rm(directory, { recursive: true, force: true }))
  );
});

function validSnapshot(runId = 'writer-test-001') {
  return {
    runId,
    repository: { owner: 'test-org', name: 'test-repo' },
    startedAt: '2026-12-19T10:00:00Z',
    finishedAt: '2026-12-19T10:10:00Z',
    status: 'completed',
    tasks: [{ taskId: 'task-1', status: 'completed' }]
  };
}

test('creates a Markdown report on disk', async () => {
  const outputDir = await createTempDirectory();

  const result = await writeMarkdownReport(validSnapshot(), {
    outputDir,
    generatedAt: '2026-12-19T11:00:00Z'
  });

  const content = await readFile(result.reportPath, 'utf8');

  assert.equal(result.created, true);
  assert.equal(result.status, 'created');
  assert.match(content, /Night Agents — Execution Report/);
  assert.match(content, /writer-test-001/);
  assert.match(content, /2026-12-19T11:00:00Z/);
});

test('does not create a duplicate report for the same run ID', async () => {
  const outputDir = await createTempDirectory();
  const snapshot = validSnapshot('duplicate-test');

  const first = await writeMarkdownReport(snapshot, {
    outputDir,
    generatedAt: '2026-12-19T11:00:00Z'
  });

  const second = await writeMarkdownReport(snapshot, {
    outputDir,
    generatedAt: '2026-12-19T12:00:00Z'
  });

  assert.equal(first.created, true);
  assert.equal(second.created, false);
  assert.equal(second.status, 'already_exists');
  assert.equal(second.reportPath, first.reportPath);
  assert.equal(second.generatedAt, null);

  const content = await readFile(first.reportPath, 'utf8');
  assert.match(content, /2026-12-19T11:00:00Z/);
  assert.doesNotMatch(content, /2026-12-19T12:00:00Z/);
});

test('allows concurrent retries without duplicate reports', async () => {
  const outputDir = await createTempDirectory();
  const snapshot = validSnapshot('concurrent-test');

  const results = await Promise.all(
    Array.from({ length: 5 }, (_, index) =>
      writeMarkdownReport(snapshot, {
        outputDir,
        generatedAt: `2026-12-19T11:0${index}:00Z`
      })
    )
  );

  assert.equal(results.filter((result) => result.created).length, 1);
  assert.equal(results.filter((result) => !result.created).length, 4);

  const files = (await readdir(outputDir))
    .filter((name) => name.endsWith('.md'));

  assert.equal(files.length, 1);
});

test('rejects invalid snapshots before creating the output directory', async () => {
  const parent = await createTempDirectory();
  const outputDir = join(parent, 'must-not-be-created');

  const snapshot = validSnapshot();
  snapshot.runId = '';

  await assert.rejects(
    writeMarkdownReport(snapshot, { outputDir }),
    /Cannot generate report from an invalid snapshot/
  );

  await assert.rejects(access(outputDir), { code: 'ENOENT' });
});

test('rejects invalid output directory options', async () => {
  await assert.rejects(
    writeMarkdownReport(validSnapshot(), { outputDir: 123 }),
    /outputDir must be a non-empty string/
  );

  await assert.rejects(
    writeMarkdownReport(validSnapshot(), { outputDir: '   ' }),
    /outputDir must be a non-empty string/
  );
});

test('removes stale temporary files but preserves recent ones', async () => {
  const outputDir = await createTempDirectory();
  const snapshot = validSnapshot('cleanup-test');

  const hash = createHash('sha256')
    .update(snapshot.runId)
    .digest('hex')
    .slice(0, 12);

  const filename = `run-cleanup-test-${hash}.md`;
  const stalePath = join(outputDir, `.${filename}.old.tmp`);
  const recentPath = join(outputDir, `.${filename}.recent.tmp`);

  await writeFile(stalePath, 'abandoned temporary data');
  await writeFile(recentPath, 'recent temporary data');

  const oldTime = new Date(Date.now() - 25 * 60 * 60 * 1000);
  await utimes(stalePath, oldTime, oldTime);

  await writeMarkdownReport(snapshot, { outputDir });

  await assert.rejects(access(stalePath), { code: 'ENOENT' });
  await access(recentPath);
});

test('does not replace a non-file report destination', async () => {
  const outputDir = await createTempDirectory();
  const snapshot = validSnapshot('directory-conflict');

  const hash = createHash('sha256')
    .update(snapshot.runId)
    .digest('hex')
    .slice(0, 12);

  const filename = `run-directory-conflict-${hash}.md`;
  const destination = join(outputDir, filename);

  await mkdir(destination);

  await assert.rejects(
    writeMarkdownReport(snapshot, { outputDir }),
    /Existing report destination is not a regular file/
  );

  const entries = await readdir(outputDir);
  assert.ok(entries.includes(filename));
  assert.ok(!entries.some((name) => name.endsWith('.tmp')));
});
