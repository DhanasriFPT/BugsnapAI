// Quality Analytics: filter values, colours and the drill-down link to the bug list.
// The backend defines every metric (backend/analytics/qualityReport.js); nothing is computed here
// except presentation.

/** Filter value meaning "no value": no module assigned / no severity yet (same as the backend). */
export const NONE = '__none__';

export const RANGE_OPTIONS = [
  { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' },
  { value: '90d', label: 'Last 90 days' },
  { value: '4w', label: 'Last 4 weeks' },
  { value: '8w', label: 'Last 8 weeks' },
  { value: '12w', label: 'Last 12 weeks' },
  { value: 'month', label: 'This month' },
  { value: 'all', label: 'All time' },
  { value: 'custom', label: 'Custom range…' },
];
export const DEFAULT_RANGE = '90d';

export const STATUS_FILTER_OPTIONS = [
  { value: 'open', label: 'Open (not approved)' },
  { value: 'pending', label: 'Pending review' },
  { value: 'new', label: 'New' },
  { value: 'ai-draft', label: 'AI draft' },
  { value: 'reviewed', label: 'Reviewed' },
  { value: 'approved', label: 'Approved' },
];

/** Query keys the dashboard keeps in its address (and sends to the API). */
export const FILTER_KEYS = ['range', 'from', 'to', 'project', 'module', 'severity', 'status', 'method'];

/**
 * Severity fills: ordered red → orange → amber → green, validated for colour-vision separation
 * (dataviz validator, light surface). Amber is below 3:1 against white, so severity always also
 * has a visible label, count and a table view. "Not assessed" is a neutral gray (no value, not a hue).
 */
export const SEVERITY_COLORS = {
  critical: '#a51d24',
  high: '#e25a1c',
  medium: '#d9ab0a',
  low: '#13873a',
  [NONE]: '#94a3b8',
};

/** Workflow status is ordered (New → Approved): one blue hue, light → dark (validated ordinal ramp). */
export const STATUS_COLORS = {
  new: '#84b9f3',
  'ai-draft': '#519ced',
  reviewed: '#2370cd',
  approved: '#0f4a96',
};

/** The browser's timezone: weeks and date ranges are reported in it. */
export function browserTimezone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

/**
 * Link to All Bugs showing exactly the bugs a number counts. Uses the same filter semantics as the
 * backend: project/module/severity/status, and creation time in [createdFrom, createdTo).
 * @param {object} report - the analytics response (period + filters)
 * @param {object} [override] - e.g. { module: 'Checkout' } or { createdFrom, createdTo }
 */
export function bugListLink(report, override = {}) {
  const f = report.filters;
  const values = {
    status: f.status,
    project: f.project,
    module: f.module,
    severity: f.severity,
    createdFrom: report.period.fromInstant,
    createdTo: report.period.toInstant,
    ...override,
  };
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value !== null && value !== undefined && value !== '') params.set(key, value);
  }
  params.set('source', 'analytics');
  return `/bugs?${params.toString()}`;
}

export const formatPercent = (value) => (value === null || value === undefined ? '—' : `${Number.isInteger(value) ? value : value.toFixed(1)}%`);

/** "2026-12-07" → "7 Dec" (dates are calendar dates already in the reporting timezone). */
export function formatShortDate(date) {
  const [y, m, d] = date.split('-').map(Number);
  return new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, d)));
}

// The dashboard's last applied filters, so "Back to Quality Analytics" on the bug list returns to
// the same view (kept for this browser tab only).
const RETURN_KEY = 'bugsnap:quality-analytics-search';
export function rememberAnalyticsSearch(search) {
  try {
    sessionStorage.setItem(RETURN_KEY, search);
  } catch {
    // storage unavailable: the link falls back to the default view
  }
}
export function analyticsReturnPath() {
  try {
    const search = sessionStorage.getItem(RETURN_KEY);
    return search ? `/quality-analytics${search}` : '/quality-analytics';
  } catch {
    return '/quality-analytics';
  }
}
