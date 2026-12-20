import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolveAllowedFile } from './allowed-files.js';

const execFileAsync = promisify(execFile);
const GIT_TIMEOUT_MS = 15000;
const MAX_BUFFER = 4 * 1024 * 1024;
const DEFAULT_MAX_CHANGED_FILES = 2000;

function failure(errors) {
  return {
    ok: false,
    status: 'NEEDS_HUMAN',
    errors: Array.isArray(errors) ? errors : [String(errors)]
  };
}

async function runGit(repositoryPath, args) {
  const { stdout } = await execFileAsync(
    'git',
    ['-C', repositoryPath, ...args],
    {
      encoding: 'buffer',
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: MAX_BUFFER,
      windowsHide: true
    }
  );

  return stdout;
}

function parseNameStatus(buffer) {
  const tokens = buffer.toString('utf8').split('\0');
  const changes = [];

  for (let i = 0; i < tokens.length;) {
    const status = tokens[i++];

    if (!status) break;

    const filePath = tokens[i++];

    if (!filePath) {
      throw new Error('Malformed Git name-status output');
    }

    const statusMap = {
      A: 'ADDED',
      M: 'MODIFIED',
      D: 'DELETED'
    };

    if (!statusMap[status]) {
      throw new Error(`Unsupported Git change type: ${status}`);
    }

    changes.push({
      path: filePath,
      status: statusMap[status]
    });
  }

  return changes;
}

export async function inspectCandidatePatch({
  worktreePath,
  baseCommit,
  decisionPayload,
  maxChangedFiles = DEFAULT_MAX_CHANGED_FILES
} = {}) {
  try {
    if (
      typeof worktreePath !== 'string' ||
      worktreePath.trim() === ''
    ) {
      throw new Error('worktreePath must be a non-empty string');
    }

    if (
      typeof baseCommit !== 'string' ||
      !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(baseCommit)
    ) {
      throw new Error('baseCommit must be a valid commit hash');
    }

    if (
      !Number.isInteger(maxChangedFiles) ||
      maxChangedFiles < 1 ||
      maxChangedFiles > 10000
    ) {
      throw new Error('maxChangedFiles must be between 1 and 10000');
    }

    const validation = await import('./decision-contract.js')
      .then(module => module.validateDecisionPayload(decisionPayload));

    if (!validation.ok) {
      return failure(validation.errors);
    }

    if (!validation.shouldFix) {
      return failure('Report-only decisions cannot produce candidate patches');
    }

    const absoluteWorktree = path.resolve(worktreePath);
    const worktreeStat = await fs.lstat(absoluteWorktree);

    if (!worktreeStat.isDirectory() || worktreeStat.isSymbolicLink()) {
      throw new Error('worktreePath must be a real directory');
    }

    const actualRoot = await runGit(
      absoluteWorktree,
      ['rev-parse', '--show-toplevel']
    );

    const gitRoot = actualRoot.toString('utf8').trim();

    if (path.resolve(gitRoot) !== absoluteWorktree) {
      throw new Error('Provided path is not the exact Git worktree root');
    }

    const headOutput = await runGit(
      absoluteWorktree,
      ['rev-parse', 'HEAD']
    );

    const actualHead = headOutput.toString('utf8').trim();

    if (actualHead !== baseCommit) {
      throw new Error('Worktree HEAD changed; unexpected commit detected');
    }

    const diffOutput = await runGit(
      absoluteWorktree,
      [
        'diff',
        '--no-ext-diff',
        '--name-status',
        '-z',
        '--no-renames',
        baseCommit,
        '--'
      ]
    );

    const trackedChanges = parseNameStatus(diffOutput);

    // Include untracked and ignored files as additions. This prevents
    // ignored files such as secrets or .env files from escaping inspection.
    const [untrackedOutput, ignoredOutput] = await Promise.all([
      runGit(
        absoluteWorktree,
        ['ls-files', '--others', '--exclude-standard', '-z']
      ),
      runGit(
        absoluteWorktree,
        ['ls-files', '--others', '--ignored', '--exclude-standard', '-z']
      )
    ]);

    const untrackedPaths = [
      ...new Set([
        ...untrackedOutput.toString('utf8').split('\0').filter(Boolean),
        ...ignoredOutput.toString('utf8').split('\0').filter(Boolean)
      ])
    ];

    const changes = [...trackedChanges];

    for (const filePath of untrackedPaths) {
      changes.push({
        path: filePath,
        status: 'ADDED'
      });
    }

    const unique = new Map();

    for (const change of changes) {
      if (unique.has(change.path)) {
        throw new Error(`Duplicate changed path reported by Git: ${change.path}`);
      }

      unique.set(change.path, change);
    }

    const changedFiles = [...unique.values()].sort(
      (a, b) => a.path.localeCompare(b.path)
    );

    if (changedFiles.length > maxChangedFiles) {
      throw new Error(
        `Changed file limit exceeded: ${changedFiles.length} > ${maxChangedFiles}`
      );
    }

    if (changedFiles.length === 0) {
      return {
        ok: true,
        status: 'NO_CHANGE',
        changedFiles: [],
        baseCommit
      };
    }

    for (const change of changedFiles) {
      const result = await resolveAllowedFile({
        workspaceRoot: absoluteWorktree,
        decisionPayload: validation.decision,
        requestedPath: change.path
      });

      if (!result.ok) {
        return failure([
          `Unauthorized or unsafe change: ${change.path}`,
          ...result.errors
        ]);
      }
    }

    return {
      ok: true,
      status: 'PATCH_READY_FOR_VERIFICATION',
      changedFiles,
      baseCommit
    };
  } catch (error) {
    return failure(
      error.stderr?.toString('utf8').trim() ||
      error.message ||
      'Patch inspection failed'
    );
  }
}
