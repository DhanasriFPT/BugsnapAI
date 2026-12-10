// Execution report → PDF (PDFKit, built-in Helvetica; characters outside Latin-1 print as "?",
// the JSON export keeps them exactly — the same limitation as the bug report PDF).
import PDFDocument from 'pdfkit';
import { toPdfText } from '../../export/pdfReport.js';
import { formatPercentage } from './executionReport.js';
import { describeBuild } from '../history/buildInfo.js';
import { formatDate, formatDuration } from './renderHtml.js';

const MARGIN = 50;
const COLORS = { text: '#212121', muted: '#5e6c84', navy: '#253858', primary: '#0c66e4', border: '#dfe1e6', passed: '#216e4e', failed: '#ae2a19', other: '#a54800' };
const humanize = (value) => String(value ?? '').replace(/_/g, ' ');

/** @returns {Promise<Buffer>} */
export function renderReportPdf(report) {
  const { header: h, summary: s, coverage, defects, failureAnalysis: fa } = report;
  const doc = new PDFDocument({
    size: 'A4',
    margin: MARGIN,
    bufferPages: true,
    info: { Title: toPdfText(`Test execution report ${h.executionId}`), Author: 'BugSnap AI', Creator: 'BugSnap AI QA Agent', CreationDate: new Date(report.generatedAt) },
  });
  const chunks = [];
  const done = new Promise((resolve, reject) => {
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const width = () => doc.page.width - MARGIN * 2;
  const ensureSpace = (height) => {
    if (doc.y + height > doc.page.height - MARGIN - 20) doc.addPage();
  };
  const heading = (text) => {
    ensureSpace(60);
    doc.moveDown(0.8);
    doc.font('Helvetica-Bold').fontSize(13).fillColor(COLORS.navy).text(toPdfText(text), MARGIN, doc.y, { width: width() });
    const y = doc.y + 3;
    doc.moveTo(MARGIN, y).lineTo(MARGIN + width(), y).lineWidth(0.5).strokeColor(COLORS.border).stroke();
    doc.y = y + 6;
  };
  const paragraph = (text, { muted = false, size = 10 } = {}) => {
    doc.font('Helvetica').fontSize(size).fillColor(muted ? COLORS.muted : COLORS.text).text(toPdfText(text) || '-', MARGIN, doc.y, { width: width(), lineGap: 2 });
    doc.moveDown(0.3);
  };
  const fields = (rows) => {
    for (const [label, value] of rows) {
      ensureSpace(20);
      const top = doc.y;
      const page = doc.page;
      doc.font('Helvetica-Bold').fontSize(9.5).fillColor(COLORS.muted).text(toPdfText(label), MARGIN, top, { width: 150 });
      doc.font('Helvetica').fontSize(10).fillColor(COLORS.text).text(toPdfText(value ?? 'N/A'), MARGIN + 155, top, { width: width() - 155 });
      if (doc.page === page) doc.y = Math.max(doc.y, top + 14);
      doc.moveDown(0.1);
    }
  };
  const list = (items) => {
    if (items.length === 0) return paragraph('None.', { muted: true });
    for (const item of items) {
      ensureSpace(24);
      const top = doc.y;
      doc.font('Helvetica').fontSize(10).fillColor(COLORS.muted).text('•', MARGIN, top, { width: 12 });
      doc.fillColor(COLORS.text).text(toPdfText(item), MARGIN + 14, top, { width: width() - 14, lineGap: 2 });
      doc.moveDown(0.2);
    }
  };
  const cases = (rows) => {
    if (rows.length === 0) return paragraph('None.', { muted: true });
    for (const r of rows) {
      ensureSpace(70);
      const color = r.bucket === 'passed' ? COLORS.passed : r.bucket === 'failed' ? COLORS.failed : COLORS.other;
      doc.font('Helvetica-Bold').fontSize(10.5).fillColor(color).text(toPdfText(`${r.status}  `), MARGIN, doc.y, { continued: true })
        .fillColor(COLORS.text).text(toPdfText(`${r.caseKey}: ${r.title}`), { width: width() });
      doc.font('Helvetica').fontSize(9).fillColor(COLORS.muted)
        .text(toPdfText(`${r.featureKey} ${r.featureName} · ${humanize(r.testType)} · priority ${r.priority || 'N/A'} · ${formatDuration(r.durationMs)}`), MARGIN, doc.y, { width: width() });
      doc.moveDown(0.15);
      fields([
        ['Expected', r.expectedResult || 'N/A'],
        ['Actual', r.actualResult],
        ...(r.failureReason ? [['Failure reason', r.failureReason]] : []),
        ...(r.screenshotUrl ? [['Screenshot', r.screenshotUrl]] : []),
        ['Trace', r.traceUrl || 'Not recorded'],
        ...(r.bug ? [['Related bug', `${r.bug.title} (${r.bug.url})`]] : []),
      ]);
      doc.moveDown(0.4);
    }
  };

  // ---- Header ----
  doc.font('Helvetica-Bold').fontSize(10).fillColor(COLORS.primary).text('BugSnap AI · QA Agent · Test execution report', MARGIN, MARGIN);
  doc.moveDown(0.4);
  doc.font('Helvetica-Bold').fontSize(18).fillColor(COLORS.text).text(toPdfText(`${h.executionId}: ${h.testSuite || 'Test run'}`), { width: width() });
  doc.moveDown(0.3);
  doc.font('Helvetica-Bold').fontSize(11).fillColor(COLORS.navy).text(toPdfText(`Assessment: ${report.assessment.verdict}`));
  doc.moveDown(0.5);
  fields([
    ['Project', h.projectName],
    ['Features', h.features.join(', ') || 'Not recorded'],
    ['Build', describeBuild(h.build)],
    ['Environment', h.environment],
    ['Execution ID', h.executionId],
    ['Execution date', formatDate(h.executionDate)],
    ['Duration', formatDuration(h.durationMs)],
    ['Browser', h.browser],
    ['Test suite', h.testSuite],
    ['Executed by', h.executedBy || 'Not recorded'],
    ['Generated', formatDate(report.generatedAt)],
  ]);

  heading('1. Executive summary');
  paragraph(report.executiveSummary);

  heading('2. Feature information');
  if (report.features) {
    list(report.features.map((f) => `${f.featureKey} ${f.name}: ${f.acceptanceCriteria} acceptance criteria; ${f.testCases.total} test cases, ${f.testCases.approved} approved, ${f.testCases.automated} automated, ${f.testCases.manual} manual only.`));
  } else paragraph('Not recorded for this run.', { muted: true });

  heading('3. Test coverage');
  fields([
    ['Execution coverage', formatPercentage(s.executionCoverage)],
    ['Automation coverage', coverage.automation ? `${formatPercentage(coverage.automation.percentage)} (${coverage.automation.automated} of ${coverage.automation.approved} approved)` : 'Not recorded'],
    ['Requirement coverage', coverage.requirements ? `${formatPercentage(coverage.requirements.percentage)} tested, ${formatPercentage(coverage.requirements.verifiedPercentage)} passed (${coverage.requirements.criteria} criteria)` : 'Not recorded'],
  ]);
  if (coverage.requirements?.untested.length) {
    paragraph('Acceptance criteria not tested:', { muted: true });
    list(coverage.requirements.untested);
  }

  heading('4. Execution summary');
  fields([
    ['Total', String(s.total)],
    ['Passed', String(s.passed)],
    ['Failed', String(s.failed)],
    ['Skipped', String(s.skipped)],
    ['Blocked', String(s.blocked)],
    ['Not run', String(s.notRun)],
    ['In progress', String(s.inProgress)],
    ['Executed', String(s.executed)],
    ['Pass %', formatPercentage(s.passPercentage)],
    ['Fail %', formatPercentage(s.failPercentage)],
    ['Infrastructure errors', String(s.infrastructureErrors)],
  ]);
  paragraph('Executed = Passed + Failed. Pass % = Passed / Executed; Fail % = Failed / Executed; Execution coverage = Executed / Total. N/A when the denominator is 0.', { muted: true, size: 9 });

  const byBucket = (bucket) => report.testCases.filter((r) => r.bucket === bucket);
  heading('5. Passed test cases');
  cases(byBucket('passed'));
  heading('6. Failed test cases');
  cases(byBucket('failed'));
  heading('7. Skipped test cases');
  cases(byBucket('skipped'));
  heading('8. Blocked and not run test cases');
  paragraph('Blocked: 0 - the QA Agent does not start test cases that are not ready.', { muted: true });
  cases([...byBucket('notRun'), ...byBucket('inProgress')]);

  heading('9. Defect summary');
  list(defects.items.map((b) => `${b.title} - ${b.caseKeys.join(', ')} - severity ${b.severity || 'not assessed'}, priority ${b.priority || 'not set'}, ${b.status} (${b.url})`));

  heading('10. Severity distribution');
  const d = defects.severityDistribution;
  paragraph(`Critical ${d.critical} · High ${d.high} · Medium ${d.medium} · Low ${d.low} · Not assessed ${d.notAssessed}`);

  heading('11. Failure analysis');
  paragraph(`${fa.analysed} of ${fa.failures} failure(s) analysed.`);
  list(fa.items.map((a) => `${a.caseKey}: ${humanize(a.classification)} (${a.confidence} confidence). ${a.summary} Next: ${a.recommendation}`));

  heading('12. Automation execution details');
  fields([
    ['Parallel workers', String(report.automation.workers ?? 'N/A')],
    ['Time limits', `${formatDuration(report.automation.testTimeoutMs)} per test, ${formatDuration(report.automation.runTimeoutMs)} per run`],
    ['Approved destructive', String(report.automation.approvedDestructive)],
    ['Failure screenshots', `${report.automation.screenshots} (sensitive fields masked)`],
    ['Traces', report.automation.traces],
    ...(report.automation.errorMessage ? [['Run error', report.automation.errorMessage]] : []),
  ]);

  heading('13. Environment details');
  fields([
    ['Environment', report.environment.name],
    ['Application', report.environment.frontendUrl],
    ['API', report.environment.backendUrl],
    ['Database', `${report.environment.database} (emptied before the run)`],
    ['Browser', report.environment.browser],
  ]);

  heading('14. Risks and limitations');
  list([...report.risks, ...report.limitations]);
  heading('15. Recommendations');
  list(report.recommendations);
  heading('16. Final QA assessment');
  doc.font('Helvetica-Bold').fontSize(11).fillColor(COLORS.navy).text(toPdfText(report.assessment.verdict), MARGIN, doc.y);
  paragraph(report.assessment.reason);

  // Page numbers.
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i += 1) {
    doc.switchToPage(i);
    doc.page.margins.bottom = 0; // writing in the footer must not start a new page
    doc.font('Helvetica').fontSize(8).fillColor(COLORS.muted)
      .text(toPdfText(`${h.executionId} · page ${i + 1} of ${range.count}`), MARGIN, doc.page.height - MARGIN + 10, { width: width(), align: 'right', lineBreak: false });
  }
  doc.end();
  return done;
}
