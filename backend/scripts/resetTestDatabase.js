// npm run db:reset-test — empties a TEST database and its screenshot folder.
// Used by Playwright before the test servers start.
//
// Safety: refuses to run unless DB_NAME ends with "_test", so it can never
// wipe your real bugsnap_ai database.
import fs from 'node:fs/promises';
import path from 'node:path';
import config from '../config/env.js';
import { query, databaseLabel, closePool } from '../db/pool.js';
import { describeDbError } from '../db/errors.js';

if (!config.db.database.endsWith('_test')) {
  console.error(`[BugSnap AI] Refusing to reset "${config.db.database}": only databases ending in "_test" can be reset.`);
  process.exit(1);
}

try {
  await query('TRUNCATE qa_ci_pipelines, qa_commit_triggers, capture_recordings, capture_reproduction_attempts, captures, reports, jira_submissions, jira_connections, jira_oauth_states, flowpilot_submissions, qa_agent_jobs, qa_defects, qa_failure_analyses, qa_execution_results, qa_execution_runs, qa_automation_scripts, qa_test_cases, qa_generation_runs, qa_features');
  await fs.rm(path.join(config.storage.uploadsDir, 'screenshots'), { recursive: true, force: true });
  await fs.rm(path.join(config.storage.uploadsDir, 'recordings'), { recursive: true, force: true });
  console.log(`[BugSnap AI] Reset ${databaseLabel} and its screenshots and recordings.`);
} catch (error) {
  console.error(`[BugSnap AI] Could not reset ${databaseLabel}: ${error.code ? describeDbError(error) : error.message}`);
  process.exitCode = 1;
} finally {
  await closePool();
}
