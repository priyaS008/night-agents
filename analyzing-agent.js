try { process.loadEnvFile(); } catch {}
import { agent, tool, createOmega } from '@future-agi/omega-core';
import { analyze } from './analyzing.js';

export const analyzeTool = tool({
  name: 'analyze_issue',
  description: 'Analyze an issue and code using the multi-model analysis pipeline.',
  inputSchema: {
    issueNumber: 'number',
    title: 'string',
    body: 'string',
    code: 'string'
  },
  execute: async (input) => {
    return await analyze(input);
  }
});

export const analyzingAgent = agent({
  name: 'AnalyzingAgent',
  instructions: 'Call the analyze_issue tool with the issue details, then reply with the tool\'s JSON result exactly as returned (issueNumber, problem, suggestedFix, allowedFiles, action), with no summary.',
  model: 'google:gemini-3.5-flash-lite',
  tools: [analyzeTool]
});

export const app = createOmega({
  agents: [analyzingAgent]
});
