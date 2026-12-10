// Execution report → one self-contained HTML file (inline styles, no scripts, no external resources).
// Every value is HTML-escaped; links are only the report's own http(s) links.
import { STATUS_LABELS, formatPercentage } from './executionReport.js';
import { describeBuild } from '../history/buildInfo.js';

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ESCAPES[ch]);
const safeUrl = (url) => (typeof url === 'string' && (url.startsWith('http://') || url.startsWith('https://')) ? url : '');
const link = (url, text) => (safeUrl(url) ? `<a href="${escapeHtml(url)}">${escapeHtml(text)}</a>` : '');
const humanize = (value) => String(value ?? '').replace(/_/g, ' ');

export function formatDuration(ms) {
  if (ms === null || ms === undefined) return 'N/A';
  if (ms < 1000) return `${ms} ms`;
  const seconds = Math.round(ms / 100) / 10;
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${Math.round(seconds % 60)} s`;
}

export const formatDate = (iso) => (iso ? `${new Date(iso).toISOString().replace('T', ' ').slice(0, 16)} UTC` : 'N/A');

const CSS = `
body{font:14px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#172b4d;margin:0;background:#f4f5f7}
main{max-width:1100px;margin:0 auto;padding:32px 24px;background:#fff}
h1{font-size:24px;margin:4px 0 8px}h2{font-size:18px;margin:32px 0 10px;padding-bottom:4px;border-bottom:1px solid #dfe1e6}
.brand{color:#0c66e4;font-weight:600}.muted{color:#5e6c84}
table{border-collapse:collapse;width:100%;margin:8px 0}th,td{border:1px solid #dfe1e6;padding:6px 8px;text-align:left;vertical-align:top}
th{background:#f4f5f7;font-weight:600}dl{display:grid;grid-template-columns:200px 1fr;gap:4px 12px;margin:0}dt{color:#5e6c84}dd{margin:0}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px}.stat{border:1px solid #dfe1e6;border-radius:6px;padding:10px}
.stat b{display:block;font-size:22px}.verdict{display:inline-block;padding:4px 10px;border-radius:4px;font-weight:700;background:#e9f2ff}
.passed{color:#216e4e}.failed{color:#ae2a19}.notRun,.skipped,.inProgress{color:#a54800}
@media print{body{background:#fff}main{padding:0}a{color:inherit}}`;

function table(headers, rows) {
  if (rows.length === 0) return '<p class="muted">None.</p>';
  return `<table><thead><tr>${headers.map((h) => `<th>${escapeHtml(h)}</th>`).join('')}</tr></thead><tbody>${rows
    .map((cells) => `<tr>${cells.map((cell) => `<td>${cell}</td>`).join('')}</tr>`)
    .join('')}</tbody></table>`;
}

const list = (items) => (items.length ? `<ul>${items.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul>` : '<p class="muted">None.</p>');

function caseTable(rows) {
  return table(
    ['Test case', 'Title', 'Feature', 'Type', 'Priority', 'Expected result', 'Actual result', 'Status', 'Duration', 'Failure reason', 'Screenshot', 'Trace', 'Bug'],
    rows.map((r) => [
      escapeHtml(r.caseKey),
      escapeHtml(r.title),
      escapeHtml(`${r.featureKey} ${r.featureName}`.trim()),
      escapeHtml(humanize(r.testType)),
      escapeHtml(r.priority),
      escapeHtml(r.expectedResult),
      escapeHtml(r.actualResult),
      `<span class="${escapeHtml(r.bucket)}">${escapeHtml(r.status)}</span>`,
      escapeHtml(formatDuration(r.durationMs)),
      escapeHtml(r.failureReason),
      link(r.screenshotUrl, 'Screenshot') || '<span class="muted">—</span>',
      link(r.traceUrl, 'Trace (.zip)') || '<span class="muted">Not recorded</span>',
      r.bug ? link(r.bug.url, r.bug.title || 'Bug') : '<span class="muted">—</span>',
    ])
  );
}

/** @param {object} report from buildExecutionReport @returns {string} */
export function renderReportHtml(report) {
  const { header: h, summary: s, coverage, defects, failureAnalysis: fa } = report;
  const byBucket = (bucket) => report.testCases.filter((r) => r.bucket === bucket);
  const stat = (label, value) => `<div class="stat"><span class="muted">${escapeHtml(label)}</span><b>${escapeHtml(value)}</b></div>`;
  const auto = coverage.automation;
  const req = coverage.requirements;

  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${escapeHtml(`Test execution report ${h.executionId}`)}</title><style>${CSS}</style></head>
<body><main>
<p class="brand">BugSnap AI · QA Agent · Test execution report</p>
<h1>${escapeHtml(h.executionId)}: ${escapeHtml(h.testSuite || 'Test run')}</h1>
<p><span class="verdict">${escapeHtml(report.assessment.verdict)}</span> <span class="muted">Generated ${escapeHtml(formatDate(report.generatedAt))}</span></p>
<dl>
<dt>Project</dt><dd>${escapeHtml(h.projectName)}</dd>
<dt>Features</dt><dd>${escapeHtml(h.features.join(', ') || 'Not recorded')}</dd>
<dt>Build</dt><dd>${escapeHtml(describeBuild(h.build))}</dd>
<dt>Environment</dt><dd>${escapeHtml(h.environment)}</dd>
<dt>Execution ID</dt><dd>${link(h.runUrl, h.executionId) || escapeHtml(h.executionId)}</dd>
<dt>Execution date</dt><dd>${escapeHtml(formatDate(h.executionDate))}</dd>
<dt>Duration</dt><dd>${escapeHtml(formatDuration(h.durationMs))}</dd>
<dt>Browser</dt><dd>${escapeHtml(h.browser)}</dd>
<dt>Test suite</dt><dd>${escapeHtml(h.testSuite)}</dd>
<dt>Executed by</dt><dd>${escapeHtml(h.executedBy || 'Not recorded')}</dd>
</dl>

<h2>1. Executive summary</h2><p>${escapeHtml(report.executiveSummary)}</p>

<h2>2. Feature information</h2>
${report.features ? table(['Feature', 'Name', 'Acceptance criteria', 'Test cases', 'Approved', 'Automated', 'Manual only'], report.features.map((f) => [escapeHtml(f.featureKey), escapeHtml(f.name), String(f.acceptanceCriteria), String(f.testCases.total), String(f.testCases.approved), String(f.testCases.automated), String(f.testCases.manual)])) : '<p class="muted">Not recorded for this run.</p>'}

<h2>3. Test coverage</h2>
<div class="stats">${stat('Execution coverage', formatPercentage(s.executionCoverage))}${stat('Automation coverage', auto ? formatPercentage(auto.percentage) : 'N/A')}${stat('Requirement coverage', req ? formatPercentage(req.percentage) : 'N/A')}${stat('Requirements verified', req ? formatPercentage(req.verifiedPercentage) : 'N/A')}</div>
${auto ? `<p>Automation: ${auto.automated} of ${auto.approved} approved test cases automated (${auto.manual} manual only).</p>` : '<p class="muted">Automation and requirement coverage were not recorded for this run.</p>'}
${req ? `<p>Requirements: ${req.tested} of ${req.criteria} acceptance criteria tested, ${req.verified} passed.</p>${req.untested.length ? `<p>Not tested:</p>${list(req.untested)}` : ''}` : ''}

<h2>4. Execution summary</h2>
<div class="stats">${stat('Total', s.total)}${stat('Passed', s.passed)}${stat('Failed', s.failed)}${stat('Skipped', s.skipped)}${stat('Blocked', s.blocked)}${stat('Not run', s.notRun)}${stat('In progress', s.inProgress)}${stat('Pass %', formatPercentage(s.passPercentage))}${stat('Fail %', formatPercentage(s.failPercentage))}${stat('Infrastructure errors', s.infrastructureErrors)}</div>
<p class="muted">Executed = Passed + Failed = ${s.executed}. Pass % = Passed / Executed; Fail % = Failed / Executed; Execution coverage = Executed / Total. N/A when the denominator is 0.</p>

<h2>5. Passed test cases</h2>${caseTable(byBucket('passed'))}
<h2>6. Failed test cases</h2>${caseTable(byBucket('failed'))}
<h2>7. Skipped test cases</h2>${caseTable(byBucket('skipped'))}
<h2>8. Blocked and not run test cases</h2>
<p class="muted">Blocked: 0 — the QA Agent does not start test cases that are not ready.</p>${caseTable([...byBucket('notRun'), ...byBucket('inProgress')])}

<h2>9. Defect summary</h2>
${table(['Bug', 'Test cases', 'Severity', 'Priority', 'Status'], defects.items.map((b) => [link(b.url, b.title || b.captureId), escapeHtml(b.caseKeys.join(', ')), escapeHtml(b.severity || 'Not assessed'), escapeHtml(b.priority || 'Not set'), escapeHtml(b.status)]))}

<h2>10. Severity distribution</h2>
${table(['Critical', 'High', 'Medium', 'Low', 'Not assessed'], [[defects.severityDistribution.critical, defects.severityDistribution.high, defects.severityDistribution.medium, defects.severityDistribution.low, defects.severityDistribution.notAssessed].map(String)])}

<h2>11. Failure analysis</h2>
<p>${fa.analysed} of ${fa.failures} failure(s) analysed.</p>
${table(['Test case', 'Classification', 'Confidence', 'Summary', 'Recommendation'], fa.items.map((a) => [escapeHtml(a.caseKey), escapeHtml(humanize(a.classification)), escapeHtml(a.confidence), escapeHtml(a.summary), escapeHtml(a.recommendation)]))}

<h2>12. Automation execution details</h2>
<dl><dt>Parallel workers</dt><dd>${escapeHtml(report.automation.workers ?? 'N/A')}</dd>
<dt>Time limits</dt><dd>${escapeHtml(formatDuration(report.automation.testTimeoutMs))} per test, ${escapeHtml(formatDuration(report.automation.runTimeoutMs))} per run</dd>
<dt>Approved destructive tests</dt><dd>${escapeHtml(report.automation.approvedDestructive)}</dd>
<dt>Failure screenshots</dt><dd>${escapeHtml(report.automation.screenshots)} (sensitive fields masked)</dd>
<dt>Traces</dt><dd>${escapeHtml(report.automation.traces)}</dd>
${report.automation.errorMessage ? `<dt>Run error</dt><dd>${escapeHtml(report.automation.errorMessage)}</dd>` : ''}</dl>

<h2>13. Environment details</h2>
<dl><dt>Environment</dt><dd>${escapeHtml(report.environment.name)}</dd><dt>Application</dt><dd>${escapeHtml(report.environment.frontendUrl)}</dd>
<dt>API</dt><dd>${escapeHtml(report.environment.backendUrl)}</dd><dt>Database</dt><dd>${escapeHtml(report.environment.database)} (emptied before the run)</dd>
<dt>Browser</dt><dd>${escapeHtml(report.environment.browser)}</dd></dl>

<h2>14. Risks and limitations</h2>${list([...report.risks, ...report.limitations])}
<h2>15. Recommendations</h2>${list(report.recommendations)}
<h2>16. Final QA assessment</h2><p><span class="verdict">${escapeHtml(report.assessment.verdict)}</span> ${escapeHtml(report.assessment.reason)}</p>
<p class="muted">Every number in this report comes from the recorded results of ${escapeHtml(h.executionId)}. ${escapeHtml(STATUS_LABELS.notRun)} = Playwright could not run the test.</p>
</main></body></html>
`;
}
