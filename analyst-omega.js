import 'dotenv/config';
import { runAgent } from '@future-agi/omega-core';
import { analystAgent } from './analyst-agent.js';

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
