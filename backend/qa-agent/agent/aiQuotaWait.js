// Fully automatic QA Agent runs: what to do when the AI provider refuses a request because of its rate
// limit or a used-up (daily) quota. Nobody is watching such a run, so instead of failing it waits for the
// time the provider asks for and then resumes from the same stage. Pure functions, no I/O.

/** Error code the QA services give an AI rate limit / quota refusal (see toAiError). */
export const AI_RATE_LIMITED = 'AI_RATE_LIMITED';

/** waitingFor.reason of an agent run that waits for the AI quota. */
export const AI_QUOTA = 'ai_quota';

const DEFAULT_DELAY_MS = 60_000; // the provider did not say how long
const MARGIN_MS = 5_000; // resume a little after the provider's time, not exactly on it
const MIN_DELAY_MS = 1_000;

export const isAiRateLimit = (error) => error?.code === AI_RATE_LIMITED;

/**
 * Decides when a run refused by the AI quota resumes.
 * @param {{ retryAfterSeconds?: number, now: number, since?: string|null, maxWaitMs: number }} input
 *   since: when this run first started waiting for the quota (ISO), if it already waited.
 * @returns {{ giveUp: false, resumeAt: string, since: string, delayMs: number }
 *         | { giveUp: true, since: string, waitedMs: number }}
 */
export function planAiQuotaWait({ retryAfterSeconds, now, since, maxWaitMs }) {
  const sinceMs = since ? Date.parse(since) : now;
  const start = Number.isFinite(sinceMs) ? Math.min(sinceMs, now) : now;
  const waitedMs = now - start;
  const asked = Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0 ? retryAfterSeconds * 1000 : DEFAULT_DELAY_MS;
  const delayMs = Math.max(MIN_DELAY_MS, asked + MARGIN_MS);
  if (waitedMs + delayMs > maxWaitMs) return { giveUp: true, since: new Date(start).toISOString(), waitedMs };
  return { giveUp: false, resumeAt: new Date(now + delayMs).toISOString(), since: new Date(start).toISOString(), delayMs };
}

/** "3 h 20 min", "4 min", "12 s" */
export function formatWait(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const minutes = Math.round(s / 60);
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}
