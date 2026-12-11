// Extra bug list filters that Quality Analytics links to (/bugs?module=Checkout&severity=critical…).
// Same meaning as the analytics API (backend/analytics/bugDimensions.js), so the list shows exactly
// the bugs a chart counted:
//   project      the website host, as computed by the backend (capture.project)
//   module       a module name, or __none__ for "Unassigned"
//   severity     the latest report's severity, or __none__ for "not assessed yet"
//   createdFrom  bug saved at or after this instant (ISO), createdTo: before this instant
import { NONE } from './analytics.js';
import { SEVERITY_LABELS } from './statuses.js';

export const DRILLDOWN_KEYS = ['project', 'module', 'severity', 'createdFrom', 'createdTo'];

const validInstant = (value) => (value && !Number.isNaN(Date.parse(value)) ? value : null);

/** @param {URLSearchParams} params @returns {Record<string, string|null> | null} null when none is set */
export function readDrilldown(params) {
  const d = {
    project: params.get('project') || null,
    module: params.get('module') || null,
    severity: params.get('severity') || null,
    createdFrom: validInstant(params.get('createdFrom')),
    createdTo: validInstant(params.get('createdTo')),
  };
  return Object.values(d).some(Boolean) ? d : null;
}

export function matchesDrilldown(capture, d) {
  if (!d) return true;
  if (d.project && capture.project !== d.project) return false;
  if (d.module && (d.module === NONE ? capture.module != null : capture.module !== d.module)) return false;
  const severity = capture.report?.severity ?? null;
  if (d.severity && (d.severity === NONE ? severity !== null : severity !== d.severity)) return false;
  const created = Date.parse(capture.createdAt);
  if (d.createdFrom && created < Date.parse(d.createdFrom)) return false;
  if (d.createdTo && created >= Date.parse(d.createdTo)) return false;
  return true;
}

const shortDateTime = (iso) => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));

/** Human-readable chips for the active drill-down filters. */
export function describeDrilldown(d) {
  if (!d) return [];
  const out = [];
  if (d.project) out.push(`Project: ${d.project}`);
  if (d.module) out.push(`Module: ${d.module === NONE ? 'Unassigned' : d.module}`);
  if (d.severity) out.push(`Severity: ${d.severity === NONE ? 'Not assessed' : SEVERITY_LABELS[d.severity] ?? d.severity}`);
  if (d.createdFrom && d.createdTo) out.push(`Created ${shortDateTime(d.createdFrom)} – before ${shortDateTime(d.createdTo)}`);
  else if (d.createdFrom) out.push(`Created since ${shortDateTime(d.createdFrom)}`);
  else if (d.createdTo) out.push(`Created before ${shortDateTime(d.createdTo)}`);
  return out;
}
