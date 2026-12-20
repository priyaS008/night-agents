# Night Agents pipeline

Takes `agent-ready` GitHub issues overnight and, for each one:

    analyze -> Fixer -> Verifier -> SonarQube gate -> commit + push -> draft PR -> morning report

A failed check sends its feedback back to the Fixer (up to `maxAttempts`, default 3). After that the issue goes to "needs human". Progress is saved after every step, and a report is written even if the run is stopped or crashes.

No dependencies. Node 20 or newer. `npm test` runs 117 tests; `npm run demo` shows a full night against a throwaway local repo.

## Setup

1. Copy this folder's `src/`, `test/`, `scripts/` into your `night-agents` project (or use it as is). Do not overwrite your own `package.json`; add the scripts from this one.
2. Copy `night-agents.config.example.json` to `night-agents.config.json` and set `github.repository`.
3. Set secrets in the environment, never in the file:
   - `GITHUB_TOKEN`: needs Contents (write) and Pull requests (write) on the repo.
   - `SONAR_TOKEN` and `SONAR_HOST_URL` (only when `sonar.enabled` is true).
4. Point the config at your Fixer (below).
5. `node src/main.js --dry-run --issues 1` first: it fixes and verifies but pushes nothing.
6. `node src/main.js` for a real run. `--resume` continues an unfinished run. Ctrl+C stops cleanly.

## The one seam you must connect: the Fixer

`fixer.module` is a file exporting one async function (default name `runFixer`):

    export async function runFixer({ issue, decision, feedback, attemptNo, config }) {
      // ... run Tirion/Gemini in a git worktree ...
      return {
        status,        // PATCH_READY_FOR_VERIFICATION | NEEDS_HUMAN | FAILED | TIMED_OUT | RATE_LIMITED | REPORT_ONLY
        worktreePath,  // where the patch lives
        baseCommit,
        changedFiles,  // ['app/app.js'] or [{ path, status }]
        attempts,      // [{ provider, model, outcome, timestamp }] -> shown in the report
        message        // short reason when not PATCH_READY
      };
    }

`feedback` is empty on attempt 1; on later attempts it holds what the Verifier or SonarQube said was wrong. `src/pipeline/worktree.js` has `createWorktree()` if your Fixer does not already make worktrees.

`analyzer.module` is optional. Without it the problem statement is taken straight from the issue text. A model-based analyzer returns `{ problem, action }` with action `fix`, `report_only` or `needs_human`.

## What each gate means

- **Verifier**: syntax check of every changed `.js/.mjs/.cjs/.json` file, limits (max files, protected paths like `.env` and `.github/`), and the project's own tests if it has a real `npm test` script. If the repo has no tests, the report says tests were not recorded. That is deliberate.
- **SonarQube**: runs `sonar-scanner` on the worktree (it must be installed and on PATH), waits for the server, reads the quality gate. `failed` sends issues back to the Fixer. `unavailable` (scanner or server problem) never counts as a pass: the PR is still opened as a draft with a warning in its body.
- **Publishing**: commits only the files the Fixer reported, force-pushes only `night-agents/issue-N`, opens a **draft** PR. It is marked ready only if `pr.markReady` is true and both gates truly passed. The default leaves that to a human.

## Files

    src/main.js                 CLI
    src/pipeline/runner.js      one night: resume, interrupt, report
    src/pipeline/pipeline.js    per-issue loop with retries
    src/pipeline/verifier.js    syntax + tests
    src/pipeline/sonar.js       SonarQube gate
    src/pipeline/publisher.js   commit, push, draft PR
    src/pipeline/github.js      GitHub REST/GraphQL client
    src/pipeline/adapter.js     Fixer result -> report snapshot
    src/pipeline/state.js       saved progress (atomic)
    src/reporting/              the morning-report module (unchanged contract)

## Not proven here

Tests use local git repos and fake GitHub/SonarQube servers. Nothing in this package has been run against live GitHub, a live SonarQube, or your real Fixer. The first dry run on your machine is the real test.
