import fs from 'node:fs/promises';
import path from 'node:path';
import { validateDecisionPayload } from './decision-contract.js';

const PROTECTED_PATTERNS = [
  /^\.git(\/|$)/,
  /^\.tirion(\/|$)/,
  /^node_modules(\/|$)/,
  /^secrets(\/|$)/,
  /^credentials(\/|$)/,
  /^logs(\/|$)/,
  /^\.env(\..+)?$/,
  /\.key$/,
  /\.pem$/,
  /\.pfx$/,
  /\.p12$/,
  /\.secret$/,
  /\.log$/
];

function isProtectedPath(relPath) {
  const normalized = relPath.replace(/\\/g, '/');
  const segments = normalized.split('/').filter(Boolean);

  for (const pattern of PROTECTED_PATTERNS) {
    if (pattern.test(normalized)) {
      return true;
    }
    for (const segment of segments) {
      if (pattern.test(segment)) {
        return true;
      }
    }
  }

  return false;
}

export async function resolveAllowedFile({
  workspaceRoot,
  decisionPayload,
  requestedPath
}) {
  const errors = [];

  if (typeof workspaceRoot !== 'string' || workspaceRoot.trim() === '') {
    return {
      ok: false,
      status: 'NEEDS_HUMAN',
      errors: ['workspaceRoot must be a non-empty string']
    };
  }

  const validation = validateDecisionPayload(decisionPayload);
  if (!validation.ok) {
    return {
      ok: false,
      status: 'NEEDS_HUMAN',
      errors: validation.errors
    };
  }

  if (!validation.shouldFix || validation.status !== 'ACCEPTED_FOR_FIX') {
    return {
      ok: false,
      status: 'NEEDS_HUMAN',
      errors: ['Action is not accepted for fix (report-only or disallowed)']
    };
  }

  const decision = validation.decision;

  if (typeof requestedPath !== 'string' || requestedPath.trim() === '') {
    return {
      ok: false,
      status: 'NEEDS_HUMAN',
      errors: ['requestedPath must be a non-empty string']
    };
  }

  if (!decision.allowedFiles.includes(requestedPath)) {
    return {
      ok: false,
      status: 'NEEDS_HUMAN',
      errors: [`requestedPath "${requestedPath}" is not in decision.allowedFiles`]
    };
  }

  if (isProtectedPath(requestedPath)) {
    return {
      ok: false,
      status: 'NEEDS_HUMAN',
      errors: [`requestedPath "${requestedPath}" matches a protected path pattern`]
    };
  }

  const resolvedWorkspaceRoot = path.resolve(workspaceRoot);

  // Verify workspaceRoot itself exists and is a directory (and check its symlink status if needed)
  let rootStat;
  try {
    rootStat = await fs.lstat(resolvedWorkspaceRoot);
  } catch (err) {
    return {
      ok: false,
      status: 'NEEDS_HUMAN',
      errors: [`workspaceRoot does not exist or cannot be accessed: ${err.message}`]
    };
  }

  if (!rootStat.isDirectory()) {
    return {
      ok: false,
      status: 'NEEDS_HUMAN',
      errors: ['workspaceRoot must be a directory']
    };
  }

  // Resolve target absolute path
  const targetAbsolutePath = path.resolve(resolvedWorkspaceRoot, requestedPath);

  // Verify it stays within workspaceRoot
  const relativeFromRoot = path.relative(resolvedWorkspaceRoot, targetAbsolutePath);
  if (relativeFromRoot.startsWith('..') || path.isAbsolute(relativeFromRoot)) {
    return {
      ok: false,
      status: 'NEEDS_HUMAN',
      errors: ['requestedPath resolves outside workspaceRoot']
    };
  }

  // Check every path component starting from workspaceRoot
  const segments = relativeFromRoot.split(path.sep).filter(Boolean);
  let currentPath = resolvedWorkspaceRoot;

  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i];
    currentPath = path.join(currentPath, segment);
    const isTargetFile = i === segments.length - 1;

    let stat;
    try {
      stat = await fs.lstat(currentPath);
    } catch (err) {
      if (err.code === 'ENOENT') {
        if (isTargetFile) {
          // Missing final file is allowed if its parent exists
          break;
        } else {
          return {
            ok: false,
            status: 'NEEDS_HUMAN',
            errors: [`Parent directory component does not exist: "${segment}"`]
          };
        }
      } else {
        return {
          ok: false,
          status: 'NEEDS_HUMAN',
          errors: [`Error inspecting path component "${segment}": ${err.message}`]
        };
      }
    }

    if (stat.isSymbolicLink()) {
      return {
        ok: false,
        status: 'NEEDS_HUMAN',
        errors: [`Path component "${segment}" is a symbolic link`]
      };
    }

    if (!isTargetFile) {
      if (!stat.isDirectory()) {
        return {
          ok: false,
          status: 'NEEDS_HUMAN',
          errors: [`Path component "${segment}" exists but is not a directory`]
        };
      }
    } else {
      // It is the target file
      if (stat.isDirectory()) {
        return {
          ok: false,
          status: 'NEEDS_HUMAN',
          errors: [`Target path "${requestedPath}" is a directory, not a regular file`]
        };
      }
      if (!stat.isFile()) {
        return {
          ok: false,
          status: 'NEEDS_HUMAN',
          errors: [`Target path "${requestedPath}" is not a regular file`]
        };
      }
    }
  }

  return {
    ok: true,
    relativePath: relativeFromRoot.replace(/\\/g, '/'),
    absolutePath: targetAbsolutePath
  };
}
