import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { validateDecisionPayload } from '../src/fixer/decision-contract.js';

describe('Decision Agent Contract Validator', () => {
  const baseValidPayload = {
    issueNumber: 42,
    chosen: 'A',
    problem: 'Description of the actual problem',
    suggestedFix: 'Recommended correction',
    otherIssues: [],
    allowedFiles: ['src/example.js'],
    action: 'fix'
  };

  function checkInvalid(overrides, expectedErrorSubstring) {
    const payload = { ...baseValidPayload, ...overrides };
    const result = validateDecisionPayload(payload);
    assert.equal(result.ok, false);
    assert.equal(result.status, 'NEEDS_HUMAN');
    assert.equal(result.shouldFix, false);
    assert.ok(result.errors.some(e => e.includes(expectedErrorSubstring)));
    return result;
  }

  test('valid fix', () => {
    const payload = { ...baseValidPayload };
    const result = validateDecisionPayload(payload);
    assert.equal(result.ok, true);
    assert.equal(result.status, 'ACCEPTED_FOR_FIX');
    assert.equal(result.shouldFix, true);
    assert.deepEqual(result.decision, payload);
  });

  test('valid report', () => {
    const payload = { ...baseValidPayload, action: 'report', allowedFiles: [] };
    const result = validateDecisionPayload(payload);
    assert.equal(result.ok, true);
    assert.equal(result.status, 'REPORT_ONLY');
    assert.equal(result.shouldFix, false);
    assert.deepEqual(result.decision, payload);
  });

  test('report never authorizes fix', () => {
    const payload = { ...baseValidPayload, action: 'report', allowedFiles: ['src/example.js'] };
    const result = validateDecisionPayload(payload);
    assert.equal(result.ok, true);
    assert.equal(result.status, 'REPORT_ONLY');
    assert.equal(result.shouldFix, false);
    assert.equal(result.decision.action, 'report');
  });

  test('missing issue number', () => {
    const payload = { ...baseValidPayload };
    delete payload.issueNumber;
    const result = validateDecisionPayload(payload);
    assert.equal(result.ok, false);
    assert.equal(result.status, 'NEEDS_HUMAN');
    assert.equal(result.shouldFix, false);
    assert.ok(result.errors.length > 0);
  });

  test('invalid chosen', () => {
    const payload = { ...baseValidPayload, chosen: 'C' };
    const result = validateDecisionPayload(payload);
    assert.equal(result.ok, false);
    assert.equal(result.status, 'NEEDS_HUMAN');
    assert.equal(result.shouldFix, false);
    assert.ok(result.errors.some(e => e.includes('chosen')));
  });

  test('empty problem', () => {
    const payload = { ...baseValidPayload, problem: '   ' };
    const result = validateDecisionPayload(payload);
    assert.equal(result.ok, false);
    assert.equal(result.status, 'NEEDS_HUMAN');
    assert.equal(result.shouldFix, false);
    assert.ok(result.errors.some(e => e.includes('problem')));
  });

  test('empty suggestedFix', () => {
    const payload = { ...baseValidPayload, suggestedFix: '' };
    const result = validateDecisionPayload(payload);
    assert.equal(result.ok, false);
    assert.equal(result.status, 'NEEDS_HUMAN');
    assert.equal(result.shouldFix, false);
    assert.ok(result.errors.some(e => e.includes('suggestedFix')));
  });

  test('invalid otherIssues', () => {
    const notArrayPayload = { ...baseValidPayload, otherIssues: 'not-an-array' };
    const notArrayResult = validateDecisionPayload(notArrayPayload);
    assert.equal(notArrayResult.ok, false);
    assert.equal(notArrayResult.status, 'NEEDS_HUMAN');
    assert.ok(notArrayResult.errors.some(e => e.includes('otherIssues')));

    const nonStringItemPayload = { ...baseValidPayload, otherIssues: [123] };
    const nonStringItemResult = validateDecisionPayload(nonStringItemPayload);
    assert.equal(nonStringItemResult.ok, false);
    assert.equal(nonStringItemResult.status, 'NEEDS_HUMAN');
    assert.ok(nonStringItemResult.errors.some(e => e.includes('otherIssues')));
  });

  test('missing allowedFiles', () => {
    const payload = { ...baseValidPayload };
    delete payload.allowedFiles;
    const result = validateDecisionPayload(payload);
    assert.equal(result.ok, false);
    assert.equal(result.status, 'NEEDS_HUMAN');
    assert.equal(result.shouldFix, false);
    assert.ok(result.errors.some(e => e.includes('allowedFiles')));
  });

  test('empty allowedFiles for fix', () => {
    const payload = { ...baseValidPayload, allowedFiles: [] };
    const result = validateDecisionPayload(payload);
    assert.equal(result.ok, false);
    assert.equal(result.status, 'NEEDS_HUMAN');
    assert.equal(result.shouldFix, false);
    assert.ok(result.errors.some(e => e.includes('at least one allowed file')));
  });

  test('invalid action', () => {
    const payload = { ...baseValidPayload, action: 'execute' };
    const result = validateDecisionPayload(payload);
    assert.equal(result.ok, false);
    assert.equal(result.status, 'NEEDS_HUMAN');
    assert.equal(result.shouldFix, false);
    assert.ok(result.errors.some(e => e.includes('action')));
  });

  test('absolute path', () => {
    const payload = { ...baseValidPayload, allowedFiles: ['/etc/passwd'] };
    const result = validateDecisionPayload(payload);
    assert.equal(result.ok, false);
    assert.equal(result.status, 'NEEDS_HUMAN');
    assert.equal(result.shouldFix, false);
    assert.ok(result.errors.some(e => e.includes('absolute path')));
  });

  test('parent traversal', () => {
    const payload = { ...baseValidPayload, allowedFiles: ['../secret.txt'] };
    const result = validateDecisionPayload(payload);
    assert.equal(result.ok, false);
    assert.equal(result.status, 'NEEDS_HUMAN');
    assert.equal(result.shouldFix, false);
    assert.ok(result.errors.some(e => e.includes('parent traversal')));
  });

  test('Windows backslash path', () => {
    const payload = { ...baseValidPayload, allowedFiles: ['src\\example.js'] };
    const result = validateDecisionPayload(payload);
    assert.equal(result.ok, false);
    assert.equal(result.status, 'NEEDS_HUMAN');
    assert.equal(result.shouldFix, false);
    assert.ok(result.errors.some(e => e.includes('backslashes')));
  });

  test('duplicate paths', () => {
    const payload = { ...baseValidPayload, allowedFiles: ['src/example.js', 'src/example.js'] };
    const result = validateDecisionPayload(payload);
    assert.equal(result.ok, false);
    assert.equal(result.status, 'NEEDS_HUMAN');
    assert.equal(result.shouldFix, false);
    assert.ok(result.errors.some(e => e.includes('duplicate')));
  });

  test('valid nested relative paths', () => {
    const payload = {
      ...baseValidPayload,
      allowedFiles: ['src/fixer/deep/module.js', 'test/sub/contract.test.js']
    };
    const result = validateDecisionPayload(payload);
    assert.equal(result.ok, true);
    assert.equal(result.status, 'ACCEPTED_FOR_FIX');
    assert.equal(result.shouldFix, true);
    assert.deepEqual(result.decision, payload);
  });

  // Security hardening tests
  test('rejects non-plain objects: Date, class instances, null, array', () => {
    assert.equal(validateDecisionPayload(null).ok, false);
    assert.equal(validateDecisionPayload(null).status, 'NEEDS_HUMAN');

    assert.equal(validateDecisionPayload([]).ok, false);
    assert.equal(validateDecisionPayload(new Date()).ok, false);

    class CustomPayload {}
    assert.equal(validateDecisionPayload(new CustomPayload()).ok, false);

    // Object with Object.create(null) is supported as plain object dictionary
    const nullProtoObj = Object.assign(Object.create(null), baseValidPayload);
    assert.equal(validateDecisionPayload(nullProtoObj).ok, true);
  });

  test('rejects current directory segment "." in allowed path', () => {
    const payload = { ...baseValidPayload, allowedFiles: ['./src/example.js'] };
    const result = validateDecisionPayload(payload);
    assert.equal(result.ok, false);
    assert.equal(result.status, 'NEEDS_HUMAN');
    assert.ok(result.errors.some(e => e.includes('(".")')));
  });

  test('rejects Windows drive path in allowed path', () => {
    const payload = { ...baseValidPayload, allowedFiles: ['C:/secret/file.js'] };
    const result = validateDecisionPayload(payload);
    assert.equal(result.ok, false);
    assert.equal(result.status, 'NEEDS_HUMAN');
    assert.ok(result.errors.some(e => e.includes('absolute path')));
  });

  test('rejects empty segments and repeated slashes in allowed path', () => {
    const payload = { ...baseValidPayload, allowedFiles: ['src//example.js'] };
    const result = validateDecisionPayload(payload);
    assert.equal(result.ok, false);
    assert.equal(result.status, 'NEEDS_HUMAN');
    assert.ok(result.errors.some(e => e.includes('empty segments or repeated slashes')));
  });

  test('rejects trailing slashes in allowed path', () => {
    const payload = { ...baseValidPayload, allowedFiles: ['src/example/'] };
    const result = validateDecisionPayload(payload);
    assert.equal(result.ok, false);
    assert.equal(result.status, 'NEEDS_HUMAN');
    assert.ok(result.errors.some(e => e.includes('trailing slashes')));
  });

  test('rejects leading and trailing whitespace in allowed path', () => {
    const leadingPayload = { ...baseValidPayload, allowedFiles: [' src/example.js'] };
    const leadingResult = validateDecisionPayload(leadingPayload);
    assert.equal(leadingResult.ok, false);
    assert.equal(leadingResult.status, 'NEEDS_HUMAN');
    assert.ok(leadingResult.errors.some(e => e.includes('leading or trailing whitespace')));

    const trailingPayload = { ...baseValidPayload, allowedFiles: ['src/example.js '] };
    const trailingResult = validateDecisionPayload(trailingPayload);
    assert.equal(trailingResult.ok, false);
    assert.equal(trailingResult.status, 'NEEDS_HUMAN');
    assert.ok(trailingResult.errors.some(e => e.includes('leading or trailing whitespace')));
  });

  test('rejects control characters including NUL in allowed path', () => {
    const nulPayload = { ...baseValidPayload, allowedFiles: ['src/ex\0ample.js'] };
    const nulResult = validateDecisionPayload(nulPayload);
    assert.equal(nulResult.ok, false);
    assert.equal(nulResult.status, 'NEEDS_HUMAN');
    assert.ok(nulResult.errors.some(e => e.includes('control characters')));

    const newlinePayload = { ...baseValidPayload, allowedFiles: ['src/ex\nample.js'] };
    const newlineResult = validateDecisionPayload(newlinePayload);
    assert.equal(newlineResult.ok, false);
    assert.equal(newlineResult.status, 'NEEDS_HUMAN');
    assert.ok(newlineResult.errors.some(e => e.includes('control characters')));
  });
});
