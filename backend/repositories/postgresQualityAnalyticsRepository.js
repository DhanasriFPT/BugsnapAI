// Quality Analytics aggregates, computed in PostgreSQL with ONE statement per request.
//
// Populations (all built once, as MATERIALIZED CTEs, then aggregated):
//   latest     every bug with its LATEST report (LATERAL … LIMIT 1): one row per bug, so report
//              versions can never make a bug count twice.
//   scope      latest + the dimension filters (project, module, severity, status).
//   bugs       scope + the period on the bug's creation time → KPI cards, module/severity/status
//              charts and "created" per week. Every chart's total equals the Total Bugs card.
//   approvals  scope bugs whose report was approved IN the period (by approved_at, the actual
//              approval time; reopening a report clears it).
//   attempts   reproduction attempts made IN the period on scope bugs (+ the method filter).
//
// Only counts leave the database: no bug titles, descriptions, URLs or IDs.
import { query } from '../db/pool.js';
import { toAppError } from '../db/errors.js';
import { NONE, bugStatusSql, projectSql } from '../analytics/bugDimensions.js';

const SQL = `
WITH bounds AS (
  SELECT ($2::date)::timestamp AT TIME ZONE $1          AS from_ts,
         (($3::date) + 1)::timestamp AT TIME ZONE $1    AS to_ts,
         ($4::date)::timestamp AT TIME ZONE $1          AS prev_from_ts,
         date_trunc('week', now() AT TIME ZONE $1) AT TIME ZONE $1 AS week_ts
),
latest AS MATERIALIZED (
  SELECT c.id, c.created_at, c.module, ${projectSql('c')} AS project,
         r.severity, r.approved_at,
         ${bugStatusSql('c', 'r.status')} AS bug_status
    FROM captures c
    LEFT JOIN LATERAL (
           SELECT status, severity, approved_at
             FROM reports
            WHERE reports.capture_id = c.id
            ORDER BY version DESC
            LIMIT 1
         ) r ON true
),
scope AS MATERIALIZED (
  SELECT l.*
    FROM latest l
   WHERE ($5::text IS NULL OR l.project = $5)
     AND ($6::text IS NULL OR CASE WHEN $6 = $10 THEN l.module IS NULL ELSE l.module = $6 END)
     AND ($7::text IS NULL OR CASE WHEN $7 = $10 THEN l.severity IS NULL ELSE l.severity = $7 END)
     AND ($8::text IS NULL
          OR l.bug_status = $8
          OR ($8 = 'open' AND l.bug_status <> 'approved')
          OR ($8 = 'pending' AND l.bug_status IN ('ai-draft', 'reviewed')))
),
bugs AS MATERIALIZED (
  SELECT s.*
    FROM scope s, bounds b
   WHERE (b.from_ts IS NULL OR s.created_at >= b.from_ts)
     AND (b.to_ts IS NULL OR s.created_at < b.to_ts)
),
approvals AS MATERIALIZED (
  SELECT s.id, s.approved_at
    FROM scope s, bounds b
   WHERE s.bug_status = 'approved' AND s.approved_at IS NOT NULL
     AND (b.from_ts IS NULL OR s.approved_at >= b.from_ts)
     AND (b.to_ts IS NULL OR s.approved_at < b.to_ts)
),
attempts AS MATERIALIZED (
  SELECT a.capture_id, a.outcome, a.method, a.attempted_at
    FROM capture_reproduction_attempts a
    JOIN scope s ON s.id = a.capture_id
   CROSS JOIN bounds b
   WHERE (b.from_ts IS NULL OR a.attempted_at >= b.from_ts)
     AND (b.to_ts IS NULL OR a.attempted_at < b.to_ts)
     AND ($9::text IS NULL OR a.method = $9)
),
series AS (
  SELECT generate_series(
           date_trunc('week', COALESCE(
             b.from_ts,
             LEAST((SELECT min(created_at) FROM bugs), (SELECT min(approved_at) FROM approvals), (SELECT min(attempted_at) FROM attempts)),
             now()) AT TIME ZONE $1),
           date_trunc('week', COALESCE(b.to_ts - interval '1 microsecond', now()) AT TIME ZONE $1),
           interval '1 week') AS week
    FROM bounds b
),
created_w AS (SELECT date_trunc('week', created_at AT TIME ZONE $1) AS week, count(*) AS n FROM bugs GROUP BY 1),
approved_w AS (SELECT date_trunc('week', approved_at AT TIME ZONE $1) AS week, count(*) AS n FROM approvals GROUP BY 1),
repro_w AS (
  SELECT date_trunc('week', attempted_at AT TIME ZONE $1) AS week,
         count(*) FILTER (WHERE outcome = 'success') AS success,
         count(*) FILTER (WHERE outcome = 'failed')  AS failed
    FROM attempts GROUP BY 1
)
SELECT json_build_object(
  'summary', (
    SELECT json_build_object(
      'total',         count(*),
      'open',          count(*) FILTER (WHERE bug_status <> 'approved'),
      'pendingReview', count(*) FILTER (WHERE bug_status IN ('ai-draft', 'reviewed')),
      'approved',      count(*) FILTER (WHERE bug_status = 'approved'),
      'critical',      count(*) FILTER (WHERE severity = 'critical'),
      'criticalOpen',  count(*) FILTER (WHERE severity = 'critical' AND bug_status <> 'approved'),
      'notAssessed',   count(*) FILTER (WHERE severity IS NULL),
      'unassignedModule', count(*) FILTER (WHERE module IS NULL),
      'notAttempted',  count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM capture_reproduction_attempts a WHERE a.capture_id = bugs.id))
    ) FROM bugs),
  'newThisWeek', (SELECT count(*) FROM scope s, bounds b WHERE s.created_at >= b.week_ts),
  'currentWeekStart', (SELECT to_char(date_trunc('week', now() AT TIME ZONE $1), 'YYYY-MM-DD')),
  'currentWeekStartInstant', (SELECT week_ts FROM bounds),
  'previousTotal', (
    SELECT CASE WHEN b.prev_from_ts IS NULL THEN NULL
                ELSE (SELECT count(*) FROM scope s WHERE s.created_at >= b.prev_from_ts AND s.created_at < b.from_ts) END
      FROM bounds b),
  'period', (SELECT json_build_object('fromInstant', b.from_ts, 'toInstant', b.to_ts) FROM bounds b),
  'byModule', (
    SELECT COALESCE(json_agg(json_build_object('module', module, 'count', n) ORDER BY n DESC, module NULLS LAST), '[]'::json)
      FROM (SELECT module, count(*) AS n FROM bugs GROUP BY module) m),
  'bySeverity', (
    SELECT COALESCE(json_agg(json_build_object('severity', severity, 'count', n)), '[]'::json)
      FROM (SELECT severity, count(*) AS n FROM bugs GROUP BY severity) s),
  'byStatus', (
    SELECT COALESCE(json_agg(json_build_object('status', bug_status, 'count', n)), '[]'::json)
      FROM (SELECT bug_status, count(*) AS n FROM bugs GROUP BY bug_status) s),
  'weekly', (
    SELECT COALESCE(json_agg(json_build_object(
             'weekStart',    to_char(se.week, 'YYYY-MM-DD'),
             'isoWeek',      to_char(se.week, 'IYYY-"W"IW'),
             'startInstant', se.week AT TIME ZONE $1,
             'endInstant',   (se.week + interval '1 week') AT TIME ZONE $1,
             'created',      COALESCE(cw.n, 0),
             'approved',     COALESCE(aw.n, 0),
             'reproSuccess', COALESCE(rw.success, 0),
             'reproFailed',  COALESCE(rw.failed, 0)
           ) ORDER BY se.week), '[]'::json)
      FROM series se
      LEFT JOIN created_w cw ON cw.week = se.week
      LEFT JOIN approved_w aw ON aw.week = se.week
      LEFT JOIN repro_w rw ON rw.week = se.week),
  'reproduction', (
    SELECT json_build_object(
      'success',      count(*) FILTER (WHERE outcome = 'success'),
      'failed',       count(*) FILTER (WHERE outcome = 'failed'),
      'inProgress',   count(*) FILTER (WHERE outcome = 'in_progress'),
      'inconclusive', count(*) FILTER (WHERE outcome = 'inconclusive'),
      'bugsWithCompletedAttempts', count(DISTINCT capture_id) FILTER (WHERE outcome IN ('success', 'failed')),
      'bugsReproduced',            count(DISTINCT capture_id) FILTER (WHERE outcome = 'success')
    ) FROM attempts),
  'reproductionByMethod', (
    SELECT COALESCE(json_agg(json_build_object('method', method, 'success', success, 'failed', failed) ORDER BY method), '[]'::json)
      FROM (SELECT method,
                   count(*) FILTER (WHERE outcome = 'success') AS success,
                   count(*) FILTER (WHERE outcome = 'failed')  AS failed
              FROM attempts GROUP BY method) m),
  'options', json_build_object(
    'projects', (SELECT COALESCE(json_agg(json_build_object('value', project, 'count', n) ORDER BY n DESC, project), '[]'::json)
                   FROM (SELECT project, count(*) AS n FROM latest WHERE project IS NOT NULL AND project <> '' GROUP BY project) p),
    'modules',  (SELECT COALESCE(json_agg(module ORDER BY lower(module)), '[]'::json)
                   FROM (SELECT DISTINCT module FROM latest WHERE module IS NOT NULL) m),
    'methods',  (SELECT COALESCE(json_agg(method ORDER BY method), '[]'::json)
                   FROM (SELECT DISTINCT method FROM capture_reproduction_attempts) m)
  )
) AS result`;

const num = (value) => Number(value ?? 0);

export async function listModules() {
  try {
    const { rows } = await query('SELECT DISTINCT module FROM captures WHERE module IS NOT NULL ORDER BY module');
    return rows.map((row) => row.module);
  } catch (error) {
    throw toAppError(error);
  }
}

export const postgresQualityAnalyticsRepository = {
  /** Module names in use (for the module picker on a bug's page). */
  listModules,

  /**
   * @param {ReturnType<import('../analytics/qualityFilters.js').parseQualityQuery>} f
   */
  async aggregate(f) {
    let rows;
    try {
      ({ rows } = await query(SQL, [
        f.timezone,
        f.from,
        f.to,
        f.previousFrom,
        f.project,
        f.module,
        f.severity,
        f.status,
        f.method,
        NONE,
      ]));
    } catch (error) {
      throw toAppError(error);
    }
    const r = rows[0].result;
    // json_build_object returns bigint counts as numbers already; normalize defensively.
    return {
      summary: Object.fromEntries(Object.entries(r.summary).map(([k, v]) => [k, num(v)])),
      newThisWeek: num(r.newThisWeek),
      currentWeekStart: r.currentWeekStart,
      currentWeekStartInstant: new Date(r.currentWeekStartInstant).toISOString(),
      previousTotal: r.previousTotal === null ? null : num(r.previousTotal),
      period: r.period,
      byModule: r.byModule.map((m) => ({ module: m.module, count: num(m.count) })),
      bySeverity: r.bySeverity.map((s) => ({ severity: s.severity, count: num(s.count) })),
      byStatus: r.byStatus.map((s) => ({ status: s.status, count: num(s.count) })),
      weekly: r.weekly.map((w) => ({
        ...w,
        created: num(w.created),
        approved: num(w.approved),
        reproSuccess: num(w.reproSuccess),
        reproFailed: num(w.reproFailed),
      })),
      reproduction: Object.fromEntries(Object.entries(r.reproduction).map(([k, v]) => [k, num(v)])),
      reproductionByMethod: r.reproductionByMethod.map((m) => ({ method: m.method, success: num(m.success), failed: num(m.failed) })),
      options: r.options,
    };
  },
};
