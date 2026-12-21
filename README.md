# NIGHT AGENTS
hii
### Autonomous overnight code-maintenance agents

**Classify. Route. Verify. Report.**

Night Agents is an AI-assisted code-maintenance system designed to turn incoming GitHub issues into structured investigation, implementation, verification, and reporting workflows. It combines task-aware orchestration with specialized agent routes, configurable model-provider failover, patch checks, and a quality-gated publishing path.

> **The goal:** make overnight maintenance work traceable and resilient—and make the morning report reflect what actually happened.

---

## The challenge

A software issue rarely moves straight from description to a safe code change. It may need investigation, implementation, review, testing, quality analysis, and a clear hand-off. A single coding call does not manage that full lifecycle.

Night Agents organizes that work into explicit routes. It separates analysis from code implementation, treats verification as a distinct stage, and provides a reporting path for both completed and deferred work.

## How the workflow runs

```mermaid
flowchart TD
    A[New GitHub issue] --> B[Omega classifies workload]
    B --> C{Task type}

    C -->|Analysis / investigation| D[Analyzer route]
    C -->|Code implementation| E[Tirion coding route]
    C -->|Review / verification| F[Local verifier]
    C -->|Report only| G[NightWatch reporting]

    D --> H[Configured provider chain]
    E --> H
    H --> I[Attempt eligible provider]

    I -->|Success| J[Verify patch]
    I -->|Quota / timeout / outage| K[Select next eligible provider]
    K -->|Another provider available| I
    I -->|No provider remains| L[Save state and defer safely]

    J --> M[SonarQube quality gate]
    F --> M
    M -->|Passed| N[Merge / publish gate]
    M -->|Failed| O[Block publishing and report failure]

    N --> P[Morning report: actual outcome]
    O --> P
    L --> P
    G --> P
```

### The four task routes

| Route | What it is for | Main path |
|---|---|---|
| **Analysis / investigation** | Understand an issue and produce analysis for the next action. | Analyzer → configured provider chain |
| **Code implementation** | Work on a code change for an issue. | Tirion → configured provider chain → patch verification |
| **Review / verification** | Check a proposed change and its quality. | Local verifier → SonarQube quality gate |
| **Report only** | Produce a report without starting implementation work. | NightWatch reporting |

## Designed for resilient execution

### Task-aware orchestration

Omega classifies incoming work and directs it to the route that matches the task, rather than treating every issue as a code-generation request.

### Specialized agent routes

The Analyzer route handles investigation-oriented work. The Tirion route handles code-implementation work. Review and reporting are represented as separate workflow paths.

### Configurable provider failover

The provider router supports a configurable order of eligible model providers. The example environment configuration documents Gemini, Groq, a secondary Gemini profile, OpenRouter, Cerebras, and custom OpenAI-compatible endpoints.

When a provider encounters a retryable problem such as quota exhaustion, timeout, or outage, the workflow can attempt the next configured eligible provider. Provider availability depends on credentials, configuration, and the integrations enabled in the environment.

If the configured options are exhausted, the intended workflow is to preserve state and defer the task rather than claim that it succeeded.

### Verification before publishing

A generated patch is not automatically a successful delivery. The workflow places patch verification and a SonarQube quality-gate check before the merge/publish gate. A failed quality gate should block the publishing path and be reflected in the outcome report.

### Honest morning reporting

NightWatch reporting is intended to summarize the actual result: completed work, verification outcomes, provider failures, quality-gate failures, and work that was safely deferred. A deferred or failed task should not be reported as completed.

---

## Architecture at a glance

| Component | Responsibility |
|---|---|
| **Omega orchestrator** | Classifies workload and coordinates task routing. |
| **Analyzer** | Handles analysis and investigation work. |
| **Tirion coding route** | Handles code-implementation work. |
| **LLM provider router** | Selects configured providers and manages eligible failover. |
| **Fixer / patch controls** | Supports controlled file access, worktree handling, and patch inspection. |
| **Local verifier** | Checks proposed changes in the verification path. |
| **SonarQube / SonarCloud** | Supplies code-quality analysis and quality-gate results. |
| **NightWatch reporting** | Generates workflow outcome reports and supports morning delivery. |

## Repository layout

```text
night-agents/
├── scripts/                  # Utility, setup, demo, and check scripts
├── src/
│   ├── analyzer/             # Investigation and analysis workflow
│   ├── delivery/             # Morning report delivery
│   ├── fixer/                 # Patch controls, coding worker, and worktrees
│   ├── llm/                   # Provider routing and secret redaction
│   ├── omega/                 # Workload orchestration
│   ├── pipeline/              # Pipeline execution, verification, and publishing
│   └── reporting/             # Report generation, validation, and writing
├── test/                      # Automated tests
├── .env.example               # Example environment variables (placeholders)
├── night-agents.config.example.json
├── package.json
├── package-lock.json
├── PIPELINE_README.md         # Additional pipeline documentation
└── README.md
```

## Getting started

### Prerequisites

- Node.js and npm
- Git
- Access to the GitHub repository and any repositories the workflow is configured to process
- Credentials for the model providers and external services you choose to enable
- SonarQube / SonarCloud configuration when using the quality-analysis stage

Use the Node.js version supported by the project and your environment. Check the package configuration before selecting a runtime version.

### 1. Clone the repository

```bash
git clone https://github.com/priyaS008/night-agents.git
cd night-agents
```

### 2. Install dependencies

```bash
npm install
```

### 3. Create your local environment file

**Windows PowerShell**

```powershell
Copy-Item .env.example .env
```

**Linux / macOS**

```bash
cp .env.example .env
```

### 4. Configure the environment

Edit `.env` locally and provide only the credentials and settings required for the routes you intend to run. The committed `.env.example` is a template; it is not a place to store live credentials.

The example configuration documents settings for areas such as:

- GitHub access
- Gemini and Groq credentials
- Optional OpenRouter, Cerebras, and custom provider settings
- Provider ordering and secondary model profiles
- Fixer repository and worktree locations
- Analyzer and Tirion credentials
- Morning report email delivery

For fixer workflows, review the repository path, worktree root, and base reference carefully. The worktree location should follow the constraints documented in the project configuration and pipeline documentation.

### 5. Inspect available commands

```bash
npm run
```

This lists the scripts declared by the checked-out version of `package.json`. Use the appropriate project script for checks, tests, demos, or pipeline execution. See [`PIPELINE_README.md`](PIPELINE_README.md) for additional pipeline-specific guidance.

---

## Configuration and security

- Keep `.env` local. Never commit API keys, GitHub tokens, Gmail app passwords, or other secrets.
- Use `.env.example` for placeholder names and setup guidance only.
- Keep local credentials and machine-specific configuration out of commits.
- Use the minimum permissions required for GitHub and external integrations.
- Configure only provider integrations for which you have valid credentials and access.
- Review the target repository, allowed file scope, and worktree path before enabling automated changes.

## Quality and operational principles

1. **Route by task.** Investigation, implementation, verification, and reporting are different jobs.
2. **Treat provider failure explicitly.** Try only configured, eligible fallbacks; do not assume every provider is available.
3. **Verify before publishing.** A generated patch is not proof that a change is correct.
4. **Respect the quality gate.** A failed quality gate is a failed checkpoint, not a pass.
5. **Defer safely.** When work cannot complete, preserve its state and report the limitation.
6. **Report honestly.** Distinguish completed, failed, blocked, and deferred outcomes.

## Project status

Night Agents is a hackathon project and an evolving software prototype. The repository includes implementation modules, scripts, configuration examples, and automated tests. Actual behavior depends on the code version, environment variables, service credentials, and external integrations configured at runtime.

A successful GitHub upload does not by itself establish that every integration is operational or that the SonarQube quality gate has passed. Run the relevant checks in the target environment and resolve any failed quality conditions before presenting the project as passing.

## Documentation

- [`PIPELINE_README.md`](PIPELINE_README.md) — additional pipeline documentation.
- [GitHub repository](https://github.com/priyaS008/night-agents) — source code, issues, and project history.

---

<div align="center">

**NIGHT AGENTS**  
*Let agents work overnight. Wake up to verified outcomes.*

</div>
```
