import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const GIT_TIMEOUT_MS = 15000;
const MAX_BUFFER = 1024 * 1024;

function failure(message) {
  return {
    ok: false,
    status: 'NEEDS_HUMAN',
    errors: [message]
  };
}

function isInsideOrEqual(parent, candidate) {
  const relative = path.relative(parent, candidate);

  return (
    relative === '' ||
    (
      relative !== '..' &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative)
    )
  );
}

async function runGit(repositoryPath, args) {
  const { stdout } = await execFileAsync(
    'git',
    ['-C', repositoryPath, ...args],
    {
      encoding: 'utf8',
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: MAX_BUFFER,
      windowsHide: true
    }
  );

  return stdout.trim();
}

async function assertNoSymlinkComponents(absolutePath) {
  const parsed = path.parse(absolutePath);
  const segments = absolutePath
    .slice(parsed.root.length)
    .split(path.sep)
    .filter(Boolean);

  let current = parsed.root;

  for (const segment of segments) {
    current = path.join(current, segment);
    const stat = await fs.lstat(current);

    if (stat.isSymbolicLink()) {
      throw new Error(`Symlinked path component rejected: ${current}`);
    }
  }
}

async function validateRealDirectory(absolutePath, label) {
  await assertNoSymlinkComponents(absolutePath);

  const stat = await fs.lstat(absolutePath);

  if (!stat.isDirectory()) {
    throw new Error(`${label} must be a real directory`);
  }

  return fs.realpath(absolutePath);
}

export async function createFixWorktree({
  repositoryPath,
  baseRef,
  worktreeRoot,
  taskId
} = {}) {
  let createdPath = null;
  let resolvedRepository = null;

  try {
    if (
      typeof repositoryPath !== 'string' ||
      repositoryPath.trim() === ''
    ) {
      throw new Error('repositoryPath must be a non-empty string');
    }

    if (
      typeof worktreeRoot !== 'string' ||
      worktreeRoot.trim() === ''
    ) {
      throw new Error('worktreeRoot must be a non-empty string');
    }

    if (
      typeof baseRef !== 'string' ||
      baseRef.trim() === '' ||
      baseRef !== baseRef.trim() ||
      /[\0\r\n]/.test(baseRef) ||
      baseRef.startsWith('-')
    ) {
      throw new Error('baseRef is invalid');
    }

    if (
      typeof taskId !== 'string' ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(taskId)
    ) {
      throw new Error('taskId must be a safe identifier');
    }

    const sourcePath = path.resolve(repositoryPath);
    const rootPath = path.resolve(worktreeRoot);

    await validateRealDirectory(sourcePath, 'repositoryPath');
    const resolvedRoot = await validateRealDirectory(
      rootPath,
      'worktreeRoot'
    );

    const gitRoot = await runGit(
      sourcePath,
      ['rev-parse', '--show-toplevel']
    );

    resolvedRepository = await fs.realpath(path.resolve(gitRoot));

    const sourceStat = await fs.lstat(resolvedRepository);

    if (!sourceStat.isDirectory() || sourceStat.isSymbolicLink()) {
      throw new Error('Git repository root must be a real directory');
    }

    if (
      isInsideOrEqual(resolvedRepository, resolvedRoot) ||
      isInsideOrEqual(resolvedRoot, resolvedRepository)
    ) {
      throw new Error(
        'worktreeRoot and source repository must not contain each other'
      );
    }

    const baseCommit = await runGit(
      resolvedRepository,
      [
        'rev-parse',
        '--verify',
        '--end-of-options',
        `${baseRef}^{commit}`
      ]
    );

    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(baseCommit)) {
      throw new Error('Git did not return a valid commit hash');
    }

    const slug = `${taskId}-${randomUUID()}`;
    createdPath = path.join(resolvedRoot, slug);

    try {
      await fs.lstat(createdPath);
      throw new Error('Generated worktree destination already exists');
    } catch (error) {
      if (error.code !== 'ENOENT') {
        throw error;
      }
    }

    await runGit(
      resolvedRepository,
      ['worktree', 'add', '--detach', createdPath, baseCommit]
    );

    const resultStat = await fs.lstat(createdPath);

    if (!resultStat.isDirectory() || resultStat.isSymbolicLink()) {
      throw new Error('Created worktree is not a real directory');
    }

    const actualPath = await fs.realpath(createdPath);

    const actualRoot = await runGit(
      actualPath,
      ['rev-parse', '--show-toplevel']
    );

    const actualCommit = await runGit(
      actualPath,
      ['rev-parse', 'HEAD']
    );

    const branchState = await runGit(
      actualPath,
      ['rev-parse', '--abbrev-ref', 'HEAD']
    );

    if (path.resolve(actualRoot) !== actualPath) {
      throw new Error('Git worktree root verification failed');
    }

    if (actualCommit !== baseCommit) {
      throw new Error('Worktree base commit verification failed');
    }

    if (branchState !== 'HEAD') {
      throw new Error('Worktree is not in detached HEAD state');
    }

    return {
      ok: true,
      status: 'READY',
      worktreePath: actualPath,
      baseCommit,
      repositoryPath: resolvedRepository
    };
  } catch (error) {
    if (createdPath && resolvedRepository) {
      try {
        await runGit(
          resolvedRepository,
          ['worktree', 'remove', '--force', createdPath]
        );
      } catch {
        // Do not delete the source repository.
        // Any cleanup failure is reported below.
      }
    }

    return failure(
      error.stderr?.trim() ||
      error.message ||
      'Worktree creation failed'
    );
  }
}
