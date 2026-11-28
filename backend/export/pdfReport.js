// Renders the (already sanitized) export document as a PDF with PDFKit.
//
// Only data from buildReportDocument() is printed, so the PDF and the JSON export
// always say the same thing. The screenshot is added only when asked for.
//
// Limitation: the built-in PDF fonts (Helvetica) cover Western European characters
// only. Other characters (e.g. Chinese, Tamil, emoji) are printed as "?". The JSON
// export keeps them exactly.
import PDFDocument from 'pdfkit';

const COLORS = {
  text: '#212121',
  muted: '#5e6c84',
  navy: '#253858',
  primary: '#0c66e4',
  border: '#dfe1e6',
  tint: '#f4f5f7',
  severity: { critical: '#ae2a19', high: '#c9372c', medium: '#a54800', low: '#216e4e' },
};

const MARGIN = 50;

const FIELD_LABELS = {
  title: 'title',
  description: 'description',
  reproductionSteps: 'reproduction steps',
  expectedResult: 'expected result',
  actualResult: 'actual result',
  severity: 'severity',
  observedEvidence: 'observed evidence',
  possibleCauses: 'possible causes',
};
const capitalize = (text) => (text ? text.charAt(0).toUpperCase() + text.slice(1) : '');

// Characters the standard PDF fonts can draw (Latin-1 plus common typography).
const EXTRA_WIN_ANSI = '€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ';
export function toPdfText(value) {
  return String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, '    ')
    .normalize('NFC')
    .replace(/[^\n\x20-\x7e\xa0-\xff]/gu, (ch) => (EXTRA_WIN_ANSI.includes(ch) ? ch : '?'));
}

function formatDate(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : `${date.toISOString().replace('T', ' ').slice(0, 16)} UTC`;
}

function createWriter(doc) {
  const width = () => doc.page.width - MARGIN * 2;

  const ensureSpace = (height) => {
    if (doc.y + height > doc.page.height - MARGIN - 20) doc.addPage();
  };

  return {
    heading(text) {
      ensureSpace(60);
      doc.moveDown(0.8);
      doc.font('Helvetica-Bold').fontSize(13).fillColor(COLORS.navy).text(toPdfText(text), MARGIN, doc.y, { width: width() });
      const y = doc.y + 3;
      doc.moveTo(MARGIN, y).lineTo(MARGIN + width(), y).lineWidth(0.5).strokeColor(COLORS.border).stroke();
      doc.y = y + 6;
    },
    paragraph(text, { muted = false, size = 10.5 } = {}) {
      doc.font('Helvetica').fontSize(size).fillColor(muted ? COLORS.muted : COLORS.text)
        .text(toPdfText(text) || '—', MARGIN, doc.y, { width: width(), lineGap: 2 });
      doc.moveDown(0.3);
    },
    list(items, { numbered = false } = {}) {
      if (items.length === 0) return this.paragraph('None.', { muted: true });
      items.forEach((item, index) => {
        ensureSpace(30);
        const marker = numbered ? `${index + 1}.` : '•';
        const top = doc.y;
        doc.font('Helvetica').fontSize(10.5).fillColor(COLORS.muted).text(marker, MARGIN, top, { width: 18 });
        doc.fillColor(COLORS.text).text(toPdfText(item), MARGIN + 20, top, { width: width() - 20, lineGap: 2 });
        doc.moveDown(0.25);
      });
    },
    // Two-column label/value rows.
    fields(rows) {
      for (const [label, value] of rows) {
        if (!value) continue;
        ensureSpace(20);
        const top = doc.y;
        const startPage = doc.page;
        doc.font('Helvetica-Bold').fontSize(9.5).fillColor(COLORS.muted).text(toPdfText(label), MARGIN, top, { width: 120 });
        doc.font('Helvetica').fontSize(10).fillColor(COLORS.text).text(toPdfText(value), MARGIN + 125, top, { width: width() - 125 });
        // Keep the row at least as tall as its label, but only when the value stayed on this
        // page: `top` belongs to the previous page if a long value (e.g. a URL) flowed over.
        if (doc.page === startPage) doc.y = Math.max(doc.y, top + 14);
        doc.moveDown(0.15);
      }
    },
    code(text) {
      const lines = toPdfText(text).split('\n').slice(0, 8).join('\n');
      ensureSpace(40);
      doc.font('Courier').fontSize(8).fillColor(COLORS.muted).text(lines, MARGIN + 20, doc.y, { width: width() - 20 });
      doc.moveDown(0.3);
    },
    ensureSpace,
    width,
  };
}

/**
 * @param {object} exportDoc - From buildReportDocument().
 * @param {{ screenshot?: Buffer }} [options] - Screenshot image (PNG/JPEG) to include.
 * @returns {Promise<Buffer>}
 */
export function renderReportPdf(exportDoc, { screenshot } = {}) {
  const { report, evidence, traceability, sanitization } = exportDoc;

  const doc = new PDFDocument({
    size: 'A4',
    margin: MARGIN,
    bufferPages: true,
    info: {
      Title: toPdfText(report.title),
      Author: 'BugSnap AI',
      Subject: 'Approved bug report',
      Creator: 'BugSnap AI',
      CreationDate: new Date(exportDoc.exportedAt),
    },
  });

  const chunks = [];
  const done = new Promise((resolve, reject) => {
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const w = createWriter(doc);

  // ---- Header ----
  doc.font('Helvetica-Bold').fontSize(10).fillColor(COLORS.primary).text('BugSnap AI · Bug report', MARGIN, MARGIN);
  doc.moveDown(0.4);
  doc.font('Helvetica-Bold').fontSize(18).fillColor(COLORS.text).text(toPdfText(report.title), { width: w.width() });
  doc.moveDown(0.4);

  const sevColor = COLORS.severity[report.severity] || COLORS.text;
  doc.font('Helvetica-Bold').fontSize(10).fillColor('#216e4e').text('APPROVED', { continued: true })
    .fillColor(COLORS.muted).font('Helvetica').text(`   ·   Version ${report.version}   ·   Severity: `, { continued: true })
    .font('Helvetica-Bold').fillColor(sevColor).text(capitalize(report.severity), { continued: true })
    .font('Helvetica').fillColor(COLORS.muted).text('   ·   Priority: ', { continued: true })
    .font('Helvetica-Bold').fillColor(COLORS.text).text(capitalize(report.priority));
  doc.moveDown(0.6);

  w.fields([
    ['Capture ID', report.captureId],
    ['Report ID', report.id],
    ['Captured', formatDate(evidence.capturedAt)],
    ['Approved', formatDate(report.approvedAt)],
    ['Exported', formatDate(exportDoc.exportedAt)],
  ]);

  // ---- Report ----
  w.heading('Description');
  w.paragraph(report.description);

  w.heading('Steps to reproduce');
  w.list(report.reproductionSteps, { numbered: true });

  w.heading('Expected result');
  w.paragraph(report.expectedResult);

  w.heading('Actual result');
  w.paragraph(report.actualResult);

  w.heading('Observed evidence');
  w.list(report.observedEvidence.map((item) => `${item.fact}  [${item.source.replace(/_/g, ' ')}]`));

  w.heading('Possible causes (not confirmed)');
  w.list(
    report.possibleCauses.map(
      (cause) => `${cause.hypothesis} (${cause.confidence} confidence${cause.basedOn ? `; based on: ${cause.basedOn}` : ''})`
    )
  );

  // ---- Evidence ----
  w.heading('Environment');
  w.fields([
    ['Page URL', evidence.page.url],
    ['Page title', evidence.page.title],
    ['Browser', evidence.environment.browser],
    ['Operating system', evidence.environment.operatingSystem],
    ['Viewport', evidence.environment.viewport],
    ['Screen', evidence.environment.screen],
    ['Language', evidence.environment.language],
    ['Timezone', evidence.environment.timezone],
  ]);

  const errors = evidence.javascriptErrors;
  w.heading(`JavaScript errors (${errors.count})`);
  if (errors.items.length === 0) {
    w.paragraph(errors.collection === 'not-included' ? 'Not included in this capture.' : 'No JavaScript errors were recorded.', { muted: true });
  } else {
    errors.items.forEach((item, index) => {
      w.ensureSpace(50);
      w.paragraph(`${index + 1}. ${item.type === 'unhandledrejection' ? 'Unhandled rejection' : 'Error'}: ${item.message}`, { size: 10 });
      if (item.source) w.paragraph(item.source, { muted: true, size: 9 });
      if (item.stack) w.code(item.stack);
    });
    if (errors.exported < errors.count) w.paragraph(`${errors.count - errors.exported} more not exported.`, { muted: true });
  }

  if (screenshot) {
    let image;
    try {
      image = doc.openImage(screenshot);
    } catch {
      image = null;
    }
    if (!image) {
      w.heading('Screenshot');
      w.paragraph('The screenshot could not be added.', { muted: true });
    } else {
      // Full width, but never taller than about half a page.
      const scale = Math.min(w.width() / image.width, 380 / image.height, 1);
      const width = image.width * scale;
      const height = image.height * scale;
      w.ensureSpace(height + 70); // keep the heading with the image
      w.heading('Screenshot');
      const top = doc.y;
      doc.image(image, MARGIN, top, { width, height });
      doc.rect(MARGIN, top, width, height).lineWidth(0.5).strokeColor(COLORS.border).stroke();
      doc.y = top + height + 8; // doc.image() does not move the cursor
    }
  }

  // ---- Traceability ----
  w.heading('Traceability');
  w.fields([
    [
      'Draft generated by',
      traceability.aiModel
        ? `AI (${[traceability.aiModel, traceability.aiPromptVersion && `prompt ${traceability.aiPromptVersion}`].filter(Boolean).join(', ')})`
        : traceability.source,
    ],
    ['Draft generated at', formatDate(traceability.aiGeneratedAt)],
    ['AI suggested severity', capitalize(traceability.aiSuggestedSeverity)],
    ['Changed by reviewer', traceability.changedFromAiDraft.length ? traceability.changedFromAiDraft.map((field) => FIELD_LABELS[field] || field).join(', ') : 'Nothing (AI draft approved as is)'],
    ['Reviewed', formatDate(report.reviewedAt)],
  ]);
  w.paragraph(
    `Sanitized: ${sanitization.redactedValues} value(s) redacted. ${sanitization.note}` +
      (evidence.screenshotIncluded ? ' This PDF includes the screenshot.' : ' The screenshot is not included.'),
    { muted: true, size: 9 }
  );

  // ---- Footer with page numbers ----
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i += 1) {
    doc.switchToPage(i);
    const bottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0; // allow writing in the margin without adding a page
    doc.font('Helvetica').fontSize(8).fillColor(COLORS.muted)
      .text(`BugSnap AI · ${report.captureId} · v${report.version} · Page ${i + 1} of ${range.count}`,
        MARGIN, doc.page.height - 35, { width: w.width(), align: 'center', lineBreak: false });
    doc.page.margins.bottom = bottom;
  }

  doc.end();
  return done;
}
