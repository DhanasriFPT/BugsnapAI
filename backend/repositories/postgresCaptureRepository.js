// Capture metadata stored in PostgreSQL (replaces the Milestone 3-4 JSON files).
//
// All values are passed as query parameters ($1, $2, …), never pasted into the
// SQL text, which prevents SQL injection.
import { query } from '../db/pool.js';
import { toAppError } from '../db/errors.js';
import { projectSql } from '../analytics/bugDimensions.js';

const COLUMNS = `
  id, status, title, description, expected_result, actual_result,
  page_url, page_title, captured_at, environment, js_errors,
  screenshot_file_name, screenshot_mime_type, screenshot_size_bytes,
  module, created_at, updated_at`;

// Fields that PUT /api/captures/:id may change → their column names.
const UPDATABLE_COLUMNS = {
  title: 'title',
  description: 'description',
  expectedResult: 'expected_result',
  actualResult: 'actual_result',
  status: 'status',
  module: 'module',
};

const iso = (value) => (value instanceof Date ? value.toISOString() : value);

// Database row (snake_case) → API record (same shape the file storage used).
function toRecord(row) {
  return {
    id: row.id,
    status: row.status,
    title: row.title,
    description: row.description,
    expectedResult: row.expected_result,
    actualResult: row.actual_result,
    page: { url: row.page_url, title: row.page_title },
    capturedAt: iso(row.captured_at),
    environment: row.environment,
    jsErrors: row.js_errors,
    // Application module assigned by QA (null = unassigned).
    module: row.module ?? null,
    screenshot: {
      fileName: row.screenshot_file_name,
      mimeType: row.screenshot_mime_type,
      sizeBytes: row.screenshot_size_bytes,
    },
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

async function run(text, params, errorOptions) {
  try {
    return await query(text, params);
  } catch (error) {
    throw toAppError(error, errorOptions);
  }
}

export const postgresCaptureRepository = {
  /**
   * @param {object} record - Must include id. createdAt is optional (used when importing).
   * @throws AppError 409 if the ID or screenshot file name already exists.
   */
  async create(record) {
    const { rows } = await run(
      `INSERT INTO captures (
         id, status, title, description, expected_result, actual_result,
         page_url, page_title, captured_at, environment, js_errors,
         screenshot_file_name, screenshot_mime_type, screenshot_size_bytes,
         created_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14,
                 COALESCE($15::timestamptz, now()), COALESCE($15::timestamptz, now()))
       RETURNING ${COLUMNS}`,
      [
        record.id,
        record.status,
        record.title,
        record.description,
        record.expectedResult,
        record.actualResult,
        record.page.url,
        record.page.title,
        record.capturedAt,
        JSON.stringify(record.environment ?? {}),
        JSON.stringify(record.jsErrors),
        record.screenshot.fileName,
        record.screenshot.mimeType,
        record.screenshot.sizeBytes,
        record.createdAt ?? null,
      ],
      { uniqueMessage: 'A capture with this ID or screenshot already exists.' }
    );
    return toRecord(rows[0]);
  },

  /** @returns {Promise<object | null>} */
  async findById(id) {
    const { rows } = await run(`SELECT ${COLUMNS} FROM captures WHERE id = $1`, [id]);
    return rows[0] ? toRecord(rows[0]) : null;
  },

  /**
   * Lightweight rows for the dashboard list, newest first. Each row also carries its
   * LATEST report's status and severity (one report per capture, so nothing is counted twice),
   * or report: null when the capture has not been analyzed yet.
   */
  async listSummaries() {
    const { rows } = await run(
      `SELECT c.id, c.title, c.status, c.page_url, c.page_title, c.captured_at, c.created_at, c.module,
              ${projectSql('c')} AS project,
              c.environment ->> 'browserName'    AS browser_name,
              c.environment ->> 'browserVersion' AS browser_version,
              jsonb_array_length(c.js_errors -> 'items') AS js_error_count,
              r.status AS report_status, r.severity AS report_severity, r.version AS report_version
         FROM captures c
         LEFT JOIN LATERAL (
                SELECT status, severity, version
                  FROM reports
                 WHERE reports.capture_id = c.id
                 ORDER BY version DESC
                 LIMIT 1
              ) r ON true
        ORDER BY c.created_at DESC, c.id`
    );
    return rows.map((row) => ({
      id: row.id,
      title: row.title,
      status: row.status,
      page: { url: row.page_url, title: row.page_title },
      browser: [row.browser_name, row.browser_version?.split('.')[0]].filter(Boolean).join(' '),
      jsErrorCount: row.js_error_count,
      // Grouping keys shared with Quality Analytics (backend/analytics/bugDimensions.js).
      module: row.module ?? null,
      project: row.project ?? '',
      report: row.report_status
        ? { status: row.report_status, severity: row.report_severity, version: row.report_version }
        : null,
      capturedAt: iso(row.captured_at),
      createdAt: iso(row.created_at),
    }));
  },

  /**
   * @param {object} changes - Only keys of UPDATABLE_COLUMNS are used.
   * @returns {Promise<object | null>} the updated record, or null if not found
   */
  async update(id, changes) {
    const entries = Object.entries(changes).filter(([key]) => key in UPDATABLE_COLUMNS);
    if (entries.length === 0) return this.findById(id);

    // Column names come from our own whitelist; values are parameters.
    const assignments = entries.map(([key], index) => `${UPDATABLE_COLUMNS[key]} = $${index + 2}`);
    const { rows } = await run(
      `UPDATE captures SET ${assignments.join(', ')} WHERE id = $1 RETURNING ${COLUMNS}`,
      [id, ...entries.map(([, value]) => value)]
    );
    return rows[0] ? toRecord(rows[0]) : null;
  },

  /** Sets the status inside a transaction (`client` from withTransaction). */
  async setStatus(client, id, status) {
    try {
      await client.query('UPDATE captures SET status = $2 WHERE id = $1', [id, status]);
    } catch (error) {
      throw toAppError(error);
    }
  },

  /** @returns {Promise<string | null>} the deleted capture's screenshot file name, or null if not found */
  async delete(id) {
    const { rows } = await run('DELETE FROM captures WHERE id = $1 RETURNING screenshot_file_name', [id]);
    return rows[0]?.screenshot_file_name ?? null;
  },
};
