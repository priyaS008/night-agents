# Night Agents

**A work-in-progress agent system for turning GitHub issues into clearer, actionable engineering tasks.**

Night Agents is an early prototype built around GitHub issue intake, Gemini-powered problem-statement generation, and an Omega-based AnalystAgent. The goal is to grow this foundation into a guarded code-maintenance workflow in which issues are analysed, fixes are proposed, changes are verified, and the results are reported transparently.

> **Project status:** Prototype / active development. The repository currently contains issue retrieval and analysis code. Automated code changes, pull-request creation, CI/test orchestration, SonarQube checks, and the full multi-agent workflow are roadmap items—not capabilities claimed by the current implementation.

## What exists today

The current source contains two ways to process open GitHub issues labelled `agent-ready` from the repository `MedJerry/fei_hCK_TEST`:

1. **Direct Gemini flow (`index.js`)** — retrieves matching open issues through the GitHub REST API, sends each issue's title and description to the configured Gemini API model, and prints the generated problem statement to the terminal.
2. **Omega Analyst flow (`analyst-agent.js` + `analyst-omega.js`)** — defines an Omega tool that retrieves the same labelled issues, registers an `AnalystAgent` configured with a Gemini model, and provides an opt-in script for running that agent through Omega.

The current flow is intentionally narrow: it helps turn an issue into a clearer problem statement. It does not yet modify source code or open pull requests.

## Current architecture

```mermaid
flowchart TD
    A[Open GitHub issues labelled agent-ready] --> B{Execution path}
    B --> C[index.js]
    C --> D[GitHub REST API]
    D --> E[Gemini API]
    E --> F[Print problem statement]
    B --> G[analyst-omega.js]
    G --> H[AnalystAgent]
    H --> I[fetch_github_issues tool]
    I --> J[GitHub REST API]
    J --> K[Gemini through Omega]
    K --> L[Print agent result]
```

`omega.studio.json` registers `AnalystAgent` for Omega Studio discovery.

## Repository structure

```text
night-agents/
├── analyst-agent.js           # Omega tool and AnalystAgent definition
├── analyst-omega.js           # Optional runner for AnalystAgent
├── analyst-omega.backup.js    # Backup copy of the earlier Omega runner/agent
├── index.js                   # Direct GitHub + Gemini issue-processing flow
├── omega.studio.json          # Omega Studio agent registration
├── package.json               # Project metadata and dependencies
├── package-lock.json          # Locked npm dependency versions
├── .gitignore                 # Files excluded from Git
└── README.md
```

Local folders such as `.omega/` and installed packages under `node_modules/` are intentionally not part of the source repository. Empty directories are not represented in Git.

## Tech stack in the current prototype

- **Node.js** — JavaScript runtime; the source uses native `fetch` and ES module `import` syntax.
- **GitHub REST API** — retrieves open issues with the `agent-ready` label.
- **Google Gemini API** — generates problem statements from issue titles and descriptions.
- **Omega (`@future-agi/omega-core`)** — defines and runs the `AnalystAgent` and its GitHub-issues tool.
- **dotenv** — loads local environment variables from `.env`.

Tirion and SonarQube Cloud are part of the wider project direction, but the files currently in this repository do not yet implement integrations with them.

## Getting started

### Prerequisites

- Node.js 18 or newer (Node.js 20 LTS or newer is recommended).
- npm.
- A GitHub personal access token with permission to read issues in the target repository.
- A Google Gemini API key.

### 1. Clone the repository

```bash
git clone https://github.com/priyaS008/night-agents.git
cd night-agents
```

### 2. Install dependencies

```bash
npm install
```

### 3. Configure environment variables

Create a local file named `.env` in the project root:

```env
GITHUB_TOKEN=your_github_token
GEMINI_API_KEY=your_gemini_api_key
```

Keep `.env` private. Never commit API keys, access tokens, Omega Studio keys, local databases, or execution traces. The repository's `.gitignore` should exclude these files.

### 4. Run the direct issue-to-problem-statement script

```bash
node index.js
```

This script reads open issues labelled `agent-ready` from `MedJerry/fei_hCK_TEST`, requests a problem statement from the Gemini model configured in `index.js`, and prints the result. The repository and model identifiers are currently hard-coded in the source.

### 5. Run the Omega AnalystAgent

The Omega runner is opt-in. In Windows Command Prompt:

```cmd
set RUN_ANALYST=true && node analyst-omega.js
```

In PowerShell:

```powershell
$env:RUN_ANALYST="true"
node analyst-omega.js
```

The runner calls `runAgent()` with the `AnalystAgent` exported by `analyst-agent.js` and prints the returned content.

> **Configuration note:** The JavaScript files use ES module syntax. If your Node.js installation does not automatically recognise this syntax for `.js` files, set `"type": "module"` in the root `package.json` before running the scripts.

## Configuration and current scope

The target GitHub repository is currently embedded in the source as `MedJerry/fei_hCK_TEST`. The Gemini model identifier is also specified in the JavaScript files. To use a different repository or model, update those source values deliberately; they are not yet exposed as configurable environment variables.

The current scripts print generated output to the terminal. They do not write issue comments, edit files, create branches, commit changes, or open pull requests.

## Roadmap

The following items describe the intended direction. They should be marked complete only after implementation and testing in this repository.

- [ ] Make the target GitHub repository, label, and model configurable.
- [ ] Add a Writer stage that converts an issue into a structured task with acceptance criteria.
- [ ] Add independent Gemini and Groq analysis and define a shared analysis-output contract.
- [ ] Add a Decision Agent that selects a safe next action, including a report-only path when evidence is insufficient.
- [ ] Add a constrained Fixer with a fallback strategy and explicit file-change boundaries.
- [ ] Add automated tests and verification gates before any proposed change is considered ready.
- [ ] Integrate SonarQube Cloud quality checks.
- [ ] Prepare pull requests only after checks pass and required human approvals are satisfied.
- [ ] Persist workflow progress and produce clear execution reports.
- [ ] Add integration tests, failure handling, retry limits, and end-to-end demonstrations.

## Safety and security principles

As the system evolves, it should follow these principles:

- Keep credentials in environment variables or a secret manager; never hard-code or commit them.
- Treat GitHub issue text and repository content as untrusted input.
- Limit agents to explicitly approved repositories, branches, and files.
- Require tests and quality checks before presenting a change as verified.
- Preserve a human approval step before merging or deploying changes.
- Record what each agent read, decided, and changed so its actions can be reviewed.

## Current limitations

- GitHub owner/repository and Gemini model identifiers are hard-coded in the current scripts.
- The direct script processes issues sequentially.
- The current source does not contain a Groq analysis path, Writer Agent, Decision Agent, Fixer, PR creator, Reporter, or SonarQube integration.
- No automated test suite is currently defined in `package.json`.
- The scripts rely on valid API credentials, network access, and model availability; successful execution has not been asserted by this README.

## Contributing

1. Create a feature branch for your change.
2. Keep credentials and local runtime data out of commits.
3. Make focused changes and explain the behaviour they add.
4. Add tests for new workflow behaviour as the test suite is introduced.
5. Document which steps are implemented, experimental, or still planned.

## License

This repository includes an MIT `LICENSE` file. See [LICENSE](LICENSE) for the full terms.

---

**Night Agents — make issue analysis clearer first; earn automation through verification.**
