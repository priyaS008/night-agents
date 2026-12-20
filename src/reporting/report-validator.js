import {
  RUN_STATUSES,
  TASK_STATUSES,
  CHECK_STATUSES,
  MODEL_OUTCOMES
} from './report-schema.js';

/**
 * Checks whether a value is a plain object.
 * @param {unknown} value
 * @returns {boolean}
 */
function isPlainObject(value) {
  if (value === null || typeof value !== 'object') return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * Checks whether a string contains non-whitespace characters.
 * @param {unknown} value
 * @returns {boolean}
 */
function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * Checks strict ISO 8601 date-time syntax with an explicit timezone.
 * @param {unknown} value
 * @returns {boolean}
 */
export function isISODateTime(value) {
  if (typeof value !== 'string') return false;

  const pattern =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|([+-])(\d{2}):(\d{2}))$/;

  const match = value.match(pattern);
  if (!match) return false;

  const [, yearText, monthText, dayText, hourText, minuteText,
    secondText, , , offsetHourText, offsetMinuteText] = match;

  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const second = Number(secondText);

  if (hour > 23 || minute > 59 || second > 59) return false;

  if (offsetHourText !== undefined &&
      (Number(offsetHourText) > 23 || Number(offsetMinuteText) > 59)) {
    return false;
  }

  const date = new Date(Date.UTC(year, month - 1, day));

  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return false;
  }

  return Number.isFinite(Date.parse(value));
}
/**
 * Validates an optional nested object.
 * @param {object} parent
 * @param {string} key
 * @param {string} path
 * @param {string[]} errors
 * @param {(value: object, path: string, errors: string[]) => void} validate
 */
function validateOptionalObject(parent, key, path, errors, validate) {
  if (parent[key] === undefined) return;

  if (!isPlainObject(parent[key])) {
    errors.push(`${path} must be a plain object.`);
    return;
  }

  validate(parent[key], path, errors);
}

/**
 * Validates a repository reference.
 * @param {unknown} repository
 * @param {string[]} errors
 */
function validateRepository(repository, errors) {
  if (!isPlainObject(repository)) {
    errors.push('repository must be a plain object.');
    return;
  }

  const hasOwnerName =
    isNonEmptyString(repository.owner) &&
    isNonEmptyString(repository.name);

  const hasFullName = isNonEmptyString(repository.fullName);

  if (!hasOwnerName && !hasFullName) {
    errors.push(
      'repository must contain non-empty owner and name, or a non-empty fullName.'
    );
  }
}

/**
 * Validates a changed-file entry.
 * @param {unknown} file
 * @param {string} path
 * @param {string[]} errors
 */
function validateChangedFile(file, path, errors) {
  if (typeof file === 'string') {
    if (!isNonEmptyString(file)) {
      errors.push(`${path} must be a non-empty path string.`);
    }
    return;
  }

  if (!isPlainObject(file)) {
    errors.push(`${path} must be a path string or plain object.`);
    return;
  }

  if (!isNonEmptyString(file.path)) {
    errors.push(`${path}.path must be a non-empty string.`);
  }

  if (file.status !== undefined && typeof file.status !== 'string') {
    errors.push(`${path}.status must be a string.`);
  }
}

/**
 * Validates an individual model attempt.
 * @param {unknown} attempt
 * @param {string} path
 * @param {string[]} errors
 */
function validateModelAttempt(attempt, path, errors) {
  if (!isPlainObject(attempt)) {
    errors.push(`${path} must be a plain object.`);
    return;
  }

  if (!isNonEmptyString(attempt.provider)) {
    errors.push(`${path}.provider must be a non-empty string.`);
  }

  if (!isNonEmptyString(attempt.model)) {
    errors.push(`${path}.model must be a non-empty string.`);
  }

  if (!MODEL_OUTCOMES.includes(attempt.outcome)) {
    errors.push(`${path}.outcome is invalid.`);
  }

  if (!isISODateTime(attempt.timestamp)) {
    errors.push(`${path}.timestamp must be a valid ISO 8601 date-time.`);
  }
}

/**
 * Validates an individual task record.
 * @param {unknown} task
 * @param {number} index
 * @param {string[]} errors
 */
function validateTask(task, index, errors) {
  const path = `tasks[${index}]`;

  if (!isPlainObject(task)) {
    errors.push(`${path} must be a plain object.`);
    return;
  }

  if (!isNonEmptyString(task.taskId)) {
    errors.push(`${path}.taskId must be a non-empty string.`);
  }

  if (!TASK_STATUSES.includes(task.status)) {
    errors.push(`${path}.status is invalid.`);
  }

  if (task.issueNumber !== undefined &&
      (!Number.isInteger(task.issueNumber) || task.issueNumber <= 0)) {
    errors.push(`${path}.issueNumber must be a positive integer.`);
  }

  if (task.title !== undefined && typeof task.title !== 'string') {
    errors.push(`${path}.title must be a string.`);
  }

  if (task.decision !== undefined && !isPlainObject(task.decision)) {
    errors.push(`${path}.decision must be a plain object.`);
  }

  if (task.changedFiles !== undefined) {
    if (!Array.isArray(task.changedFiles)) {
      errors.push(`${path}.changedFiles must be an array.`);
    } else {
      task.changedFiles.forEach((file, fileIndex) =>
        validateChangedFile(file, `${path}.changedFiles[${fileIndex}]`, errors)
      );
    }
  }

  validateOptionalObject(
    task, 'verification', `${path}.verification`, errors,
    (verification, verificationPath, targetErrors) => {
      if (!CHECK_STATUSES.includes(verification.status)) {
        targetErrors.push(`${verificationPath}.status is invalid.`);
      }
    }
  );

  validateOptionalObject(
    task, 'tests', `${path}.tests`, errors,
    (tests, testsPath, targetErrors) => {
      for (const key of ['passed', 'failed', 'skipped']) {
        if (tests[key] !== undefined &&
            (!Number.isInteger(tests[key]) || tests[key] < 0)) {
          targetErrors.push(`${testsPath}.${key} must be a non-negative integer.`);
        }
      }
    }
  );

  validateOptionalObject(
    task, 'sonar', `${path}.sonar`, errors,
    (sonar, sonarPath, targetErrors) => {
      if (sonar.qualityGate !== undefined &&
          !CHECK_STATUSES.includes(sonar.qualityGate)) {
        targetErrors.push(`${sonarPath}.qualityGate is invalid.`);
      }
    }
  );

  if (task.modelAttempts !== undefined) {
    if (!Array.isArray(task.modelAttempts)) {
      errors.push(`${path}.modelAttempts must be an array.`);
    } else {
      task.modelAttempts.forEach((attempt, attemptIndex) =>
        validateModelAttempt(
          attempt,
          `${path}.modelAttempts[${attemptIndex}]`,
          errors
        )
      );
    }
  }

  validateOptionalObject(
    task, 'error', `${path}.error`, errors,
    (error, errorPath, targetErrors) => {
      if (!isNonEmptyString(error.code)) {
        targetErrors.push(`${errorPath}.code must be a non-empty string.`);
      }
      if (!isNonEmptyString(error.message)) {
        targetErrors.push(`${errorPath}.message must be a non-empty string.`);
      }
    }
  );
}

/**
 * Validates an event record.
 * @param {unknown} event
 * @param {number} index
 * @param {string[]} errors
 */
function validateEvent(event, index, errors) {
  const path = `events[${index}]`;

  if (!isPlainObject(event)) {
    errors.push(`${path} must be a plain object.`);
    return;
  }

  if (!isISODateTime(event.timestamp)) {
    errors.push(`${path}.timestamp must be a valid ISO 8601 date-time.`);
  }

  for (const key of ['agent', 'event', 'status']) {
    if (!isNonEmptyString(event[key])) {
      errors.push(`${path}.${key} must be a non-empty string.`);
    }
  }
}

/**
 * Validates an execution run snapshot without modifying it.
 *
 * Missing verification and Sonar evidence remain missing; they are never
 * inferred or converted into successful statuses.
 *
 * @param {unknown} snapshot
 * @returns {{ok: boolean, errors: string[]}}
 */
export function validateRunSnapshot(snapshot) {
  const errors = [];

  if (!isPlainObject(snapshot)) {
    return {
      ok: false,
      errors: ['snapshot must be a plain object.']
    };
  }

  if (!isNonEmptyString(snapshot.runId)) {
    errors.push('runId must be a non-empty string.');
  }

  validateRepository(snapshot.repository, errors);

  if (!isISODateTime(snapshot.startedAt)) {
    errors.push('startedAt must be a valid ISO 8601 date-time.');
  }

  if (snapshot.finishedAt !== undefined) {
    if (!isISODateTime(snapshot.finishedAt)) {
      errors.push('finishedAt must be a valid ISO 8601 date-time.');
    } else if (isISODateTime(snapshot.startedAt) &&
               Date.parse(snapshot.finishedAt) < Date.parse(snapshot.startedAt)) {
      errors.push('finishedAt must not precede startedAt.');
    }
  }

  if (!RUN_STATUSES.includes(snapshot.status)) {
    errors.push('status is invalid.');
  }

  if (!Array.isArray(snapshot.tasks)) {
    errors.push('tasks must be an array.');
  } else {
    snapshot.tasks.forEach((task, index) =>
      validateTask(task, index, errors)
    );
  }

  if (snapshot.events !== undefined) {
    if (!Array.isArray(snapshot.events)) {
      errors.push('events must be an array.');
    } else {
      snapshot.events.forEach((event, index) =>
        validateEvent(event, index, errors)
      );
    }
  }

  return errors.length === 0
    ? { ok: true, errors: [] }
    : { ok: false, errors };
}
