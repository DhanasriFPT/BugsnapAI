// Execution report → Excel workbook. Every value is written as a typed cell value, never a formula.
import ExcelJS from 'exceljs';
import { formatPercentage } from './executionReport.js';
import { describeBuild } from '../history/buildInfo.js';
import { formatDate, formatDuration } from './renderHtml.js';

const humanize = (value) => String(value ?? '').replace(/_/g, ' ');

function styleHeader(sheet) {
  const row = sheet.getRow(1);
  row.font = { bold: true };
  row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF4F5F7' } };
  sheet.views = [{ state: 'frozen', ySplit: 1 }];
}

function addTable(workbook, name, columns, rows) {
  const sheet = workbook.addWorksheet(name);
  sheet.columns = columns;
  rows.forEach((row) => sheet.addRow(row));
  styleHeader(sheet);
  sheet.eachRow((row, index) => {
    if (index > 1) row.alignment = { vertical: 'top', wrapText: true };
  });
  return sheet;
}

/** @returns {Promise<Buffer>} */
export async function renderReportXlsx(report) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'BugSnap AI';
  workbook.created = new Date(report.generatedAt);
  const { header: h, summary: s, coverage } = report;

  addTable(
    workbook,
    'Summary',
    [
      { header: 'Field', key: 'field', width: 28 },
      { header: 'Value', key: 'value', width: 90 },
    ],
    [
      ['Project', h.projectName],
      ['Execution ID', h.executionId],
      ['Test suite', h.testSuite],
      ['Features', h.features.join(', ') || 'Not recorded'],
      ['Build', describeBuild(h.build)],
      ['Commit', h.build.commitSha || 'Not recorded'],
      ['Environment', h.environment],
      ['Browser', h.browser],
      ['Execution date', formatDate(h.executionDate)],
      ['Duration', formatDuration(h.durationMs)],
      ['Executed by', h.executedBy || 'Not recorded'],
      ['Run status', h.status],
      ['Assessment', `${report.assessment.verdict}: ${report.assessment.reason}`],
      ['Executive summary', report.executiveSummary],
      ['Total', s.total],
      ['Passed', s.passed],
      ['Failed', s.failed],
      ['Skipped', s.skipped],
      ['Blocked', s.blocked],
      ['Not run', s.notRun],
      ['In progress', s.inProgress],
      ['Executed (Passed + Failed)', s.executed],
      ['Infrastructure errors', s.infrastructureErrors],
      ['Pass %', formatPercentage(s.passPercentage)],
      ['Fail %', formatPercentage(s.failPercentage)],
      ['Execution coverage', formatPercentage(s.executionCoverage)],
      ['Automation coverage', coverage.automation ? `${formatPercentage(coverage.automation.percentage)} (${coverage.automation.automated} of ${coverage.automation.approved})` : 'Not recorded'],
      ['Requirement coverage', coverage.requirements ? `${formatPercentage(coverage.requirements.percentage)} (${coverage.requirements.tested} of ${coverage.requirements.criteria})` : 'Not recorded'],
      ['Bugs linked', report.defects.count],
      ['Failures analysed', `${report.failureAnalysis.analysed} of ${report.failureAnalysis.failures}`],
      ['Traces', report.automation.traces],
      ['Generated', formatDate(report.generatedAt)],
    ].map(([field, value]) => ({ field, value }))
  );

  addTable(
    workbook,
    'Test Cases',
    [
      { header: 'Test Case ID', key: 'caseKey', width: 18 },
      { header: 'Title', key: 'title', width: 40 },
      { header: 'Feature', key: 'feature', width: 28 },
      { header: 'Test Type', key: 'testType', width: 14 },
      { header: 'Priority', key: 'priority', width: 10 },
      { header: 'Expected Result', key: 'expectedResult', width: 40 },
      { header: 'Actual Result', key: 'actualResult', width: 40 },
      { header: 'Status', key: 'status', width: 12 },
      { header: 'Duration (ms)', key: 'durationMs', width: 13 },
      { header: 'Failure Reason', key: 'failureReason', width: 40 },
      { header: 'Screenshot', key: 'screenshotUrl', width: 30 },
      { header: 'Trace', key: 'trace', width: 14 },
      { header: 'Related Bug', key: 'bug', width: 30 },
      { header: 'AI Classification', key: 'classification', width: 18 },
    ],
    report.testCases.map((r) => ({
      caseKey: r.caseKey,
      title: r.title,
      feature: `${r.featureKey} ${r.featureName}`.trim(),
      testType: humanize(r.testType),
      priority: r.priority,
      expectedResult: r.expectedResult,
      actualResult: r.actualResult,
      status: r.status,
      durationMs: r.durationMs,
      failureReason: r.failureReason,
      screenshotUrl: r.screenshotUrl,
      trace: r.traceUrl || 'Not recorded',
      bug: r.bug ? r.bug.url : '',
      classification: r.analysis ? humanize(r.analysis.classification) : '',
    }))
  );

  addTable(
    workbook,
    'Defects',
    [
      { header: 'Bug', key: 'title', width: 50 },
      { header: 'Test Cases', key: 'cases', width: 24 },
      { header: 'Severity', key: 'severity', width: 14 },
      { header: 'Priority', key: 'priority', width: 12 },
      { header: 'Status', key: 'status', width: 12 },
      { header: 'Link', key: 'url', width: 50 },
    ],
    report.defects.items.map((b) => ({
      title: b.title,
      cases: b.caseKeys.join(', '),
      severity: b.severity || 'Not assessed',
      priority: b.priority || 'Not set',
      status: b.status,
      url: b.url,
    }))
  );

  addTable(
    workbook,
    'Failure Analysis',
    [
      { header: 'Test Case', key: 'caseKey', width: 18 },
      { header: 'Classification', key: 'classification', width: 18 },
      { header: 'Confidence', key: 'confidence', width: 12 },
      { header: 'Summary', key: 'summary', width: 60 },
      { header: 'Recommendation', key: 'recommendation', width: 50 },
    ],
    report.failureAnalysis.items.map((a) => ({ ...a, classification: humanize(a.classification) }))
  );

  addTable(
    workbook,
    'Risks & Recommendations',
    [
      { header: 'Type', key: 'type', width: 18 },
      { header: 'Text', key: 'text', width: 110 },
    ],
    [
      ...report.risks.map((text) => ({ type: 'Risk', text })),
      ...report.limitations.map((text) => ({ type: 'Limitation', text })),
      ...report.recommendations.map((text) => ({ type: 'Recommendation', text })),
      { type: 'Final assessment', text: `${report.assessment.verdict}: ${report.assessment.reason}` },
    ]
  );

  return Buffer.from(await workbook.xlsx.writeBuffer());
}
