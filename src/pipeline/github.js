import { redact } from './exec.js';

const API = 'https://api.github.com';
const RETRY_STATUSES = new Set([429, 500, 502, 503, 504]);
const defaultWait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Small GitHub client built on fetch (Node 20+). No dependencies.
 * Temporary failures (network errors, 429, 5xx) are retried up to 3 times in total.
 */
export function createGitHubClient({
  token,
  repository,
  fetchImpl = globalThis.fetch,
  wait = defaultWait,
  baseUrl = API,
  maxTries = 3
}) {
  const [owner, repo] = String(repository).split('/');

  async function request(method, urlPath, body) {
    const url = urlPath.startsWith('http') ? urlPath : `${baseUrl}${urlPath}`;
    let lastError;

    for (let attempt = 1; attempt <= maxTries; attempt += 1) {
      let res;
      try {
        res = await fetchImpl(url, {
          method,
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/vnd.github+json',
            'Content-Type': 'application/json',
            'X-GitHub-Api-Version': '2022-11-28',
            'User-Agent': 'night-agents'
          },
          body: body === undefined ? undefined : JSON.stringify(body)
        });
      } catch (err) {
        lastError = new Error(redact(`GitHub request failed: ${err.message}`, [token]));
        if (attempt < maxTries) { await wait(500 * attempt); continue; }
        throw lastError;
      }

      const raw = await res.text();
      let data;
      try { data = raw ? JSON.parse(raw) : undefined; } catch { data = undefined; }

      if (res.ok) return data;

      const message = data?.message ?? raw ?? '';
      const error = new Error(redact(`GitHub ${method} ${url.replace(baseUrl, '')} failed (${res.status}): ${message}`, [token]));
      error.status = res.status;
      error.body = data;
      if (RETRY_STATUSES.has(res.status) && attempt < maxTries) {
        lastError = error;
        await wait(500 * attempt);
        continue;
      }
      throw error;
    }
    throw lastError;
  }

  const mapPr = (p) => ({ number: p.number, url: p.html_url, nodeId: p.node_id, draft: Boolean(p.draft) });
  const repoPath = `/repos/${owner}/${repo}`;

  const client = {
    getRepository: () => request('GET', repoPath),

    getIssue: (number) => request('GET', `${repoPath}/issues/${number}`),

    async listIssues({ label, limit = 10 } = {}) {
      const params = new URLSearchParams({ state: 'open', per_page: String(Math.min(100, limit * 3)) });
      if (label) params.set('labels', label);
      const items = await request('GET', `${repoPath}/issues?${params}`);
      return (items ?? [])
        .filter((i) => !i.pull_request) // GitHub returns pull requests in the issues list
        .slice(0, limit)
        .map((i) => ({
          number: i.number,
          title: i.title,
          body: i.body ?? '',
          url: i.html_url,
          labels: (i.labels ?? []).map((l) => (typeof l === 'string' ? l : l.name))
        }));
    },

    async findOpenPr({ branch }) {
      const params = new URLSearchParams({ state: 'open', head: `${owner}:${branch}` });
      const prs = await request('GET', `${repoPath}/pulls?${params}`);
      return prs?.length ? mapPr(prs[0]) : undefined;
    },

    async createDraftPr({ branch, base, title, body }) {
      try {
        const pr = await request('POST', `${repoPath}/pulls`, { title, head: branch, base, body, draft: true });
        return mapPr(pr);
      } catch (err) {
        // 422 usually means a PR for this branch already exists. Reuse it.
        if (err.status === 422) {
          const existing = await client.findOpenPr({ branch });
          if (existing) return existing;
        }
        throw err;
      }
    },

    async updatePr(number, { title, body }) {
      const pr = await request('PATCH', `${repoPath}/pulls/${number}`, { title, body });
      return mapPr(pr);
    },

    async markReady(nodeId) {
      const data = await request('POST', `${baseUrl}/graphql`, {
        query: 'mutation($id: ID!) { markPullRequestReadyForReview(input: {pullRequestId: $id}) { pullRequest { number isDraft } } }',
        variables: { id: nodeId }
      });
      if (data?.errors?.length) throw new Error(redact(data.errors.map((e) => e.message).join('; '), [token]));
      return data?.data?.markPullRequestReadyForReview?.pullRequest;
    },

    commentOnIssue: (number, body) => request('POST', `${repoPath}/issues/${number}/comments`, { body }),

    addLabels: (number, labels) => request('POST', `${repoPath}/issues/${number}/labels`, { labels }),

    removeLabel: (number, label) => request('DELETE', `${repoPath}/issues/${number}/labels/${encodeURIComponent(label)}`)
  };

  return client;
}
