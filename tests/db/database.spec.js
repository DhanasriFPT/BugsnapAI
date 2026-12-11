// Database connection, schema, constraints and duplicate IDs.
import crypto from 'node:crypto';
import { test, expect } from '@playwright/test';
import { loadBackend, buildRecord } from './helpers.js';

let backend;
const createdIds = [];

test.beforeAll(async () => {
  backend = await loadBackend();
});

test.afterAll(async () => {
  if (createdIds.length) await backend.query('DELETE FROM captures WHERE id = ANY($1::uuid[])', [createdIds]);
  // The pool is shared by all db test files in this worker; it closes when the worker exits.
});

async function createRecord(overrides) {
  const record = buildRecord(overrides);
  const saved = await backend.captureRepository.create(record);
  createdIds.push(saved.id);
  return saved;
}

// Runs raw SQL and returns the PostgreSQL error code it fails with.
async function sqlErrorCode(text, params) {
  try {
    await backend.query(text, params);
    return null;
  } catch (error) {
    return error.code;
  }
}

test.describe('Database', () => {
  test('DB-01: connects, and the migrations have been applied', async () => {
    expect(await backend.checkDatabase()).toMatchObject({ status: 'connected' });

    const { rows: migrations } = await backend.query('SELECT name FROM schema_migrations ORDER BY name');
    expect(migrations.map((r) => r.name)).toContain('001_create_captures_and_reports.sql');
    expect(migrations.map((r) => r.name)).toContain('012_add_capture_recordings.sql');

    const { rows: tables } = await backend.query(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name"
    );
    expect(tables.map((r) => r.table_name)).toEqual([
      'capture_recordings', 'capture_reproduction_attempts', 'captures', 'flowpilot_submissions', 'jira_connections', 'jira_oauth_states', 'jira_submissions', 'qa_agent_jobs', 'qa_automation_scripts', 'qa_ci_pipelines', 'qa_commit_triggers', 'qa_defects', 'qa_execution_results', 'qa_execution_runs', 'qa_failure_analyses', 'qa_features', 'qa_generation_runs', 'qa_test_cases', 'reports', 'schema_migrations',
    ]);
  });

  test('DB-02: indexes and constraints exist', async () => {
    const { rows: indexes } = await backend.query("SELECT indexname FROM pg_indexes WHERE tablename IN ('captures', 'reports')");
    const indexNames = indexes.map((r) => r.indexname);
    for (const name of ['captures_pkey', 'captures_created_at_idx', 'captures_status_created_at_idx',
      'captures_screenshot_file_name_unique', 'reports_pkey', 'reports_capture_version_unique', 'reports_status_idx']) {
      expect(indexNames, name).toContain(name);
    }

    const { rows: constraints } = await backend.query(
      "SELECT conname FROM pg_constraint WHERE conrelid IN ('captures'::regclass, 'reports'::regclass)"
    );
    const constraintNames = constraints.map((r) => r.conname);
    for (const name of ['captures_status_check', 'captures_page_url_http', 'captures_screenshot_file_name_safe',
      'reports_capture_id_fkey', 'reports_severity_check', 'reports_approved_at_check']) {
      expect(constraintNames, name).toContain(name);
    }
  });

  test('DB-03: create, read, update and delete through the repository', async () => {
    const saved = await createRecord({ title: 'Repository round trip' });
    expect(saved).toMatchObject({ title: 'Repository round trip', status: 'draft' });
    expect(saved.createdAt).toBe(saved.updatedAt);

    expect(await backend.captureRepository.findById(saved.id)).toEqual(saved);

    const updated = await backend.captureRepository.update(saved.id, { status: 'approved', title: 'Edited' });
    expect(updated).toMatchObject({ status: 'approved', title: 'Edited' });
    // The trigger moved updated_at forward; created_at did not change.
    expect(updated.createdAt).toBe(saved.createdAt);
    expect(Date.parse(updated.updatedAt)).toBeGreaterThan(Date.parse(saved.updatedAt));

    expect(await backend.captureRepository.delete(saved.id)).toBe(saved.screenshot.fileName);
    expect(await backend.captureRepository.findById(saved.id)).toBeNull();
    expect(await backend.captureRepository.delete(saved.id)).toBeNull();
  });

  test('DB-04: duplicate capture IDs are rejected with 409', async () => {
    const original = await createRecord();

    const duplicate = buildRecord({ id: original.id }); // same ID, different screenshot name
    duplicate.screenshot.fileName = `${crypto.randomUUID()}.png`;
    const error = await backend.captureRepository.create(duplicate).catch((e) => e);

    expect(error).toBeInstanceOf(backend.AppError);
    expect(error.statusCode).toBe(409);
    expect(error.message).toBe('A capture with this ID or screenshot already exists.');
    // The original is unchanged.
    expect((await backend.captureRepository.findById(original.id)).title).toBe(original.title);
  });

  test('DB-05: two captures cannot share a screenshot file', async () => {
    const original = await createRecord();
    const other = buildRecord({ screenshot: { ...original.screenshot } });

    const error = await backend.captureRepository.create(other).catch((e) => e);

    expect(error.statusCode).toBe(409);
  });

  test('DB-06: the database itself rejects invalid data', async () => {
    const insert = (overrides) => {
      const r = buildRecord(overrides);
      return sqlErrorCode(
        `INSERT INTO captures (id, status, title, description, page_url, captured_at,
           screenshot_file_name, screenshot_mime_type, screenshot_size_bytes)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [r.id, r.status, r.title, r.description, r.page.url, r.capturedAt, r.screenshot.fileName, r.screenshot.mimeType, r.screenshot.sizeBytes]
      );
    };
    const CHECK_VIOLATION = '23514';

    expect(await insert({ status: 'closed' })).toBe(CHECK_VIOLATION);
    expect(await insert({ title: '   ' })).toBe(CHECK_VIOLATION);
    expect(await insert({ page: { url: 'javascript:alert(1)', title: '' } })).toBe(CHECK_VIOLATION);
    expect(await insert({ screenshot: { fileName: '../../evil.png', mimeType: 'image/png', sizeBytes: 1 } })).toBe(CHECK_VIOLATION);
    expect(await insert({ screenshot: { fileName: `${crypto.randomUUID()}.png`, mimeType: 'text/html', sizeBytes: 1 } })).toBe(CHECK_VIOLATION);
    expect(await insert({ title: 'x'.repeat(151) })).toBe('22001'); // value too long
  });

  test('DB-07: reports belong to a capture and are deleted with it', async () => {
    const capture = await createRecord();
    await backend.query("INSERT INTO reports (capture_id, content, severity) VALUES ($1, '{\"summary\": \"x\"}', 'high')", [capture.id]);

    // Same capture + version twice is not allowed.
    expect(await sqlErrorCode('INSERT INTO reports (capture_id) VALUES ($1)', [capture.id])).toBe('23505');
    // An approved report needs an approval time.
    expect(await sqlErrorCode("INSERT INTO reports (capture_id, version, status) VALUES ($1, 2, 'approved')", [capture.id])).toBe('23514');
    // A report must point at an existing capture.
    expect(await sqlErrorCode('INSERT INTO reports (capture_id) VALUES ($1)', [crypto.randomUUID()])).toBe('23503');

    await backend.captureRepository.delete(capture.id);
    const { rows } = await backend.query('SELECT count(*)::int AS n FROM reports WHERE capture_id = $1', [capture.id]);
    expect(rows[0].n).toBe(0);
  });

  test('DB-14: the original AI draft of a report can never be changed (Milestone 7)', async () => {
    const capture = await createRecord();
    const { rows } = await backend.query(
      "INSERT INTO reports (capture_id, content, analysis_meta, ai_model) VALUES ($1, '{\"title\": \"AI title\"}', '{\"promptVersion\": \"v1\"}', 'model-a') RETURNING id",
      [capture.id]
    );
    const id = rows[0].id;

    for (const change of [
      "content = '{\"title\": \"Edited\"}'",
      "analysis_meta = '{}'",
      "ai_model = 'model-b'",
      'version = 5',
    ]) {
      expect(await sqlErrorCode(`UPDATE reports SET ${change} WHERE id = $1`, [id]), change).toBe('23514');
    }

    // The review columns can change.
    await backend.query(
      "UPDATE reports SET review = '{\"title\": \"Reviewed\"}', status = 'reviewed', reviewed_at = now(), priority = 'high' WHERE id = $1",
      [id]
    );
    const { rows: after } = await backend.query('SELECT content, review, status FROM reports WHERE id = $1', [id]);
    expect(after[0]).toEqual({ content: { title: 'AI title' }, review: { title: 'Reviewed' }, status: 'reviewed' });
  });

  test('DB-15: review status rules are enforced by the database', async () => {
    const capture = await createRecord();
    const insert = (columns, values) =>
      sqlErrorCode(`INSERT INTO reports (capture_id, version, ${columns}) VALUES ($1, ${values})`, [capture.id]);

    expect(await insert('status', "1, 'closed'")).toBe('23514'); // unknown status
    expect(await insert('status', "2, 'reviewed'")).toBe('23514'); // reviewed without a review
    expect(await insert('status, review, reviewed_at, approved_at', "3, 'approved', '{}', now(), now()")).toBe('23514'); // approved without priority
    expect(await insert('priority', "4, 'p1'")).toBe('23514'); // unknown priority
    expect(await insert('review', "5, '[]'")).toBe('23514'); // review must be an object
    expect(await insert('status, review, reviewed_at, approved_at, priority', "6, 'approved', '{}', now(), now(), 'high'")).toBeNull();
  });

  test('DB-16: an agent run left working by a stopped backend becomes interrupted and can be resumed', async () => {
    const repo = backend.qaAgentJobRepository;
    const stages = [
      { key: 'analyze', label: 'Analyse', status: 'done', attempts: 1 },
      { key: 'execute', label: 'Execute', status: 'running', attempts: 1 },
      { key: 'report', label: 'Report', status: 'pending', attempts: 0 },
    ];
    const job = await repo.create({ featureId: null, stages, options: { generate: 'if-none' } });
    try {
      expect(job).toMatchObject({ status: 'running', currentStage: 'analyze', finishedAt: null });
      expect(job.jobKey).toMatch(new RegExp('^AGENT-[0-9]+$'));
      // Other jobs belong to tests running in parallel: leave them alone. Every existing job, whatever its
      // status: a job waiting now may be running by the time interruptStale() looks.
      const { rows } = await backend.query('SELECT id FROM qa_agent_jobs WHERE id <> $1', [job.id]);
      await repo.interruptStale(rows.map((r) => r.id));
      const stopped = await repo.find(job.id);
      expect(stopped.status).toBe('interrupted');
      expect(stopped.errorMessage).toContain('Resume it');
      expect(stopped.stages.map((s) => s.status)).toEqual(['done', 'failed', 'pending']);
      expect(stopped.stages[1].message).toContain('Interrupted');

      // Finished jobs need a finish time; unknown statuses are rejected.
      expect(await sqlErrorCode("UPDATE qa_agent_jobs SET status = 'completed', finished_at = NULL WHERE id = $1", [job.id])).toBe('23514');
      expect(await sqlErrorCode("UPDATE qa_agent_jobs SET status = 'paused' WHERE id = $1", [job.id])).toBe('23514');
      stopped.status = 'completed';
      await repo.save(stopped);
      expect((await repo.find(job.id)).finishedAt).not.toBeNull();
    } finally {
      await backend.query('DELETE FROM qa_agent_jobs WHERE id = $1', [job.id]);
    }
  });

  test('DB-17: IDs past 999 are not cut back to 3 digits (FEAT-1000 is not FEAT-100)', async () => {
    // Every QA key pads to at least 3 digits and never cuts (lpad alone turned 1000 into "100").
    const { rows: columns } = await backend.query(
      `SELECT table_name, generation_expression FROM information_schema.columns
        WHERE column_name IN ('feature_key', 'run_key', 'job_key', 'trigger_key') AND is_generated = 'ALWAYS'`
    );
    expect(columns.map((c) => c.table_name).sort()).toEqual(['qa_agent_jobs', 'qa_commit_triggers', 'qa_execution_runs', 'qa_features']);
    for (const column of columns) expect(column.generation_expression, column.table_name).toContain('GREATEST(3, length');

    // Numbers far above what parallel tests use, so they cannot collide.
    const seq = 9_000_000 + crypto.randomInt(900_000);
    const { rows } = await backend.query(
      "INSERT INTO qa_features (seq, name) OVERRIDING SYSTEM VALUE VALUES ($1, 'DB-17 key'), ($2, 'DB-17 key') RETURNING feature_key",
      [seq, seq + 1]
    );
    try {
      expect(rows.map((r) => r.feature_key)).toEqual([`FEAT-${seq}`, `FEAT-${seq + 1}`]);
      const { rows: small } = await backend.query("SELECT 'FEAT-' || lpad(s::text, greatest(3, length(s::text)), '0') AS key FROM (VALUES (7), (999), (1000)) v(s)");
      expect(small.map((r) => r.key)).toEqual(['FEAT-007', 'FEAT-999', 'FEAT-1000']);
    } finally {
      await backend.query("DELETE FROM qa_features WHERE name = 'DB-17 key'");
    }
  });

  test('DB-18: fully automatic agent runs that continue by themselves are found again after a restart', async () => {
    const repo = backend.qaAgentJobRepository;
    const stages = [{ key: 'infer', label: 'Infer', status: 'waiting', attempts: 1, aiQuotaWaits: 1 }];
    const job = await repo.create({ featureId: null, stages, options: { autonomous: true } });
    const other = await repo.create({ featureId: null, stages, options: {} });
    // Created queued: never 'running', so it cannot count as the working agent run.
    const now = new Date().toISOString();
    const queued = await repo.create({
      featureId: null,
      stages,
      options: { autonomous: true },
      status: 'waiting',
      waitingFor: { stage: 'infer', reason: 'queued', resumeAt: now, since: now },
    });
    try {
      expect(queued.status).toBe('waiting');
      const resumeAt = new Date(Date.now() + 60_000).toISOString();
      await repo.save({ ...job, status: 'waiting', waitingFor: { stage: 'infer', reason: 'ai_quota', resumeAt, since: resumeAt } });
      // A run waiting for a person is not one of them.
      await repo.save({ ...other, status: 'waiting', waitingFor: { stage: 'approve', drafts: [] } });
      const found = await repo.waitingToResume();
      const ids = found.map((j) => j.id);
      expect(ids).toContain(job.id);
      expect(ids).toContain(queued.id);
      expect(ids).not.toContain(other.id);
      expect(ids.indexOf(job.id)).toBeLessThan(ids.indexOf(queued.id)); // oldest first
      expect(found.find((j) => j.id === job.id).waitingFor).toMatchObject({ reason: 'ai_quota', resumeAt });
    } finally {
      await backend.query('DELETE FROM qa_agent_jobs WHERE id = ANY($1::uuid[])', [[job.id, other.id, queued.id]]);
    }
  });

  test('DB-19: fully automatic runs interrupted by a backend stop are found, recent ones only', async () => {
    const repo = backend.qaAgentJobRepository;
    const stages = [{ key: 'infer', label: 'Infer', status: 'failed', attempts: 1 }];
    const recent = await repo.create({ featureId: null, stages, options: { autonomous: true } });
    const old = await repo.create({ featureId: null, stages, options: { autonomous: true } });
    const manual = await repo.create({ featureId: null, stages, options: {} });
    const ids = [recent.id, old.id, manual.id];
    try {
      await backend.query("UPDATE qa_agent_jobs SET status = 'interrupted' WHERE id = ANY($1::uuid[])", [ids]);
      await backend.query("UPDATE qa_agent_jobs SET updated_at = now() - interval '2 days' WHERE id = $1", [old.id]);
      const found = (await repo.interruptedAutonomous(25 * 3600_000)).map((j) => j.id);
      expect(found).toContain(recent.id);
      expect(found).not.toContain(old.id); // interrupted too long ago: left as it is
      expect(found).not.toContain(manual.id); // a person continues runs that are not fully automatic
    } finally {
      await backend.query('DELETE FROM qa_agent_jobs WHERE id = ANY($1::uuid[])', [ids]);
    }
  });
});
