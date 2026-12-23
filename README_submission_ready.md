# NIGHT AGENTS

*Classify. Route. Verify. Report.*

**An overnight GitHub issue-maintenance pipeline that turns labelled issues into bounded fixes, verified patches, draft pull requests, and an evidence-based morning handover.**

[![Node.js](https://img.shields.io/badge/Node.js-22.18%2B-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![License: AGPL v3](https://img.shields.io/badge/License-AGPL--3.0-blue.svg)](LICENSE)
[![GitHub](https://img.shields.io/badge/GitHub-priyaS008%2Fnight--agents-181717?logo=github)](https://github.com/priyaS008/night-agents)
[![SonarQube Cloud](https://img.shields.io/badge/SonarQube%20Cloud-project-126ED3?logo=sonarcloud&logoColor=white)](https://sonarcloud.io/project/overview?id=priyaS008_night-agents)

> Night Agents is designed to do the repetitive first pass while a team is away: inspect an issue, attempt a narrowly scoped change, run checks, and leave a reviewable record. It does not treat generated code or missing evidence as proof of correctness.

---

## Contents

- [What Night Agents does](#what-night-agents-does)
- [Capabilities and boundaries](#capabilities-and-boundaries)
- [Execution flow](#execution-flow)
- [Agent and module responsibilities](#agent-and-module-responsibilities)
- [Technology](#technology)
- [Repository layout](#repository-layout)
- [Getting started](#getting-started)
- [Configuration](#configuration)
- [Run commands](#run-commands)
- [Verification, publishing, and recovery](#verification-publishing-and-recovery)
- [NightWatch morning report](#nightwatch-morning-report)
- [Security and safe operation](#security-and-safe-operation)
- [Tests and code quality](#tests-and-code-quality)
- [Known limitations and current evidence](#known-limitations-and-current-evidence)
- [Night Shift submission evidence](#night-shift-submission-evidence)
- [Contributing](#contributing)
- [License](#license)

## What Night Agents does

Overnight maintenance is not one action. A useful change may require understanding an issue, deciding whether it is safe to attempt, editing a small set of files, checking the patch, running the target repository's tests, evaluating code quality, and handing the result to a human.

Night Agents coordinates those steps around GitHub issues carrying a configurable label (default: `agent-ready`). The current pipeline:

1. Reads a bounded batch of open issues from a configured repository.
2. Produces an issue decision using either the built-in issue-text analyzer or a configured analyzer module.
3. Sends eligible fixes to a configured Fixer module. The repository's Fixer adapter invokes Tirion through configured provider profiles.
4. Inspects the candidate patch and runs local verification.
5. Runs SonarQube analysis when enabled.
6. Publishes verified work as a namespaced branch and **draft** pull request when publishing is enabled.
7. Saves execution state and writes a report that records what happened, including missing or unavailable evidence.

The output is not an automatically merged change. It is a review handover: a draft PR when publishing succeeds, plus execution and morning reports describing task status and checks.

## Capabilities and boundaries

| Capability | What the repository implements | Boundary |
|---|---|---|
| GitHub issue intake | Lists open issues by configurable label and can target explicit issue numbers. | Requires a GitHub token and repository access. |
| Issue analysis | Built-in analyzer derives a problem statement from issue text and supports `report-only` and `needs-human` labels. A custom analyzer module can be configured. | The example config leaves the custom analyzer unset; the built-in path does not call an LLM. |
| Model-assisted analysis | `src/analyzer/index.js` supports file selection, parallel Analysis A/B, a decision step, and routed model calls. | It is used only when configured as the analyzer module; it is not the default in the example config. |
| Tirion coding | Fixer adapter invokes Tirion in build mode with a selected provider profile and an isolated Git worktree. | Requires Tirion installed, admitted provider profiles, credentials, and the configured target repository. |
| Patch controls | Approved-file validation, worktree checks, changed-file inspection, and protected-path checks. | A patch still needs the downstream verifier and human review. |
| Local verification | Checks changed JavaScript/JSON syntax, enforces changed-file and blocked-path limits, and runs the target repository's test command when detected/configured. | If there is no test command, the report explicitly records that tests were not run. |
| SonarQube gate | Can run the scanner, wait for server processing, and read the quality-gate result. Failed findings are fed back to the Fixer. | Disabled by default in the example config. An unavailable scan is not a pass. |
| Persistent execution | Saves state after pipeline events using an atomic temporary-file-and-rename write; unfinished runs resume by default. | Recovery behaviour is implemented and tested in the repository, and a restart is recorded in `runs/` (see [Pull-the-plug test](#pull-the-plug-test)). |
| Run logging | Timestamped event lines are appended to a daily file under `runs/`; configured secrets are redacted. | A seven-hour watch-mode log and restart/resume evidence are committed at [`runs/night-2026-12-21`](runs/night-2026-12-21). |
| Morning reporting | Generates a validated Markdown execution report and can send an email; optional voice note uses local `espeak-ng`. | Email and voice delivery require separate configuration. Voice notes are off by default. |

## Execution flow

Omega runs each issue through three ordered stages: **Analyze → Fix & Verify → Publish**. The architecture image gives the component-level view; the expandable Mermaid diagram below shows the per-issue control flow, retry loop, and human-attention paths. The built-in analyzer is issue-text based unless a custom analyzer module is configured.

![Night Agents architecture](architecture.jpg)

<details>
<summary>Execution control flow — expand / collapse</summary>

```mermaid
flowchart TD
    A(["Start run or restart"]) --> B["Load saved state; resume unfinished work by default"]
    B --> C["Omega: load bounded batch of labelled GitHub issues"]
    C --> D["Analyzer: inspect issue text and routing labels"]
    D --> E{"Analyzer decision"}
    E -->|"report_only"| S["Mark issue skipped"]
    E -->|"needs_human"| H["Mark issue needs_human"]
    E -->|"fix"| F["Tirion Fixer: attempt a scoped patch in an isolated worktree"]

    F --> G{"Fixer result"}
    G -->|"PATCH_READY_FOR_VERIFICATION"| I["Inspect worktree, base commit, changed files, and allowed paths"]
    G -->|"retryable failure"| R["Record failure feedback"]
    G -->|"NEEDS_HUMAN"| H
    G -->|"REPORT_ONLY"| S

    I --> V["Local verifier: syntax, file limits, protected paths, and tests when configured"]
    V --> W{"Verifier result"}
    W -->|"failed"| R
    W -->|"unavailable"| H
    W -->|"passed"| Q{"SonarQube enabled?"}

    R --> L{"Attempts remain? (maxAttempts)"}
    L -->|"yes"| F
    L -->|"no"| H

    Q -->|"yes"| T["Run SonarQube scanner and read quality-gate result"]
    Q -->|"no"| N["Record SonarQube as not_run"]
    T --> U{"SonarQube result"}
    U -->|"failed"| R
    U -->|"unavailable"| M["Keep unavailable status; add a warning"]
    U -->|"passed"| P{"PR publishing enabled?"}
    N --> P
    M --> P

    P -->|"no"| C0["Mark verified work completed; no PR"]
    P -->|"yes"| C1["Commit only reported changed files to a namespaced branch"]
    C1 -->|"push succeeds"| C2["Create or update a draft pull request"]
    C1 -->|"push fails"| C6["Record publish_failed"]
    C2 -->|"PR operation fails"| C6
    C2 -->|"PR created or updated"| C3{"markReady enabled AND verifier passed AND Sonar passed?"}
    C3 -->|"yes"| C4["Mark PR ready for review"]
    C3 -->|"no"| C5["Keep PR as draft with check evidence"]

    S --> Z["Save state and write execution / morning reports"]
    H --> Z
    C0 --> Z
    C4 --> Z
    C5 --> Z
    C6 --> Z
    Z --> WATCH{"Watch mode active and time remains?"}
    WATCH -->|"yes"| C
    WATCH -->|"no"| END(["End run; unfinished work can resume next run"])
```

</details>

### Workflow decisions and retry rules

| Decision or check result | What Night Agents does |
|---|---|
| Analyzer returns `report_only` | Marks the issue as skipped. It does not enter the coding stage. |
| Analyzer returns `needs_human` | Marks the issue for human attention. It does not enter the coding stage. |
| Fixer returns a patch | The patch is inspected before local verification. Tirion does not publish or approve the patch itself. |
| A retryable Fixer attempt or local verification fails | Records the failure as feedback and retries while the configured attempt budget remains. The example configuration sets `maxAttempts` to `3`. |
| Local verification is `unavailable` | Routes the issue to `needs_human`; an unavailable check is not treated as a pass. |
| SonarQube returns `failed` | Sends the quality-gate feedback back to the Fixer for another bounded attempt. |
| SonarQube returns `unavailable` | Records the unavailable result without treating it as a pass. The workflow can still publish a draft PR with a warning. |
| SonarQube is disabled | Records `not_run`. This is not a pass; any published PR remains a draft and carries a missing-evidence warning. |
| The attempt limit is reached | Marks the issue `needs_human`. |
| PR publishing is disabled | Marks the verified work completed without creating a branch or pull request. |
| PR publishing is enabled | Pushes only the reported changed files to a branch under the configured prefix and creates or updates a draft PR. |

### The fix loop: Omega, Tirion and SonarQube

Omega orchestrates the workflow. Tirion is the coding worker. A failed local verification or failed SonarQube quality gate becomes feedback for another Fixer attempt. Retryable Fixer failures, failed local verification, and failed SonarQube quality gates consume the configured attempt budget. The example configuration sets `maxAttempts` to three; reaching the limit routes the issue to `needs_human`.

An unavailable SonarQube scan is different from a failed quality gate: it does not trigger another code-fix attempt, but it is never treated as a pass. The publisher can still open a draft PR with a warning. A PR is marked ready only when `pr.markReady` is enabled and both local verification and SonarQube are recorded as passed.

## Agent and module responsibilities

Omega is the workflow orchestrator. The named components below are the implemented workflow roles and supporting modules; not every module is an independent autonomous agent.

| Role / module | Input | Responsibility and output | Handoff |
|---|---|---|---|
| **Omega orchestrator** — `src/omega/orchestrator.js` | Issue batch, config, dependencies, state store | Defines and runs the staged Omega workflow: analyzer, fix/verify, publisher. Captures Omega events and writes an Omega execution JSON report. | Calls the pipeline tools and then reporting/delivery. |
| **Analyzer** — `src/pipeline/plugins.js`, optional `src/analyzer/index.js` | GitHub issue | Default: derives a problem statement from title/body and reads routing labels. Optional custom analyzer: can select relevant files, run parallel analyses, and produce a decision with allowed files. | Fixer, report-only, or human-attention path. |
| **Fixer adapter** — `src/fixer/index.js` | Issue, decision, previous check feedback, attempt number | Adapts the pipeline contract to the Tirion candidate runner; returns status, worktree, changed files, and provider attempts. | Patch inspector and pipeline verifier. |
| **Tirion coding worker** — `src/fixer/coding-worker.js` | Validated decision, approved files, feedback | Runs Tirion CLI in build mode in a dedicated worktree. Its prompt limits the task to approved files and prohibits committing, pushing, or opening PRs. | Returns a candidate patch; it does not approve or publish it. |
| **Patch inspector / worktree manager** — `src/fixer/` | Candidate worktree and decision contract | Validates worktree identity, base commit, changed paths, and allowed-file boundaries. | Supplies patch metadata to the verifier. |
| **Verifier** — `src/pipeline/verifier.js` | Worktree, changed files, verification config | Checks syntax and configured limits; runs the target repository's tests when a usable test command exists. | Failed feedback returns to Fixer; unavailable checks require human attention. |
| **SonarQube gate** — `src/pipeline/sonar.js` | Worktree and Sonar config | Runs scanner, waits for compute-engine completion, and reads quality-gate status and available issue details. | Failed gate feedback returns to Fixer; unavailable is recorded as unavailable. |
| **Publisher** — `src/pipeline/publisher.js` | Verified patch, issue, verification and Sonar evidence | Commits only reported changed files to a branch under the configured prefix and opens or updates a draft PR. | Records PR and labels in the issue/run state. |
| **NightWatch reporting** — `src/reporting/` | Validated execution snapshot | Produces a Markdown morning brief and detailed execution report with task verdicts, checks, attempts, and attention items. | Optional email/voice delivery. |

## Technology

| Technology | Use in this repository |
|---|---|
| [Node.js](https://nodejs.org/) | JavaScript ES modules and CLI runtime. Use Node **22.18 or later**: the locked Omega packages declare that minimum even though the package's `engines` field currently says `>=20`. |
| [Omega Core](https://github.com/future-agi/omega) — `@future-agi/omega-core` 1.5.0 | Defines and executes the staged workflow. |
| [Omega Memory](https://github.com/future-agi/omega) — `@future-agi/omega-memory` 1.5.0 | Installed dependency; the pipeline's explicit durable checkpoint file is implemented in the repository's state store. |
| [Omega SDK](https://github.com/future-agi/omega) — `@future-agi/omega-sdk` 1.5.0 | Installed dependency. |
| [Tirion](https://github.com/tirioncode/tirion) | External CLI invoked by the coding worker; not an npm dependency in this package. |
| [SonarQube Cloud](https://sonarcloud.io/) | Optional scanner and quality-gate integration. |
| [GitHub REST and GraphQL APIs](https://docs.github.com/en/rest) | Issue intake, labels, branches, commits, draft PR creation/update, and optional mark-ready operation. |
| [Gemini](https://ai.google.dev/gemini-api/docs) and OpenAI-compatible APIs | Model endpoints supported by the LLM router. |
| [Nodemailer](https://nodemailer.com/) | Gmail SMTP morning-report delivery. |
| [dotenv](https://github.com/motdotla/dotenv) | Declared dependency; runtime loads `.env` through Node's `process.loadEnvFile()` when available. |

The locked direct dependency versions are Omega packages `1.5.0`, `dotenv 16.6.1`, and `nodemailer 10.6.8`. The manifest's declared ranges are shown in `package.json`.

## Repository layout

```text
night-agents/
├── src/
│   ├── analyzer/       # Optional model-assisted issue analysis
│   ├── delivery/       # Morning email and optional voice-note delivery
│   ├── fixer/          # Tirion worker, decision contract, patch and worktree controls
│   ├── llm/            # Provider routing and secret redaction
│   ├── omega/          # Omega workflow orchestration
│   ├── pipeline/       # GitHub client, stages, verifier, Sonar, state, publisher, watch mode
│   ├── reporting/     # Snapshot validation and Markdown report generation/writing
│   └── util/           # Shared process, Git and logging utilities
├── scripts/
│   ├── check.mjs       # Syntax-check JS files in src, test and scripts
│   ├── demo.mjs        # Local pipeline demonstration using fakes
│   ├── install.mjs     # Project setup helper
│   └── test-pipeline.mjs
├── test/               # Unit and integration tests, including pipeline/recovery tests
├── .env.example        # Secret/configuration variable template
├── night-agents.config.example.json
├── sonar-project.properties
├── run-fixer.js        # Tirion candidate/profile runner
├── PIPELINE_README.md  # Pipeline contract and operational details
├── package.json
├── package-lock.json
└── README.md
```

Runtime-created data is written to `.night-agents/`, `runs/`, and `reports/` by default. The public repository includes the submission log at [`runs/night-2026-12-21`](runs/night-2026-12-21); other runtime state and generated reports should remain local unless they are reviewed and sanitized before publication.

## Getting started

### Prerequisites

- Node.js **22.18+** and npm.
- Git available on `PATH`.
- [Tirion CLI](https://github.com/tirioncode/tirion) installed and configured with at least one supported provider profile for code implementation.
- A GitHub personal access token with access to the target repository. The pipeline needs issue read access and, when publishing is enabled, contents and pull-request write access.
- A separate target repository clone for the Fixer, plus an empty worktree directory outside that clone.
- SonarQube scanner and credentials only if the Sonar stage is enabled.
- Gmail app-password configuration only if email delivery is required; `espeak-ng` only if voice-note generation is enabled.

### 1. Clone and install

```bash
git clone https://github.com/priyaS008/night-agents.git
cd night-agents
npm ci
```

### 2. Create local environment and config files

**Windows PowerShell**

```powershell
Copy-Item .env.example .env
Copy-Item night-agents.config.example.json night-agents.config.json
```

**Linux / macOS**

```bash
cp .env.example .env
cp night-agents.config.example.json night-agents.config.json
```

### 3. Configure the target repository

Edit `night-agents.config.json` and set at least:

- `github.repository`: target in `OWNER/REPO` form.
- `repoPath`: target repository path.
- `github.baseBranch`: base branch, normally `main`.
- `fixer.module`: path to the Fixer adapter. The example points to `./src/fixer/index.js`.
- `pr.enabled`: leave false for a dry-run workflow; enable only after reviewing permissions and target paths.
- `sonar.enabled`: set true only after configuring the Sonar fields and installing the scanner.

Set the corresponding secrets in `.env`. Keep the target repo path and worktree root valid for your operating system. The worktree root must be outside the target repository clone.

### 4. Check configuration and CLI options

```bash
npm run night -- --help
npm run night:check
```

The first command prints the CLI options. The second syntax-checks JavaScript files under `src/`, `test/`, and `scripts/`; it is not a full test run.

## Configuration

The JSON config is the source of non-secret workflow settings. Environment variables supply credentials and selected provider/runtime overrides. The checked-in `.env.example` is a template; it does not include every optional variable consumed by the source.

### Core environment variables

| Variable | Purpose | Required when |
|---|---|---|
| `GITHUB_TOKEN` | GitHub API authentication. | Always for the main pipeline. |
| `GITHUB_REPOSITORY` | Optional environment override for `github.repository` in `OWNER/REPO` form. | Optional if set in JSON config. |
| `FIXER_REPO_PATH` | Local clone of the repository the Fixer will modify. | Fixer implementation is enabled. |
| `FIXER_WORKTREE_ROOT` | Empty directory outside the target clone for isolated worktrees. | Fixer implementation is enabled. |
| `FIXER_BASE_REF` | Fallback base ref for the Fixer; config's GitHub base branch takes precedence in the adapter. | Optional; defaults to `main`. |
| `SONAR_TOKEN` | SonarQube authentication token. | When `sonar.enabled` is true. |
| `SONAR_HOST_URL` | SonarQube server URL (for SonarQube Cloud, use the Cloud host). | When `sonar.enabled` is true. |
| `SONAR_PROJECT_KEY` | Sonar project key environment override. | When `sonar.enabled` is true. |
| `SONAR_ORGANIZATION` | SonarQube Cloud organization key. | When required by the Cloud project. |

### Model-provider variables

| Variable | Purpose | Required when |
|---|---|---|
| `GEMINI_API_KEY` | Primary Gemini key for the LLM router / analyzer. | A model-backed analyzer uses Gemini. |
| `GEMINI_API_KEY_2` | Secondary Gemini profile/key. | Optional additional candidate. |
| `GROQ_API_KEY` | Groq key for the router; also fallback for Tirion's Groq profile. | A configured route uses Groq. |
| `GEMINI_MODEL`, `GEMINI_MODEL_2` | Override the two Gemini model names. | Optional. |
| `GROQ_MODEL`, `GROQ_BASE_URL` | Override Groq model or compatible endpoint. | Optional. |
| `OPENROUTER_API_KEY`, `OPENROUTER_BASE_URL`, `OPENROUTER_MODEL` | Optional OpenRouter provider. | When OpenRouter is selected. |
| `CEREBRAS_API_KEY`, `CEREBRAS_BASE_URL`, `CEREBRAS_MODEL` | Optional Cerebras provider. | When Cerebras is selected. |
| `LLM_CUSTOM_BASE_URL`, `LLM_CUSTOM_MODEL`, `LLM_CUSTOM_API_KEY` | Optional OpenAI-compatible endpoint. | When the custom provider is selected. |
| `LLM_PROVIDER_ORDER` | Comma-separated provider order; supported names are `gemini`, `groq`, `gemini-2`, `openrouter`, `cerebras`, and `custom`. | Optional. |
| `ANALYZER_PICKER_GEMINI_KEY`, `ANALYZER_ANALYSIS_GEMINI_KEY`, `ANALYZER_DECISION_GEMINI_KEY` | Per-step analyzer keys; fall back to shared Gemini/Groq keys. | Only for the optional model-assisted analyzer. |

### Tirion and delivery variables

| Variable | Purpose | Required when |
|---|---|---|
| `FIXER_PROFILES` | Ordered Tirion profiles; default candidates are `google,google-2,groq`. | Optional. |
| `TIRION_GEMINI_KEY`, `TIRION_GEMINI_KEY_2` | Separate credentials for the two Gemini Tirion profiles. | When using the corresponding profile. |
| `TIRION_GROQ_KEY` | Tirion Groq profile key; falls back to `GROQ_API_KEY`. | When using the Groq profile without shared Groq key. |
| `FIXER_GOOGLE_MODEL`, `FIXER_GOOGLE_2_MODEL`, `FIXER_GROQ_MODEL` | Override the model used by each Tirion profile. | Optional. |
| `FIXER_RATE_LIMIT_ROUNDS`, `FIXER_RATE_LIMIT_WAIT_MS` | Number of rate-limit retry rounds and wait duration in milliseconds. | Optional; defaults are defined in `run-fixer.js`. |
| `GMAIL_USER` | Gmail sender account. | Email delivery. |
| `GMAIL_APP_PASSWORD` | Gmail app password. | Email delivery. |
| `MORNING_REPORT_EMAIL_TO` | Morning-report recipient. | Email delivery. |
| `MORNING_VOICE_NOTE` | Set to `1` to generate a WAV voice note using `espeak-ng`. | Optional; off by default. |

Do not commit `.env`, live tokens, app passwords, or local config containing secrets. Use placeholders in shared configuration examples.

### Relevant JSON configuration

The checked-in `night-agents.config.example.json` documents these main settings:

| Setting | Example default | Meaning |
|---|---:|---|
| `label` | `agent-ready` | Issue label to poll. |
| `issueLimit` | `5` | Maximum issues in a batch. |
| `maxAttempts` | `3` | Fixer/verification attempt limit per issue. |
| `github.repository` | `OWNER/REPO` | Target GitHub repository. |
| `github.baseBranch` | `main` | Base branch. |
| `pr.enabled` | `true` | Enable branch push and draft PR creation. |
| `pr.branchPrefix` | `night-agents/` | Namespace for issue branches. |
| `pr.markReady` | `false` | Require an explicit configuration choice before marking PRs ready. |
| `verify.maxChangedFiles` | `10` | Maximum changed files accepted by the verifier. |
| `sonar.enabled` | `false` | Enable SonarQube analysis. |
| `fixer.module` | `./src/fixer/index.js` | Fixer module loaded by the pipeline. |
| `analyzer.module` | empty | Optional custom analyzer module; empty uses the built-in issue-text analyzer. |

See [`PIPELINE_README.md`](PIPELINE_README.md) for the Fixer contract and gate details.

## Run commands

All commands below are declared in `package.json`.

| Command | Action |
|---|---|
| `npm run night` | Run one pipeline cycle against the configured issue queue. |
| `npm run night -- --issues 12,13` | Run explicit issue numbers. |
| `npm run night:dry` | Run Fixer and verification with PR publishing disabled. |
| `npm run night:dry -- --issues 12` | Dry-run a selected issue. |
| `npm run night -- --watch` | Poll for new labelled issues every 5 minutes until stopped. |
| `npm run night -- --watch --interval 5 --max-hours 6` | Watch for up to six hours, polling every five minutes. |
| `npm run night:demo` | Run the scripted pipeline demonstration against a throwaway local repository and fake dependencies. |
| `npm run night:check` | Syntax-check JS files in `src/`, `test/`, and `scripts/`. |
| `npm test` | Run the Node.js test files selected by the package script. |
| `npm run test:pipeline` | Run pipeline and reporting test files selected by the helper script. |

To see every supported CLI flag:

```bash
npm run night -- --help
```

Supported flags include `--config`, `--issues`, `--watch`, `--interval`, `--max-hours`, `--no-resume`, `--resume`, `--dry-run`, and `--help`. An unfinished run resumes by default; `--no-resume` starts a fresh run.

A command being available does not mean it has succeeded in your environment. Live GitHub, Tirion, model-provider, and SonarQube credentials are needed for a real end-to-end run.

## Verification, publishing, and recovery

### Local verification

The verifier checks that the patch changes at least one file, stays within `verify.maxChangedFiles`, and avoids configured blocked paths (by default environment files, `.github/`, `.git/`, and `node_modules/`). It syntax-checks changed JavaScript and JSON files. If the target repository has a usable `npm test` script, or a test command is configured, it runs that command and records parseable test counts.

### SonarQube quality gate

When enabled, the Sonar stage:

1. Generates an LCOV coverage report when a compatible `test/` directory is present.
2. Runs the configured scanner against the Fixer worktree.
3. Waits for the server-side analysis to finish.
4. Reads the project quality-gate result and available issue details.

A failed quality gate becomes Fixer feedback for another bounded attempt. A scanner/server problem is recorded as `unavailable`, never as `passed`. When Sonar is disabled, the result is `not_run`. Missing quality evidence is called out in the draft PR body and report.

### Draft publishing

The publisher stages only the changed files reported by the Fixer, commits them, and pushes to a branch under `pr.branchPrefix` (default `night-agents/issue-N`). It then creates or updates a **draft** PR. The publisher refuses branch names outside the configured namespace. The PR is marked ready only when `pr.markReady` is true and both verification and SonarQube are passed.

### Persistent state and restart behaviour

The state store writes JSON to `.night-agents/state.json` by default. Each save writes a temporary file and renames it into place. Pipeline events are saved after each stage; the main entry point loads an unfinished state and resumes it unless `--no-resume` is supplied. Completed/terminal issue records are skipped on subsequent processing.

The daily log is written under `runs/night-YYYY-MM-DD.log`. It is timestamped and appends on restart. The logger redacts configured secret values and token-like strings before writing.

For run evidence, see [Night Shift submission evidence](#night-shift-submission-evidence).

### Pull-the-plug test

We ran a pull-the-plug test on 21 December 2026: the run was interrupted while working and started again, then continued from the saved state. In [`runs/night-2026-12-21`](runs/night-2026-12-21), the watch process starts a cycle at 10:07:19 UTC, starts again at 10:09:02 UTC, and the resumed run `run-20261221-100720-resume1` completes with both issues recorded as completed by 10:09:49 UTC.

The same committed log also records a separate **7-hour watch-mode session** on 21 December 2026: it starts at 15:51:26 UTC and ends at 22:51:26 UTC after 74 cycles. The log is the published timestamp evidence for the six-hour runtime requirement. No video of the recovery test is currently linked in this repository.

#### Command, output and flow

Watch mode, with the settings shown in the log:

```powershell
npm run night -- --watch --interval 1 --max-hours 0.1
```

Selected lines from the committed log (timestamps are UTC):

```text
# Pull-the-plug recovery
2026-12-21T10:07:19.768Z Watch mode on: checking every 1 min, stopping after 0.1 h.
2026-12-21T10:07:20.587Z Cycle 1: working on 2 issue(s).
2026-12-21T10:09:02.151Z Watch mode on: checking every 1 min, stopping after 0.1 h.
2026-12-21T10:09:03.005Z Cycle 1: working on 1 issue(s).
2026-12-21T10:09:49.320Z Omega workflow: succeeded
2026-12-21T10:09:49.331Z Run run-20261221-100720-resume1: completed  {"completed":2}

# Separate seven-hour watch-mode evidence
2026-12-21T15:51:26.353Z Watch mode on: checking every 5 min, stopping after 7 h.
2026-12-21T15:51:27.475Z Cycle 1: working on 5 issue(s).
2026-12-21T22:51:26.753Z Watch mode finished after 74 cycle(s), 7.00 h.
```

```mermaid
flowchart LR
    A["Start: 2 issues"] --> B["Program stopped"]
    B --> C["Start again"]
    C --> D["Load saved state"]
    D --> E["1 issue left to work on"]
    E --> F["Run completed: 2 issues"]
```

## NightWatch morning report

NightWatch turns the persisted run snapshot into a readable handover. The Markdown report includes:

- Overall run status, run ID, repository, start/finish times, and duration.
- Task board with task status, verdict, test counts, verification, Sonar status, and changed-file count.
- Completed work and tasks needing attention.
- Provider/model attempts and recorded failures.
- Recovery/interruption events.
- An explicit note that missing evidence is not a pass.

The report's “Ready for review” verdict is deliberately strict: a task must be completed, verification must be passed, SonarQube must be passed, and at least one passing test must be recorded. Otherwise the verdict is not green.

Email delivery uses Gmail SMTP through Nodemailer. A delivery ledger tracks per-run email status to avoid duplicate sends after a restart. Voice notes are optional, generated locally by `espeak-ng`, and attached to the email when generated.

### Example output — illustrative, not an actual execution result

```text
NIGHTWATCH — MORNING BRIEF
Run: run-example-001
Repository: OWNER/REPO
Run status: partial

TASKS
#42  completed      verification: passed   Sonar: passed
#43  needs_human    verification: failed    Sonar: not_run
#44  skipped        report-only decision

SUMMARY
1 completed · 0 failed · 1 needs human · 1 skipped

NEEDS YOUR ATTENTION
- #43: automated checks did not approve the patch.
- #43: review the recorded verifier feedback before retrying.

QUALITY
- Missing or unavailable checks are not treated as passed.
- Draft pull requests require human review before merge.
```

The example is illustrative. Actual statuses, counts, test evidence, and links come from the run snapshot.

## Security and safe operation

- Keep tokens, API keys, Gmail app passwords, and local secrets in environment variables, not committed JSON or Markdown.
- Use a GitHub token scoped to the target repository and only the permissions needed for issue reads and branch/PR writes.
- Configure `repoPath` and `FIXER_REPO_PATH` deliberately; configure `FIXER_WORKTREE_ROOT` outside the target clone.
- The Tirion worker receives an approved file list and is instructed not to access secrets, edit unrelated files, install packages, use the network, commit, or publish.
- Patch inspection and the verifier independently check the resulting worktree and changed paths.
- The publisher commits only the changed files reported by the Fixer and pushes only to the configured branch namespace.
- Keep PRs as drafts until a human has reviewed the diff and evidence. Do not enable `pr.markReady` merely to bypass review.
- Treat issue descriptions, model output, logs, and generated patches as untrusted input. Review before merging.

These controls reduce risk; they are not a guarantee that an AI-generated patch is safe or correct.

## Tests and code quality

The project uses Node's built-in test runner. Test files cover the analyzer, coding worker, decision contract, delivery, integration, Omega recovery/stages, patch inspection, report generation/validation/writing, provider routing, worktree management, watch mode, and pipeline behaviour.

Run:

```bash
npm test
npm run test:pipeline
npm run night:check
```

The repository's test suite includes local/fake integrations. Passing local tests does not establish that live GitHub, Tirion, model-provider, Gmail, or SonarQube credentials work. No test result is claimed here because the tests were not executed as part of this documentation audit.

### SonarQube Cloud

- [Night Agents SonarQube Cloud project](https://sonarcloud.io/project/overview?id=priyaS008_night-agents)
- [`sonar-project.properties`](sonar-project.properties)

The scanner integration is configurable and disabled in the example JSON config. On 23 December 2026, the SonarQube Cloud dashboard showed the **main quality gate as passed**, with 0 open issues and 1.9% duplication. Coverage showed no data. Check the dashboard for the current result.

## Known limitations and current evidence

- `package.json` still identifies the npm package as `fei-agent` and contains an older FEI project description. This README does not silently rewrite package metadata.
- The package manifest says Node `>=20`, but the locked Omega 1.5.0 packages declare Node `>=22.18.0`; use Node 22.18+.
- The example config has Sonar disabled and the analyzer module blank. A default run therefore uses the built-in issue-text analyzer and does not run Sonar until configured.
- Tirion is an external executable, not a dependency installed by `npm ci`. Its CLI and provider profiles must be installed/configured separately.
- The README's package scripts include `night:demo`, `night:check`, and `test:pipeline`; the older pipeline guide refers to script aliases that do not match the current `package.json`. Follow the commands in this README and `package.json`.
- The public repository includes a committed seven-hour watch-mode log and restart/resume evidence under `runs/night-2026-12-21`. A generated Markdown morning report and a public demo-video link are not currently published in the inspected repository.
- The repository does not include a `.github/workflows/` directory at the inspected revision.
- The repository's public tree contains `LICENSE` (AGPL-3.0), but no separate contribution guide was found.

## Night Shift submission evidence

The [WeMakeDevs Night Shift rules](https://www.wemakedevs.org/hackathons/nightshift/rules) set the submission deadline as **Wednesday, 23 December 2026, 11:59 PM IST**. Required evidence includes a public repository with an open-source license, Tirion usage, agents running on Omega, a passing SonarQube Cloud quality gate on `main`, at least six hours of unattended execution with a log, a pull-the-plug recovery demonstration in a demo video of no more than three minutes, and the submission feedback form.

| Evidence item | Current public evidence |
|---|---|
| Public GitHub repository | [priyaS008/night-agents](https://github.com/priyaS008/night-agents) |
| Omega workflow implementation | `src/omega/orchestrator.js` |
| Tirion worker integration | `src/fixer/coding-worker.js`, `src/fixer/index.js`, `run-fixer.js` |
| SonarQube Cloud project | [Open dashboard](https://sonarcloud.io/project/overview?id=priyaS008_night-agents) — this README records a passing main-branch quality gate on 23 December 2026; verify the live status again before submission. |
| Six-hour unattended run log | **Published:** [`runs/night-2026-12-21`](runs/night-2026-12-21) records a 7.00-hour watch-mode session on 21 December 2026 (15:51:26–22:51:26 UTC; 74 cycles). |
| Pull-the-plug recovery recording/log | **Log published:** [`runs/night-2026-12-21`](runs/night-2026-12-21) records the 21 December restart/resume test and completion of two issues. The required demo video must show this recovery. |
| Morning report artifact | Report generator and delivery implementation are present; no actual Markdown morning report is published in the inspected repository. |
| Demo video (≤ 3 minutes) | No verified public video link is included in this README. Add the public video URL after uploading it; the video must show Tirion, agents running on Omega, and the pull-the-plug test. |
| Night Shift feedback form | Complete the official feedback form during submission. Completion cannot be verified from this repository. |

Do not add fabricated logs, staged recovery output, or a passing quality-gate badge. Publish evidence only after the corresponding run or demonstration has actually happened.

## Roadmap

These are potential follow-ups, not claims of current functionality:

- Add the public link to the required three-minute demo video showing Tirion, Omega execution, and the restart-resume test.
- Keep the SonarQube Cloud quality gate passing on `main`, and add coverage reporting for it.
- Align package metadata and Node engine declaration with the Night Agents project and locked Omega runtime requirement.
- Add a CI workflow for repeatable test and documentation checks.
- Add a concise contribution guide and documented local setup validation.

## Contributing

Contributions should preserve the pipeline's evidence-first behaviour.

1. Open an issue describing the problem or proposed change.
2. Keep changes scoped and add or update tests for behaviour changes.
3. Run `npm test`, `npm run test:pipeline`, and `npm run night:check`.
4. Never include secrets, local state, private run logs, or credentials in a pull request.
5. Describe any external service configuration needed to reproduce the change.

There is no separate `CONTRIBUTING.md` in the inspected repository. Open a GitHub issue before substantial changes so the intended scope can be discussed.

## License

This repository includes [LICENSE](LICENSE) and is licensed under the **GNU Affero General Public License v3.0 (AGPL-3.0)**.

---

**NIGHT AGENTS**  
*Let agents work overnight. Wake up to verified outcomes — and a report that tells you what really happened.*
