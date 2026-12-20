try { process.loadEnvFile(); } catch {}
import { agent, tool, createOmega } from '@future-agi/omega-core';
import { runFixer } from './run-fixer.js';

// FIXER_REPO_PATH: local clone of the repo being fixed (must be a git repo).
// FIXER_WORKTREE_ROOT: an empty folder OUTSIDE that repo for temporary worktrees.
export const fixTool = tool({
  name: 'fix_issue',
  description: 'Run one isolated fix attempt from a Decision result (JSON string). Never commits or pushes.',
  inputSchema: { decisionJson: 'string' },
  execute: async ({ decisionJson }) => {
    let decision;
    try { decision = JSON.parse(decisionJson); }
    catch { return { ok: false, status: 'NEEDS_HUMAN', errors: ['decisionJson is not valid JSON'] }; }
    return await runFixer({
      decision,
      repositoryPath: process.env.FIXER_REPO_PATH,
      worktreeRoot: process.env.FIXER_WORKTREE_ROOT,
      baseRef: process.env.FIXER_BASE_REF || 'main'
    });
  }
});

export const fixerAgent = agent({
  name: 'FixerAgent',
  instructions: 'Call the fix_issue tool with the Decision JSON you are given, then reply with the tool\'s JSON result exactly as returned, with no summary.',
  model: 'google:gemini-3.5-flash-lite',
  tools: [fixTool]
});

export const app = createOmega({ agents: [fixerAgent] });
