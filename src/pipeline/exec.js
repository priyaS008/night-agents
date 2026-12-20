import { spawn } from 'node:child_process';
import path from 'node:path';

/**
 * On Windows, .exe programs (node, git) can be started directly. npm, npx and sonar-scanner are
 * .cmd/.bat files and need the shell. Paths with spaces ("C:\\Program Files\\nodejs\\node.exe")
 * must never go through the shell unquoted.
 */
export function needsShell(cmd, platform = process.platform) {
  if (platform !== 'win32') return false;
  const base = path.win32.basename(String(cmd)).toLowerCase();
  return !(base.endsWith('.exe') || base === 'git' || base === 'node');
}

/** Quotes one argument for cmd.exe. Only used when a shell is needed. */
export function shellQuote(arg) {
  const text = String(arg);
  if (text !== '' && !/[\s&|<>()^"%!]/.test(text)) return text;
  return `"${text.replace(/"/g, '\\"')}"`;
}

const NOT_FOUND = /is not recognized as an internal or external command|command not found|No such file or directory/i;

/**
 * Runs a command without throwing. Always resolves with
 * { code, stdout, stderr, timedOut, error? }.
 *
 * code is null when the process was killed (timeout) and -1 when it could not be started.
 *
 * @param {string} cmd
 * @param {string[]} [args]
 * @param {{cwd?: string, env?: NodeJS.ProcessEnv, timeoutMs?: number, input?: string, maxOutput?: number}} [opts]
 */
export function run(cmd, args = [], opts = {}) {
  const { cwd, env, timeoutMs = 120_000, input, maxOutput = 2_000_000 } = opts;

  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    let timer;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    const useShell = needsShell(cmd);

    let child;
    try {
      child = spawn(useShell ? shellQuote(cmd) : cmd, useShell ? args.map(shellQuote) : args, {
        cwd,
        env: env ?? process.env,
        shell: useShell,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe']
      });
    } catch (err) {
      finish({ code: -1, error: err.message, stdout: '', stderr: '', timedOut: false });
      return;
    }

    const keepTail = (text, chunk) => {
      const next = text + chunk;
      return next.length > maxOutput ? next.slice(next.length - maxOutput) : next;
    };

    child.stdout.on('data', (d) => { stdout = keepTail(stdout, d.toString()); });
    child.stderr.on('data', (d) => { stderr = keepTail(stderr, d.toString()); });
    child.on('error', (err) => finish({ code: -1, error: err.message, stdout, stderr, timedOut }));
    child.on('close', (code) => {
      // cmd.exe reports a missing program as exit code 1 plus a message, not as a spawn error.
      if (useShell && code !== 0 && !timedOut && NOT_FOUND.test(stderr)) {
        finish({ code: -1, error: `command not found: ${cmd}`, stdout, stderr, timedOut });
      } else {
        finish({ code, stdout, stderr, timedOut });
      }
    });
    child.stdin.on('error', () => {});

    if (input !== undefined) child.stdin.write(input);
    child.stdin.end();

    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGKILL');
      }, timeoutMs);
    }
  });
}

/** Removes secrets from text that may be shown to a human or written to a report. */
export function redact(text, secrets = []) {
  let out = String(text ?? '');
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length >= 4) {
      out = out.split(secret).join('***');
    }
  }
  return out
    .replace(/(gh[pousr]_[A-Za-z0-9]{10,})/g, '***')
    .replace(/(github_pat_[A-Za-z0-9_]{10,})/g, '***')
    .replace(/(sq[uapb]_[A-Za-z0-9]{10,})/g, '***')
    .replace(/(Authorization:\s*(?:basic|bearer)\s+)\S+/gi, '$1***');
}

/** Last N lines of command output, for feedback to the Fixer and for reports. */
export function tail(text, lines = 40) {
  const all = String(text ?? '').trimEnd().split('\n');
  return all.slice(-lines).join('\n');
}
