// Builds the Quality Analytics response from the database aggregates. Pure (no I/O), so every
// calculation and every insight sentence is unit-tested.
//
// Definitions (also returned to the client, and printed in the PDF):
//   Reproduction success rate (attempt level) = successful / (successful + failed) completed attempts.
//     In-progress and inconclusive attempts are excluded (not counted as failures). With no completed
//     attempt the rate is null ("No reproduction attempts recorded"), never 0% or 100%.
//   Bugs reproduced (bug level) = distinct bugs with at least one successful attempt
//     / distinct bugs with at least one completed attempt. A different metric: never mixed with the above.
import { BUG_STATUSES, NONE, SEVERITIES } from './bugDimensions.js';
import { addDays } from './qualityFilters.js';

export const UNASSIGNED_LABEL = 'Unassigned';
export const NOT_ASSESSED_LABEL = 'Not assessed';

/** Percentage with one decimal, or null when the denominator is zero. */
export function percent(part, whole) {
  if (!whole) return null;
  return Math.round((part / whole) * 1000) / 10;
}

export const DEFINITIONS = Object.freeze({
  population: 'Bugs created in the reporting period that match the filters. One bug = one capture; its severity and status come from its latest report.',
  open: 'Open = not yet approved by QA (New, AI draft or Reviewed). BugSnap AI does not track fixes, so "approved" is the end of its workflow.',
  approved: 'Approved = the bug report was approved by QA. Approvals per week use the actual approval time.',
  newThisWeek: 'Bugs created since Monday 00:00 of the current ISO week (reporting timezone). Uses every filter except the date range.',
  module: 'Module is assigned by QA on the bug page. Bugs without one are shown as "Unassigned".',
  project: 'Project = the website (host) the bug was captured on.',
  reproductionRate: 'Attempt level: successful ÷ (successful + failed) completed attempts made in the period. In-progress and inconclusive attempts are excluded, not counted as failures.',
  bugsReproduced: 'Bug level: distinct bugs with at least one successful attempt ÷ distinct bugs with at least one completed attempt.',
  weeks: 'ISO weeks, Monday to Sunday, in the reporting timezone.',
});

const STATUS_LABELS = Object.fromEntries(BUG_STATUSES.map((s) => [s.value, s.label]));
const SEVERITY_LABELS = Object.fromEntries(SEVERITIES.map((s) => [s.value, s.label]));
const fmtPct = (value) => `${Number.isInteger(value) ? value : value.toFixed(1)}%`;
const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

/**
 * Deterministic insights from the aggregated numbers. Observations state facts; recommendations
 * suggest an action and are labelled as such. Nothing claims that fewer reported bugs means better quality.
 */
export function buildInsights(report) {
  const out = [];
  const observe = (id, text) => out.push({ id, kind: 'observation', text });
  const recommend = (id, text) => out.push({ id, kind: 'recommendation', text });
  const { summary, byModule, reproduction, weekly } = report;
  const total = summary.totalBugs;

  if (total === 0) {
    observe('no-bugs', 'No bugs match the selected period and filters.');
  } else {
    // Module with the most bugs (ties named together). Unassigned bugs are reported separately.
    const assigned = byModule.filter((m) => m.module !== null);
    if (assigned.length > 0) {
      const top = assigned[0].count;
      const leaders = assigned.filter((m) => m.count === top).map((m) => m.label);
      const share = fmtPct(percent(top, total));
      observe(
        'top-module',
        leaders.length === 1
          ? `${leaders[0]} has the highest reported bug count in the selected period: ${top} of ${total} bugs (${share}).`
          : `${leaders.join(', ')} share the highest reported bug count: ${top} bugs each (${share} of ${total}).`
      );
    }
    if (summary.unassignedModule > 0) {
      observe('unassigned', `${plural(summary.unassignedModule, 'bug')} (${fmtPct(percent(summary.unassignedModule, total))}) ${summary.unassignedModule === 1 ? 'has' : 'have'} no module assigned.`);
      if (percent(summary.unassignedModule, total) >= 50) {
        recommend('assign-modules', 'Assign a module on each bug page so the module breakdown covers most bugs.');
      }
    }

    // Only meaningful once some bug has a severity (otherwise "0% critical" would mislead).
    if (summary.notAssessed < total) observe('critical-share', `Critical bugs represent ${fmtPct(percent(summary.criticalBugs, total))} of reported bugs (${summary.criticalBugs} of ${total}).`);
    if (summary.notAssessed > 0) {
      observe('not-assessed', `${plural(summary.notAssessed, 'bug')} ${summary.notAssessed === 1 ? 'has' : 'have'} no severity yet (no AI report generated).`);
    }
    if (summary.criticalOpen > 0) {
      recommend('critical-open', `Review the ${plural(summary.criticalOpen, 'critical bug')} not yet approved by QA.`);
    }
    if (summary.pendingReview > 0) {
      recommend('pending-review', `${plural(summary.pendingReview, 'bug report')} ${summary.pendingReview === 1 ? 'is' : 'are'} waiting for QA review or approval.`);
    }
  }

  // Change versus the previous period of the same length.
  const { previousPeriodTotal: previous } = summary;
  if (previous !== null) {
    if (previous === 0 && total === 0) {
      // Nothing to compare.
    } else if (previous === 0) {
      observe('period-change', `${plural(total, 'bug')} reported in this period; none in the previous period of the same length.`);
    } else if (total === previous) {
      observe('period-change', `The number of reported bugs is unchanged from the previous period (${total}).`);
    } else {
      const change = Math.abs(summary.changePercent);
      observe(
        'period-change',
        `Reported bugs ${total > previous ? 'increased' : 'decreased'} by ${fmtPct(change)} compared with the previous period (${total} vs ${previous}). This reflects reporting activity, not necessarily product quality.`
      );
    }
  }

  // Busiest week, when there is more than one week to compare.
  if (weekly.length > 1) {
    const busiest = weekly.reduce((a, b) => (b.created > a.created ? b : a));
    if (busiest.created > 0) observe('busiest-week', `The busiest week was ${busiest.isoWeek} (from ${busiest.weekStart}) with ${plural(busiest.created, 'new bug')}.`);
  }

  if (reproduction.completed > 0) {
    observe(
      'reproduction-rate',
      `Reproduction success rate is ${fmtPct(reproduction.successRate)} across ${plural(reproduction.completed, 'completed attempt')} (${reproduction.successful} successful, ${reproduction.failed} failed).`
    );
  } else {
    observe('reproduction-none', 'No completed reproduction attempts were recorded in the selected period.');
  }
  if (summary.notAttempted > 0 && total > 0) {
    recommend('record-reproduction', `${plural(summary.notAttempted, 'bug')} in this period ${summary.notAttempted === 1 ? 'has' : 'have'} no reproduction attempt recorded. Record attempts on the bug page to measure reproducibility.`);
  }
  return out;
}

/**
 * @param {object} filters - from parseQualityQuery
 * @param {object} agg - from qualityAnalyticsRepository.aggregate
 * @param {Date} [generatedAt]
 */
export function buildQualityReport(filters, agg, generatedAt = new Date()) {
  const s = agg.summary;
  const total = s.total;

  const byModule = agg.byModule.map((m) => ({
    module: m.module,
    // Filter value for the bug list / this endpoint.
    value: m.module ?? NONE,
    label: m.module ?? UNASSIGNED_LABEL,
    count: m.count,
    percent: percent(m.count, total),
  }));

  // Every configured severity is listed (zero included) so the legend is stable; then "Not assessed".
  const severityCounts = new Map(agg.bySeverity.map((x) => [x.severity, x.count]));
  const bySeverity = SEVERITIES.map(({ value, label }) => ({ severity: value, value, label, count: severityCounts.get(value) ?? 0 }));
  const notAssessed = severityCounts.get(null) ?? 0;
  if (notAssessed > 0) bySeverity.push({ severity: null, value: NONE, label: NOT_ASSESSED_LABEL, count: notAssessed });
  // Any severity the database might return that is not in the list above (defensive: never drop data).
  for (const [severity, count] of severityCounts) {
    if (severity !== null && !(severity in SEVERITY_LABELS)) bySeverity.push({ severity, value: severity, label: severity, count });
  }
  for (const row of bySeverity) row.percent = percent(row.count, total);

  const statusCounts = new Map(agg.byStatus.map((x) => [x.status, x.count]));
  const byStatus = BUG_STATUSES.map(({ value, label }) => ({ status: value, label, count: statusCounts.get(value) ?? 0 }));
  for (const row of byStatus) row.percent = percent(row.count, total);

  const r = agg.reproduction;
  const completed = r.success + r.failed;
  const reproduction = {
    successful: r.success,
    failed: r.failed,
    completed,
    inProgress: r.inProgress,
    inconclusive: r.inconclusive,
    totalAttempts: completed + r.inProgress + r.inconclusive,
    successRate: percent(r.success, completed),
    bugsWithCompletedAttempts: r.bugsWithCompletedAttempts,
    bugsReproduced: r.bugsReproduced,
    bugReproductionRate: percent(r.bugsReproduced, r.bugsWithCompletedAttempts),
    bugsNotAttempted: s.notAttempted,
    byMethod: agg.reproductionByMethod.map((m) => ({ ...m, completed: m.success + m.failed, successRate: percent(m.success, m.success + m.failed) })),
  };

  // A week at either end of the period may be only partly inside it (e.g. "last 30 days" starting
  // on a Wednesday): it is flagged, and only its days inside the period are counted.
  const weekly = agg.weekly.map((w) => {
    const weekEnd = addDays(w.weekStart, 6);
    return {
      ...w,
      startInstant: new Date(w.startInstant).toISOString(),
      endInstant: new Date(w.endInstant).toISOString(),
      weekEnd,
      partial: Boolean((filters.from && w.weekStart < filters.from) || (filters.to && weekEnd > filters.to)),
      reproSuccessRate: percent(w.reproSuccess, w.reproSuccess + w.reproFailed),
    };
  });

  const previousPeriodTotal = agg.previousTotal;
  const summary = {
    totalBugs: total,
    previousPeriodTotal,
    changePercent: previousPeriodTotal ? Math.round(((total - previousPeriodTotal) / previousPeriodTotal) * 1000) / 10 : null,
    openBugs: s.open,
    pendingReview: s.pendingReview,
    criticalBugs: s.critical,
    criticalOpen: s.criticalOpen,
    approvedBugs: s.approved,
    notAssessed: s.notAssessed,
    unassignedModule: s.unassignedModule,
    notAttempted: s.notAttempted,
    newThisWeek: agg.newThisWeek,
    currentWeekStart: agg.currentWeekStart,
    currentWeekStartInstant: agg.currentWeekStartInstant,
    reproductionSuccessRate: reproduction.successRate,
  };

  const report = {
    generatedAt: generatedAt.toISOString(),
    timezone: filters.timezone,
    period: {
      range: filters.range,
      label: filters.rangeLabel,
      from: filters.from,
      to: filters.to,
      fromInstant: agg.period.fromInstant ? new Date(agg.period.fromInstant).toISOString() : null,
      toInstant: agg.period.toInstant ? new Date(agg.period.toInstant).toISOString() : null,
      previousFrom: filters.previousFrom,
      previousTo: filters.previousTo,
    },
    filters: {
      project: filters.project,
      module: filters.module,
      severity: filters.severity,
      status: filters.status,
      method: filters.method,
    },
    summary,
    byModule,
    bySeverity,
    byStatus,
    weekly,
    reproduction,
    options: {
      projects: agg.options.projects,
      modules: agg.options.modules,
      methods: agg.options.methods,
      severities: SEVERITIES,
      statuses: BUG_STATUSES,
    },
    definitions: DEFINITIONS,
  };
  report.insights = buildInsights(report);
  return report;
}
