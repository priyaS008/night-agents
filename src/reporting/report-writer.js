import {
  mkdir,
  open,
  link,
  unlink,
  readdir,
  stat,
  lstat
} from 'node:fs/promises';

import { createHash, randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { generateMarkdownReport } from './report-generator.js';

const STALE_TEMP_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * Checks whether options are a plain object.
 * @param {unknown} value
 * @returns {boolean}
 */
function isPlainObject(value) {
  if (value === null || typeof value !== 'object') return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * Produces a safe, deterministic filename for a run ID.
 * The hash prevents collisions between similarly sanitized IDs.
 * @param {string} runId
 * @returns {string}
 */
function createReportFilename(runId) {
  const slug = runId
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'run';

  const hash = createHash('sha256')
    .update(runId)
    .digest('hex')
    .slice(0, 12);

  return `run-${slug}-${hash}.md`;
}

/**
 * Removes abandoned temporary files older than 24 hours.
 * Recent temporary files are left untouched to avoid disrupting active writers.
 * @param {string} directory
 * @param {string} filename
 */
async function cleanupStaleTempFiles(directory, filename) {
  const entries = await readdir(directory, { withFileTypes: true });
  const prefix = `.${filename}.`;

  for (const entry of entries) {
    if (
      !entry.isFile() ||
      !entry.name.startsWith(prefix) ||
      !entry.name.endsWith('.tmp')
    ) {
      continue;
    }

    const tempPath = join(directory, entry.name);

    try {
      const details = await stat(tempPath);

      if (Date.now() - details.mtimeMs > STALE_TEMP_AGE_MS) {
        await unlink(tempPath);
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
}

/**
 * Syncs the directory entry after atomic publication.
 * Some filesystems do not support directory fsync; those known cases
 * are tolerated because the report file itself has already been synced.
 * @param {string} directory
 */
async function syncDirectory(directory) {
  let handle;

  try {
    handle = await open(directory, 'r');
    await handle.sync();
  } catch (error) {
    if (!['EINVAL', 'ENOTSUP', 'EISDIR', 'EPERM'].includes(error.code)) {
      throw error;
    }
  } finally {
    await handle?.close();
  }
}

/**
 * Writes a validated execution report to disk.
 *
 * Publication uses a temporary file followed by an atomic hard link.
 * The deterministic run-ID filename prevents duplicate reports on retries
 * and after process restarts.
 *
 * @param {unknown} snapshot
 * @param {{outputDir?: string, generatedAt?: string}} options
 * @returns {Promise<{
 *   created: boolean,
 *   status: 'created' | 'already_exists',
 *   runId: string,
 *   reportPath: string,
 *   generatedAt: string | null
 * }>}
 */
export async function writeMarkdownReport(snapshot, options = {}) {
  if (!isPlainObject(options)) {
    throw new TypeError('options must be a plain object.');
  }

  const outputDir = options.outputDir === undefined
    ? 'reports'
    : options.outputDir;

  if (typeof outputDir !== 'string' || outputDir.trim().length === 0) {
    throw new TypeError('outputDir must be a non-empty string.');
  }

  const generatedAt = options.generatedAt ?? new Date().toISOString();

  // Generate and validate before creating directories or files.
  const markdown = generateMarkdownReport(snapshot, { generatedAt });

  const directory = resolve(outputDir);
  const filename = createReportFilename(snapshot.runId);
  const destination = join(directory, filename);
  const temporaryPath = join(
    directory,
    `.${filename}.${randomUUID()}.tmp`
  );

  await mkdir(directory, { recursive: true });
  await cleanupStaleTempFiles(directory, filename);

  let handle;

  try {
    handle = await open(temporaryPath, 'wx', 0o600);

    await handle.writeFile(markdown, 'utf8');
    await handle.sync();
    await handle.close();
    handle = undefined;

    let created = false;

    try {
      // Hard-link creation is atomic and refuses to overwrite an existing file.
      await link(temporaryPath, destination);
      created = true;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;

      const existing = await lstat(destination);

      if (!existing.isFile()) {
        throw new Error('Existing report destination is not a regular file.');
      }
    }

    if (created) {
      await syncDirectory(directory);
    }

    return {
      created,
      status: created ? 'created' : 'already_exists',
      runId: snapshot.runId,
      reportPath: destination,
      generatedAt: created ? generatedAt : null
    };
  } finally {
    await handle?.close();

    try {
      await unlink(temporaryPath);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
}
