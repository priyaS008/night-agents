import 'dotenv/config';

async function runAgent() {
  console.log("Starting agent for MedJerry/fei_hCK_TEST...");

  const githubToken = process.env.GITHUB_TOKEN;
  const geminiApiKey = process.env.LEGACY_AGENT_GEMINI_KEY || process.env.GEMINI_API_KEY;

  if (!githubToken) {
    throw new Error("GITHUB_TOKEN is not set in environment or .env");
  }
  if (!geminiApiKey) {
    throw new Error("GEMINI_API_KEY is not set in environment or .env");
  }

  // Fetch GitHub issues labelled 'agent-ready' from MedJerry/fei_hCK_TEST using GitHub REST API
  console.log("Fetching issues labelled 'agent-ready' from MedJerry/fei_hCK_TEST...");
  const issuesResponse = await fetch("https://api.github.com/repos/MedJerry/fei_hCK_TEST/issues?labels=agent-ready&state=open", {
    headers: {
      "Authorization": `Bearer ${githubToken}`,
      "Accept": "vnd.github+json",
      "User-Agent": "fei-agent"
    }
  });

  if (!issuesResponse.ok) {
    throw new Error(`Failed to fetch issues: ${issuesResponse.status} ${issuesResponse.statusText} - ${await issuesResponse.text()}`);
  }

  const issues = await issuesResponse.json();
  console.log(`Found ${Number(issues.length)} issue(s). Processing with Gemini (gemini-3.5-flash-lite)...`);

  for (const issue of issues) {
    console.log(`\nProcessing Issue #${issue.number}: ${String(issue.title).replace(/[\r\n]+/g, ' ')}`);

    const prompt = `Please write a clear, concise problem statement based on the following GitHub issue:\n\nTitle: ${issue.title}\n\nBody:\n${issue.body || '(No body provided)'}`;

    // Call Gemini API directly using REST endpoint for gemini-3.5-flash-lite
    const geminiResponse = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${geminiApiKey}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        contents: [
          {
            parts: [
              { text: prompt }
            ]
          }
        ]
      })
    });

    if (!geminiResponse.ok) {
      throw new Error(`Failed to generate content from Gemini: ${geminiResponse.status} ${geminiResponse.statusText} - ${await geminiResponse.text()}`);
    }

    const geminiData = await geminiResponse.json();
    const problemStatement = geminiData.candidates?.[0]?.content?.parts?.[0]?.text || "(No response generated)";

    console.log("--- Problem Statement ---");
    console.log(problemStatement.trim());
    console.log("-------------------------");
  }

  console.log("\nAgent execution completed successfully.");
}

runAgent().catch((err) => {
  console.error("Error running agent:", err);
  process.exit(1);
});
