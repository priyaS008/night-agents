import fs from 'node:fs/promises';
import path from 'node:path';

export const TERMINAL = Object.freeze(['completed', 'failed', 'needs_human', 'skipped']);

export function newRunState({ runId, repository, now = new Date() }) {
  return {
    version: 1,
    runId,
    repository,
    startedAt: now.toISOString(),
    finishedAt: null,
    finished: false,
    events: [],
    issues: {}
  };
}

/**
 * Saved progress. Every change is written atomically (temp file, then rename),
 * so a crash can never leave half a file behind.
 */
export function createStateStore(file) {
  return {
    file,

    async load() {
      let text;
      try {
        text = await fs.readFile(file, 'utf8');
      } catch (err) {
        if (err.code === 'ENOENT') return null;
        throw err;
      }
      try {
        return JSON.parse(text);
      } catch {
        // Keep the damaged file for inspection and start clean rather than crash the night.
        await fs.rename(file, `${file}.corrupt-${Date.now()}`);
        return null;
      }
    },

    async save(state) {
      await fs.mkdir(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
      await fs.writeFile(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
      await fs.rename(tmp, file);
    }
  };
}

export function addEvent(state, { agent, event, status, now = new Date() }) {
  state.events.push({ timestamp: now.toISOString(), agent, event, status });
}

export function isTerminal(issueState) {
  return Boolean(issueState) && TERMINAL.includes(issueState.status);
}
