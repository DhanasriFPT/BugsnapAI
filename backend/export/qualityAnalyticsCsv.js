// Quality Analytics → CSV ("long" format: one value per row, easy to pivot in a spreadsheet).
// Columns: section, category, metric, value. Built only from the report the dashboard shows.

/**
 * One CSV cell. Quotes when needed, and neutralizes spreadsheet formulas: module and project names
 * are typed by people, and a cell starting with = + - @ (or tab/CR) would run as a formula in Excel.
 */
export function csvCell(value) {
  if (value === null || value === undefined) return '';
  let text = String(value);
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

const na = (value) => (value === null || value === undefined ? 'N/A' : value);

export function buildQualityCsv(report) {
  const rows = [['section', 'category', 'metric', 'value']];
  const add = (section, category, metric, value) => rows.push([section, category, metric, value]);
  const f = report.filters;

  add('report', '', 'title', 'BugSnap AI Quality Analytics');
  add('report', '', 'generated_at', report.generatedAt);
  add('report', '', 'timezone', report.timezone);
  add('report', '', 'period', report.period.label);
  add('report', '', 'period_from', report.period.from ?? 'all time');
  add('report', '', 'period_to', report.period.to ?? 'all time');
  add('filter', '', 'project', f.project ?? 'All');
  add('filter', '', 'module', f.module === '__none__' ? 'Unassigned' : f.module ?? 'All');
  add('filter', '', 'severity', f.severity === '__none__' ? 'Not assessed' : f.severity ?? 'All');
  add('filter', '', 'status', f.status ?? 'All');
  add('filter', '', 'reproduction_method', f.method ?? 'All');

  const s = report.summary;
  add('summary', '', 'total_bugs', s.totalBugs);
  add('summary', '', 'previous_period_total', na(s.previousPeriodTotal));
  add('summary', '', 'change_percent', na(s.changePercent));
  add('summary', '', 'open_bugs', s.openBugs);
  add('summary', '', 'critical_bugs', s.criticalBugs);
  add('summary', '', 'approved_bugs', s.approvedBugs);
  add('summary', '', 'new_this_week', s.newThisWeek);
  add('summary', '', 'reproduction_success_rate_percent', na(s.reproductionSuccessRate));

  for (const m of report.byModule) {
    add('bugs_by_module', m.label, 'count', m.count);
    add('bugs_by_module', m.label, 'percent', na(m.percent));
  }
  for (const x of report.bySeverity) {
    add('bugs_by_severity', x.label, 'count', x.count);
    add('bugs_by_severity', x.label, 'percent', na(x.percent));
  }
  for (const x of report.byStatus) {
    add('bugs_by_status', x.label, 'count', x.count);
    add('bugs_by_status', x.label, 'percent', na(x.percent));
  }
  for (const w of report.weekly) {
    const label = `${w.isoWeek} (${w.weekStart})`;
    add('weekly_trend', label, 'created', w.created);
    add('weekly_trend', label, 'approved', w.approved);
    add('weekly_trend', label, 'reproduction_successful', w.reproSuccess);
    add('weekly_trend', label, 'reproduction_failed', w.reproFailed);
  }

  const r = report.reproduction;
  add('reproduction', 'attempt_level', 'successful_attempts', r.successful);
  add('reproduction', 'attempt_level', 'failed_attempts', r.failed);
  add('reproduction', 'attempt_level', 'completed_attempts', r.completed);
  add('reproduction', 'attempt_level', 'in_progress_attempts', r.inProgress);
  add('reproduction', 'attempt_level', 'inconclusive_attempts', r.inconclusive);
  add('reproduction', 'attempt_level', 'success_rate_percent', na(r.successRate));
  add('reproduction', 'bug_level', 'bugs_with_completed_attempts', r.bugsWithCompletedAttempts);
  add('reproduction', 'bug_level', 'bugs_reproduced', r.bugsReproduced);
  add('reproduction', 'bug_level', 'bugs_reproduced_percent', na(r.bugReproductionRate));
  add('reproduction', 'bug_level', 'bugs_not_attempted', r.bugsNotAttempted);

  for (const insight of report.insights) add('insights', insight.kind, insight.id, insight.text);

  // UTF-8 BOM so Excel opens non-ASCII module names correctly.
  return `﻿${rows.map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
}
