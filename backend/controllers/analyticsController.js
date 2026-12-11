import { getQualityReport, listModules } from '../services/qualityAnalyticsService.js';
import { buildQualityCsv } from '../export/qualityAnalyticsCsv.js';
import { renderQualityPdf } from '../export/qualityAnalyticsPdf.js';

// Analytics change whenever a bug changes: never cached by the browser or a proxy.
const NO_STORE = { 'Cache-Control': 'no-store' };

function sendDownload(res, { body, type, fileName }) {
  res.set({
    ...NO_STORE,
    'Content-Type': type,
    'Content-Disposition': `attachment; filename="${fileName}"`,
    'X-Content-Type-Options': 'nosniff',
  });
  res.send(body);
}

const fileBase = (report) => `bugsnap-quality-analytics-${report.period.from ?? 'all-time'}-to-${report.period.to ?? report.generatedAt.slice(0, 10)}`;

// GET /api/analytics/quality?range=&from=&to=&tz=&project=&module=&severity=&status=&method=
export async function getQualityAnalytics(req, res) {
  res.set(NO_STORE).json(await getQualityReport(req.query));
}

// GET /api/analytics/quality/export.csv (same query parameters)
export async function exportQualityCsv(req, res) {
  const report = await getQualityReport(req.query);
  sendDownload(res, { body: buildQualityCsv(report), type: 'text/csv; charset=utf-8', fileName: `${fileBase(report)}.csv` });
}

// GET /api/analytics/quality/export.pdf (same query parameters)
export async function exportQualityPdf(req, res) {
  const report = await getQualityReport(req.query);
  sendDownload(res, { body: await renderQualityPdf(report), type: 'application/pdf', fileName: `${fileBase(report)}.pdf` });
}

// GET /api/analytics/modules — module names in use, for the bug page's module picker.
export async function getModules(req, res) {
  res.set(NO_STORE).json({ modules: await listModules() });
}
