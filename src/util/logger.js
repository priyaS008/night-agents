import fs from 'node:fs';
import path from 'node:path';
import { redact } from '../pipeline/exec.js';

/**
 * Timestamped logger that prints to the console and appends to runs/night-YYYY-MM-DD.log.
 * The file is written line by line, so a killed process still leaves a complete log.
 * Restarts append to the same day's file, which shows the resume in the log.
 */
export function createLogger({ dir, secrets = [], now = () => new Date(), sink = console.log } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `night-${now().toISOString().slice(0, 10)}.log`);

  const log = (message) => {
    const text = redact(String(message), secrets).replace(/\r?\n/g, '\n    ');
    const line = `${now().toISOString()} ${text}`;
    sink(line);
    try {
      fs.appendFileSync(file, `${line}\n`, 'utf8');
    } catch {
      // A full disk must not stop the night; the console line above still went out.
    }
  };
  log.file = file;
  return log;
}
