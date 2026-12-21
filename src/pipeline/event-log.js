/**
 * Wraps a state store so every newly saved pipeline event is written to the log
 * as "[agent] event -> status". Events already logged are not repeated when a run resumes.
 */
export function withEventLog(store, log) {
  let runId;
  let seen = 0;
  return {
    ...store,
    async load() {
      const state = await store.load();
      if (state && !state.finished) {
        runId = state.runId;
        seen = state.events?.length ?? 0;
      }
      return state;
    },
    async save(state) {
      await store.save(state);
      if (state.runId !== runId) {
        runId = state.runId;
        seen = 0;
      }
      const events = state.events ?? [];
      for (const e of events.slice(seen)) log(`[${e.agent}] ${e.event} -> ${e.status}`);
      seen = events.length;
    }
  };
}