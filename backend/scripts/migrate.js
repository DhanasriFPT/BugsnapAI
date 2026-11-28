// npm run db:migrate — applies pending database migrations.
import { pool, databaseLabel, closePool } from '../db/pool.js';
import { runMigrations } from '../db/migrator.js';
import { describeDbError } from '../db/errors.js';

try {
  const applied = await runMigrations(pool);
  if (applied.length === 0) {
    console.log(`[BugSnap AI] Database ${databaseLabel} is up to date.`);
  } else {
    for (const name of applied) console.log(`[BugSnap AI] Applied ${name}`);
    console.log(`[BugSnap AI] ${applied.length} migration(s) applied to ${databaseLabel}.`);
  }
} catch (error) {
  console.error(`[BugSnap AI] Migration failed on ${databaseLabel}: ${error.code ? describeDbError(error) : error.message}`);
  process.exitCode = 1;
} finally {
  await closePool();
}
