// A small migration runner (no extra library needed).
//
// Each file in db/migrations is run once, in name order, inside a transaction.
// Applied files are recorded in the schema_migrations table. Never edit a
// migration that has already been applied; add a new numbered file instead.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MIGRATIONS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations');
// Any fixed number: makes two migration runs at the same time wait for each other.
const MIGRATION_LOCK_ID = 727_365_001;

async function readMigrationFiles() {
  const names = (await fs.readdir(MIGRATIONS_DIR)).filter((name) => /^\d{3}_[a-z0-9_]+\.sql$/.test(name)).sort();
  return Promise.all(
    names.map(async (name) => {
      const sql = await fs.readFile(path.join(MIGRATIONS_DIR, name), 'utf8');
      return { name, sql, checksum: crypto.createHash('sha256').update(sql).digest('hex') };
    })
  );
}

async function ensureMigrationsTable(client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name        varchar(255) PRIMARY KEY,
      checksum    char(64)     NOT NULL,
      applied_at  timestamptz  NOT NULL DEFAULT now()
    )`);
}

async function appliedMigrations(client) {
  const { rows } = await client.query('SELECT name, checksum FROM schema_migrations');
  return new Map(rows.map((row) => [row.name, row.checksum]));
}

function assertUnchanged(files, applied) {
  for (const file of files) {
    const checksum = applied.get(file.name);
    if (checksum && checksum !== file.checksum) {
      throw new Error(
        `Migration ${file.name} was changed after it was applied. ` +
          'Restore the original file and put the change in a new migration.'
      );
    }
  }
}

/** Applies all pending migrations. @returns {Promise<string[]>} names that were applied */
export async function runMigrations(pool) {
  const files = await readMigrationFiles();
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_ID]);
    await ensureMigrationsTable(client);
    const applied = await appliedMigrations(client);
    assertUnchanged(files, applied);

    const newlyApplied = [];
    for (const file of files.filter((f) => !applied.has(f.name))) {
      try {
        await client.query('BEGIN');
        await client.query(file.sql);
        await client.query('INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)', [file.name, file.checksum]);
        await client.query('COMMIT');
        newlyApplied.push(file.name);
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw new Error(`Migration ${file.name} failed: ${error.message}`);
      }
    }
    return newlyApplied;
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_ID]).catch(() => {});
    client.release();
  }
}

/** @returns {Promise<string[]>} names of migrations not applied yet */
export async function pendingMigrations(pool) {
  const files = await readMigrationFiles();
  const { rows } = await pool.query(
    "SELECT to_regclass('schema_migrations') IS NOT NULL AS exists"
  );
  if (!rows[0].exists) return files.map((f) => f.name);
  const applied = new Set((await pool.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
  return files.filter((f) => !applied.has(f.name)).map((f) => f.name);
}
