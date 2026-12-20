const BASE_DELAY_MS = Number(process.env.RETRY_BASE_DELAY_MS) || 30_000;
const MAX_DELAY_MS  = Number(process.env.RETRY_MAX_DELAY_MS)  || 60 * 60 * 1000;
const MAX_ATTEMPTS  = Number(process.env.MAX_ATTEMPTS) || 12;

// failedAttempts = how many attempts have failed so far (1 after the first failure)
function backoffDelayMs(failedAttempts) {
  const base = Math.min(BASE_DELAY_MS * 2 ** (failedAttempts - 1), MAX_DELAY_MS);
  const jittered = base * (0.9 + Math.random() * 0.2);   // +/-10%
  return Math.min(Math.round(jittered), MAX_DELAY_MS);
}

// Returns milliseconds, or null if the header is missing or invalid
function parseRetryAfterMs(header) {
  if (!header) return null;
  const value = header.trim();
  let ms;
  if (/^\d+$/.test(value)) {
    ms = Number(value) * 1000;              // "20" means 20 seconds
  } else {
    const date = Date.parse(value);         // an HTTP date
    if (Number.isNaN(date)) return null;
    ms = date - Date.now();
  }
  if (!(ms > 0)) return null;
  return Math.min(ms, MAX_DELAY_MS);
}

module.exports = { backoffDelayMs, parseRetryAfterMs, MAX_ATTEMPTS };