// Runs the whole pipeline against a throwaway local repo with a scripted Fixer.
// No GitHub, no Sonar, no model: proves the wiring end to end. Usage: npm run demo
import fs from 'node:fs/promises';
import path from 'node:path';
import { makeRepo, baseConfig, scriptedFixer, fakeGithub } from '../test/pipeline/helpers.js';
import { runNight } from '../src/pipeline/runner.js';
import { createStateStore } from '../src/pipeline/state.js';
import { defaultAnalyzer } from '../src/pipeline/plugins.js';
import { run } from '../src/pipeline/exec.js';

const repo = await makeRepo();
const config = baseConfig(repo);
const edit = async (wt) => fs.writeFile(path.join(wt, 'app/app.js'), 'function a() {\n  return 2;\n}\n');
const good = scriptedFixer(config, [{ edit: async (wt) => fs.writeFile(path.join(wt, 'app/app.js'), 'function a( {\n'), files: ['app/app.js'] }, { edit, files: ['app/app.js'] }]);
const stuck = scriptedFixer(config, [{ status: 'NEEDS_HUMAN', message: 'Issue text is too vague to act on.' }]);
const fixer = (i) => (i.issue.number === 1 ? good(i) : stuck(i));

const issues = [
  { number: 1, title: 'Make a() return 2', body: 'a() returns 1 but should return 2.', labels: [] },
  { number: 2, title: 'Make it better', body: '', labels: [] }
];
const result = await runNight({ config, store: createStateStore(config.stateFile), issues, runId: 'demo-run', deps: { github: fakeGithub(), run, analyzer: defaultAnalyzer, fixer } });
console.log(`Run status: ${result.snapshot.status}`);
console.log(`Report: ${result.report.reportPath}\n`);
console.log((await fs.readFile(result.report.reportPath, 'utf8')).split('\n').slice(0, 45).join('\n'));
