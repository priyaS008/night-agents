import 'dotenv/config';
import { agent, runAgent, tool } from '@future-agi/omega-core';

// Define a tool to fetch open GitHub issues labeled 'agent-ready' from MedJerry/fei_hCK_TEST
const fetchGitHubIssuesTool = tool({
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

// Define the Analyst agent using model as a vendor:model string
const analystAgent = agent({
  name: 'AnalystAgent',
  instructions: 'Fetch the agent-ready GitHub issues from MedJerry/fei_hCK_TEST using fetch_github_issues tool, and for each issue write a clear problem statement, then print the result.',
  model: 'google:gemini-3.5-flash-lite',
  tools: [fetchGitHubIssuesTool]
});

async function main() {
  console.log("Running AnalystAgent with Omega...");
  const result = await runAgent(
    analystAgent,
    "Fetch agent-ready GitHub issues and write a clear problem statement for each."
  );
  console.log("Result:");
  console.log(result.content);
}

if (process.env.RUN_ANALYST === 'true') {
  main().catch(err => {
    console.error("Error executing analyst-omega.js:", err);
    process.exit(1);
  });
}
