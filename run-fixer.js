import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { executeFixAttempt } from './src/fixer/coding-worker.js';
import { normalizeDecision } from './src/fixer/from-analyzing.js';
import { oneLine } from './src/llm/redact.js';

const execFileAsync = promisify(execFile);

// Tried in order. Each is a Tirion provider profile with its own quota:
// google = Gemini, google-2 = second Gemini model/key, groq = Groq.
// Override with FIXER_PROFILES="google,groq". Profiles missing from Tirion's settings are skipped.
export const CANDIDATE_PROFILES = Object.freeze(['google', 'google-2', 'groq']);

export function resolveProfiles(env = process.env) {
  const list = String(env.FIXER_PROFILES ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return list.length ? list : [...CANDIDATE_PROFILES];
}

const TRY_NEXT = new Set(['RATE_LIMITED', 'PROVIDER_UNAVAILABLE', 'TIMED_OUT', 'NO_CHANGE']);
// Errors that mean "this profile can never work on this machine": not retried after a wait.
const PERMANENT = /not defined in the admitted settings|unknown provider profile|unsupported provider|no (api )?key|API_KEY_INVALID|missing credential|credential.*not (found|set)|UNAUTHENTICATED|invalid api key/i;

// Tirion candidates never share a Gemini key with the analyzer or with each other.
//   google   -> TIRION_GEMINI_KEY    (only this; no fallback)
//   google-2 -> TIRION_GEMINI_KEY_2  (only this; no fallback)
//   groq     -> TIRION_GROQ_KEY      (falls back to GROQ_API_KEY)
// The shared GEMINI_API_KEY / GOOGLE_API_KEY are blanked for the Tirion child process, so a Gemini
// profile can only ever use its own key. With no own key the candidate fails fast and is skipped.
export function envForProfile(profile, env = process.env) {
  const pick = (...names) => names.map((n) => (env[n] || '').trim()).find(Boolean) ?? '';
  if (profile === 'google' || profile === 'google-2') {
    const key = pick(profile === 'google' ? 'TIRION_GEMINI_KEY' : 'TIRION_GEMINI_KEY_2');
    return {
      TIRION_GEMINI_KEY: profile === 'google' ? key : '',
      TIRION_GEMINI_KEY_2: profile === 'google-2' ? key : '',
      GEMINI_API_KEY: key,
      GOOGLE_API_KEY: key
    };
  }
  if (profile === 'groq') {
    const key = pick('TIRION_GROQ_KEY', 'GROQ_API_KEY');
    return key ? { TIRION_GROQ_KEY: key, GROQ_API_KEY: key } : {};
  }
  return {};
}

function reason(result) {
  const lines = String(result?.errors?.[0] ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const pick = lines.find((l) => /error|rejected|exceeded|not defined|failed|quota|unavailable/i.test(l) && !/^Command failed/i.test(l)) ?? lines[0] ?? '';
  return oneLine(pick, 180);
}

// Failed candidates leave a git worktree behind; remove them so a long night does not fill the disk.
async function removeWorktree({ repositoryPath, worktreeRoot, worktreePath }) {
  if (!worktreePath || !worktreeRoot) return;
  const root = path.resolve(worktreeRoot);
  const target = path.resolve(worktreePath);
  if (target === root || !target.startsWith(root + path.sep)) return; // never delete outside the root
  try {
    await execFileAsync('git', ['-C', path.resolve(repositoryPath), 'worktree', 'remove', '--force', target], { windowsHide: true, timeout: 30_000 });
  } catch { /* best effort */ }
}

export async function runFixer({
  decision,
  feedback = '',
  repositoryPath,
  worktreeRoot,
  baseRef = 'main',
  profiles = resolveProfiles(),
  tirionCommand = 'tirion',
  attempt = executeFixAttempt,
  rateLimitRounds = Number.parseInt(process.env.FIXER_RATE_LIMIT_ROUNDS ?? '3', 10),
  rateLimitWaitMs = Number.parseInt(process.env.FIXER_RATE_LIMIT_WAIT_MS ?? '65000', 10),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  cleanup = removeWorktree
} = {}) {
  const payload = normalizeDecision(decision);
  const attempts = [];
  const unusable = new Set();
  let toTry = [...profiles];
  const rounds = Math.max(0, Number.isFinite(rateLimitRounds) ? rateLimitRounds : 0);

  for (let round = 0; round <= rounds; round += 1) {
    const limited = [];

    for (const providerProfile of toTry) {
      if (unusable.has(providerProfile)) continue;
      const result = await attempt({
        repositoryPath,
        baseRef,
        worktreeRoot,
        taskId: `issue-${payload?.issueNumber ?? 'x'}-${providerProfile}`,
        decisionPayload: payload,
        providerProfile,
        tirionCommand,
        extraEnv: envForProfile(providerProfile),
        feedback
      });
      const why = TRY_NEXT.has(result.status) ? reason(result) : '';
      attempts.push({ providerProfile, status: result.status, ...(why ? { message: why } : {}) });

      if (!TRY_NEXT.has(result.status)) return { ...result, attempts };

      await cleanup({ repositoryPath, worktreeRoot, worktreePath: result.worktreePath });
      if (result.status === 'RATE_LIMITED') limited.push(providerProfile);
      if (result.status === 'PROVIDER_UNAVAILABLE' && PERMANENT.test(String(result.errors?.[0] ?? ''))) unusable.add(providerProfile);
    }

    // Wait out per-minute limits, then retry only the profiles that were rate limited.
    if (!limited.length || round === rounds) break;
    await sleep(rateLimitWaitMs);
    toTry = limited;
  }

  const lastByProfile = new Map(attempts.map((a) => [a.providerProfile, a]));
  const final = [...lastByProfile.values()];
  const anyLimited = final.some((a) => a.status === 'RATE_LIMITED');
  const onlyLimitedOrUnusable = final.every((a) => a.status === 'RATE_LIMITED' || unusable.has(a.providerProfile));
  const summary = final.map((a) => `${a.providerProfile}: ${a.status}${a.message ? ` (${a.message})` : ''}`).join('; ');

  return {
    ok: false,
    status: anyLimited && onlyLimitedOrUnusable ? 'RATE_LIMITED' : 'NEEDS_HUMAN',
    errors: [`No candidate model produced a usable patch. ${summary}`.trim()],
    attempts
  };
}
