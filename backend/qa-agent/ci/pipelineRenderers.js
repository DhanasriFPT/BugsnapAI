// CI/CD pipeline report → HTML, PDF, Excel and JUnit.
//
// The report is first laid out as a neutral document (sections of fields, tables, lists and notes),
// so the three human-readable formats always contain the same information in the same order.
// HTML: self-contained, no scripts, every value escaped, only http(s) links.
// Excel: typed cell values, never formulas (a value starting with "=" stays text).
// PDF: PDFKit with the built-in Helvetica (non-Latin-1 characters print as "?"; JSON keeps them).
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { toPdfText } from '../../export/pdfReport.js';
import { escapeHtml, formatDate, formatDuration } from '../reports/renderHtml.js';
import { formatPercentage } from '../reports/executionReport.js';
import { renderJunit } from './junit.js';

const yes = (value) => (value ? 'Yes' : 'No');
const none = (items) => (items && items.length ? items.join(', ') : 'None');
const humanize = (value) => String(value ?? '').replace(/_/g, ' ');

/** The report as an ordered list of sections. Exported for tests. */
export function layoutReport(report) {
  const s = report.sections;
  const b = s.build;
  const c = s.changeImpact;
  const e = s.execution;
  const sections = [];
  const section = (title, blocks) => sections.push({ title, blocks });

  section('1. Build information', [
    { fields: [
      ['Project', b.project], ['Repository', b.repository], ['Branch', b.targetBranch ? `${b.branch} → ${b.targetBranch}` : b.branch],
      ['Commit SHA', b.commitSha], ['Commit message', b.commitMessage], ['Commit author', b.commitAuthor],
      ['Pull request', b.pullRequest || 'None'], ['Pipeline ID', b.pipelineId], ['Pipeline URL', b.pipelineUrl || 'Not recorded'],
      ['Build number', b.buildNumber], ['Build version', b.buildVersion], ['Execution ID', b.executionId],
      ['Test runs', none(b.runs)], ['Trigger', humanize(b.trigger)], ['Test scope', humanize(b.mode)], ['Environment', b.environment],
      ['Execution date', formatDate(b.executionDate)], ['Execution duration', formatDuration(b.durationMs)],
      ['Pipeline status', report.pipeline.status], ['Recorded by', b.origin === 'imported' ? 'CI runner (imported into this dashboard)' : 'This BugSnap backend'],
    ] },
  ]);

  section('2. Change impact analysis', [
    { fields: [
      ['Compared', c.compared.description || humanize(c.compared.method) || 'Not recorded'],
      ['Change type', `${c.classification.primaryLabel} (confidence ${c.classification.confidence}, from rules)`],
      ['All categories', none(c.classification.categories.map((x) => x.label))],
      ['Commit intent', c.classification.intent || 'Unknown (no conventional prefix)'],
      ['Newly detected features', none(c.newFeatures)],
      ['Changed files', `${c.changedFiles.total} (${c.changedFiles.added.length} added, ${c.changedFiles.modified.length} modified, ${c.changedFiles.deleted.length} deleted, ${c.changedFiles.renamed.length} renamed)`],
      ['Impacted modules', none(c.impactedModules.slice(0, 30))],
      ['Impacted APIs', none(c.impactedApis.slice(0, 30))],
      ['Impacted pages', none(c.impactedPages)],
      ['Risk', `${c.risk.level}${c.risk.reasons?.length ? `: ${c.risk.reasons.join(' ')}` : ''}`],
      ['Selected regression scope', `${humanize(c.scope.mode)}: ${Object.entries(c.scope.reasons).map(([k, v]) => `${v} ${k}`).join(', ') || 'no tests selected'}`],
    ] },
    { title: 'Modified features (mapped from the changed files)', table: {
      headers: ['Feature', 'Name', 'Confidence', 'Why'],
      rows: c.modifiedFeatures.map((f) => [f.featureKey, f.name, f.confidence, f.reasons.join('; ')]),
    } },
    { title: 'Uncertain feature mappings (only through shared code)', table: {
      headers: ['Feature', 'Name', 'Confidence', 'Why'],
      rows: c.uncertainFeatures.map((f) => [f.featureKey, f.name, f.confidence, f.reasons.join('; ')]),
    } },
    { title: 'Changed files', list: [
      ...c.changedFiles.added.map((f) => `added: ${f}`), ...c.changedFiles.modified.map((f) => `modified: ${f}`),
      ...c.changedFiles.deleted.map((f) => `deleted: ${f}`), ...c.changedFiles.renamed.map((f) => `renamed: ${f}`),
    ].slice(0, 200) },
    { notes: c.classification.notes },
  ]);

  const t = s.testCases;
  section('3. Test case summary', [
    { fields: [
      ['Total test cases', t.total], ['Newly generated (drafts)', t.newlyGenerated], ['Reused (approved catalog)', t.reused],
      ['Approved', t.approved], ['Pending approval', t.pendingApproval], ['Automated', t.automated], ['Manual', t.manual],
      ['AI test generation', t.generation ? `${t.generation.status}: ${t.generation.message}` : 'Not used'],
      ['Fully automatic mode', t.autonomous?.enabled ? `On: ${t.agentApproved || 0} approved by the agent, ${t.agentApprovedRun || 0} of them run (not reviewed by a person)` : t.autonomous?.reason ? `Off: ${t.autonomous.reason}` : 'Off'],
    ] },
  ]);

  section('4. Test execution summary', [
    { fields: [
      ['Total tests', e.total], ['Passed', e.passed], ['Failed', e.failed], ['Skipped', e.skipped], ['Blocked', e.blocked],
      ['Not run', e.notRun], ['Infrastructure errors', e.infrastructureErrors], ['Executed (passed + failed)', e.executed],
      ['Pass percentage', formatPercentage(e.passPercentage)], ['Fail percentage', formatPercentage(e.failPercentage)],
      ['Execution coverage', formatPercentage(e.executionCoverage)], ['Automation coverage', formatPercentage(e.automationCoverage)],
    ] },
    { notes: ['Pass % = Passed / Executed; Fail % = Failed / Executed; Execution coverage = Executed / Total; N/A when the denominator is 0.'] },
  ]);

  section('5. Detailed test results', [
    { table: {
      headers: ['Test case', 'Feature', 'Scenario', 'Expected result', 'Actual result', 'Status', 'Duration', 'Error', 'Screenshot', 'Trace', 'Defect'],
      rows: s.results.map((r) => [r.caseKey, [r.featureKey, r.feature].filter(Boolean).join(' '), r.title, r.expected, r.actual, r.infrastructureError ? `${r.status} (infrastructure)` : r.status,
        formatDuration(r.durationMs), r.error.split('\n')[0].slice(0, 300), { link: r.screenshotUrl, text: 'Screenshot' }, { link: r.traceUrl, text: 'Trace' }, r.defect || '']),
    } },
  ]);

  section('6. Failed test analysis', [
    { table: {
      headers: ['Test case', 'Error', 'Failed step', 'Root cause hypothesis', 'Evidence', 'Classification', 'Source', 'Recommended action'],
      rows: s.failures.map((f) => [f.caseKey, f.error, f.failedStep || '', f.hypothesis, f.evidence.join(', '), `${humanize(f.classification)}${f.confidence ? ` (${f.confidence})` : ''}`, f.source || '', f.recommendation]),
    } },
    { notes: ['Classifications are opinions (AI or rules, see Source), not verified facts. Only the error, step, screenshot and trace are recorded evidence.'] },
  ]);

  const d = s.defects;
  section('7. Defect summary', [
    { fields: [
      ['Defect policy', d.policy], ['Total potential defects', d.total], ['New defect drafts', d.drafts], ['Confirmed (created) defects', d.confirmed],
      ['Duplicates of existing bugs', d.duplicates], ['Critical', d.critical], ['High severity', d.high],
    ] },
    { table: {
      headers: ['Bug title', 'Test case', 'Severity', 'Priority', 'State', 'Related bug', 'Suspected root cause'],
      rows: d.items.map((x) => [x.title, x.caseKey, x.severity, x.priority, x.state, x.relatedBug || '', x.suspectedCause || '']),
    } },
  ]);

  const r = s.regression;
  section('8. Regression analysis', r ? [
    { fields: [
      ['Compared with', r.previous], ['Newly failing', none(r.newlyFailing)], ['Fixed (failing before, passing now)', none(r.fixed)],
      ['Persistent failures', none(r.persistentFailures)], ['Newly skipped / not run', none(r.newlySkipped)], ['New tests', none(r.newTests)],
      ['Coverage change', r.coverageChange ? `${formatPercentage(r.coverageChange.before)} → ${formatPercentage(r.coverageChange.after)}` : 'Not recorded'],
    ] },
  ] : [{ notes: ['No previous relevant execution was available to compare with.'] }]);

  const g = s.gate;
  section('9. Quality gate result', [
    { fields: [['Result', g.status], ['Enforced', yes(g.enforced)], ['Reasons', none(g.reasons)], ['Blocking defects', none((g.blockingDefects || []).map((x) => x.caseKey))], ['Required actions', none(g.requiredActions)]] },
    { table: { headers: ['Rule', 'Expected', 'Actual', 'Result', 'Detail'], rows: g.rules.map((x) => [x.name, x.expected, x.actual, x.status.toUpperCase(), x.reason]) } },
  ]);

  section('10. AI QA recommendations', [
    { table: { headers: ['Area', 'Recommendation', 'Source'], rows: s.recommendations.map((x) => [x.area, x.text, x.source === 'ai' ? 'AI (unverified)' : x.source === 'rules' ? 'Rules' : x.source]) } },
    { notes: ['Recommendations are not verified execution evidence.'] },
  ]);

  const a = s.assessment;
  section('11. Final execution assessment', [
    { fields: [['What changed', a.whatChanged], ['What was tested', a.whatWasTested], ['Passed', a.passed], ['Failed', a.failed], ['Not tested', a.notTested], ['Identified risks', none(a.risks)], ['Release readiness', a.recommendation]] },
    { notes: [a.basis] },
  ]);
  return sections;
}

const cellText = (cell) => (cell && typeof cell === 'object' ? (cell.link ? cell.link : '') : String(cell ?? ''));
const safeUrl = (url) => (typeof url === 'string' && /^https?:\/\//.test(url) ? url : '');

const CSS = `body{font:14px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#172b4d;margin:0;background:#f4f5f7}
main{max-width:1200px;margin:0 auto;padding:32px 24px;background:#fff}h1{font-size:24px;margin:4px 0 8px}
h2{font-size:18px;margin:32px 0 10px;padding-bottom:4px;border-bottom:1px solid #dfe1e6}h3{font-size:15px;margin:16px 0 6px}
table{border-collapse:collapse;width:100%;margin:8px 0}th,td{border:1px solid #dfe1e6;padding:6px 8px;text-align:left;vertical-align:top}
th{background:#f4f5f7}dl{display:grid;grid-template-columns:240px 1fr;gap:4px 12px;margin:0}dt{color:#5e6c84}dd{margin:0}
.muted{color:#5e6c84}.gate{display:inline-block;padding:4px 12px;border-radius:4px;font-weight:700}
.PASSED{background:#dcfff1;color:#216e4e}.FAILED{background:#ffecea;color:#ae2a19}.BLOCKED{background:#fff7d6;color:#a54800}`;

export function renderPipelineHtml(report) {
  const parts = layoutReport(report).map(({ title, blocks }) => {
    const body = blocks.map((block) => {
      const head = block.title ? `<h3>${escapeHtml(block.title)}</h3>` : '';
      if (block.fields) return `${head}<dl>${block.fields.map(([k, v]) => `<dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd>`).join('')}</dl>`;
      if (block.table) {
        if (!block.table.rows.length) return `${head}<p class="muted">None.</p>`;
        const cell = (value) => {
          if (value && typeof value === 'object') return safeUrl(value.link) ? `<a href="${escapeHtml(value.link)}">${escapeHtml(value.text)}</a>` : '<span class="muted">—</span>';
          return escapeHtml(value);
        };
        return `${head}<table><thead><tr>${block.table.headers.map((h) => `<th>${escapeHtml(h)}</th>`).join('')}</tr></thead><tbody>${block.table.rows
          .map((row) => `<tr>${row.map((v) => `<td>${cell(v)}</td>`).join('')}</tr>`)
          .join('')}</tbody></table>`;
      }
      if (block.list) return `${head}${block.list.length ? `<ul>${block.list.map((x) => `<li>${escapeHtml(x)}</li>`).join('')}</ul>` : '<p class="muted">None.</p>'}`;
      if (block.notes) return block.notes.map((n) => `<p class="muted">${escapeHtml(n)}</p>`).join('');
      return '';
    });
    return `<section><h2>${escapeHtml(title)}</h2>${body.join('')}</section>`;
  });
  const gate = report.sections.gate.status;
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(report.title)}</title><style>${CSS}</style></head><body><main>
<p class="muted">BugSnap AI · CI/CD QA pipeline report · generated ${escapeHtml(formatDate(report.generatedAt))}</p>
<h1>${escapeHtml(report.title)}</h1><p>Quality gate: <span class="gate ${escapeHtml(gate)}">${escapeHtml(gate)}</span></p>
${parts.join('\n')}</main></body></html>`;
}

/** @returns {Promise<Buffer>} */
export async function renderPipelineXlsx(report) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'BugSnap AI';
  workbook.created = new Date(report.generatedAt);
  const summary = workbook.addWorksheet('Summary');
  summary.columns = [{ header: 'Section', key: 's', width: 30 }, { header: 'Field', key: 'f', width: 32 }, { header: 'Value', key: 'v', width: 100 }];
  const sheetNames = new Set(['Summary']);
  for (const { title, blocks } of layoutReport(report)) {
    for (const block of blocks) {
      if (block.fields) block.fields.forEach(([k, v]) => summary.addRow([title, k, typeof v === 'number' ? v : String(v ?? '')]));
      if (block.notes) block.notes.forEach((n) => summary.addRow([title, 'Note', n]));
      if (block.list?.length) summary.addRow([title, block.title || 'List', block.list.join('\n')]);
      if (block.table) {
        let name = (block.title || title).replace(/^\d+\.\s*/, '').replace(/[\\/?*[\]:]/g, ' ').slice(0, 31).trim();
        for (let n = 2; sheetNames.has(name); n += 1) name = `${name.slice(0, 28)} ${n}`;
        sheetNames.add(name);
        const sheet = workbook.addWorksheet(name);
        sheet.columns = block.table.headers.map((header) => ({ header, width: Math.min(60, Math.max(14, header.length + 4)) }));
        block.table.rows.forEach((row) => sheet.addRow(row.map((v) => (typeof v === 'number' ? v : cellText(v)))));
        sheet.getRow(1).font = { bold: true };
        sheet.views = [{ state: 'frozen', ySplit: 1 }];
      }
    }
  }
  summary.getRow(1).font = { bold: true };
  summary.views = [{ state: 'frozen', ySplit: 1 }];
  summary.eachRow((row, i) => { if (i > 1) row.alignment = { vertical: 'top', wrapText: true }; });
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

/** @returns {Promise<Buffer>} */
export function renderPipelinePdf(report) {
  const MARGIN = 40;
  const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: MARGIN, bufferPages: true, info: { Title: toPdfText(report.title), Author: 'BugSnap AI', Creator: 'BugSnap AI QA Agent' } });
  const chunks = [];
  const done = new Promise((resolve, reject) => {
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  const width = () => doc.page.width - MARGIN * 2;
  const ensure = (h) => { if (doc.y + h > doc.page.height - MARGIN - 20) doc.addPage(); };
  const text = (value, { bold = false, size = 9, color = '#212121', x = MARGIN, w = width() } = {}) =>
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(size).fillColor(color).text(toPdfText(String(value ?? '')) || '-', x, doc.y, { width: w });

  text('BugSnap AI · CI/CD QA pipeline report', { color: '#5e6c84' });
  text(report.title, { bold: true, size: 16 });
  text(`Quality gate: ${report.sections.gate.status}`, { bold: true, size: 12, color: { PASSED: '#216e4e', FAILED: '#ae2a19', BLOCKED: '#a54800' }[report.sections.gate.status] });
  for (const { title, blocks } of layoutReport(report)) {
    ensure(50);
    doc.moveDown(0.8);
    text(title, { bold: true, size: 13, color: '#253858' });
    doc.moveDown(0.3);
    for (const block of blocks) {
      if (block.title) { ensure(30); doc.moveDown(0.3); text(block.title, { bold: true, size: 10 }); }
      if (block.fields) {
        for (const [k, v] of block.fields) {
          ensure(16);
          const top = doc.y;
          text(k, { bold: true, color: '#5e6c84', w: 190 });
          const after = doc.y;
          doc.y = top;
          text(v, { x: MARGIN + 195, w: width() - 195 });
          doc.y = Math.max(doc.y, after);
        }
      }
      if (block.notes) block.notes.forEach((n) => { ensure(14); text(n, { color: '#5e6c84', size: 8.5 }); });
      if (block.list) {
        if (!block.list.length) text('None.', { color: '#5e6c84' });
        block.list.slice(0, 100).forEach((item) => { ensure(12); text(`• ${item}`); });
      }
      if (block.table) {
        if (!block.table.rows.length) { text('None.', { color: '#5e6c84' }); continue; }
        const cols = block.table.headers.length;
        const colWidth = width() / cols;
        const row = (cells, bold) => {
          const heights = cells.map((cell) => doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(7.5).heightOfString(toPdfText(cellText(cell)).slice(0, 400) || '-', { width: colWidth - 4 }));
          const h = Math.max(...heights) + 4;
          ensure(h);
          const top = doc.y;
          cells.forEach((cell, i) => {
            doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(7.5).fillColor('#212121')
              .text(toPdfText(cellText(cell)).slice(0, 400) || '-', MARGIN + i * colWidth + 2, top + 2, { width: colWidth - 4 });
          });
          doc.moveTo(MARGIN, top + h).lineTo(MARGIN + width(), top + h).lineWidth(0.3).strokeColor('#dfe1e6').stroke();
          doc.y = top + h;
        };
        row(block.table.headers, true);
        block.table.rows.slice(0, 300).forEach((cells) => row(cells, false));
        doc.x = MARGIN;
      }
    }
  }
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i += 1) {
    doc.switchToPage(range.start + i);
    doc.font('Helvetica').fontSize(8).fillColor('#5e6c84').text(`Page ${i + 1} of ${range.count}`, MARGIN, doc.page.height - MARGIN + 5, { width: width(), align: 'right', lineBreak: false });
  }
  doc.end();
  return done;
}

/** JUnit XML from the report's results (BLOCKED and NOT_RUN become skipped with the reason). */
export function renderPipelineJunit(report, runs) {
  const results = runs.flatMap(({ results }) => results.map((r) => ({ ...r, featureKey: r.testCase?.featureKey, featureName: r.testCase?.featureName })));
  const notRun = report.sections.results.filter((r) => r.status === 'BLOCKED' || (r.status === 'NOT_RUN' && !r.runKey)).map((r) => ({
    caseKey: r.caseKey, title: r.title, featureKey: r.featureKey, reason: `${r.status === 'BLOCKED' ? 'Blocked: ' : ''}${r.actual}`,
  }));
  return renderJunit({ name: `BugSnap QA ${report.pipeline.pipelineKey}`, timestamp: report.sections.build.executionDate || report.generatedAt, results, notRun });
}
