import * as analysisService from '../services/analysisService.js';

// POST /api/captures/:id/analyze — runs the AI analysis and returns the saved draft report.
export async function analyzeCapture(req, res) {
  const report = await analysisService.analyzeCapture(req.params.id);
  res.status(201).json(report);
}

/** True for ?optional=true: "no report yet" is then a normal 204 answer instead of a 404. */
export const isOptional = (req) => req.query.optional === 'true';

// GET /api/captures/:id/report[?optional=true] — the newest report of a capture.
// Without "optional" a capture that was never analyzed answers 404 REPORT_NOT_FOUND (unchanged).
// The dashboard asks with optional=true, so opening a new capture logs no failed request.
export async function getLatestReport(req, res) {
  try {
    res.json(await analysisService.getLatestReport(req.params.id));
  } catch (error) {
    if (isOptional(req) && error.code === 'REPORT_NOT_FOUND') return res.status(204).end();
    throw error;
  }
}
