/**
 * @file report-schema.js
 * Execution report schema definitions and status constants for Night Agents / RepoNightGuard.
 */

export const REPORT_SCHEMA_VERSION = '1.0.0';

/**
 * Creates an immutable enum object supporting property access, .values, .includes(), and iteration.
 * @template {Record<string, string>} T
 * @param {T} map
 * @returns {Readonly<T> & { readonly values: readonly string[], includes(val: unknown): boolean, [Symbol.iterator](): Generator<string> }}
 */
function createStatusEnum(map) {
  const values = Object.freeze(Object.values(map));
  const enumObj = { ...map };

  Object.defineProperty(enumObj, 'values', {
    value: values,
    writable: false,
    enumerable: false,
    configurable: false,
  });

  Object.defineProperty(enumObj, 'includes', {
    value: (val) => values.includes(/** @type {string} */ (val)),
    writable: false,
    enumerable: false,
    configurable: false,
  });

  Object.defineProperty(enumObj, Symbol.iterator, {
    value: function* () {
      yield* values;
    },
    writable: false,
    enumerable: false,
    configurable: false,
  });

  return Object.freeze(enumObj);
}

/**
 * Valid overall run execution statuses.
 */
export const RUN_STATUSES = createStatusEnum({
  COMPLETED: 'completed',
  PARTIAL: 'partial',
  FAILED: 'failed',
  INTERRUPTED: 'interrupted',
  NEEDS_HUMAN: 'needs_human',
});

/**
 * Valid individual task execution statuses.
 */
export const TASK_STATUSES = createStatusEnum({
  COMPLETED: 'completed',
  FAILED: 'failed',
  SKIPPED: 'skipped',
  NEEDS_HUMAN: 'needs_human',
  IN_PROGRESS: 'in_progress',
});

/**
 * Valid verification, check, or quality-gate statuses.
 */
export const CHECK_STATUSES = createStatusEnum({
  PASSED: 'passed',
  FAILED: 'failed',
  NOT_RUN: 'not_run',
  BLOCKED: 'blocked',
  UNAVAILABLE: 'unavailable',
  UNKNOWN: 'unknown',
});

/**
 * Valid model invocation attempt outcomes.
 */
export const MODEL_OUTCOMES = createStatusEnum({
  SUCCESS: 'success',
  QUOTA_EXHAUSTED: 'quota_exhausted',
  RATE_LIMITED: 'rate_limited',
  CONTEXT_LENGTH: 'context_length',
  OUTPUT_LIMITED: 'output_limited',
  UNAVAILABLE: 'unavailable',
  AUTHENTICATION_FAILED: 'authentication_failed',
  FAILED: 'failed',
  SKIPPED: 'skipped',
});
