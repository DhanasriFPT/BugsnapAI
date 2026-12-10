// Metadata of Instant Replay recordings (table capture_recordings). Values are always passed
// as query parameters, never pasted into SQL.
import { query } from '../db/pool.js';
import { toAppError } from '../db/errors.js';

const iso = (value) => (value instanceof Date ? value.toISOString() : value);

function toRecording(row) {
  return {
    id: row.id,
    captureId: row.capture_id,
    fileName: row.file_name,
    mimeType: row.mime_type,
    sizeBytes: row.size_bytes,
    durationMs: row.duration_ms,
    width: row.width,
    height: row.height,
    codec: row.codec,
    recordedFrom: iso(row.recorded_from),
    recordedUntil: iso(row.recorded_until),
    processingStatus: row.processing_status,
    createdBy: row.created_by,
    createdAt: iso(row.created_at),
  };
}

async function run(text, params, errorOptions) {
  try {
    return await query(text, params);
  } catch (error) {
    throw toAppError(error, errorOptions);
  }
}

export const postgresRecordingRepository = {
  /** @throws AppError 409 when the capture already has a recording. */
  async create(record) {
    const { rows } = await run(
      `INSERT INTO capture_recordings
         (id, capture_id, file_name, mime_type, size_bytes, duration_ms, width, height, codec, recorded_from, recorded_until, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       RETURNING *`,
      [
        record.id,
        record.captureId,
        record.fileName,
        record.mimeType,
        record.sizeBytes,
        record.durationMs,
        record.width,
        record.height,
        record.codec,
        record.recordedFrom,
        record.recordedUntil,
        record.createdBy,
      ],
      { uniqueMessage: 'This bug already has a screen recording. Delete it first to attach another one.' }
    );
    return toRecording(rows[0]);
  },

  async findByCaptureId(captureId) {
    const { rows } = await run('SELECT * FROM capture_recordings WHERE capture_id = $1', [captureId]);
    return rows[0] ? toRecording(rows[0]) : null;
  },

  /** @returns {Promise<string | null>} the deleted recording's file name */
  async deleteByCaptureId(captureId) {
    const { rows } = await run('DELETE FROM capture_recordings WHERE capture_id = $1 RETURNING file_name', [captureId]);
    return rows[0]?.file_name ?? null;
  },

  /** Recordings created before `before` (for the retention policy). */
  async listCreatedBefore(before) {
    const { rows } = await run('SELECT * FROM capture_recordings WHERE created_at < $1 ORDER BY created_at', [before]);
    return rows.map(toRecording);
  },

  async countAll() {
    const { rows } = await run('SELECT count(*)::int AS count FROM capture_recordings');
    return rows[0].count;
  },
};
