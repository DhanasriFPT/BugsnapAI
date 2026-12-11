// Bug reproduction attempts (capture_reproduction_attempts). Values are always query parameters.
import { query } from '../db/pool.js';
import { toAppError } from '../db/errors.js';

const COLUMNS = 'id, capture_id, outcome, method, attempted_by, attempted_at, notes, created_at, updated_at';
const UPDATABLE = { outcome: 'outcome', method: 'method', attemptedBy: 'attempted_by', attemptedAt: 'attempted_at', notes: 'notes' };

const iso = (value) => (value instanceof Date ? value.toISOString() : value);

function toRecord(row) {
  return {
    id: row.id,
    captureId: row.capture_id,
    outcome: row.outcome,
    method: row.method,
    attemptedBy: row.attempted_by,
    attemptedAt: iso(row.attempted_at),
    notes: row.notes,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

async function run(text, params) {
  try {
    return await query(text, params);
  } catch (error) {
    throw toAppError(error);
  }
}

export const postgresReproductionRepository = {
  /** A bug's attempts, newest first. */
  async listByCapture(captureId) {
    const { rows } = await run(
      `SELECT ${COLUMNS} FROM capture_reproduction_attempts WHERE capture_id = $1 ORDER BY attempted_at DESC, created_at DESC`,
      [captureId]
    );
    return rows.map(toRecord);
  },

  async create(captureId, attempt) {
    const { rows } = await run(
      `INSERT INTO capture_reproduction_attempts (capture_id, outcome, method, attempted_by, attempted_at, notes)
       VALUES ($1, $2, $3, $4, COALESCE($5::timestamptz, now()), $6)
       RETURNING ${COLUMNS}`,
      [captureId, attempt.outcome, attempt.method, attempt.attemptedBy, attempt.attemptedAt ?? null, attempt.notes]
    );
    return toRecord(rows[0]);
  },

  /** @returns {Promise<object | null>} null when the attempt does not exist for this bug */
  async update(captureId, id, changes) {
    const entries = Object.entries(changes).filter(([key]) => key in UPDATABLE);
    const assignments = entries.map(([key], i) => `${UPDATABLE[key]} = $${i + 3}`);
    const { rows } = await run(
      `UPDATE capture_reproduction_attempts SET ${assignments.join(', ')}
        WHERE capture_id = $1 AND id = $2 RETURNING ${COLUMNS}`,
      [captureId, id, ...entries.map(([, value]) => value)]
    );
    return rows[0] ? toRecord(rows[0]) : null;
  },

  /** @returns {Promise<boolean>} whether an attempt was deleted */
  async delete(captureId, id) {
    const { rowCount } = await run('DELETE FROM capture_reproduction_attempts WHERE capture_id = $1 AND id = $2', [captureId, id]);
    return rowCount > 0;
  },
};
