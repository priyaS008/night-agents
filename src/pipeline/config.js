import fs from 'node:fs';
import path from 'node:path';

export const DEFAULTS = Object.freeze({
  repoPath: '.',
  label: 'agent-ready',
  issueLimit: 5,
  maxAttempts: 3,
  stateFile: '.night-agents/state.json',
  reportsDir: 'reports',
  runsDir: 'runs',
  worktreeRoot: '.night-agents/worktrees',
  github: { repository: '', token: '', baseBranch: 'main' },
  pr: {
    enabled: true,
    branchPrefix: 'night-agents/',
    base: 'main',
    gitAuth: 'none', // 'token' = send the GitHub token with git push; 'none' = use git's own credentials
    gitName: 'Night Agents',
    gitEmail: 'night-agents@users.noreply.github.com',
    markReady: false // a human should flip drafts to ready; set true only if you trust the gates
  },
  verify: {
    testCommand: null, // e.g. ["npm", "test"]; null = auto-detect from package.json
    testTimeoutMs: 300_000,
    maxChangedFiles: 10,
    blockedPaths: ['^\\.env', '(^|/)\\.env', '^\\.github/', '^\\.git/', '(^|/)node_modules/']
  },
  sonar: {
    enabled: false,
    host: '',
    token: '',
    projectKey: '',
    organization: '',
    scannerCommand: 'sonar-scanner',
    timeoutMs: 600_000
  },
  fixer: { module: '', export: 'runFixer' },
  analyzer: { module: '', export: 'analyzeIssue' }
});

function isPlain(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** Deep merge for plain objects; arrays and scalars are replaced. */
export function merge(base, extra) {
  if (!isPlain(extra)) return base;
  const out = { ...base };
  for (const [key, value] of Object.entries(extra)) {
    out[key] = isPlain(value) && isPlain(base?.[key]) ? merge(base[key], value) : value;
  }
  return out;
}

/** Returns a list of human-readable problems. Empty list = usable. */
export function validateConfig(config, { needGitHub = true } = {}) {
  const errors = [];
  if (!Number.isInteger(config.maxAttempts) || config.maxAttempts < 1 || config.maxAttempts > 10) {
    errors.push('maxAttempts must be an integer from 1 to 10.');
  }
  if (!Number.isInteger(config.issueLimit) || config.issueLimit < 1) {
    errors.push('issueLimit must be a positive integer.');
  }
  if (needGitHub) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(config.github?.repository ?? '')) {
      errors.push('github.repository must look like "owner/name".');
    }
    if (!config.github?.token) {
      errors.push('GitHub token missing. Set GITHUB_TOKEN in the environment.');
    }
  }
  if (config.sonar?.enabled) {
    for (const key of ['host', 'token', 'projectKey']) {
      if (!config.sonar[key]) errors.push(`sonar.${key} is required when sonar.enabled is true.`);
    }
  }
  if (config.pr?.enabled && !/^[A-Za-z0-9._-]+\/$/.test(config.pr.branchPrefix ?? '')) {
    errors.push('pr.branchPrefix must be a namespace ending in "/", for example "night-agents/".');
  }
  return errors;
}

/**
 * Loads config from a JSON file (optional), then lets environment variables fill secrets.
 * Secrets are better kept in the environment than in the file.
 */
export function loadConfig({ file, env = process.env, overrides = {}, cwd = process.cwd() } = {}) {
  let fromFile = {};
  if (file) {
       const full = path.resolve(cwd, file);
    const relative = path.relative(path.resolve(cwd), full);
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new Error(`Config file must be inside ${cwd}`);
    }
    let text;
    try {
      text = fs.readFileSync(full, 'utf8');
    } catch (err) {
      throw new Error(`Cannot read config file ${full}: ${err.message}`);
    }
    try {
      fromFile = JSON.parse(text);
    } catch (err) {
      throw new Error(`Config file ${full} is not valid JSON: ${err.message}`);
    }
  }

  let config = merge(structuredClone(DEFAULTS), fromFile);

  const fromEnv = {
    github: {
      ...(env.GITHUB_TOKEN ? { token: env.GITHUB_TOKEN } : {}),
      ...(env.GITHUB_REPOSITORY ? { repository: env.GITHUB_REPOSITORY } : {})
    },
    sonar: {
      ...(env.SONAR_TOKEN ? { token: env.SONAR_TOKEN } : {}),
      ...(env.SONAR_HOST_URL ? { host: env.SONAR_HOST_URL } : {}),
      ...(env.SONAR_PROJECT_KEY ? { projectKey: env.SONAR_PROJECT_KEY } : {}),
      ...(env.SONAR_ORGANIZATION ? { organization: env.SONAR_ORGANIZATION } : {})
    }
  };
  config = merge(config, fromEnv);
  config = merge(config, overrides);

  // Keep the PR base and the GitHub base branch in step unless set explicitly.
  if (!fromFile.pr?.base && config.github.baseBranch) config.pr.base = config.github.baseBranch;

  config.repoPath = path.resolve(cwd, config.repoPath);
  config.stateFile = path.resolve(cwd, config.stateFile);
  config.reportsDir = path.resolve(cwd, config.reportsDir);
  config.runsDir = path.resolve(cwd, config.runsDir);
  config.worktreeRoot = path.resolve(cwd, config.worktreeRoot);
  return config;
}
