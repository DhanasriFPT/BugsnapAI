// SQL for the dimensions a bug is grouped and filtered by. The bug list (GET /api/captures) and the
// Quality Analytics dashboard use these SAME expressions, so a drill-down from a chart to the list
// always shows exactly the bugs the chart counted.

/**
 * Project = the host (and port) of the page the bug was captured on, lower-cased, e.g.
 * "shop.example.com" or "localhost:5180". BugSnap AI has no project entity; every bug has a page URL.
 * @param {string} alias - table alias of captures
 */
export const projectSql = (alias) =>
  `lower(substring(${alias}.page_url from '^[a-zA-Z][a-zA-Z0-9+.-]*://(?:[^@/?#]*@)?([^/?#]*)'))`;

/**
 * One status per bug, from the capture and its LATEST report (same rules as
 * frontend/src/constants/statuses.js → bugStatusOf).
 * @param {string} captureAlias
 * @param {string} reportStatusColumn - the latest report's status column (NULL when no report)
 */
export const bugStatusSql = (captureAlias, reportStatusColumn) => `CASE
    WHEN ${captureAlias}.status = 'approved' THEN 'approved'
    WHEN ${reportStatusColumn} = 'reviewed' THEN 'reviewed'
    WHEN ${reportStatusColumn} = 'draft' THEN 'ai-draft'
    ELSE 'new'
  END`;

/** Bug statuses in workflow order. */
export const BUG_STATUSES = Object.freeze([
  { value: 'new', label: 'New' },
  { value: 'ai-draft', label: 'AI draft' },
  { value: 'reviewed', label: 'Reviewed' },
  { value: 'approved', label: 'Approved' },
]);

/** Severities allowed by the database (reports_severity_check), most severe first. */
export const SEVERITIES = Object.freeze([
  { value: 'critical', label: 'Critical' },
  { value: 'high', label: 'High' },
  { value: 'medium', label: 'Medium' },
  { value: 'low', label: 'Low' },
]);

/** Filter value meaning "no value" (no module assigned / no severity yet). */
export const NONE = '__none__';
