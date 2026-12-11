// PostgreSQL storage for CI/CD pipelines of the AI QA Agent (migration 017).
import { query } from '../db/pool.js';
import { toAppError } from '../db/errors.js';

const iso = (value) => (value ? new Date(value).toISOString() : null);

async function run(text, params) {
  try {
    return await query(text, params);
  } catch (error) {
    throw toAppError(error);
  }
}

function toPipeline(row) {
  return {
    id: row.id,
    pipelineKey: row.pipeline_key,
    idempotencyKey: row.idempotency_key,
    origin: row.origin,
    provider: row.provider,
    repository: row.repository,
    eventName: row.event_name,
    trigger: row.trigger,
    mode: row.mode,
    branch: row.branch,
    targetBranch: row.target_branch,
    headSha: row.head_sha,
    baseSha: row.base_sha,
    compared: row.compared,
    commit: row.commit,
    pullRequest: row.pull_request,
    buildVersion: row.build_version,
    ci: row.ci,
    status: row.status,
    stages: row.stages,
    change: row.change,
    impact: row.impact,
    selection: row.selection,
    runIds: row.run_ids,
    failures: row.failures,
    defects: row.defects,
    defectPolicy: row.defect_policy,
    previous: row.previous,
    gateStatus: row.gate_status,
    gate: row.gate,
    summary: row.summary,
    publication: row.publication,
    errorMessage: row.error_message,
    audit: row.audit,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    finishedAt: iso(row.finished_at),
  };
}

const WRITABLE = {
  origin: 'origin',
  provider: 'provider',
  repository: 'repository',
  eventName: 'event_name',
  trigger: 'trigger',
  mode: 'mode',
  branch: 'branch',
  targetBranch: 'target_branch',
  headSha: 'head_sha',
  baseSha: 'base_sha',
  compared: 'compared',
  commit: 'commit',
  pullRequest: 'pull_request',
  buildVersion: 'build_version',
  ci: 'ci',
  status: 'status',
  stages: 'stages',
  change: 'change',
  impact: 'impact',
  selection: 'selection',
  runIds: 'run_ids',
  failures: 'failures',
  defects: 'defects',
  defectPolicy: 'defect_policy',
  previous: 'previous',
  gateStatus: 'gate_status',
  gate: 'gate',
  summary: 'summary',
  publication: 'publication',
  errorMessage: 'error_message',
  finishedAt: 'finished_at',
  createdAt: 'created_at',
};
const JSON_FIELDS = new Set(['compared', 'commit', 'pullRequest', 'ci', 'stages', 'change', 'impact', 'selection', 'runIds', 'failures', 'defects', 'previous', 'gate', 'summary', 'publication']);
const toParam = (field, value) => (JSON_FIELDS.has(field) && value !== null ? JSON.stringify(value) : value);
const FINISHED = ['completed', 'failed', 'cancelled'];

export const postgresQaCiRepository = {
  /** @returns {Promise<object|null>} null when a pipeline with this idempotency key already exists */
  async create(values) {
    const fields = Object.keys(WRITABLE).filter((field) => values[field] !== undefined);
    const { rows } = await run(
      `INSERT INTO qa_ci_pipelines (idempotency_key, ${fields.map((f) => WRITABLE[f]).join(', ')})
       VALUES ($1, ${fields.map((_, i) => `$${i + 2}`).join(', ')})
       ON CONFLICT (idempotency_key) DO NOTHING RETURNING *`,
      [values.idempotencyKey, ...fields.map((f) => toParam(f, values[f]))]
    );
    return rows[0] ? toPipeline(rows[0]) : null;
  },

  async findById(id) {
    const { rows } = await run('SELECT * FROM qa_ci_pipelines WHERE id = $1', [id]);
    return rows[0] ? toPipeline(rows[0]) : null;
  },

  async findByIdempotencyKey(key) {
    const { rows } = await run('SELECT * FROM qa_ci_pipelines WHERE idempotency_key = $1', [key]);
    return rows[0] ? toPipeline(rows[0]) : null;
  },

  async list({ limit = 100, branch = null } = {}) {
    const { rows } = await run(
      `SELECT * FROM qa_ci_pipelines WHERE ($2::text IS NULL OR branch = $2) ORDER BY created_at DESC LIMIT $1`,
      [limit, branch]
    );
    return rows.map(toPipeline);
  },

  async update(id, values) {
    const fields = Object.keys(WRITABLE).filter((field) => values[field] !== undefined);
    if (!fields.length) return this.findById(id);
    const { rows } = await run(
      `UPDATE qa_ci_pipelines SET ${fields.map((f, i) => `${WRITABLE[f]} = $${i + 2}`).join(', ')} WHERE id = $1 RETURNING *`,
      [id, ...fields.map((f) => toParam(f, values[f]))]
    );
    return rows[0] ? toPipeline(rows[0]) : null;
  },

  /** Appends one entry to the pipeline's audit log (who/what/when), capped at 500 entries. */
  async audit(id, entry) {
    await run(
      `UPDATE qa_ci_pipelines SET audit = (CASE WHEN jsonb_array_length(audit) >= 500 THEN audit - 0 ELSE audit END) || $2::jsonb WHERE id = $1`,
      [id, JSON.stringify([{ at: new Date().toISOString(), ...entry }])]
    );
  },

  /** The latest finished pipeline before `pipeline` on one of the branches (for regression analysis). */
  async previousFinished(pipeline, branches) {
    const { rows } = await run(
      `SELECT * FROM qa_ci_pipelines
        WHERE id <> $1 AND status = 'completed' AND branch = ANY($2::text[]) AND created_at < $3
        ORDER BY created_at DESC LIMIT 1`,
      [pipeline.id, branches, pipeline.createdAt]
    );
    return rows[0] ? toPipeline(rows[0]) : null;
  },

  /** Pipelines a stopped backend left unfinished. */
  async failUnfinished(message) {
    const { rowCount } = await run(
      `UPDATE qa_ci_pipelines SET status = 'failed', gate_status = 'BLOCKED', error_message = $1, finished_at = now()
        WHERE status NOT IN (${FINISHED.map((s) => `'${s}'`).join(', ')}) AND origin = 'local'`,
      [message]
    );
    return rowCount;
  },

  async linkRun(runId, pipelineId) {
    await run('UPDATE qa_execution_runs SET ci_pipeline_id = $2 WHERE id = $1', [runId, pipelineId]);
  },

  /** A finished run recorded by a CI runner, stored with its original times and totals. */
  async insertImportedRun(pipelineId, r) {
    const { rows } = await run(
      `INSERT INTO qa_execution_runs (status, executed_by, environment, test_case_ids, approved_destructive, total, passed, failed, skipped, errors,
                                      error_message, log, created_at, started_at, finished_at, build, scope, test_suite, ci_pipeline_id, origin)
       VALUES ($1, $2, $3, $4, '[]', $5, $6, $7, $8, $9, $10, '', $11, $12, $13, $14, $15, $16, $17, 'ci_import') RETURNING id, run_key`,
      [
        r.status, r.executedBy.slice(0, 100), JSON.stringify(r.environment), JSON.stringify(r.testCaseIds), r.totals.total, r.totals.passed,
        r.totals.failed, r.totals.skipped, r.totals.errors, r.errorMessage, r.createdAt, r.startedAt || r.createdAt, r.finishedAt || r.createdAt,
        JSON.stringify(r.build || {}), JSON.stringify(r.scope || {}), (r.testSuite || '').slice(0, 200), pipelineId,
      ]
    );
    return { id: rows[0].id, runKey: rows[0].run_key };
  },

  async runsOf(pipelineId) {
    const { rows } = await run('SELECT id FROM qa_execution_runs WHERE ci_pipeline_id = $1 ORDER BY created_at', [pipelineId]);
    return rows.map((row) => row.id);
  },

  async existingTestCaseIds(ids) {
    if (!ids.length) return new Set();
    const { rows } = await run('SELECT id FROM qa_test_cases WHERE id = ANY($1::uuid[])', [ids]);
    return new Set(rows.map((row) => row.id));
  },

  async hasQaData() {
    const { rows } = await run('SELECT (SELECT count(*) FROM qa_features)::int AS features');
    return rows[0].features > 0;
  },
};
