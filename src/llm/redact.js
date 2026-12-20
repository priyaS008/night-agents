/**
 * Removes anything that looks like a credential from text before it is logged,
 * stored in a report or sent by email. Pass known secret values in `extra`.
 */
export function redact(text, extra = []) {
  let out = String(text ?? '');
  for (const secret of extra) {
    if (typeof secret === 'string' && secret.length >= 6) out = out.split(secret).join('[redacted]');
  }
  return out
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[redacted]')
    .replace(/gsk_[0-9A-Za-z]{20,}/g, '[redacted]')
    .replace(/github_pat_[0-9A-Za-z_]{20,}/g, '[redacted]')
    .replace(/\bgh[pousr]_[0-9A-Za-z]{20,}/g, '[redacted]')
    .replace(/\bsk-[0-9A-Za-z_-]{20,}/g, '[redacted]')
    .replace(/Bearer\s+[0-9A-Za-z._~+/=-]{12,}/gi, 'Bearer [redacted]')
    .replace(/(api[_-]?key|token|password|passwd|secret)(["'\s:=]+)[^\s"',;]{8,}/gi, '$1$2[redacted]');
}

/** One short line, safe to show in a report. */
export function oneLine(text, max = 200, extra = []) {
  const clean = redact(text, extra).replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}
