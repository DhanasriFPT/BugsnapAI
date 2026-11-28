// AI reports stored in PostgreSQL. Values are always passed as parameters.
import { query } from '../db/pool.js';
import { toAppError } from '../db/errors.js';

const COLUMNS = `id, capture_id, version, status, source, ai_model, severity, priority, content,
  review, revision, analysis_meta, reviewed_at, approved_at, created_at, updated_at`;

const iso = (value) => (value instanceof Date ? value.toISOString() : value);

function toReport(row) {
  return {
    id: row.id,
    captureId: row.capture_id,
    version: row.version,
    status: row.status,
    source: row.source,
    model: row.ai_model,
    severity: row.severity,
    priority: row.priority,
    // The original AI draft: never changed after it is saved (database trigger).
    report: row.content,
    // The QA engineer's edited version (null until it is first saved).
    review: row.review,
    revision: row.revision,
    meta: row.analysis_meta,
    reviewedAt: iso(row.reviewed_at),
    approvedAt: iso(row.approved_at),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

export const postgresReportRepository = {
  /**
   * Saves a new draft AI report as the next version for the capture.
   * Must run inside a transaction (`client` from withTransaction).
   */
  async createDraft(client, { captureId, model, severity, content, meta }) {
    try {
      const { rows } = await client.query(
        `INSERT INTO reports (capture_id, version, status, source, ai_model, severity, content, analysis_meta)
         VALUES ($1,
                 (SELECT COALESCE(MAX(version), 0) + 1 FROM reports WHERE capture_id = $1),
                 'draft', 'ai', $2, $3, $4, $5)
         RETURNING ${COLUMNS}`,
        [captureId, model, severity, JSON.stringify(content), JSON.stringify(meta)]
      );
      return toReport(rows[0]);
    } catch (error) {
      throw toAppError(error, { uniqueMessage: 'Another report version was saved at the same time. Please try again.' });
    }
  },

  /** @returns {Promise<object | null>} the newest report of a capture */
  async findLatestByCapture(captureId) {
    try {
      const { rows } = await query(
        `SELECT ${COLUMNS} FROM reports WHERE capture_id = $1 ORDER BY version DESC LIMIT 1`,
        [captureId]
      );
      return rows[0] ? toReport(rows[0]) : null;
    } catch (error) {
      throw toAppError(error);
    }
  },

  /**
   * The newest report of a capture, locked until the transaction ends, so a save
   * and an approval of the same report can't interleave.
   */
  async findLatestByCaptureForUpdate(client, captureId) {
    try {
      const { rows } = await client.query(
        `SELECT ${COLUMNS} FROM reports WHERE capture_id = $1 ORDER BY version DESC LIMIT 1 FOR UPDATE`,
        [captureId]
      );
      return rows[0] ? toReport(rows[0]) : null;
    } catch (error) {
      throw toAppError(error);
    }
  },

  /** Saves the reviewer's version. Only the review columns change; the AI draft is kept. */
  async saveReview(client, id, { review, severity, priority }) {
    return updateOne(
      client,
      `UPDATE reports
          SET review = $2, severity = $3, priority = $4, status = 'reviewed',
              reviewed_at = now(), revision = revision + 1
        WHERE id = $1 RETURNING ${COLUMNS}`,
      [id, JSON.stringify(review), severity || null, priority || null]
    );
  },

  async approve(client, id) {
    return updateOne(
      client,
      `UPDATE reports SET status = 'approved', approved_at = now(), revision = revision + 1
        WHERE id = $1 RETURNING ${COLUMNS}`,
      [id]
    );
  },

  /** Approved → reviewed, so the report can be edited again. */
  async reopen(client, id) {
    return updateOne(
      client,
      `UPDATE reports SET status = 'reviewed', approved_at = NULL, revision = revision + 1
        WHERE id = $1 RETURNING ${COLUMNS}`,
      [id]
    );
  },
};

async function updateOne(client, text, params) {
  try {
    const { rows } = await client.query(text, params);
    return rows[0] ? toReport(rows[0]) : null;
  } catch (error) {
    throw toAppError(error);
  }
}
