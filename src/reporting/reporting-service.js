import { validateRunSnapshot } from './report-validator.js';
import { writeMarkdownReport } from './report-writer.js';

/**
 * Publishes a validated execution snapshot as a persistent Markdown report.
 *
 * Invalid snapshots return a structured validation result.
 * Filesystem and operational failures are allowed to propagate so that
 * the calling orchestration layer can apply its retry policy.
 *
 * @param {unknown} snapshot
 * @param {{outputDir?: string, generatedAt?: string}} options
 * @returns {Promise<
 *   | {ok: false, status: 'invalid_snapshot', errors: string[]}
 *   | {
 *       ok: true,
 *       status: 'created' | 'already_exists',
 *       created: boolean,
 *       runId: string,
 *       reportPath: string,
 *       generatedAt: string | null,
 *       errors: []
 *     }
 * >}
 */
export async function publishRunReport(snapshot, options = {}) {
  if (
    options === null ||
    typeof options !== 'object' ||
    Array.isArray(options) ||
    (Object.getPrototypeOf(options) !== Object.prototype &&
      Object.getPrototypeOf(options) !== null)
  ) {
    throw new TypeError('options must be a plain object.');
  }

  const validation = validateRunSnapshot(snapshot);

  if (!validation.ok) {
    return {
      ok: false,
      status: 'invalid_snapshot',
      errors: validation.errors
    };
  }

  const result = await writeMarkdownReport(snapshot, options);

  return {
    ok: true,
    ...result,
    errors: []
  };
}
