try { process.loadEnvFile(); } catch {}
import { analyze } from './analyzing.js';

const OWNER = 'MedJerry', REPO = 'fei_hCK_TEST';
const H = { Authorization: `Bearer ${process.env.GITHUB_TOKEN}`, 'User-Agent': 'analysis-test', Accept: 'application/vnd.github+json' };

async function gh(path, raw = false) {
  const r = await fetch(`https://api.github.com/repos/${OWNER}/${REPO}${path}`, {
    headers: raw ? { ...H, Accept: 'application/vnd.github.raw+json' } : H
  });
  if (!r.ok) throw new Error(`GitHub ${r.status} on ${path}`);
  return raw ? r.text() : r.json();
}

async function getCode() {
  const tree = await gh('/git/trees/HEAD?recursive=1');
  const files = tree.tree
    .filter(f => f.type === 'blob' && /\.(js|html)$/.test(f.path) && !f.path.includes('node_modules') && !/(^|\/)(sw|pwa)\.js$/.test(f.path) && f.size < 100000)
    .sort((a, b) => b.path.startsWith('app/') - a.path.startsWith('app/'))
    .slice(0, 10);
  let out = '';
  for (const f of files) {
    const t = await gh(`/contents/${f.path}`, true);
    out += `\n--- ${f.path} ---\n` + t.split('\n').slice(0, 150).join('\n');
  }
  console.log('Code files loaded:', files.map(f => f.path).join(', '));
  return out;
}

const issues = (await gh('/issues?state=open&labels=agent-ready')).filter(i => !i.pull_request);
const code = await getCode();

for (const i of issues) {
  console.log(`\n=== Issue #${i.number}: ${i.title} ===`);
  const out = await analyze({ issueNumber: i.number, title: i.title, body: i.body || '', code });
  console.log(JSON.stringify(out, null, 2));
}

