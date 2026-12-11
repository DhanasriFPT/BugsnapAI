// PostgreSQL storage for the AI QA Agent's automation scripts and test runs (migration 008).
import { query } from '../db/pool.js';

const iso = (value) => (value ? new Date(value).toISOString() : null);

// ---------- Scripts ----------

function toScript(row) {
  return {
    id: row.id,
    testCaseId: row.test_case_id,
    testCaseVersion: row.test_case_version,
    status: row.status,
    plan: row.plan,
    code: row.code,
    mutating: row.mutating,
    reason: row.reason,
    validationErrors: row.validation_errors,
    pagesInspected: row.pages_inspected,
    model: row.model,
    promptVersion: row.prompt_version,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

/** Saves the case's script (replacing the previous one) and sets the case's automation status. */
async function saveScript(client, values) {
  const { rows } = await client.query(
    `INSERT INTO qa_automation_scripts (test_case_id, test_case_version, status, plan, code, mutating, reason,
                                        validation_errors, pages_inspected, model, prompt_version, usage)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
     ON CONFLICT (test_case_id) DO UPDATE SET
       test_case_version = EXCLUDED.test_case_version, status = EXCLUDED.status, plan = EXCLUDED.plan,
       code = EXCLUDED.code, mutating = EXCLUDED.mutating, reason = EXCLUDED.reason,
       validation_errors = EXCLUDED.validation_errors, pages_inspected = EXCLUDED.pages_inspected,
       model = EXCLUDED.model, prompt_version = EXCLUDED.prompt_version, usage = EXCLUDED.usage
     RETURNING *`,
    [
      values.testCaseId,
      values.testCaseVersion,
      values.status,
      values.plan === null ? null : JSON.stringify(values.plan),
      values.code,
      values.mutating,
      values.reason,
      JSON.stringify(values.validationErrors),
      JSON.stringify(values.pagesInspected),
      values.model,
      values.promptVersion,
      values.usage ? JSON.stringify(values.usage) : null,
    ]
  );
  // The automation status is bookkeeping, not an edit: the test case's version does not change.
  await client.query('UPDATE qa_test_cases SET automation_status = $2 WHERE id = $1', [
    values.testCaseId,
    values.status === 'validated' ? 'validated' : 'failed_validation',
  ]);
  return toScript(rows[0]);
}

async function findScript(testCaseId) {
  const { rows } = await query('SELECT * FROM qa_automation_scripts WHERE test_case_id = $1', [testCaseId]);
  return rows[0] ? toScript(rows[0]) : null;
}

/** @returns {Promise<Map<string, object>>} test case id → script */
async function scriptsFor(testCaseIds) {
  const { rows } = await query('SELECT * FROM qa_automation_scripts WHERE test_case_id = ANY($1::uuid[])', [testCaseIds]);
  return new Map(rows.map((row) => [row.test_case_id, toScript(row)]));
}

// ---------- Runs ----------

function toRun(row) {
  return {
    id: row.id,
    runKey: row.run_key,
    status: row.status,
    executedBy: row.executed_by,
    environment: row.environment,
    build: row.build,
    scope: row.scope,
    testSuite: row.test_suite,
    testCaseIds: row.test_case_ids,
    approvedDestructive: row.approved_destructive,
    totals: { total: row.total, passed: row.passed, failed: row.failed, skipped: row.skipped, errors: row.errors },
    errorMessage: row.error_message,
    createdAt: iso(row.created_at),
    startedAt: iso(row.started_at),
    finishedAt: iso(row.finished_at),
    durationMs: row.started_at && row.finished_at ? new Date(row.finished_at) - new Date(row.started_at) : null,
  };
}

function toResult(row) {
  return {
    id: row.id,
    runId: row.run_id,
    testCaseId: row.test_case_id,
    caseKey: row.case_key,
    title: row.title,
    testCaseVersion: row.test_case_version,
    status: row.status,
    durationMs: row.duration_ms,
    errorMessage: row.error_message,
    failedStep: row.failed_step,
    failedStepTitle: row.failed_step_title,
    steps: row.steps,
    artifacts: row.artifacts,
    pageUrl: row.page_url,
    pageTitle: row.page_title,
    consoleErrors: row.console_errors,
    failedRequests: row.failed_requests,
    testCase: row.test_case,
    createdAt: iso(row.created_at),
  };
}

async function createRun({ executedBy, testCaseIds, approvedDestructive, environment, build = {}, scope = {}, testSuite = '' }) {
  const { rows } = await query(
    `INSERT INTO qa_execution_runs (executed_by, test_case_ids, approved_destructive, environment, total, build, scope, test_suite)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
    [
      executedBy,
      JSON.stringify(testCaseIds),
      JSON.stringify(approvedDestructive),
      JSON.stringify(environment),
      testCaseIds.length,
      JSON.stringify(build),
      JSON.stringify(scope),
      testSuite.slice(0, 200),
    ]
  );
  return toRun(rows[0]);
}

async function setRunStatus(id, status) {
  await query(
    `UPDATE qa_execution_runs SET status = $2::varchar, started_at = CASE WHEN $2::varchar = 'running' THEN now() ELSE started_at END
      WHERE id = $1 AND status IN ('queued', 'starting', 'running')`,
    [id, status]
  );
}

/** Finishes a run once; a run that already finished (e.g. cancelled) is left as it is. */
async function finishRun(id, { status, totals, errorMessage = '', log = '' }) {
  const { rowCount } = await query(
    `UPDATE qa_execution_runs SET status = $2, passed = $3, failed = $4, skipped = $5, errors = $6,
            error_message = $7, log = $8, finished_at = now(), started_at = COALESCE(started_at, now())
      WHERE id = $1 AND status IN ('queued', 'starting', 'running')`,
    [id, status, totals.passed, totals.failed, totals.skipped, totals.errors, errorMessage, log]
  );
  return rowCount === 1;
}

async function insertResults(runId, results) {
  for (const result of results) {
    await query(
      `INSERT INTO qa_execution_results (run_id, test_case_id, case_key, title, test_case_version, status, duration_ms,
                                         error_message, failed_step, failed_step_title, steps, artifacts,
                                         page_url, page_title, console_errors, failed_requests, test_case)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
       ON CONFLICT (run_id, case_key) DO NOTHING`,
      [
        runId,
        result.testCaseId,
        result.caseKey,
        result.title,
        result.testCaseVersion,
        result.status,
        result.durationMs,
        result.errorMessage,
        result.failedStep,
        result.failedStepTitle,
        JSON.stringify(result.steps),
        JSON.stringify(result.artifacts),
        result.pageUrl || '',
        result.pageTitle || '',
        JSON.stringify(result.consoleErrors || []),
        JSON.stringify(result.failedRequests || []),
        result.testCase ? JSON.stringify(result.testCase) : null,
      ]
    );
  }
}

async function findRun(id) {
  const { rows } = await query('SELECT * FROM qa_execution_runs WHERE id = $1', [id]);
  return rows[0] ? toRun(rows[0]) : null;
}

async function runLog(id) {
  const { rows } = await query('SELECT log FROM qa_execution_runs WHERE id = $1', [id]);
  return rows[0]?.log ?? '';
}

async function listRuns(limit = 100) {
  const { rows } = await query('SELECT * FROM qa_execution_runs ORDER BY created_at DESC LIMIT $1', [limit]);
  return rows.map(toRun);
}

async function activeRun() {
  const { rows } = await query("SELECT * FROM qa_execution_runs WHERE status IN ('queued', 'starting', 'running') ORDER BY created_at LIMIT 1");
  return rows[0] ? toRun(rows[0]) : null;
}

/** Runs left unfinished by a backend that stopped. */
async function failStaleRuns(exceptIds = []) {
  await query(
    `UPDATE qa_execution_runs SET status = 'error', finished_at = now(), started_at = COALESCE(started_at, now()),
            error_message = 'The backend stopped during the run. No results were recorded for unfinished tests.'
      WHERE status IN ('queued', 'starting', 'running') AND NOT (id = ANY($1::uuid[]))`,
    [exceptIds]
  );
}

async function resultsOf(runId) {
  const { rows } = await query('SELECT * FROM qa_execution_results WHERE run_id = $1 ORDER BY case_key', [runId]);
  return rows.map(toResult);
}

async function findResult(runId, resultId) {
  const { rows } = await query('SELECT * FROM qa_execution_results WHERE run_id = $1 AND id = $2', [runId, resultId]);
  return rows[0] ? toResult(rows[0]) : null;
}

/** Latest result of each test case (for the automation list). */
async function latestResults(testCaseIds) {
  const { rows } = await query(
    `SELECT DISTINCT ON (r.test_case_id) r.*, x.run_key
       FROM qa_execution_results r JOIN qa_execution_runs x ON x.id = r.run_id
      WHERE r.test_case_id = ANY($1::uuid[])
      ORDER BY r.test_case_id, r.created_at DESC`,
    [testCaseIds]
  );
  return new Map(rows.map((row) => [row.test_case_id, { ...toResult(row), runKey: row.run_key }]));
}

async function stats() {
  const { rows } = await query(
    `SELECT (SELECT count(*)::int FROM qa_automation_scripts WHERE status = 'validated') AS scripts,
            (SELECT count(*)::int FROM qa_execution_runs) AS runs,
            (SELECT count(*)::int FROM qa_execution_runs WHERE status = 'passed') AS passed_runs,
            (SELECT count(*)::int FROM qa_execution_runs WHERE status IN ('failed', 'error')) AS failed_runs`
  );
  const row = rows[0];
  return { scripts: row.scripts, runs: row.runs, passedRuns: row.passed_runs, failedRuns: row.failed_runs };
}

// ---------- Phase 4: failure analyses and defects ----------

function toAnalysis(row) {
  return {
    id: row.id,
    resultId: row.result_id,
    classification: row.classification,
    confidence: row.confidence,
    summary: row.summary,
    evidence: row.evidence,
    causes: row.causes,
    recommendation: row.recommendation,
    signals: row.signals,
    model: row.model,
    promptVersion: row.prompt_version,
    redactions: row.redactions,
    createdAt: iso(row.created_at),
  };
}

/** Saves the analysis of a result, replacing an earlier one. */
async function saveAnalysis(values) {
  const { rows } = await query(
    `INSERT INTO qa_failure_analyses (result_id, classification, confidence, summary, evidence, causes, recommendation,
                                      signals, model, prompt_version, usage, redactions)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
     ON CONFLICT (result_id) DO UPDATE SET
       classification = EXCLUDED.classification, confidence = EXCLUDED.confidence, summary = EXCLUDED.summary,
       evidence = EXCLUDED.evidence, causes = EXCLUDED.causes, recommendation = EXCLUDED.recommendation,
       signals = EXCLUDED.signals, model = EXCLUDED.model, prompt_version = EXCLUDED.prompt_version,
       usage = EXCLUDED.usage, redactions = EXCLUDED.redactions, created_at = now()
     RETURNING *`,
    [
      values.resultId,
      values.classification,
      values.confidence,
      values.summary,
      JSON.stringify(values.evidence),
      JSON.stringify(values.causes),
      values.recommendation,
      JSON.stringify(values.signals),
      values.model,
      values.promptVersion,
      values.usage ? JSON.stringify(values.usage) : null,
      JSON.stringify(values.redactions || {}),
    ]
  );
  return toAnalysis(rows[0]);
}

/** @returns {Promise<Map<string, object>>} result id → analysis */
async function analysesFor(resultIds) {
  const { rows } = await query('SELECT * FROM qa_failure_analyses WHERE result_id = ANY($1::uuid[])', [resultIds]);
  return new Map(rows.map((row) => [row.result_id, toAnalysis(row)]));
}

/** Earlier results of the same test case and version (newest first), for flakiness signals. */
async function historyOf(testCaseId, testCaseVersion, exceptResultId, limit = 10) {
  const { rows } = await query(
    `SELECT r.status, r.failed_step, r.created_at, x.run_key FROM qa_execution_results r
       JOIN qa_execution_runs x ON x.id = r.run_id
      WHERE r.test_case_id = $1 AND r.test_case_version = $2 AND r.id <> $3
      ORDER BY r.created_at DESC LIMIT $4`,
    [testCaseId, testCaseVersion, exceptResultId, limit]
  );
  return rows.map((row) => ({ status: row.status, failedStep: row.failed_step, runKey: row.run_key, at: iso(row.created_at) }));
}

function toDefect(row) {
  return {
    id: row.id,
    resultId: row.result_id,
    testCaseId: row.test_case_id,
    captureId: row.capture_id,
    signature: row.signature,
    linkedExisting: row.linked_existing,
    // person (run page) | agent (fully automatic mode)
    createdBy: row.created_by ?? 'person',
    captureStatus: row.capture_status ?? null,
    captureTitle: row.capture_title ?? null,
    severity: row.report_severity ?? null,
    priority: row.report_priority ?? null,
    createdAt: iso(row.created_at),
  };
}

// With the bug's title and the severity / priority of its latest report (set when the bug is analysed and reviewed).
const DEFECT_SELECT = `SELECT d.*, c.status AS capture_status, c.title AS capture_title, r.severity AS report_severity, r.priority AS report_priority
  FROM qa_defects d JOIN captures c ON c.id = d.capture_id
  LEFT JOIN LATERAL (SELECT severity, priority FROM reports WHERE capture_id = d.capture_id ORDER BY version DESC LIMIT 1) r ON true`;

async function defectsFor(resultIds) {
  const { rows } = await query(`${DEFECT_SELECT} WHERE d.result_id = ANY($1::uuid[])`, [resultIds]);
  return new Map(rows.map((row) => [row.result_id, toDefect(row)]));
}

/** An earlier bug for the same failure of the same test case, if it still exists. */
async function findDefectBySignature(testCaseId, signature) {
  const { rows } = await query(`${DEFECT_SELECT} WHERE d.test_case_id = $1 AND d.signature = $2 ORDER BY d.created_at LIMIT 1`, [testCaseId, signature]);
  return rows[0] ? toDefect(rows[0]) : null;
}

async function createDefect({ resultId, testCaseId, captureId, signature, linkedExisting, createdBy = 'person' }) {
  const { rows } = await query(
    `INSERT INTO qa_defects (result_id, test_case_id, capture_id, signature, linked_existing, created_by)
     VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (result_id) DO NOTHING RETURNING *`,
    [resultId, testCaseId, captureId, signature, linkedExisting, createdBy]
  );
  return rows[0] ? toDefect(rows[0]) : null;
}

async function defectStats() {
  const { rows } = await query(
    `SELECT (SELECT count(DISTINCT capture_id)::int FROM qa_defects) AS defects,
            (SELECT count(*)::int FROM qa_failure_analyses) AS analyses,
            (SELECT count(*)::int FROM qa_failure_analyses WHERE classification = 'product_defect') AS product_defects,
            (SELECT count(DISTINCT d.capture_id)::int FROM qa_defects d
               JOIN LATERAL (SELECT severity FROM reports WHERE capture_id = d.capture_id ORDER BY version DESC LIMIT 1) r ON true
              WHERE r.severity = 'critical') AS critical`
  );
  const row = rows[0];
  return { defects: row.defects, analyses: row.analyses, productDefects: row.product_defects, critical: row.critical };
}

// ---------- Phase 5: history ----------

/** The latest finished run before this one that ran at least one of the same test cases. */
async function previousRun(run) {
  const { rows } = await query(
    `SELECT * FROM qa_execution_runs
      WHERE id <> $1 AND created_at < $2 AND status NOT IN ('queued', 'starting', 'running')
        AND test_case_ids ?| $3::text[]
      ORDER BY created_at DESC LIMIT 1`,
    [run.id, run.createdAt, run.testCaseIds]
  );
  return rows[0] ? toRun(rows[0]) : null;
}

/** Every bug created from a QA failure, once, with the severity of its latest report. */
async function allDefects() {
  const { rows } = await query(`SELECT DISTINCT ON (x.capture_id) * FROM (${DEFECT_SELECT}) x ORDER BY x.capture_id, x.created_at`);
  return rows.map(toDefect);
}

/** Failed results across runs, newest first, with their run (for Defect Analysis). */
async function recentFailures(limit = 200) {
  const { rows } = await query(
    `SELECT r.*, x.run_key FROM qa_execution_results r JOIN qa_execution_runs x ON x.id = r.run_id
      WHERE r.status IN ('failed', 'timed_out', 'error') ORDER BY r.created_at DESC LIMIT $1`,
    [limit]
  );
  return rows.map((row) => ({ ...toResult(row), runKey: row.run_key }));
}

/** Bugs created from failures of these test cases (one per bug). */
async function defectsForTestCases(testCaseIds) {
  const { rows } = await query(`SELECT DISTINCT ON (x.capture_id) * FROM (${DEFECT_SELECT} WHERE d.test_case_id = ANY($1::uuid[])) x ORDER BY x.capture_id, x.created_at`, [testCaseIds]);
  return rows.map(toDefect);
}

export const postgresQaAutomationRepository = {
  defectsForTestCases,
  recentFailures,
  previousRun,
  allDefects,
  saveAnalysis,
  analysesFor,
  historyOf,
  defectsFor,
  findDefectBySignature,
  createDefect,
  defectStats,
  saveScript,
  findScript,
  scriptsFor,
  createRun,
  setRunStatus,
  finishRun,
  insertResults,
  findRun,
  runLog,
  listRuns,
  activeRun,
  failStaleRuns,
  resultsOf,
  findResult,
  latestResults,
  stats,
};
