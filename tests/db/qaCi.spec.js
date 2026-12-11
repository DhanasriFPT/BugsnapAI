// AI QA Agent CI/CD: migration 017 (qa_ci_pipelines, qa_execution_runs.ci_pipeline_id / origin) and the
// repository. Only rows created here are touched: the API tests share this database.
import crypto from 'node:crypto';
import { test, expect } from '@playwright/test';
import { loadBackend } from './helpers.js';

let backend;
const pipelineIds = [];
const runIds = [];
const HEAD = 'a'.repeat(40);

test.beforeAll(async () => {
  backend = await loadBackend();
});

test.afterAll(async () => {
  if (runIds.length) await backend.query('DELETE FROM qa_execution_runs WHERE id = ANY($1::uuid[])', [runIds]);
  if (pipelineIds.length) await backend.query('DELETE FROM qa_ci_pipelines WHERE id = ANY($1::uuid[])', [pipelineIds]);
});

async function sqlErrorCode(text, params) {
  try {
    await backend.query(text, params);
    return null;
  } catch (error) {
    return error.code;
  }
}

async function createPipeline(overrides = {}) {
  const pipeline = await backend.qaCiRepository.create({ idempotencyKey: `db-test:${crypto.randomUUID()}`, trigger: 'push', mode: 'impacted', headSha: HEAD, ...overrides });
  if (pipeline) pipelineIds.push(pipeline.id);
  return pipeline;
}

test.describe('Database: QA CI/CD pipelines', () => {
  test('DB-CI-01: migration 017 is applied and additive: existing runs keep origin "local"', async () => {
    const { rows: migrations } = await backend.query("SELECT name FROM schema_migrations WHERE name = '017_add_qa_ci_pipelines.sql'");
    expect(migrations).toHaveLength(1);
    const { rows: columns } = await backend.query(
      "SELECT column_name, column_default FROM information_schema.columns WHERE table_name = 'qa_execution_runs' AND column_name IN ('ci_pipeline_id', 'origin') ORDER BY column_name"
    );
    expect(columns.map((c) => c.column_name)).toEqual(['ci_pipeline_id', 'origin']);
    expect(columns.find((c) => c.column_name === 'origin').column_default).toContain('local');
  });

  test('DB-CI-02: keys are generated, and one idempotency key is one pipeline', async () => {
    const first = await createPipeline({ idempotencyKey: `db-test:${crypto.randomUUID()}` });
    expect(first.pipelineKey).toMatch(/^CI-\d{3,}$/);
    expect(first).toMatchObject({ status: 'received', origin: 'local', defectPolicy: 'approval', runIds: [], audit: [] });
    expect(await backend.qaCiRepository.create({ idempotencyKey: first.idempotencyKey, trigger: 'push', mode: 'impacted', headSha: HEAD })).toBeNull();
    expect((await backend.qaCiRepository.findByIdempotencyKey(first.idempotencyKey)).id).toBe(first.id);
  });

  test('DB-CI-03: the database rejects invalid triggers, commits, statuses and unfinished "finished" pipelines', async () => {
    const insert = (columns, values) => sqlErrorCode(`INSERT INTO qa_ci_pipelines (idempotency_key, ${columns}) VALUES ('db-test:${crypto.randomUUID()}', ${values})`);
    expect(await insert('trigger, mode, head_sha', `'deploy', 'impacted', '${HEAD}'`)).toBe('23514');
    expect(await insert('trigger, mode, head_sha', `'push', 'everything', '${HEAD}'`)).toBe('23514');
    expect(await insert('trigger, mode, head_sha', `'push', 'impacted', 'main; drop table x'`)).toBe('23514');
    expect(await insert('trigger, mode, head_sha, base_sha', `'push', 'impacted', '${HEAD}', 'HEAD~1'`)).toBe('23514');
    expect(await insert('trigger, mode, head_sha, status', `'push', 'impacted', '${HEAD}', 'completed'`)).toBe('23514');
    expect(await insert('trigger, mode, head_sha, gate_status', `'push', 'impacted', '${HEAD}', 'MAYBE'`)).toBe('23514');
    expect(await insert('trigger, mode, head_sha, defect_policy', `'push', 'impacted', '${HEAD}', 'always'`)).toBe('23514');
    expect(await insert('trigger, mode, head_sha, stages', `'push', 'impacted', '${HEAD}', '{}'`)).toBe('23514');
    expect(await insert('trigger, mode, head_sha, origin', `'push', 'impacted', '${HEAD}', 'github'`)).toBe('23514');
  });

  test('DB-CI-04: updates, the audit log and finishing', async () => {
    const pipeline = await createPipeline();
    await backend.qaCiRepository.audit(pipeline.id, { actor: 'db-test', action: 'first' });
    await backend.qaCiRepository.audit(pipeline.id, { actor: 'db-test', action: 'second' });
    const finished = await backend.qaCiRepository.update(pipeline.id, { status: 'completed', gateStatus: 'PASSED', finishedAt: new Date().toISOString(), summary: { total: 0 } });
    expect(finished).toMatchObject({ status: 'completed', gateStatus: 'PASSED', summary: { total: 0 } });
    expect(finished.audit.map((a) => a.action)).toEqual(['first', 'second']);
    expect(new Date(finished.updatedAt).getTime()).toBeGreaterThanOrEqual(new Date(pipeline.updatedAt).getTime());
  });

  test('DB-CI-05: an imported run belongs to its pipeline; deleting the pipeline keeps the run', async () => {
    const pipeline = await createPipeline({ origin: 'imported', status: 'completed', finishedAt: new Date().toISOString() });
    const now = new Date().toISOString();
    const run = await backend.qaCiRepository.insertImportedRun(pipeline.id, {
      status: 'passed', executedBy: 'CI pipeline (GitHub Actions)', environment: { name: 'CI runner' }, testCaseIds: [],
      totals: { total: 1, passed: 1, failed: 0, skipped: 0, errors: 0 }, errorMessage: '', createdAt: now, startedAt: now, finishedAt: now, build: {}, scope: {}, testSuite: 'db test',
    });
    runIds.push(run.id);
    expect(run.runKey).toMatch(/^RUN-\d{3,}$/);
    expect(await backend.qaCiRepository.runsOf(pipeline.id)).toEqual([run.id]);
    const { rows: stored } = await backend.query('SELECT origin, ci_pipeline_id FROM qa_execution_runs WHERE id = $1', [run.id]);
    expect(stored[0]).toMatchObject({ origin: 'ci_import', ci_pipeline_id: pipeline.id });
    expect(await sqlErrorCode("UPDATE qa_execution_runs SET origin = 'elsewhere' WHERE id = $1", [run.id])).toBe('23514');

    await backend.query('DELETE FROM qa_ci_pipelines WHERE id = $1', [pipeline.id]);
    const { rows: kept } = await backend.query('SELECT ci_pipeline_id FROM qa_execution_runs WHERE id = $1', [run.id]);
    expect(kept).toEqual([{ ci_pipeline_id: null }]);
  });
});
