// PostgreSQL storage for orchestrated QA Agent runs (migration 011).
import { query } from '../db/pool.js';

const iso = (value) => (value ? new Date(value).toISOString() : null);
const OPEN = ['running', 'waiting'];

function toJob(row) {
  return {
    id: row.id,
    jobKey: row.job_key,
    featureId: row.feature_id,
    featureKey: row.feature_key ?? null,
    featureName: row.feature_name ?? null,
    status: row.status,
    currentStage: row.current_stage,
    stages: row.stages,
    options: row.options,
    waitingFor: row.waiting_for,
    testCaseIds: row.test_case_ids,
    runId: row.run_id,
    runKey: row.run_key ?? null,
    errorMessage: row.error_message,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    finishedAt: iso(row.finished_at),
  };
}

const SELECT = `SELECT j.*, f.feature_key, f.name AS feature_name, r.run_key
  FROM qa_agent_jobs j
  LEFT JOIN qa_features f ON f.id = j.feature_id
  LEFT JOIN qa_execution_runs r ON r.id = j.run_id`;

/** status 'waiting' with waitingFor: created queued, so it never counts as the working job. */
async function create({ featureId, stages, options, status = 'running', waitingFor = null }) {
  const { rows } = await query(
    `INSERT INTO qa_agent_jobs (feature_id, stages, options, current_stage, status, waiting_for) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [featureId, JSON.stringify(stages), JSON.stringify(options), stages[0].key, status, waitingFor ? JSON.stringify(waitingFor) : null]
  );
  return find(rows[0].id);
}

async function find(id) {
  const { rows } = await query(`${SELECT} WHERE j.id = $1`, [id]);
  return rows[0] ? toJob(rows[0]) : null;
}

async function list(limit = 50) {
  const { rows } = await query(`${SELECT} ORDER BY j.created_at DESC LIMIT $1`, [limit]);
  return rows.map(toJob);
}

/** Saves the job's progress. Only open (or interrupted / failed, when retried) jobs change. */
async function save(job) {
  await query(
    `UPDATE qa_agent_jobs SET status = $2, current_stage = $3, stages = $4, waiting_for = $5, test_case_ids = $6,
            run_id = $7, error_message = $8, options = $9, updated_at = now(),
            finished_at = CASE WHEN $2::varchar IN ('completed', 'cancelled') THEN COALESCE(finished_at, now())
                               WHEN $2::varchar = 'failed' THEN now() ELSE NULL END
      WHERE id = $1`,
    [
      job.id,
      job.status,
      job.currentStage,
      JSON.stringify(job.stages),
      job.waitingFor ? JSON.stringify(job.waitingFor) : null,
      JSON.stringify(job.testCaseIds),
      job.runId,
      job.errorMessage.slice(0, 2000),
      JSON.stringify(job.options),
    ]
  );
}

/** An open job for this feature (one per feature at a time). */
async function openForFeature(featureId) {
  const { rows } = await query(`${SELECT} WHERE j.feature_id = $1 AND j.status = ANY($2::varchar[]) LIMIT 1`, [featureId, OPEN]);
  return rows[0] ? toJob(rows[0]) : null;
}

async function runningJob() {
  const { rows } = await query(`${SELECT} WHERE j.status = 'running' ORDER BY j.created_at LIMIT 1`);
  return rows[0] ? toJob(rows[0]) : null;
}

/**
 * Jobs left "running" by a backend that stopped: marked interrupted (the running stage too), so a
 * person can resume them. Waiting jobs need nothing from the backend and stay as they are.
 */
async function interruptStale(exceptIds = []) {
  const { rows } = await query(`SELECT id, stages FROM qa_agent_jobs WHERE status = 'running' AND NOT (id = ANY($1::uuid[]))`, [exceptIds]);
  for (const row of rows) {
    const stages = row.stages.map((stage) =>
      stage.status === 'running' ? { ...stage, status: 'failed', finishedAt: new Date().toISOString(), message: 'Interrupted: the backend stopped during this stage. Resume to run it again.' } : stage
    );
    await query(
      `UPDATE qa_agent_jobs SET status = 'interrupted', stages = $2, updated_at = now(),
              error_message = 'The backend stopped while this agent run was working. Resume it to continue from the interrupted stage.'
        WHERE id = $1 AND status = 'running'`,
      [row.id, JSON.stringify(stages)]
    );
  }
  return rows.length;
}

/**
 * Fully automatic jobs that resume by themselves, also after a restart, oldest first: waiting for the
 * AI quota ('ai_quota') or for another agent run to finish ('queued').
 */
async function waitingToResume() {
  const { rows } = await query(
    `${SELECT} WHERE j.status = 'waiting' AND j.waiting_for->>'reason' IN ('ai_quota', 'queued') ORDER BY j.created_at`
  );
  return rows.map(toJob);
}

/** Fully automatic jobs a backend stop interrupted within the last `withinMs` (older ones stay as they are). */
async function interruptedAutonomous(withinMs) {
  const { rows } = await query(
    `${SELECT} WHERE j.status = 'interrupted' AND j.options->>'autonomous' = 'true'
        AND j.updated_at > now() - ($1::bigint * interval '1 millisecond') ORDER BY j.created_at`,
    [Math.round(withinMs)]
  );
  return rows.map(toJob);
}

export const postgresQaAgentJobRepository = {
  create,
  find,
  list,
  save,
  openForFeature,
  runningJob,
  interruptStale,
  waitingToResume,
  interruptedAutonomous,
};
