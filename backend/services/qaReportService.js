// AI QA Agent, phase 5: execution reports, execution history, build comparison and the QA dashboard.
// Read-only: nothing here changes a run, a result or a bug. Everything is computed from stored data.
import config from '../config/env.js';
import { qaAutomationRepository, qaFeatureRepository, qaTestCaseRepository } from '../repositories/index.js';
import { AppError, NotFoundError } from '../utils/errors.js';
import { redactDeep } from '../ai/redact.js';
import { buildExecutionReport, percentage } from '../qa-agent/reports/executionReport.js';
import { renderReportHtml } from '../qa-agent/reports/renderHtml.js';
import { renderReportXlsx } from '../qa-agent/reports/renderXlsx.js';
import { renderReportPdf } from '../qa-agent/reports/renderPdf.js';
import { compareRuns } from '../qa-agent/history/compareRuns.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ACTIVE = ['queued', 'starting', 'running'];
export const REPORT_FORMATS = {
  json: { type: 'application/json; charset=utf-8', extension: 'json' },
  html: { type: 'text/html; charset=utf-8', extension: 'html' },
  xlsx: { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', extension: 'xlsx' },
  pdf: { type: 'application/pdf', extension: 'pdf' },
};

const links = () => ({ api: `http://localhost:${config.port}`, app: config.frontendUrl });

function assertId(id, label = 'run') {
  if (typeof id !== 'string' || !UUID_PATTERN.test(id)) throw new AppError(400, `Invalid ${label} ID.`, undefined, { code: 'VALIDATION_FAILED' });
}

async function loadRun(id) {
  assertId(id);
  const run = await qaAutomationRepository.findRun(id);
  if (!run) throw new NotFoundError(`Run ${id} was not found.`);
  return run;
}

/** The report of a run, with sensitive values masked. */
async function reportOf(run) {
  const results = await qaAutomationRepository.resultsOf(run.id);
  const ids = results.map((r) => r.id);
  const caseIds = results.filter((r) => r.testCaseId && !r.testCase).map((r) => r.testCaseId);
  const [analyses, defects, current] = await Promise.all([
    qaAutomationRepository.analysesFor(ids),
    qaAutomationRepository.defectsFor(ids),
    caseIds.length ? qaTestCaseRepository.list({ ids: caseIds }) : [],
  ]);
  const report = buildExecutionReport({
    run,
    results,
    analyses,
    defects,
    currentCases: new Map(current.map((c) => [c.id, c])),
    links: links(),
  });
  return redactDeep(report).value;
}

/** GET /api/qa-agent/runs/:id/report — the report and the comparison with the previous run of the same tests. */
export async function getReport(id) {
  const run = await loadRun(id);
  const report = await reportOf(run);
  const previous = ACTIVE.includes(run.status) ? null : await qaAutomationRepository.previousRun(run);
  return { report, comparison: previous ? compareRuns(report, await reportOf(previous)) : null };
}

/** GET /api/qa-agent/runs/:id/report.:format */
export async function exportReport(id, format) {
  const target = REPORT_FORMATS[format];
  if (!target) throw new AppError(400, 'Choose a report format: pdf, xlsx, html or json.', undefined, { code: 'VALIDATION_FAILED' });
  const run = await loadRun(id);
  if (ACTIVE.includes(run.status)) {
    throw new AppError(409, `${run.runKey} is still running. Export its report when it has finished.`, undefined, { code: 'RUN_NOT_FINISHED' });
  }
  const report = await reportOf(run);
  let body;
  if (format === 'json') body = Buffer.from(JSON.stringify(report, null, 2));
  else if (format === 'html') body = Buffer.from(renderReportHtml(report));
  else if (format === 'xlsx') body = await renderReportXlsx(report);
  else body = await renderReportPdf(report);
  return { body, type: target.type, fileName: `${run.runKey}-execution-report.${target.extension}` };
}

/** GET /api/qa-agent/runs/:id/compare?with=<runId> — defaults to the previous run of the same tests. */
export async function compare(id, otherId) {
  const run = await loadRun(id);
  let other;
  if (otherId) {
    other = await loadRun(otherId);
    if (other.id === run.id) throw new AppError(400, 'Choose a different run to compare with.', undefined, { code: 'VALIDATION_FAILED' });
  } else {
    other = await qaAutomationRepository.previousRun(run);
    if (!other) throw new NotFoundError(`No earlier finished run of the same test cases to compare ${run.runKey} with.`);
  }
  // Always newer vs older.
  const [newer, older] = new Date(run.createdAt) >= new Date(other.createdAt) ? [run, other] : [other, run];
  return compareRuns(await reportOf(newer), await reportOf(older));
}

const summaryOf = (run) => {
  const { passed, failed, skipped, errors, total } = run.totals;
  const executed = passed + failed;
  return { ...run.totals, executed, passPercentage: percentage(passed, executed), executionCoverage: percentage(executed, total), notRun: ACTIVE.includes(run.status) ? 0 : Math.max(0, total - passed - failed - skipped - errors) + errors };
};

/** GET /api/qa-agent/history?featureId= — every run, newest first (never changed after it finished). */
export async function listHistory(query = {}) {
  const featureId = typeof query.featureId === 'string' && query.featureId ? query.featureId : null;
  if (featureId) assertId(featureId, 'feature');
  let runs = await qaAutomationRepository.listRuns(500);
  if (featureId) {
    const caseIds = new Set((await qaTestCaseRepository.list({ featureId })).map((c) => c.id));
    runs = runs.filter((run) => run.scope?.features?.some((f) => f.id === featureId) || run.testCaseIds.some((id) => caseIds.has(id)));
  }
  return runs.map((run) => ({
    id: run.id,
    runKey: run.runKey,
    status: run.status,
    testSuite: run.testSuite,
    executedBy: run.executedBy,
    createdAt: run.createdAt,
    durationMs: run.durationMs,
    build: run.build,
    features: (run.scope?.features || []).map((f) => ({ id: f.id, featureKey: f.featureKey, name: f.name })),
    summary: summaryOf(run),
  }));
}

/** GET /api/qa-agent/dashboard — widgets and chart data, all from stored results. */
export async function getDashboard() {
  const [features, cases, runs, defects] = await Promise.all([
    qaFeatureRepository.list(),
    qaTestCaseRepository.list({}),
    qaAutomationRepository.listRuns(500),
    qaAutomationRepository.allDefects(),
  ]);
  const approved = cases.filter((c) => c.status === 'approved');
  const scripts = await qaAutomationRepository.scriptsFor(approved.map((c) => c.id));
  const isAutomated = (c) => {
    const script = scripts.get(c.id);
    return script?.status === 'validated' && script.testCaseVersion === c.version;
  };
  const latest = await qaAutomationRepository.latestResults(approved.map((c) => c.id));

  const bucket = (status) => (status === 'passed' ? 'passed' : status === 'failed' || status === 'timed_out' ? 'failed' : status === 'skipped' ? 'skipped' : 'notRun');
  const latestCounts = { passed: 0, failed: 0, skipped: 0, blocked: 0, notRun: 0, neverRun: 0 };
  for (const c of approved.filter(isAutomated)) {
    const result = latest.get(c.id);
    latestCounts[result ? bucket(result.status) : 'neverRun'] += 1;
  }
  const automated = approved.filter(isAutomated).length;
  const manual = approved.filter((c) => c.automationFeasibility === 'manual_required').length;
  const finished = runs.filter((r) => !ACTIVE.includes(r.status));
  const testedFeatureIds = new Set(cases.filter((c) => latest.has(c.id)).map((c) => c.feature.id));

  const severity = { critical: 0, high: 0, medium: 0, low: 0, notAssessed: 0 };
  for (const d of defects) severity[['critical', 'high', 'medium', 'low'].includes(d.severity) ? d.severity : 'notAssessed'] += 1;

  // Builds: runs grouped by commit, newest first; each build's figures come from its latest finished run.
  const builds = new Map();
  for (const run of finished) {
    const key = run.build?.commitSha || null;
    if (!key) continue;
    if (!builds.has(key)) builds.set(key, { commitSha: key, version: run.build.version, branch: run.build.branch, uncommittedChanges: run.build.uncommittedChanges, runs: 0, latestRun: run.runKey, latestRunId: run.id, summary: summaryOf(run) });
    builds.get(key).runs += 1;
  }

  return {
    widgets: {
      featuresTested: testedFeatureIds.size,
      features: features.length,
      testCases: cases.length,
      approvedTestCases: approved.length,
      automatedTestCases: automated,
      manualTestCases: manual,
      passed: latestCounts.passed,
      failed: latestCounts.failed,
      skipped: latestCounts.skipped,
      blocked: 0,
      notRun: latestCounts.notRun,
      neverRun: latestCounts.neverRun,
      automationCoverage: percentage(automated, approved.length),
      passPercentage: percentage(latestCounts.passed, latestCounts.passed + latestCounts.failed),
      activeDefects: defects.length,
      criticalDefects: severity.critical,
      runs: runs.length,
    },
    charts: {
      passFail: latestCounts,
      trend: finished
        .slice(0, 20)
        .reverse()
        .map((run) => ({ runId: run.id, runKey: run.runKey, date: run.createdAt, ...summaryOf(run) })),
      featureCoverage: features
        .map((f) => {
          const own = approved.filter((c) => c.feature.id === f.id);
          const ownAutomated = own.filter(isAutomated);
          return {
            featureId: f.id,
            featureKey: f.featureKey,
            name: f.name,
            approved: own.length,
            automated: ownAutomated.length,
            executed: ownAutomated.filter((c) => latest.has(c.id)).length,
            passing: ownAutomated.filter((c) => latest.get(c.id)?.status === 'passed').length,
            automationCoverage: percentage(ownAutomated.length, own.length),
          };
        })
        .filter((f) => f.approved > 0),
      defectSeverity: severity,
      automationCoverage: { automated, manual, notAutomated: approved.length - automated - manual },
      builds: [...builds.values()].slice(0, 6).reverse(),
    },
  };
}
