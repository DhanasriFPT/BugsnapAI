// AI QA Agent test cases and generation runs stored in PostgreSQL (migration 007).
import { query } from '../db/pool.js';
import { toAppError } from '../db/errors.js';

const iso = (value) => (value instanceof Date ? value.toISOString() : value);

async function run(text, params, client) {
  try {
    return await (client ? client.query(text, params) : query(text, params));
  } catch (error) {
    throw toAppError(error);
  }
}

// ---------- Generation runs ----------

const RUN_COLUMNS = `id, feature_id, kind, status, instructions, analysis, scenarios, test_case_count,
  skipped_duplicates, model, prompt_version, usage, redactions, error_code, started_at, finished_at`;

function toRun(row) {
  return {
    id: row.id,
    featureId: row.feature_id,
    kind: row.kind,
    status: row.status,
    instructions: row.instructions,
    analysis: row.analysis,
    scenarios: row.scenarios,
    testCaseCount: row.test_case_count,
    skippedDuplicates: row.skipped_duplicates,
    model: row.model,
    promptVersion: row.prompt_version,
    usage: row.usage,
    redactions: row.redactions,
    errorCode: row.error_code,
    startedAt: iso(row.started_at),
    finishedAt: iso(row.finished_at),
  };
}

// ---------- Test cases ----------

const CASE_COLUMNS = `c.id, c.seq, c.case_key, c.feature_id, f.feature_key, f.name AS feature_name, c.run_id, c.scenario,
  c.scenario_type, c.module, c.title, c.description, c.preconditions, c.test_data, c.steps, c.expected_result,
  c.priority, c.severity, c.test_type, c.tags, c.automation_feasibility, c.manual_reason, c.automation_status,
  c.requirement_refs, c.requires_review, c.review_reasons, c.destructive, c.status, c.source, c.version,
  c.original_ai, c.approved_at, c.approved_by, c.created_at, c.updated_at`;
const FROM = 'FROM qa_test_cases c JOIN qa_features f ON f.id = c.feature_id';

function toCase(row) {
  return {
    id: row.id,
    caseKey: row.case_key,
    feature: { id: row.feature_id, featureKey: row.feature_key, name: row.feature_name },
    runId: row.run_id,
    scenario: row.scenario,
    scenarioType: row.scenario_type,
    module: row.module,
    title: row.title,
    description: row.description,
    preconditions: row.preconditions,
    testData: row.test_data,
    steps: row.steps,
    expectedResult: row.expected_result,
    priority: row.priority,
    severity: row.severity,
    testType: row.test_type,
    tags: row.tags,
    automationFeasibility: row.automation_feasibility,
    manualReason: row.manual_reason,
    automationStatus: row.automation_status,
    requirementRefs: row.requirement_refs,
    requiresReview: row.requires_review,
    reviewReasons: row.review_reasons,
    destructive: row.destructive,
    status: row.status,
    source: row.source,
    version: row.version,
    originalAi: row.original_ai,
    approvedAt: iso(row.approved_at),
    // person | agent (fully automatic mode) | null (draft, or approved before this was recorded)
    approvedBy: row.approved_by,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

// Fields a person may change (camelCase → column). JSON columns are stringified.
const EDITABLE = {
  module: 'module',
  title: 'title',
  description: 'description',
  preconditions: 'preconditions',
  testData: 'test_data',
  steps: 'steps',
  expectedResult: 'expected_result',
  priority: 'priority',
  severity: 'severity',
  testType: 'test_type',
  tags: 'tags',
  automationFeasibility: 'automation_feasibility',
  manualReason: 'manual_reason',
  automationStatus: 'automation_status',
  requirementRefs: 'requirement_refs',
  requiresReview: 'requires_review',
  reviewReasons: 'review_reasons',
  destructive: 'destructive',
  scenario: 'scenario',
  scenarioType: 'scenario_type',
  originalAi: 'original_ai',
  runId: 'run_id',
};
const JSON_FIELDS = new Set(['preconditions', 'testData', 'steps', 'tags', 'requirementRefs', 'reviewReasons', 'scenario', 'originalAi']);
const param = (field, value) => (JSON_FIELDS.has(field) && value !== null ? JSON.stringify(value) : value);

/** Fields as the AI wrote them, kept unchanged for traceability. */
export function aiSnapshot(testCase) {
  const { reviewReasons, ...rest } = testCase;
  return { ...rest, reviewReasons };
}

export const postgresQaTestCaseRepository = {
  // ----- runs -----
  async createRun({ featureId, kind, instructions }) {
    const { rows } = await run(
      `INSERT INTO qa_generation_runs (feature_id, kind, instructions) VALUES ($1, $2, $3) RETURNING ${RUN_COLUMNS}`,
      [featureId, kind, instructions]
    );
    return toRun(rows[0]);
  },

  async finishRun(client, id, values) {
    const { rows } = await run(
      `UPDATE qa_generation_runs
          SET status = $2, analysis = $3, scenarios = $4, test_case_count = $5, skipped_duplicates = $6,
              model = $7, prompt_version = $8, usage = $9, redactions = $10, error_code = $11, finished_at = now()
        WHERE id = $1 RETURNING ${RUN_COLUMNS}`,
      [
        id,
        values.status,
        values.analysis ? JSON.stringify(values.analysis) : null,
        JSON.stringify(values.scenarios || []),
        values.testCaseCount || 0,
        values.skippedDuplicates || 0,
        values.model || null,
        values.promptVersion || null,
        values.usage ? JSON.stringify(values.usage) : null,
        JSON.stringify(values.redactions || {}),
        values.errorCode || null,
      ],
      client
    );
    return toRun(rows[0]);
  },

  /** Runs left "running" by a backend that stopped mid-way are marked failed. */
  async failStaleRuns(featureId) {
    await run(
      `UPDATE qa_generation_runs SET status = 'failed', error_code = 'INTERRUPTED', finished_at = now()
        WHERE feature_id = $1 AND status = 'running' AND started_at < now() - interval '10 minutes'`,
      [featureId]
    );
  },

  async latestAnalysis(featureId) {
    const { rows } = await run(
      `SELECT ${RUN_COLUMNS} FROM qa_generation_runs
        WHERE feature_id = $1 AND kind = 'generate' AND status = 'succeeded'
        ORDER BY started_at DESC LIMIT 1`,
      [featureId]
    );
    return rows[0] ? toRun(rows[0]) : null;
  },

  async listRuns(featureId) {
    const { rows } = await run(
      `SELECT ${RUN_COLUMNS} FROM qa_generation_runs WHERE feature_id = $1 ORDER BY started_at DESC LIMIT 50`,
      [featureId]
    );
    return rows.map(toRun);
  },

  // ----- test cases -----

  /**
   * Inserts AI test cases as drafts; each gets the next TC_<MODULE>_<n> ID: at least 3 digits, never cut
   * (lpad alone would cut 1000 to "100", a duplicate key).
   */
  async insertGenerated(client, { featureId, runId, cases, fallbackCode, codeOf }) {
    const saved = [];
    for (const testCase of cases) {
      const { rows } = await run(
        `INSERT INTO qa_test_cases (seq, case_key, feature_id, run_id, scenario, scenario_type, module, title, description,
                                    preconditions, test_data, steps, expected_result, priority, severity, test_type, tags,
                                    automation_feasibility, manual_reason, automation_status, requirement_refs,
                                    requires_review, review_reasons, destructive, source, original_ai)
         SELECT n.s, 'TC_' || $1 || '_' || lpad(n.s::text, greatest(3, length(n.s::text)), '0'), $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14,
                $15, $16, $17, $18, $19, $20, $21, $22, $23, 'ai', $24
           FROM (SELECT nextval('qa_test_case_seq')::int AS s) n
         RETURNING id`,
        [
          codeOf(testCase.module) || fallbackCode,
          featureId,
          runId,
          JSON.stringify(testCase.scenario),
          testCase.scenarioType,
          testCase.module,
          testCase.title,
          testCase.description,
          JSON.stringify(testCase.preconditions),
          JSON.stringify(testCase.testData),
          JSON.stringify(testCase.steps),
          testCase.expectedResult,
          testCase.priority,
          testCase.severity,
          testCase.testType,
          JSON.stringify(testCase.tags),
          testCase.automationFeasibility,
          testCase.manualReason,
          testCase.automationFeasibility === 'manual_required' ? 'manual_required' : 'not_generated',
          JSON.stringify(testCase.requirementRefs),
          testCase.reviewReasons.length > 0,
          JSON.stringify(testCase.reviewReasons),
          testCase.destructive,
          JSON.stringify(aiSnapshot(testCase)),
        ],
        client
      );
      saved.push(rows[0].id);
    }
    return saved;
  },

  /**
   * @param {{ featureId?: string, status?: string, testType?: string, priority?: string,
   *           scenarioType?: string, reviewOnly?: boolean, ids?: string[] }} filters
   */
  async list(filters = {}) {
    const where = [];
    const params = [];
    const add = (sql, value) => {
      params.push(value);
      where.push(sql.replace('?', `$${params.length}`));
    };
    if (filters.featureId) add('c.feature_id = ?', filters.featureId);
    if (filters.status) add('c.status = ?', filters.status);
    if (filters.testType) add('c.test_type = ?', filters.testType);
    if (filters.priority) add('c.priority = ?', filters.priority);
    if (filters.scenarioType) add('c.scenario_type = ?', filters.scenarioType);
    if (filters.ids) add('c.id = ANY(?::uuid[])', filters.ids);
    if (filters.reviewOnly) where.push('c.requires_review');
    const { rows } = await run(
      `SELECT ${CASE_COLUMNS} ${FROM} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY c.seq`,
      params
    );
    return rows.map(toCase);
  },

  async findById(id, client) {
    const { rows } = await run(`SELECT ${CASE_COLUMNS} ${FROM} WHERE c.id = $1`, [id], client);
    return rows[0] ? toCase(rows[0]) : null;
  },

  async findByIdForUpdate(client, id) {
    const { rows } = await run(`SELECT ${CASE_COLUMNS} ${FROM} WHERE c.id = $1 FOR UPDATE OF c`, [id], client);
    return rows[0] ? toCase(rows[0]) : null;
  },

  /** Saves changes and bumps the version. Edited approved cases go back to draft. */
  async update(client, id, values, { backToDraft = true } = {}) {
    const fields = Object.keys(EDITABLE).filter((field) => values[field] !== undefined);
    const sets = fields.map((field, i) => `${EDITABLE[field]} = $${i + 2}`);
    sets.push('version = version + 1');
    if (backToDraft) sets.push("status = 'draft'", 'approved_at = NULL', 'approved_by = NULL');
    await run(
      `UPDATE qa_test_cases SET ${sets.join(', ')} WHERE id = $1`,
      [id, ...fields.map((field) => param(field, values[field]))],
      client
    );
    return this.findById(id, client);
  },

  /**
   * Approves the given drafts. A person's approval clears "needs review"; the agent's approval keeps
   * it, so cases nobody has looked at stay visible as needing review.
   * @param {'person'|'agent'} approvedBy
   * @returns {Promise<string[]>} ids that were approved
   */
  async approve(client, ids, approvedBy = 'person') {
    const { rows } = await run(
      `UPDATE qa_test_cases SET status = 'approved', approved_at = now(), approved_by = $2::varchar,
              requires_review = CASE WHEN $2::varchar = 'person' THEN false ELSE requires_review END
        WHERE id = ANY($1::uuid[]) AND status = 'draft' RETURNING id`,
      [ids, approvedBy],
      client
    );
    return rows.map((row) => row.id);
  },

  async reopen(id) {
    const { rowCount } = await run(
      `UPDATE qa_test_cases SET status = 'draft', approved_at = NULL, approved_by = NULL WHERE id = $1 AND status = 'approved'`,
      [id]
    );
    return rowCount > 0;
  },

  /** Deletes drafts only. @returns {Promise<string[]>} ids that were deleted */
  async removeDrafts(ids) {
    const { rows } = await run(
      `DELETE FROM qa_test_cases WHERE id = ANY($1::uuid[]) AND status = 'draft' RETURNING id`,
      [ids]
    );
    return rows.map((row) => row.id);
  },

  async countApprovedForFeature(featureId) {
    const { rows } = await run(
      `SELECT count(*)::int AS approved FROM qa_test_cases WHERE feature_id = $1 AND status = 'approved'`,
      [featureId]
    );
    return rows[0].approved;
  },

  /** Per-feature counts for the feature list and detail pages. */
  async countsByFeature() {
    const { rows } = await run(
      `SELECT feature_id, count(*)::int AS total,
              count(*) FILTER (WHERE status = 'approved')::int AS approved,
              count(*) FILTER (WHERE requires_review)::int AS needs_review
         FROM qa_test_cases GROUP BY feature_id`
    );
    return new Map(rows.map((row) => [row.feature_id, { total: row.total, approved: row.approved, needsReview: row.needs_review }]));
  },

  async stats() {
    const { rows } = await run(
      `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE status = 'approved')::int AS approved,
              count(*) FILTER (WHERE status = 'draft')::int AS draft,
              count(*) FILTER (WHERE requires_review)::int AS needs_review,
              count(*) FILTER (WHERE automation_feasibility = 'automatable')::int AS automatable,
              count(*) FILTER (WHERE automation_feasibility = 'manual_required')::int AS manual,
              count(*) FILTER (WHERE automation_status IN ('generated', 'validated'))::int AS automated
         FROM qa_test_cases`
    );
    const row = rows[0];
    return {
      total: row.total,
      approved: row.approved,
      draft: row.draft,
      needsReview: row.needs_review,
      automatable: row.automatable,
      manual: row.manual,
      automated: row.automated,
    };
  },
};
