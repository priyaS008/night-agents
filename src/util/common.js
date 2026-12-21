import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const GIT_TIMEOUT_MS = 15000;

export function isPlainObject(value) {
  if (value === null || typeof value !== 'object') return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function stripCodeFences(value) {
  let text = String(value ?? '').trim();
  if (text.startsWith('```')) {
    text = text.slice(3);
    if (text.slice(0, 4).toLowerCase() === 'json') text = text.slice(4);
  }
  if (text.endsWith('```')) text = text.slice(0, -3);
  return text.trim();
}

export function stripTrailingSlashes(value) {
  let end = value.length;
  while (end > 0 && value[end - 1] === '/') end -= 1;
  return value.slice(0, end);
}

export async function runGit(repositoryPath, args, { encoding = 'utf8', maxBuffer = 1024 * 1024 } = {}) {
  const { stdout } = await execFileAsync('git', ['-C', repositoryPath, ...args], {
    encoding,
    timeout: GIT_TIMEOUT_MS,
    maxBuffer,
    windowsHide: true
  });
  return stdout;
}
