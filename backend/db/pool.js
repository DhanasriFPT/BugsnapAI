// One shared connection pool for the whole backend.
// A pool keeps a few database connections open and reuses them, which is much
// faster than opening a new connection for every request.
import pg from 'pg';
import config from '../config/env.js';
import { describeDbError } from './errors.js';

const { db } = config;

export const pool = new pg.Pool({
  host: db.host,
  port: db.port,
  database: db.database,
  user: db.user,
  password: db.password,
  ssl: db.ssl ? { rejectUnauthorized: true } : false,
  max: db.poolMax,
  connectionTimeoutMillis: db.connectionTimeoutMs,
  idleTimeoutMillis: 30_000,
  application_name: 'bugsnap-ai-backend',
});

// An idle connection can break (e.g. the database restarts). Log it instead of crashing.
pool.on('error', (error) => {
  console.error(`[BugSnap AI] Idle database connection error: ${describeDbError(error)}`);
});

/** Safe description of where we connect (never includes the password). */
export const databaseLabel = `${db.user}@${db.host}:${db.port}/${db.database}`;

/** Runs a parameterised query. Always pass values as `params`, never inside `text`. */
export function query(text, params) {
  return pool.query(text, params);
}

/** Runs `work(client)` inside a transaction: all statements succeed, or none do. */
export async function withTransaction(work) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

/** @returns {Promise<{ status: 'connected' | 'unavailable', latencyMs?: number, reason?: string }>} */
export async function checkDatabase() {
  const startedAt = Date.now();
  try {
    await pool.query('SELECT 1');
    return { status: 'connected', latencyMs: Date.now() - startedAt };
  } catch (error) {
    return { status: 'unavailable', reason: describeDbError(error) };
  }
}

export function closePool() {
  return pool.end();
}
