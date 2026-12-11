// Quality Analytics: validate the filters, aggregate in the database, build the report.
// The dashboard, the CSV and the PDF all come from getQualityReport(), so exports always match
// what is on screen for the same filters.
//
// Access: BugSnap AI has no user accounts (one team, one installation); the API is protected the
// same way as the rest of /api (CORS origins). Responses hold counts only, never bug details.
import { parseQualityQuery } from '../analytics/qualityFilters.js';
import { buildQualityReport } from '../analytics/qualityReport.js';
import { qualityAnalyticsRepository } from '../repositories/index.js';

export async function getQualityReport(query, now = new Date()) {
  const filters = parseQualityQuery(query, now);
  const aggregates = await qualityAnalyticsRepository.aggregate(filters);
  return buildQualityReport(filters, aggregates, now);
}

export async function listModules() {
  return qualityAnalyticsRepository.listModules();
}
