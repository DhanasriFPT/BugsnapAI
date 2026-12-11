// Entry point: checks the database, then starts the HTTP server.
import app from './app.js';
import config from './config/env.js';
import { pool, databaseLabel, checkDatabase, closePool } from './db/pool.js';
import { pendingMigrations } from './db/migrator.js';
import { scheduleRecordingRetention } from './services/recordingService.js';
import { recoverCommitTriggers } from './services/qaCommitTriggerService.js';
import { resumeAgentRunsWaitingForAi } from './services/qaAgentService.js';
import { recoverPipelines } from './services/qaCiService.js';

// The API starts even if the database is down, so /api/health can report it.
async function reportDatabaseState() {
  const database = await checkDatabase();
  if (database.status !== 'connected') {
    console.error(`[BugSnap AI] Database ${databaseLabel} is unavailable (${database.reason}).`);
    console.error('[BugSnap AI] Start it with "npm run db:start" and check the DB_* settings in backend/.env.');
    return;
  }
  const pending = await pendingMigrations(pool);
  if (pending.length > 0) {
    console.error(`[BugSnap AI] ${pending.length} database migration(s) pending. Run "npm run db:migrate".`);
    return;
  }
  console.log(`[BugSnap AI] Connected to PostgreSQL ${databaseLabel} (${database.latencyMs} ms).`);
  scheduleRecordingRetention();
  recoverCommitTriggers().catch((error) => console.error(`[BugSnap AI] Could not check commit triggers: ${error.message}`));
  recoverPipelines().catch((error) => console.error(`[BugSnap AI] Could not check CI pipelines: ${error.message}`));
  resumeAgentRunsWaitingForAi().catch((error) => console.error(`[BugSnap AI] Could not check agent runs waiting for the AI quota: ${error.message}`));
}

const server = app.listen(config.port, () => {
  console.log(`[BugSnap AI] Backend running on http://localhost:${config.port} (${config.nodeEnv})`);
  reportDatabaseState().catch((error) => console.error(`[BugSnap AI] Database check failed: ${error.message}`));
});

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(
      `[BugSnap AI] Port ${config.port} is already in use. ` +
        'Stop the other process or change PORT in backend/.env.'
    );
  } else {
    console.error('[BugSnap AI] Failed to start server:', error.message);
  }
  process.exit(1);
});

// Close connections cleanly on Ctrl+C or when the process is stopped.
function shutdown(signal) {
  console.log(`[BugSnap AI] ${signal} received, shutting down.`);
  server.close(() => closePool().finally(() => process.exit(0)));
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
