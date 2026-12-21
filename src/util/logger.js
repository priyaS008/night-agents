import fs from 'node:fs';
import path from 'node:path';
import { redact } from '../pipeline/exec.js';

const SECRET_NAME = /(KEY|TOKEN|PASSWORD|SECRET)/i;
const MIN_SECRET_LENGTH = 8;

/** Collects every secret-looking environment value so it can be hidden in logs. */
export function secretsFromEnv(env = process.env) {
  return Object.entries(env)
    .filter(([name, value]) => SECRET_NAME.test(name) && typeof value === 'string' && value.length >= MIN_SECRET_LENGTH)
    .map(([, value]) => value);
}

/**
 * Timestamped logger that prints to the console and appends to runs/night-YYYY-MM-DD.log.
 * The file is written line by line, so a killed process still leaves a complete log.
 * Restarts append to the same day's file, which shows the resume in the log.
 * Secrets are removed from every line before it is printed or written.
 */
export function createLogger({ dir, secrets = [], now = () => new Date(), sink = console.log } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `night-${now().toISOString().slice(0, 10)}.log`);

  const log = (message) => {
    const text = redact(String(message), secrets).replace(/\r?\n/g, '\n    ');
    const line = `${now().toISOString()} ${text}`;
    sink(line);
    try {
      fs.appendFileSync(file, `${line}\n`, { encoding: 'utf8', mode: 0o600 });
    } catch {
      // A full disk must not stop the night; the console line above still went out.
    }
  };
  log.file = file;
  return log;
}
