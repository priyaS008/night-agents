try { process.loadEnvFile(); } catch {}
import { agent, tool, createOmega } from '@future-agi/omega-core';

// Define a tool to fetch open GitHub issues labeled 'agent-ready' from MedJerry/fei_hCK_TEST
export const fetchGitHubIssuesTool = tool({
  name: 'fetch_github_issues',
  description: 'Fetches open GitHub issues labeled agent-ready from MedJerry/fei_hCK_TEST',
  inputSchema: {},
  execute: async () => {
    const url = 'https://api.github.com/repos/MedJerry/fei_hCK_TEST/issues?state=open&labels=agent-ready';
    const response = await fetch(url, {
      headers: {
        'Authorization': `Bearer ${process.env.GITHUB_TOKEN}`,
        'Accept': 'application/vnd.github+json',
        'User-Agent': 'omega-analyst-agent'
      }
    });
    if (!response.ok) {
      throw new Error(`GitHub API error: ${response.status} ${response.statusText}`);
    }
    const issues = await response.json();
    return JSON.stringify(issues.map(issue => ({
      number: issue.number,
      title: issue.title,
      body: issue.body
    })));
  }
});

// Define the Analyst agent
export const analystAgent = agent({
  name: 'AnalystAgent',
  instructions: 'Fetch the agent-ready GitHub issues from MedJerry/fei_hCK_TEST using fetch_github_issues tool, and for each issue write a clear problem statement, then print the result.',
  model: 'google:gemini-3.5-flash-lite',
  tools: [fetchGitHubIssuesTool]
});

// Export app (an OmegaApp from createOmega) beside it
export const app = createOmega({
  agents: [analystAgent]
});
