// Validates a bug reproduction attempt (POST/PUT /api/captures/:id/reproductions).
//
// Outcomes are normalized to the four stored values. "Not attempted" is never stored: it means a
// bug has no attempt at all. Common synonyms used by testers and tools are accepted, so imported
// results map onto the same four values instead of being rejected or counted as failures.
import { ValidationError } from '../utils/errors.js';

export const REPRODUCTION_OUTCOMES = Object.freeze(['success', 'failed', 'in_progress', 'inconclusive']);
export const REPRODUCTION_METHODS = Object.freeze(['manual', 'automated']);
/** Outcomes that count in the success rate (its denominator). */
export const COMPLETED_OUTCOMES = Object.freeze(['success', 'failed']);

export const REPRODUCTION_LIMITS = Object.freeze({ attemptedBy: 100, notes: 2000 });

const OUTCOME_SYNONYMS = {
  success: 'success',
  successful: 'success',
  succeeded: 'success',
  reproduced: 'success',
  reproducible: 'success',
  pass: 'success',
  failed: 'failed',
  fail: 'failed',
  failure: 'failed',
  not_reproduced: 'failed',
  cannot_reproduce: 'failed',
  could_not_reproduce: 'failed',
  not_reproducible: 'failed',
  in_progress: 'in_progress',
  running: 'in_progress',
  started: 'in_progress',
  inconclusive: 'inconclusive',
  unknown: 'inconclusive',
  unclear: 'inconclusive',
};

/**
 * "SUCCESS", "Not reproduced", "in-progress" → stored outcome, or null if not recognized.
 * "not_attempted" is deliberately NOT accepted: an attempt that did not happen is not an attempt.
 */
export function normalizeReproductionOutcome(value) {
  if (typeof value !== 'string') return null;
  const key = value.trim().toLowerCase().replace(/[\s-]+/g, '_');
  return OUTCOME_SYNONYMS[key] ?? null;
}

const MAX_FUTURE_SKEW_MS = 5 * 60 * 1000;
const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * @param {unknown} body
 * @param {{ partial?: boolean }} [options] - partial: PUT (only the fields sent change)
 * @returns {{ outcome?, method?, attemptedBy?, attemptedAt?, notes? }}
 */
export function validateReproductionAttempt(body, { partial = false } = {}) {
  if (!isPlainObject(body)) {
    throw new ValidationError([{ field: 'body', message: 'Request body must be a JSON object.' }]);
  }
  const errors = [];
  const add = (field, message) => errors.push({ field, message });
  const allowed = ['outcome', 'method', 'attemptedBy', 'attemptedAt', 'notes'];
  const unknown = Object.keys(body).filter((key) => !allowed.includes(key));
  if (unknown.length > 0) add('body', `Unknown fields: ${unknown.join(', ')}.`);

  const result = {};
  if (!partial || 'outcome' in body) {
    const outcome = normalizeReproductionOutcome(body.outcome);
    if (!outcome) add('outcome', `Outcome must be one of: ${REPRODUCTION_OUTCOMES.join(', ')}.`);
    else result.outcome = outcome;
  }
  if ('method' in body || !partial) {
    const method = body.method === undefined ? 'manual' : body.method;
    if (!REPRODUCTION_METHODS.includes(method)) add('method', `Method must be one of: ${REPRODUCTION_METHODS.join(', ')}.`);
    else result.method = method;
  }
  for (const [field, max, label] of [
    ['attemptedBy', REPRODUCTION_LIMITS.attemptedBy, 'Attempted by'],
    ['notes', REPRODUCTION_LIMITS.notes, 'Notes'],
  ]) {
    if (!(field in body) || body[field] === null) {
      if (!partial) result[field] = '';
      continue;
    }
    if (typeof body[field] !== 'string') add(field, `${label} must be text.`);
    else if (body[field].trim().length > max) add(field, `${label} must be ${max} characters or fewer.`);
    else result[field] = body[field].trim();
  }
  if ('attemptedAt' in body && body.attemptedAt !== null) {
    const time = typeof body.attemptedAt === 'string' ? Date.parse(body.attemptedAt) : Number.NaN;
    if (Number.isNaN(time)) add('attemptedAt', 'Attempted at must be an ISO 8601 date and time.');
    else if (time > Date.now() + MAX_FUTURE_SKEW_MS) add('attemptedAt', 'Attempted at cannot be in the future.');
    else result.attemptedAt = new Date(time).toISOString();
  }

  if (partial && errors.length === 0 && Object.keys(result).length === 0) {
    add('body', `Send at least one field to update: ${allowed.join(', ')}.`);
  }
  if (errors.length > 0) throw new ValidationError(errors);
  return result;
}
