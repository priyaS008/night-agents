// Converts the output of analyze() (analyzing.js) into the payload that
// validateDecisionPayload() accepts. The Decision step sometimes returns
// otherIssues as objects; the Fixer contract wants plain strings.
function issueToString(item) {
  if (typeof item === 'string') return item;
  if (item && typeof item === 'object') {
    const text = item.description ?? item.issue ?? item.problem ?? '';
    const where = item.location ? ` (${item.location})` : '';
    const out = `${text}${where}`.trim();
    if (out) return out;
  }
  return JSON.stringify(item);
}

export function normalizeDecision(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  return {
    issueNumber: raw.issueNumber,
    chosen: raw.chosen,
    problem: raw.problem,
    suggestedFix: raw.suggestedFix,
    otherIssues: Array.isArray(raw.otherIssues)
      ? raw.otherIssues.map(issueToString)
      : [],
    allowedFiles: raw.allowedFiles,
    action: raw.action
  };
}
