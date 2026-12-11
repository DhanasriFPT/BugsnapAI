// AI QA Agent features stored in PostgreSQL (table qa_features, migration 006).
import { query } from '../db/pool.js';
import { toAppError } from '../db/errors.js';

const iso = (value) => (value instanceof Date ? value.toISOString() : value);

async function run(text, params) {
  try {
    return await query(text, params);
  } catch (error) {
    throw toAppError(error);
  }
}

const COLUMNS = `id, feature_key, name, description, requirements, acceptance_criteria, testing_scope,
  source, git_ref, changed_files, impacted_modules, related_apis, ui_pages, related_tests,
  risk_level, risk_estimate, risk_reasons, risk_set_by, missing_requirements, requirements_source, created_at, updated_at`;

function toFeature(row) {
  return {
    id: row.id,
    featureKey: row.feature_key,
    name: row.name,
    description: row.description,
    requirements: row.requirements,
    acceptanceCriteria: row.acceptance_criteria,
    testingScope: row.testing_scope,
    // person | commit_message | ai_inferred (unverified)
    requirementsSource: row.requirements_source,
    source: row.source,
    gitRef: row.git_ref,
    changedFiles: row.changed_files,
    impactedModules: row.impacted_modules,
    relatedApis: row.related_apis,
    uiPages: row.ui_pages,
    relatedTests: row.related_tests,
    risk: {
      level: row.risk_level,
      estimate: row.risk_estimate,
      reasons: row.risk_reasons,
      setBy: row.risk_set_by,
    },
    missingRequirements: row.missing_requirements,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function toSummary(row) {
  return {
    id: row.id,
    featureKey: row.feature_key,
    name: row.name,
    source: row.source,
    riskLevel: row.risk_level,
    requirementsSource: row.requirements_source,
    changedFileCount: row.changed_file_count,
    relatedApiCount: row.related_api_count,
    acceptanceCriteriaCount: row.acceptance_criteria_count,
    missingRequirementCount: row.missing_requirement_count,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

// Column ↔ value pairs, in the order of `params`.
const WRITABLE = {
  name: 'name',
  description: 'description',
  requirements: 'requirements',
  acceptanceCriteria: 'acceptance_criteria',
  testingScope: 'testing_scope',
  source: 'source',
  gitRef: 'git_ref',
  changedFiles: 'changed_files',
  impactedModules: 'impacted_modules',
  relatedApis: 'related_apis',
  uiPages: 'ui_pages',
  relatedTests: 'related_tests',
  riskLevel: 'risk_level',
  riskEstimate: 'risk_estimate',
  riskReasons: 'risk_reasons',
  riskSetBy: 'risk_set_by',
  missingRequirements: 'missing_requirements',
  requirementsSource: 'requirements_source',
};
const JSON_FIELDS = new Set([
  'acceptanceCriteria', 'gitRef', 'changedFiles', 'impactedModules', 'relatedApis', 'uiPages',
  'relatedTests', 'riskReasons', 'missingRequirements',
]);
const toParam = (field, value) => (JSON_FIELDS.has(field) ? JSON.stringify(value) : value);

export const postgresQaFeatureRepository = {
  /** Summaries, newest first. */
  async list() {
    const { rows } = await run(
      `SELECT id, feature_key, name, source, risk_level, requirements_source, created_at, updated_at,
              jsonb_array_length(changed_files)        AS changed_file_count,
              jsonb_array_length(related_apis)         AS related_api_count,
              jsonb_array_length(acceptance_criteria)  AS acceptance_criteria_count,
              jsonb_array_length(missing_requirements) AS missing_requirement_count
         FROM qa_features ORDER BY seq DESC`
    );
    return rows.map(toSummary);
  },

  async findById(id) {
    const { rows } = await run(`SELECT ${COLUMNS} FROM qa_features WHERE id = $1`, [id]);
    return rows[0] ? toFeature(rows[0]) : null;
  },

  async create(values) {
    const fields = Object.keys(WRITABLE).filter((field) => values[field] !== undefined);
    const { rows } = await run(
      `INSERT INTO qa_features (${fields.map((field) => WRITABLE[field]).join(', ')})
       VALUES (${fields.map((_, i) => `$${i + 1}`).join(', ')})
       RETURNING ${COLUMNS}`,
      fields.map((field) => toParam(field, values[field]))
    );
    return toFeature(rows[0]);
  },

  /** Updates the given fields; null when the feature doesn't exist. */
  async update(id, values) {
    const fields = Object.keys(WRITABLE).filter((field) => values[field] !== undefined);
    if (fields.length === 0) return this.findById(id);
    const { rows } = await run(
      `UPDATE qa_features SET ${fields.map((field, i) => `${WRITABLE[field]} = $${i + 2}`).join(', ')}
        WHERE id = $1 RETURNING ${COLUMNS}`,
      [id, ...fields.map((field) => toParam(field, values[field]))]
    );
    return rows[0] ? toFeature(rows[0]) : null;
  },

  /** @returns {Promise<boolean>} whether a feature was deleted */
  async remove(id) {
    const { rowCount } = await run('DELETE FROM qa_features WHERE id = $1', [id]);
    return rowCount > 0;
  },

  /** Numbers for the QA Agent overview. */
  async stats() {
    const { rows } = await run(
      `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE source = 'manual')::int AS manual,
              count(*) FILTER (WHERE source <> 'manual')::int AS from_git,
              count(*) FILTER (WHERE risk_level IN ('high', 'critical'))::int AS high_risk,
              count(*) FILTER (WHERE jsonb_array_length(missing_requirements) > 0)::int AS needs_review
         FROM qa_features`
    );
    const row = rows[0];
    return { total: row.total, manual: row.manual, fromGit: row.from_git, highRisk: row.high_risk, needsReview: row.needs_review };
  },
};
