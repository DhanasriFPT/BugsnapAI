// Commit triggers of the AI QA Agent (table qa_commit_triggers, migration 013).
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

const COLUMNS = `t.id, t.trigger_key, t.commit_sha, t.short_sha, t.subject, t.branch, t.status, t.message,
  t.feature_id, f.feature_key, t.run_id, r.run_key, r.status AS run_status,
  t.matched_features, t.test_cases, t.left_out, t.created_at, t.updated_at, t.finished_at,
  t.agent_job_id, j.job_key, j.status AS job_status, j.waiting_for AS job_waiting_for, t.agent_note`;
const FROM = `FROM qa_commit_triggers t
  LEFT JOIN qa_features f ON f.id = t.feature_id
  LEFT JOIN qa_execution_runs r ON r.id = t.run_id
  LEFT JOIN qa_agent_jobs j ON j.id = t.agent_job_id`;

function toTrigger(row) {
  return {
    id: row.id,
    triggerKey: row.trigger_key,
    commit: row.commit_sha,
    shortSha: row.short_sha,
    subject: row.subject,
    branch: row.branch,
    status: row.status,
    message: row.message,
    feature: row.feature_id ? { id: row.feature_id, featureKey: row.feature_key } : null,
    run: row.run_id ? { id: row.run_id, runKey: row.run_key, status: row.run_status } : null,
    matchedFeatures: row.matched_features,
    testCases: row.test_cases,
    leftOut: row.left_out,
    agentJob: row.agent_job_id
      ? {
          id: row.agent_job_id,
          jobKey: row.job_key,
          status: row.job_status,
          waitingFor: row.job_waiting_for?.stage ?? null,
          // 'ai_quota' / 'queued': a fully automatic run that continues by itself; otherwise a person's step.
          waitingReason: row.job_waiting_for?.reason ?? null,
          // Set while a fully automatic run waits for the AI quota: when it resumes by itself.
          aiQuotaResumeAt: row.job_waiting_for?.reason === 'ai_quota' ? row.job_waiting_for.resumeAt ?? null : null,
        }
      : null,
    agentNote: row.agent_note,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    finishedAt: iso(row.finished_at),
  };
}

const WRITABLE = {
  status: 'status',
  message: 'message',
  featureId: 'feature_id',
  runId: 'run_id',
  matchedFeatures: 'matched_features',
  testCases: 'test_cases',
  leftOut: 'left_out',
  agentJobId: 'agent_job_id',
  agentNote: 'agent_note',
  finishedAt: 'finished_at',
};
const JSON_FIELDS = new Set(['matchedFeatures', 'testCases', 'leftOut']);
const FINAL = ['completed', 'no_related_tests', 'skipped', 'failed'];

export const postgresQaCommitTriggerRepository = {
  /** Stores a new commit; null when this commit was already received. */
  async create({ commit, shortSha, subject, branch }) {
    const { rows } = await run(
      `INSERT INTO qa_commit_triggers (commit_sha, short_sha, subject, branch) VALUES ($1, $2, $3, $4)
       ON CONFLICT (commit_sha) DO NOTHING RETURNING id`,
      [commit, shortSha, subject ?? '', branch ?? '']
    );
    return rows[0] ? this.findById(rows[0].id) : null;
  },

  async findById(id) {
    const { rows } = await run(`SELECT ${COLUMNS} ${FROM} WHERE t.id = $1`, [id]);
    return rows[0] ? toTrigger(rows[0]) : null;
  },

  async findByCommit(commit) {
    const { rows } = await run(`SELECT ${COLUMNS} ${FROM} WHERE t.commit_sha = $1`, [commit]);
    return rows[0] ? toTrigger(rows[0]) : null;
  },

  /** Newest first. */
  async list(limit = 50) {
    const { rows } = await run(`SELECT ${COLUMNS} ${FROM} ORDER BY t.seq DESC LIMIT $1`, [limit]);
    return rows.map(toTrigger);
  },

  async update(id, values) {
    const fields = Object.keys(WRITABLE).filter((field) => values[field] !== undefined);
    const sets = fields.map((field, i) => `${WRITABLE[field]} = $${i + 2}`);
    sets.push('updated_at = now()');
    if (values.status && FINAL.includes(values.status) && values.finishedAt === undefined) sets.push('finished_at = now()');
    await run(
      `UPDATE qa_commit_triggers SET ${sets.join(', ')} WHERE id = $1`,
      [id, ...fields.map((field) => (JSON_FIELDS.has(field) ? JSON.stringify(values[field]) : values[field]))]
    );
    return this.findById(id);
  },

  /** Triggers a backend that stopped left unfinished, oldest first (processed again at the next start). */
  async listUnfinished() {
    const { rows } = await run(
      `SELECT ${COLUMNS} ${FROM} WHERE t.status NOT IN (${FINAL.map((s) => `'${s}'`).join(', ')}) ORDER BY t.seq`
    );
    return rows.map(toTrigger);
  },
};
