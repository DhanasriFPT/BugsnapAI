// Quality Analytics → PDF (PDFKit). Printed only from the report the dashboard shows, so the PDF
// matches the screen for the same filters. Charts are drawn as simple labelled bars plus exact
// numbers (a printout must be readable without colour).
import PDFDocument from 'pdfkit';
import { toPdfText } from './pdfReport.js';
import { DEFINITIONS } from '../analytics/qualityReport.js';

const MARGIN = 50;
const C = {
  text: '#191919',
  muted: '#5e6c84',
  navy: '#172554',
  primary: '#2563eb',
  border: '#e2e8f0',
  tint: '#f1f5f9',
  bar: '#257de0',
  series2: '#f47230',
  severity: { critical: '#a51d24', high: '#e25a1c', medium: '#d9ab0a', low: '#13873a', none: '#94a3b8' },
};

const fmtNum = (v) => (v === null || v === undefined ? 'N/A' : String(v));
const fmtPct = (v) => (v === null || v === undefined ? 'N/A' : `${v}%`);
const fmtInstant = (iso) => `${new Date(iso).toISOString().replace('T', ' ').slice(0, 16)} UTC`;

function filterSummary(report) {
  const f = report.filters;
  const pick = (value, none, all = 'All') => (value === '__none__' ? none : value ?? all);
  return [
    ['Project', pick(f.project, '—')],
    ['Module', pick(f.module, 'Unassigned')],
    ['Severity', pick(f.severity, 'Not assessed')],
    ['Status', pick(f.status, '—')],
    ['Reproduction method', pick(f.method, '—')],
  ];
}

export async function renderQualityPdf(report) {
  const doc = new PDFDocument({
    size: 'A4',
    margin: MARGIN,
    bufferPages: true,
    info: { Title: 'Quality Analytics', Author: 'BugSnap AI', Creator: 'BugSnap AI', CreationDate: new Date(report.generatedAt) },
  });
  const chunks = [];
  const done = new Promise((resolve, reject) => {
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const width = doc.page.width - MARGIN * 2;
  const ensure = (h) => {
    if (doc.y + h > doc.page.height - MARGIN - 20) doc.addPage();
  };
  const heading = (text) => {
    ensure(70);
    doc.moveDown(0.9);
    doc.font('Helvetica-Bold').fontSize(13).fillColor(C.navy).text(toPdfText(text), MARGIN, doc.y, { width });
    const y = doc.y + 3;
    doc.moveTo(MARGIN, y).lineTo(MARGIN + width, y).lineWidth(0.5).strokeColor(C.border).stroke();
    doc.y = y + 7;
  };
  const note = (text) => {
    doc.font('Helvetica').fontSize(8.5).fillColor(C.muted).text(toPdfText(text), MARGIN, doc.y, { width, lineGap: 1 });
    doc.moveDown(0.3);
  };

  /** Horizontal bars: label | bar | "count (pct)". */
  const bars = (rows, { colorOf = () => C.bar } = {}) => {
    if (rows.length === 0) {
      note('No data for the selected filters.');
      return;
    }
    const max = Math.max(1, ...rows.map((r) => r.count));
    const labelW = 150;
    const valueW = 90;
    const barW = width - labelW - valueW - 10;
    for (const row of rows) {
      ensure(18);
      const y = doc.y;
      doc.font('Helvetica').fontSize(9.5).fillColor(C.text).text(toPdfText(row.label), MARGIN, y + 1, { width: labelW - 6, ellipsis: true, lineBreak: false });
      if (row.count > 0) doc.rect(MARGIN + labelW, y + 2, Math.max(2, (row.count / max) * barW), 9).fill(colorOf(row));
      doc.font('Helvetica-Bold').fontSize(9.5).fillColor(C.text)
        .text(`${row.count}${row.percent !== undefined ? `  (${fmtPct(row.percent)})` : ''}`, MARGIN + labelW + barW + 10, y + 1, { width: valueW, lineBreak: false });
      doc.y = y + 16;
    }
  };

  /** Simple table with a header row. */
  const table = (columns, rows) => {
    const colW = width / columns.length;
    const drawRow = (cells, bold) => {
      ensure(16);
      const y = doc.y;
      cells.forEach((cell, i) => {
        doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9).fillColor(bold ? C.muted : C.text)
          .text(toPdfText(cell), MARGIN + i * colW, y, { width: colW - 6, lineBreak: false, ellipsis: true });
      });
      doc.y = y + 14;
    };
    drawRow(columns, true);
    for (const r of rows) drawRow(r, false);
  };

  // ---- Header ----
  doc.font('Helvetica-Bold').fontSize(10).fillColor(C.primary).text('BugSnap AI · Quality Analytics', MARGIN, MARGIN);
  doc.moveDown(0.3);
  doc.font('Helvetica-Bold').fontSize(20).fillColor(C.text).text('Quality Analytics Report', { width });
  doc.moveDown(0.3);
  const period = report.period.from ? `${report.period.label}: ${report.period.from} to ${report.period.to}` : report.period.label;
  doc.font('Helvetica').fontSize(10).fillColor(C.muted).text(toPdfText(`Reporting period ${period} (timezone ${report.timezone})`), { width });
  doc.text(`Generated ${fmtInstant(report.generatedAt)}`, { width });
  doc.moveDown(0.4);
  doc.font('Helvetica').fontSize(9).fillColor(C.text)
    .text(toPdfText(filterSummary(report).map(([k, v]) => `${k}: ${v}`).join('   ·   ')), { width });

  // ---- KPI summary ----
  heading('Summary');
  const s = report.summary;
  const change = s.changePercent === null ? 'no comparison' : `${s.changePercent > 0 ? '+' : ''}${s.changePercent}% vs previous period (${s.previousPeriodTotal})`;
  const kpis = [
    ['Total bugs', fmtNum(s.totalBugs), report.period.from ? change : 'all time'],
    ['Open bugs', fmtNum(s.openBugs), 'Not yet approved by QA'],
    ['Critical bugs', fmtNum(s.criticalBugs), `${s.criticalOpen} not yet approved`],
    ['Approved bugs', fmtNum(s.approvedBugs), 'Report approved by QA'],
    ['Reproduction success', fmtPct(s.reproductionSuccessRate), report.reproduction.completed > 0 ? `${report.reproduction.completed} completed attempts` : 'No reproduction attempts recorded'],
    ['New bugs this week', fmtNum(s.newThisWeek), `Since Monday ${s.currentWeekStart}`],
  ];
  const cardW = (width - 20) / 3;
  for (let i = 0; i < kpis.length; i += 3) {
    ensure(60);
    const y = doc.y;
    kpis.slice(i, i + 3).forEach(([label, value, hint], j) => {
      const x = MARGIN + j * (cardW + 10);
      doc.roundedRect(x, y, cardW, 52, 4).fillAndStroke(C.tint, C.border);
      doc.font('Helvetica').fontSize(8.5).fillColor(C.muted).text(toPdfText(label), x + 8, y + 6, { width: cardW - 16 });
      doc.font('Helvetica-Bold').fontSize(16).fillColor(C.text).text(toPdfText(value), x + 8, y + 18, { width: cardW - 16 });
      doc.font('Helvetica').fontSize(7.5).fillColor(C.muted).text(toPdfText(hint), x + 8, y + 38, { width: cardW - 16, lineBreak: false, ellipsis: true });
    });
    doc.y = y + 60;
  }

  // ---- Charts as bars ----
  heading('Bugs by module');
  bars(report.byModule);
  note(DEFINITIONS.module);

  heading('Bugs by severity');
  bars(report.bySeverity, { colorOf: (r) => C.severity[r.severity ?? 'none'] ?? C.bar });

  heading('Bug status distribution');
  bars(report.byStatus);
  note(DEFINITIONS.open);

  heading('Weekly bug trend');
  table(
    ['ISO week', 'Week of', 'Created', 'Approved', 'Repro. success', 'Repro. failed'],
    report.weekly.map((w) => [w.isoWeek, w.weekStart, String(w.created), String(w.approved), String(w.reproSuccess), String(w.reproFailed)])
  );
  note(DEFINITIONS.weeks);

  heading('Bug reproduction');
  const r = report.reproduction;
  if (r.completed === 0) {
    doc.font('Helvetica-Bold').fontSize(11).fillColor(C.text).text('No reproduction attempts recorded', MARGIN, doc.y, { width });
    doc.moveDown(0.3);
  } else {
    doc.font('Helvetica-Bold').fontSize(16).fillColor(C.text).text(`${fmtPct(r.successRate)} reproduction success rate (attempt level)`, MARGIN, doc.y, { width });
    doc.moveDown(0.3);
  }
  table(
    ['Successful', 'Failed', 'Completed', 'In progress', 'Inconclusive'],
    [[String(r.successful), String(r.failed), String(r.completed), String(r.inProgress), String(r.inconclusive)]]
  );
  doc.moveDown(0.3);
  doc.font('Helvetica').fontSize(9.5).fillColor(C.text).text(
    toPdfText(`Unique bugs reproduced (bug level): ${r.bugsReproduced} of ${r.bugsWithCompletedAttempts} bugs with completed attempts (${fmtPct(r.bugReproductionRate)}). Bugs with no attempt recorded: ${r.bugsNotAttempted}.`),
    MARGIN, doc.y, { width }
  );
  doc.moveDown(0.3);
  note(DEFINITIONS.reproductionRate);
  note(DEFINITIONS.bugsReproduced);

  // ---- Insights ----
  heading('Quality insights');
  for (const kind of ['observation', 'recommendation']) {
    const items = report.insights.filter((i) => i.kind === kind);
    if (items.length === 0) continue;
    ensure(30);
    doc.font('Helvetica-Bold').fontSize(10).fillColor(C.navy).text(kind === 'observation' ? 'Observations' : 'Recommendations', MARGIN, doc.y, { width });
    doc.moveDown(0.2);
    for (const item of items) {
      ensure(20);
      doc.font('Helvetica').fontSize(9.5).fillColor(C.text).text(`•  ${toPdfText(item.text)}`, MARGIN + 6, doc.y, { width: width - 6, lineGap: 1 });
      doc.moveDown(0.2);
    }
  }
  note('Insights are calculated from the numbers above. A change in reported bugs reflects reporting activity and does not by itself show a change in product quality.');

  // ---- Footer: page numbers ----
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i += 1) {
    doc.switchToPage(i);
    doc.font('Helvetica').fontSize(8).fillColor(C.muted)
      .text(`BugSnap AI Quality Analytics · page ${i + 1} of ${range.count}`, MARGIN, doc.page.height - MARGIN + 10, { width, align: 'center', lineBreak: false });
  }
  doc.end();
  return done;
}
