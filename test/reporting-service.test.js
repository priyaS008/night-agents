import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, access, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { publishRunReport } from '../src/reporting/reporting-service.js';

const directories = [];

async function createTempDirectory() {
  const directory = await mkdtemp(join(tmpdir(), 'night-service-test-'));
  directories.push(directory);
  return directory;
}

after(async () => {
  await Promise.all(
    directories.map((directory) =>
      rm(directory, { recursive: true, force: true })
    )
  );
});

function validSnapshot(runId = 'service-test-001') {
  return {
    runId,
    repository: { owner: 'test-org', name: 'test-repo' },
    startedAt: '2026-12-19T10:00:00Z',
    finishedAt: '2026-12-19T10:10:00Z',
    status: 'completed',
    tasks: [{ taskId: 'task-1', status: 'completed' }]
  };
}

test('publishes a valid snapshot using one integration function', async () => {
  const outputDir = await createTempDirectory();

  const result = await publishRunReport(validSnapshot(), {
    outputDir,
    generatedAt: '2026-12-19T11:00:00Z'
  });

  assert.equal(result.ok, true);
  assert.equal(result.status, 'created');
  assert.equal(result.created, true);
  assert.equal(result.runId, 'service-test-001');
  assert.deepEqual(result.errors, []);

  const report = await readFile(result.reportPath, 'utf8');
  assert.match(report, /Night Agents — Execution Report/);
});

test('returns structured validation errors for an invalid snapshot', async () => {
  const parent = await createTempDirectory();
  const outputDir = join(parent, 'not-created');

  const snapshot = validSnapshot();
  snapshot.runId = '';

  const result = await publishRunReport(snapshot, { outputDir });

  assert.equal(result.ok, false);
  assert.equal(result.status, 'invalid_snapshot');
  assert.ok(result.errors.length > 0);
  await assert.rejects(access(outputDir), { code: 'ENOENT' });
});

test('returns already_exists for a repeated run ID', async () => {
  const outputDir = await createTempDirectory();
  const snapshot = validSnapshot('service-duplicate');

  const first = await publishRunReport(snapshot, { outputDir });
  const second = await publishRunReport(snapshot, { outputDir });

  assert.equal(first.status, 'created');
  assert.equal(second.status, 'already_exists');
  assert.equal(second.created, false);
  assert.equal(second.reportPath, first.reportPath);
});

test('passes the generated timestamp to the report writer', async () => {
  const outputDir = await createTempDirectory();
  const generatedAt = '2026-12-19T12:00:00Z';

  const result = await publishRunReport(validSnapshot(), {
    outputDir,
    generatedAt
  });

  assert.equal(result.generatedAt, generatedAt);

  const report = await readFile(result.reportPath, 'utf8');
  assert.match(report, new RegExp(generatedAt));
});

test('does not mutate the supplied execution snapshot', async () => {
  const outputDir = await createTempDirectory();
  const snapshot = validSnapshot();
  const original = structuredClone(snapshot);

  await publishRunReport(snapshot, { outputDir });

  assert.deepEqual(snapshot, original);
});

test('rejects invalid service options', async () => {
  await assert.rejects(
    publishRunReport(validSnapshot(), null),
    /options must be a plain object/
  );

  await assert.rejects(
    publishRunReport(validSnapshot(), []),
    /options must be a plain object/
  );
});

test('propagates filesystem errors to the orchestration caller', async () => {
  const parent = await createTempDirectory();
  const filePath = join(parent, 'existing-file');

  await writeFile(filePath, 'not a directory');

  await assert.rejects(
    publishRunReport(validSnapshot(), { outputDir: filePath })
  );
});
