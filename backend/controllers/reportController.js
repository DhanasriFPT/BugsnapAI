import fs from 'node:fs/promises';
import * as reportService from '../services/reportService.js';
import { screenshotStore } from '../repositories/index.js';
import { buildReportDocument, exportBaseName } from '../export/reportDocument.js';
import { renderReportPdf } from '../export/pdfReport.js';
import { AppError } from '../utils/errors.js';

// PUT /api/captures/:id/report — save the reviewer's edits.
export async function saveReview(req, res) {
  res.json(await reportService.saveReview(req.params.id, req.body));
}

// POST /api/captures/:id/report/approve — body { confirm: true, revision }.
export async function approveReport(req, res) {
  res.json(await reportService.approveReport(req.params.id, req.body));
}

// POST /api/captures/:id/report/reopen — approved → reviewed.
export async function reopenReport(req, res) {
  res.json(await reportService.reopenReport(req.params.id, req.body));
}

function sendDownload(res, { body, type, fileName }) {
  res.set({
    'Content-Type': type,
    'Content-Disposition': `attachment; filename="${fileName}"`,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.send(body);
}

// GET /api/captures/:id/report/export.json
export async function exportJson(req, res) {
  const { report, capture } = await reportService.getApprovedReportWithCapture(req.params.id);
  const document = buildReportDocument(report, capture);
  sendDownload(res, {
    body: `${JSON.stringify(document, null, 2)}\n`,
    type: 'application/json; charset=utf-8',
    fileName: `${exportBaseName(report)}.json`,
  });
}

function parseScreenshotOption(value) {
  if (value === undefined || value === 'false') return false;
  if (value === 'true') return true;
  throw new AppError(400, 'Some fields are missing or invalid.', [{ field: 'screenshot', message: 'Use screenshot=true or screenshot=false.' }], {
    code: 'VALIDATION_FAILED',
  });
}

// GET /api/captures/:id/report/export.pdf[?screenshot=true]
export async function exportPdf(req, res) {
  const wantScreenshot = parseScreenshotOption(req.query.screenshot);
  const { report, capture } = await reportService.getApprovedReportWithCapture(req.params.id);

  let screenshot;
  if (wantScreenshot) {
    // resolvePath validates the stored file name; a missing file just leaves the image out.
    screenshot = await fs.readFile(screenshotStore.resolvePath(capture.screenshot.fileName)).catch(() => undefined);
  }

  const document = buildReportDocument(report, capture, { screenshotIncluded: Boolean(screenshot) });
  sendDownload(res, {
    body: await renderReportPdf(document, { screenshot }),
    type: 'application/pdf',
    fileName: `${exportBaseName(report)}.pdf`,
  });
}
