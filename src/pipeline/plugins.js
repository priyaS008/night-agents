import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** Loads one named export (or the default export) from a module path, relative to baseDir. */
export async function loadFunction(modulePath, exportName, baseDir = process.cwd()) {
  const full = path.resolve(baseDir, modulePath);
  const mod = await import(pathToFileURL(full).href);
  const fn = mod[exportName] ?? mod.default;
  if (typeof fn !== 'function') {
    throw new Error(`${full} does not export a function named "${exportName}" (or a default function).`);
  }
  return fn;
}

/**
 * Built-in analyzer used when no model-based analyzer is configured.
 * It writes the problem statement straight from the issue text. No model, no guessing.
 */
export async function defaultAnalyzer(issue) {
  const body = String(issue.body ?? '').trim();
  const labels = issue.labels ?? [];
  const action = labels.includes('report-only') ? 'report_only' : labels.includes('needs-human') ? 'needs_human' : 'fix';
  return {
    problem: body ? `${issue.title}. ${body.slice(0, 800)}` : issue.title,
    issue: issue.number,
    action,
    source: 'issue-text'
  };
}

/** Wraps the user's Fixer module so the pipeline sees the documented contract. */
export async function loadFixer(config, baseDir) {
  if (!config.fixer?.module) {
    throw new Error('No Fixer configured. Set fixer.module in the config to the file that exports your Fixer function.');
  }
  const fn = await loadFunction(config.fixer.module, config.fixer.export || 'runFixer', baseDir);
  return (input) => fn({ ...input, config });
}

export async function loadAnalyzer(config, baseDir) {
  if (!config.analyzer?.module) return defaultAnalyzer;
  return loadFunction(config.analyzer.module, config.analyzer.export || 'analyzeIssue', baseDir);
}
