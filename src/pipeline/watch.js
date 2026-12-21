import { isTerminal } from './state.js';

const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;

/** Sleeps in one-second slices so Ctrl+C is noticed quickly. */
async function defaultSleep(ms, isStopped) {
  const end = Date.now() + ms;
  while (!isStopped() && Date.now() < end) {
    await new Promise((resolve) => setTimeout(resolve, Math.min(1000, Math.max(end - Date.now(), 0))));
  }
}

/** Issues that are labelled for the agents and have not already reached a final status. */
async function pickWork({ github, config, handled }) {
  const queue = await github.listIssues({ label: config.label, limit: config.issueLimit + handled.size });
  return queue.filter((issue) => !handled.has(issue.number)).slice(0, config.issueLimit);
}

function rememberFinished(result, handled) {
  for (const [number, record] of Object.entries(result.state.issues)) {
    if (isTerminal(record)) handled.add(Number(number));
  }
}

/**
 * Keeps the agents running for hours: check the label queue, run what is new, wait, repeat.
 * A failed cycle never ends the watch; ten failures in a row do, so a person can look.
 *
 * @returns {Promise<{ cycles: number, exitCode: number, lastResult?: object }>}
 */
export async function watchQueue({
  config,
  github,
  log,
  runCycle,
  shouldStop = () => false,
  intervalMin = 5,
  maxHours = 0,
  maxFailures = 10,
  sleep = defaultSleep,
  now = Date.now
}) {
  const startedAt = now();
  const timeIsUp = () => maxHours > 0 && now() - startedAt >= maxHours * HOUR_MS;
  const mustStop = () => shouldStop() || timeIsUp();
  const handled = new Set();
  let lastResult;
  let cycles = 0;
  let failures = 0;

  log(`Watch mode on: checking every ${intervalMin} min${maxHours ? `, stopping after ${maxHours} h` : ''}.`);

  while (!mustStop()) {
    cycles += 1;
    try {
      const todo = await pickWork({ github, config, handled });
      if (todo.length === 0) {
        log(`Cycle ${cycles}: no new "${config.label}" issues.`);
      } else {
        log(`Cycle ${cycles}: working on ${todo.length} issue(s).`);
        lastResult = await runCycle(todo);
        rememberFinished(lastResult, handled);
        failures = lastResult.crash ? failures + 1 : 0;
      }
    } catch (err) {
      failures += 1;
      log(`Cycle ${cycles} failed: ${String(err.message).slice(0, 300)}. Will try again.`);
    }

    if (failures >= maxFailures) {
      log(`${maxFailures} failed cycles in a row. Stopping so a person can look.`);
      break;
    }
    await sleep(intervalMin * MINUTE_MS, mustStop);
  }

  log(`Watch mode finished after ${cycles} cycle(s), ${((now() - startedAt) / HOUR_MS).toFixed(2)} h.`);
  return { cycles, exitCode: failures >= maxFailures ? 1 : 0, lastResult };
}
