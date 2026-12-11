// Quality Analytics query parameters → validated filters and reporting period.
//
// Pure functions (no database), so the period and week rules are unit-tested directly.
//
// Dates are CALENDAR dates in the reporting timezone (the viewer's browser timezone, or UTC).
// A period is [from 00:00, to + 1 day 00:00) in that timezone; the SQL converts these to instants
// with "AT TIME ZONE", so UTC and local dates are never mixed. Weeks are ISO weeks (Monday–Sunday).
import { ValidationError } from '../utils/errors.js';
import { NONE, SEVERITIES } from './bugDimensions.js';

export const RANGE_PRESETS = Object.freeze({
  '7d': 'Last 7 days',
  '30d': 'Last 30 days',
  '90d': 'Last 90 days',
  '4w': 'Last 4 weeks',
  '8w': 'Last 8 weeks',
  '12w': 'Last 12 weeks',
  month: 'This month',
  all: 'All time',
  custom: 'Custom range',
});
export const DEFAULT_RANGE = '90d';
/** Longest custom range (about three years): keeps the weekly series bounded. */
export const MAX_RANGE_DAYS = 1096;

/** Status filters: the four bug statuses plus the two groups the bug list also offers. */
export const STATUS_FILTER_VALUES = Object.freeze(['new', 'ai-draft', 'reviewed', 'approved', 'open', 'pending']);
export const METHOD_VALUES = Object.freeze(['manual', 'automated']);

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

// --- Calendar dates ("YYYY-MM-DD"), timezone-free arithmetic ---------------------------------

/** "2026-12-31" → ms at 00:00 UTC of that calendar date, or NaN if not a real date. */
function dateToMs(text) {
  if (typeof text !== 'string' || !DATE_PATTERN.test(text)) return Number.NaN;
  const [y, m, d] = text.split('-').map(Number);
  const ms = Date.UTC(y, m - 1, d);
  const back = new Date(ms);
  return back.getUTCFullYear() === y && back.getUTCMonth() === m - 1 && back.getUTCDate() === d ? ms : Number.NaN;
}
const msToDate = (ms) => new Date(ms).toISOString().slice(0, 10);

export const isValidDate = (text) => !Number.isNaN(dateToMs(text));
export const addDays = (date, days) => msToDate(dateToMs(date) + days * DAY_MS);
export const daysBetween = (from, to) => Math.round((dateToMs(to) - dateToMs(from)) / DAY_MS);

/** Monday of the ISO week that contains `date`. */
export function mondayOf(date) {
  const weekday = new Date(dateToMs(date)).getUTCDay(); // 0 = Sunday
  return addDays(date, -((weekday + 6) % 7));
}

/** ISO week label, e.g. "2026-W53" (the ISO year can differ from the calendar year near 1 January). */
export function isoWeekLabel(date) {
  const thursday = addDays(mondayOf(date), 3); // the ISO year is the year of the week's Thursday
  const year = Number(thursday.slice(0, 4));
  const week = Math.floor(daysBetween(`${year}-01-01`, thursday) / 7) + 1;
  return `${year}-W${String(week).padStart(2, '0')}`;
}

/** Today's calendar date in a timezone. */
export function todayIn(timezone, now = new Date()) {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

export function isValidTimezone(value) {
  if (typeof value !== 'string' || value.length > 64 || !/^[A-Za-z][A-Za-z0-9_+\-/]*$/.test(value)) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/**
 * The calendar period of a preset ending today (inclusive), or null for "all".
 * @returns {{ from: string, to: string } | null}
 */
export function presetPeriod(range, today) {
  switch (range) {
    case '7d':
      return { from: addDays(today, -6), to: today };
    case '30d':
      return { from: addDays(today, -29), to: today };
    case '90d':
      return { from: addDays(today, -89), to: today };
    case '4w':
    case '8w':
    case '12w': {
      // The current ISO week plus the N-1 weeks before it, so every week in the chart is a full week.
      const weeks = Number(range.slice(0, -1));
      return { from: addDays(mondayOf(today), -7 * (weeks - 1)), to: today };
    }
    case 'month':
      return { from: `${today.slice(0, 8)}01`, to: today };
    default:
      return null;
  }
}

/** The period of the same length just before [from, to]: for "compared with the previous period". */
export function previousPeriod(from, to) {
  const days = daysBetween(from, to) + 1;
  return { from: addDays(from, -days), to: addDays(from, -1) };
}

const single = (value) => (Array.isArray(value) ? value[0] : value);
function optionalString(query, key) {
  const value = single(query[key]);
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  return text === '' || text === 'all' ? null : text;
}

/**
 * Validates the query string of the analytics endpoints.
 * @param {Record<string, unknown>} query - req.query
 * @param {Date} [now]
 * @throws {ValidationError}
 */
export function parseQualityQuery(query = {}, now = new Date()) {
  const errors = [];
  const add = (field, message) => errors.push({ field, message });

  const timezone = optionalString(query, 'tz') ?? 'UTC';
  if (!isValidTimezone(timezone)) add('tz', 'tz must be an IANA timezone such as UTC or Europe/London.');
  const today = isValidTimezone(timezone) ? todayIn(timezone, now) : todayIn('UTC', now);

  // ("all" is a real range here, unlike the dimension filters where it means "no filter".)
  const rawRange = single(query.range);
  const range = rawRange === undefined || rawRange === null || String(rawRange).trim() === '' ? DEFAULT_RANGE : String(rawRange).trim();
  let period = null;
  if (!(range in RANGE_PRESETS)) {
    add('range', `range must be one of: ${Object.keys(RANGE_PRESETS).join(', ')}.`);
  } else if (range === 'custom') {
    const from = optionalString(query, 'from');
    const to = optionalString(query, 'to');
    if (!isValidDate(from)) add('from', 'from must be a date (YYYY-MM-DD).');
    if (!isValidDate(to)) add('to', 'to must be a date (YYYY-MM-DD).');
    if (isValidDate(from) && isValidDate(to)) {
      if (from > to) add('to', 'The end date must be on or after the start date.');
      else if (daysBetween(from, to) + 1 > MAX_RANGE_DAYS) add('to', `A custom range can cover at most ${MAX_RANGE_DAYS} days.`);
      else if (from > today) add('from', 'The start date cannot be in the future.');
      else period = { from, to };
    }
  } else {
    period = presetPeriod(range, today);
  }

  const project = optionalString(query, 'project');
  if (project !== null && project.length > 255) add('project', 'project must be 255 characters or fewer.');

  const module = optionalString(query, 'module');
  if (module !== null && module.length > 100) add('module', 'module must be 100 characters or fewer.');

  const severity = optionalString(query, 'severity');
  const severityValues = [...SEVERITIES.map((s) => s.value), NONE];
  if (severity !== null && !severityValues.includes(severity)) add('severity', `severity must be one of: ${severityValues.join(', ')}.`);

  const status = optionalString(query, 'status');
  if (status !== null && !STATUS_FILTER_VALUES.includes(status)) add('status', `status must be one of: ${STATUS_FILTER_VALUES.join(', ')}.`);

  const method = optionalString(query, 'method');
  if (method !== null && !METHOD_VALUES.includes(method)) add('method', `method must be one of: ${METHOD_VALUES.join(', ')}.`);

  if (errors.length > 0) throw new ValidationError(errors);

  const previous = period ? previousPeriod(period.from, period.to) : null;
  return {
    range,
    rangeLabel: RANGE_PRESETS[range],
    timezone,
    today,
    from: period?.from ?? null,
    to: period?.to ?? null,
    previousFrom: previous?.from ?? null,
    previousTo: previous?.to ?? null,
    project: project?.toLowerCase() ?? null,
    module,
    severity,
    status,
    method,
  };
}
