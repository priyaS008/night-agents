// Runs only the pipeline + reporting tests (not your Fixer tests, not tests that call live APIs).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const files = [];
const add = (dir, re) => {
  if (!fs.existsSync(dir)) return;
  for (const name of fs.readdirSync(dir)) if (re.test(name)) files.push(path.join(dir, name));
};
add('test/pipeline', /\.test\.js$/);
add('test', /^(report-.*|reporting-service)\.test\.js$/);

const env = { ...process.env };
delete env.NODE_TEST_CONTEXT;
const r = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit', env });
process.exit(r.status ?? 1);
