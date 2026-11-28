// FlowPilot submissions stored in PostgreSQL (one row per report version).
import { query } from '../db/pool.js';
import { toAppError } from '../db/errors.js';

const iso = (value) => (value instanceof Date ? value.toISOString() : value);

async function run(text, params, client) {
  try {
    return await (client ? client.query(text, params) : query(text, params));
  } catch (error) {
    throw toAppError(error);
  }
}

const COLUMNS = `id, capture_id, report_id, report_version, status, tracking_label, attempts,
  flowpilot_project_id, flowpilot_project_key, work_item_id, work_item_key, work_item_url, priority,
  attachment_status, attachment_note, last_error_code, last_error_message, submitted_at, created_at, updated_at`;

function toSubmission(row) {
  return {
    id: row.id,
    captureId: row.capture_id,
    reportId: row.report_id,
    reportVersion: row.report_version,
    status: row.status,
    trackingLabel: row.tracking_label,
    attempts: row.attempts,
    projectKey: row.flowpilot_project_key,
    priority: row.priority,
    workItem: row.work_item_key ? { id: row.work_item_id, key: row.work_item_key, url: row.work_item_url } : null,
    attachment: { status: row.attachment_status, note: row.attachment_note },
    lastError: row.last_error_code ? { code: row.last_error_code, message: row.last_error_message } : null,
    submittedAt: iso(row.submitted_at),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    // Internal (not sent to clients).
    projectId: row.flowpilot_project_id,
  };
}

export const postgresFlowpilotRepository = {
  async findByReportForUpdate(client, reportId) {
    const { rows } = await run(
      `SELECT ${COLUMNS}, updated_at < now() - interval '2 minutes' AS stale
         FROM flowpilot_submissions WHERE report_id = $1 FOR UPDATE`,
      [reportId],
      client
    );
    return rows[0] ? { ...toSubmission(rows[0]), stale: rows[0].stale } : null;
  },

  /** All submissions of a capture, newest report version first. */
  async listByCapture(captureId) {
    const { rows } = await run(
      `SELECT ${COLUMNS} FROM flowpilot_submissions WHERE capture_id = $1 ORDER BY report_version DESC`,
      [captureId]
    );
    return rows.map(toSubmission);
  },

  /** Starts (or restarts) a submission attempt: status "pending". */
  async reserve(client, { captureId, reportId, reportVersion, trackingLabel, projectId, projectKey, priority }) {
    const { rows } = await run(
      `INSERT INTO flowpilot_submissions (capture_id, report_id, report_version, status, tracking_label,
                                          flowpilot_project_id, flowpilot_project_key, priority)
       VALUES ($1, $2, $3, 'pending', $4, $5, $6, $7)
       ON CONFLICT (report_id) DO UPDATE SET
         status = 'pending', attempts = flowpilot_submissions.attempts + 1,
         flowpilot_project_id = EXCLUDED.flowpilot_project_id, flowpilot_project_key = EXCLUDED.flowpilot_project_key,
         priority = EXCLUDED.priority, last_error_code = NULL, last_error_message = NULL
       RETURNING ${COLUMNS}`,
      [captureId, reportId, reportVersion, trackingLabel, projectId, projectKey, priority],
      client
    );
    return toSubmission(rows[0]);
  },

  async markCreated(id, { workItemId, workItemKey, workItemUrl }) {
    const { rows } = await run(
      `UPDATE flowpilot_submissions
          SET status = 'created', work_item_id = $2, work_item_key = $3, work_item_url = $4,
              submitted_at = now(), last_error_code = NULL, last_error_message = NULL
        WHERE id = $1 RETURNING ${COLUMNS}`,
      [id, workItemId, workItemKey, workItemUrl]
    );
    return toSubmission(rows[0]);
  },

  /** status: "failed" (FlowPilot refused) or "unknown" (no clear answer). */
  async markFailed(id, status, { code, message }) {
    const { rows } = await run(
      `UPDATE flowpilot_submissions SET status = $2, last_error_code = $3, last_error_message = $4
        WHERE id = $1 RETURNING ${COLUMNS}`,
      [id, status, String(code).slice(0, 60), String(message).slice(0, 500)]
    );
    return toSubmission(rows[0]);
  },

  async setAttachmentResult(id, status, note) {
    const { rows } = await run(
      `UPDATE flowpilot_submissions SET attachment_status = $2, attachment_note = $3 WHERE id = $1 RETURNING ${COLUMNS}`,
      [id, status, String(note || '').slice(0, 300)]
    );
    return toSubmission(rows[0]);
  },
};
