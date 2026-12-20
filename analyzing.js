try { process.loadEnvFile(); } catch {}
import { agent, runAgent } from '@future-agi/omega-core';

function stripCodeFences(value) {
  let text = String(value ?? '').trim();
  if (text.startsWith('```')) {
    text = text.slice(3);
    if (text.slice(0, 4).toLowerCase() === 'json') text = text.slice(4);
  }
  if (text.endsWith('```')) text = text.slice(0, -3);
  return text.trim();
}

async function runWithRetry(fn) {
  try {
    return await fn();
  } catch (err) {
    const errStr = String(err);
    const errCode = err?.code || err?.status;
    if (errCode === 429 || errStr.includes('429') || errStr.includes('RESOURCE_EXHAUSTED') || errStr.includes('rate limit')) {
      console.log("Encountered 429 / rate limit. Waiting 60 seconds before retrying...");
      await new Promise(resolve => setTimeout(resolve, 60000));
      return await fn();
    }
    if (errCode === 'MODEL_STREAM_INTERRUPTED' || errStr.includes('MODEL_STREAM_INTERRUPTED') || errStr.includes('stream interrupted')) {
      console.log("Encountered MODEL_STREAM_INTERRUPTED. Waiting 10 seconds before retrying...");
      await new Promise(resolve => setTimeout(resolve, 10000));
      return await fn();
    }
    throw err;
  }
}

async function runAnalysisWithModel(modelName, issueText) {
  const anAgent = agent({
    name: `Analyst_${modelName.replace(/[:\/]/g, '_')}`,
    instructions: `You are an expert code analyst. Analyze the provided issue and code.
Rules:
1. otherIssues must contain only real defects visible in the code provided. Never list missing files, missing context or style opinions.
2. Never list a problem that is the main issue or that matches another open issue title.
3. Use only facts in the issue and code. If something is missing, write "not stated". Never invent details.

Return ONLY valid JSON matching this exact structure:
{
  "mainProblem": "...",
  "suggestedFix": "...",
  "otherIssues": []
}`,
    model: modelName
  });

  const result = await runAgent(anAgent, issueText);
  let content = result.content;
  if (typeof content !== 'string') {
    content = JSON.stringify(content);
  }
  // Clean markdown code blocks if present
  const cleaned = stripCodeFences(content);
  return JSON.parse(cleaned);
}

export async function analyze({ issueNumber, title, body, code = '' }) {
  const issueText = `Issue Number: ${issueNumber}
Title: ${title}
Body:
${body}
Code:
${code || 'Not provided'}`;

  // 1. Run two analyses in parallel with Promise.all (with retry handling)
  const analysisAPromise = runWithRetry(() => runAnalysisWithModel('google:gemini-3.5-flash-lite', issueText))
    .catch(err => {
      console.error("Analysis A (Gemini) failed after retry:", err);
      return null;
    });

  const analysisBPromise = runWithRetry(() => runAnalysisWithModel('groq:openai/gpt-oss-120b', issueText))
    .catch(err => {
      console.error("Analysis B (Groq) failed after retry:", err);
      return null;
    });

  const [analysisA, analysisB] = await Promise.all([analysisAPromise, analysisBPromise]);

  if (!analysisA && !analysisB) {
    throw new Error("Both Analysis A (Gemini) and Analysis B (Groq) failed.");
  }

  // If one failed, use the other one's result directly
  if (!analysisA) {
    return {
      issueNumber,
      chosen: "B",
      problem: analysisB.mainProblem,
      suggestedFix: analysisB.suggestedFix,
      otherIssues: analysisB.otherIssues || [],
      allowedFiles: [],
      action: "report"
    };
  }
  if (!analysisB) {
    return {
      issueNumber,
      chosen: "A",
      problem: analysisA.mainProblem,
      suggestedFix: analysisA.suggestedFix,
      otherIssues: analysisA.otherIssues || [],
      allowedFiles: [],
      action: "report"
    };
  }

  // 2. Decision step (Gemini) compares A and B
  const decisionAgent = agent({
    name: 'DecisionAgent',
    instructions: `You are a lead architect. Compare Analysis A (Gemini) and Analysis B (Groq) for issue #${issueNumber}.
Choose the better, more factual analysis ("A" or "B").
Rules:
1. otherIssues must contain only real defects visible in the code provided. Never list missing files, missing context or style opinions.
2. Never list a problem that is the main issue or that matches another open issue title.
3. Include "allowedFiles": an array of file paths that must change to fix the main issue, copied exactly from the "--- path ---" headers in the code section (for example ["app/index.html"]).
4. Include "action": "fix" when allowedFiles is not empty, otherwise "report".

Return ONLY valid JSON matching this exact structure:
{
  "issueNumber": ${issueNumber},
  "chosen": "A" or "B",
  "problem": "...",
  "suggestedFix": "...",
  "otherIssues": [...],
  "allowedFiles": [...],
  "action": "fix" or "report"
}
otherIssues are reported only and never fixed.`,
    model: 'google:gemini-3.5-flash-lite'
  });

  const decisionInput = `Issue Number: ${issueNumber}
Title: ${title}
Code Provided:
${code || 'Not provided'}

Analysis A (Gemini):
${JSON.stringify(analysisA, null, 2)}

Analysis B (Groq):
${JSON.stringify(analysisB, null, 2)}`;

  const decisionResult = await runWithRetry(() => runAgent(decisionAgent, decisionInput));
  let decisionContent = decisionResult.content;
  if (typeof decisionContent !== 'string') {
    decisionContent = JSON.stringify(decisionContent);
  }
  const cleanedDecision = stripCodeFences(decisionContent);
  const parsedDecision = JSON.parse(cleanedDecision);

  if (!parsedDecision.allowedFiles || !Array.isArray(parsedDecision.allowedFiles) || parsedDecision.allowedFiles.length === 0) {
    parsedDecision.action = "report";
    parsedDecision.allowedFiles = [];
  } else {
    parsedDecision.action = "fix";
  }

  return parsedDecision;
}
