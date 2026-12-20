function isPlainObject(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function validateDecisionPayload(payload) {
  if (!isPlainObject(payload)) {
    return {
      ok: false,
      status: 'NEEDS_HUMAN',
      shouldFix: false,
      errors: ['Payload must be a plain object']
    };
  }

  const errors = [];

  // issueNumber: positive integer
  if (
    typeof payload.issueNumber !== 'number' ||
    !Number.isInteger(payload.issueNumber) ||
    payload.issueNumber <= 0
  ) {
    errors.push('issueNumber must be a positive integer');
  }

  // chosen: exactly "A" or "B"
  if (payload.chosen !== 'A' && payload.chosen !== 'B') {
    errors.push('chosen must be exactly "A" or "B"');
  }

  // problem: non-empty string
  if (typeof payload.problem !== 'string' || payload.problem.trim() === '') {
    errors.push('problem must be a non-empty string');
  }

  // suggestedFix: non-empty string
  if (typeof payload.suggestedFix !== 'string' || payload.suggestedFix.trim() === '') {
    errors.push('suggestedFix must be a non-empty string');
  }

  // otherIssues: array of strings
  if (!Array.isArray(payload.otherIssues)) {
    errors.push('otherIssues must be an array of strings');
  } else {
    for (let i = 0; i < payload.otherIssues.length; i++) {
      if (typeof payload.otherIssues[i] !== 'string') {
        errors.push(`otherIssues[${i}] must be a string`);
      }
    }
  }

  // action: exactly "fix" or "report"
  if (payload.action !== 'fix' && payload.action !== 'report') {
    errors.push('action must be exactly "fix" or "report"');
  }

  // allowedFiles: array of strings
  if (!Array.isArray(payload.allowedFiles)) {
    errors.push('allowedFiles must be an array of strings');
  } else {
    const seenPaths = new Set();

    for (let i = 0; i < payload.allowedFiles.length; i++) {
      const filePath = payload.allowedFiles[i];

      if (typeof filePath !== 'string') {
        errors.push(`allowedFiles[${i}] must be a string`);
        continue;
      }

      if (filePath.trim() === '') {
        errors.push(`allowedFiles[${i}] cannot be blank`);
        continue;
      }

      if (filePath.trim() !== filePath) {
        errors.push(`allowedFiles[${i}] must not have leading or trailing whitespace`);
      }

      // eslint-disable-next-line no-control-regex
      if (/[\x00-\x1F\x7F]/.test(filePath)) {
        errors.push(`allowedFiles[${i}] must not contain control characters`);
      }

      if (filePath.includes('\\')) {
        errors.push(`allowedFiles[${i}] must not contain backslashes`);
      }

      if (filePath.startsWith('/') || /^[a-zA-Z]:/.test(filePath)) {
        errors.push(`allowedFiles[${i}] must not be an absolute path`);
      }

      if (filePath.endsWith('/')) {
        errors.push(`allowedFiles[${i}] must not have trailing slashes`);
      }

      const segments = filePath.split('/');
      let hasSegmentError = false;
      for (const segment of segments) {
        if (segment === '') {
          if (!hasSegmentError) {
            errors.push(`allowedFiles[${i}] must not contain empty segments or repeated slashes`);
            hasSegmentError = true;
          }
        } else if (segment === '.') {
          errors.push(`allowedFiles[${i}] must not contain current directory segment (".")`);
        } else if (segment === '..') {
          errors.push(`allowedFiles[${i}] must not contain parent traversal ("..")`);
        }
      }

      if (seenPaths.has(filePath)) {
        errors.push(`allowedFiles contains duplicate path: "${filePath}"`);
      } else {
        seenPaths.add(filePath);
      }
    }

    if (payload.action === 'fix' && payload.allowedFiles.length === 0) {
      errors.push('action "fix" requires at least one allowed file');
    }
  }

  if (errors.length > 0) {
    return {
      ok: false,
      status: 'NEEDS_HUMAN',
      shouldFix: false,
      errors
    };
  }

  const decision = {
    issueNumber: payload.issueNumber,
    chosen: payload.chosen,
    problem: payload.problem,
    suggestedFix: payload.suggestedFix,
    otherIssues: [...payload.otherIssues],
    allowedFiles: [...payload.allowedFiles],
    action: payload.action
  };

  if (payload.action === 'fix') {
    return {
      ok: true,
      status: 'ACCEPTED_FOR_FIX',
      shouldFix: true,
      decision
    };
  }

  return {
    ok: true,
    status: 'REPORT_ONLY',
    shouldFix: false,
    decision
  };
}
