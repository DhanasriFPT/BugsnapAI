// Jira connection, OAuth states and submissions stored in PostgreSQL.
// Tokens arrive here already encrypted; this file never sees a plain token.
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

const CONNECTION_COLUMNS = `status, cloud_id, site_url, site_name, account_id, account_name, scopes,
  access_token_encrypted, refresh_token_encrypted, access_token_expires_at, connected_at, refreshed_at, last_error`;

function toConnection(row) {
  return {
    status: row.status,
    cloudId: row.cloud_id,
    siteUrl: row.site_url,
    siteName: row.site_name,
    accountId: row.account_id,
    accountName: row.account_name,
    scopes: row.scopes,
    accessTokenEncrypted: row.access_token_encrypted,
    refreshTokenEncrypted: row.refresh_token_encrypted,
    accessTokenExpiresAt: iso(row.access_token_expires_at),
    connectedAt: iso(row.connected_at),
    refreshedAt: iso(row.refreshed_at),
    lastError: row.last_error,
  };
}

const SUBMISSION_COLUMNS = `id, capture_id, report_id, report_version, status, tracking_label, attempts,
  jira_cloud_id, jira_project_key, jira_issue_type_id, jira_issue_id, jira_issue_key, jira_issue_url,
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
    projectKey: row.jira_project_key,
    issueTypeId: row.jira_issue_type_id,
    issue: row.jira_issue_key
      ? { id: row.jira_issue_id, key: row.jira_issue_key, url: row.jira_issue_url }
      : null,
    attachment: { status: row.attachment_status, note: row.attachment_note },
    lastError: row.last_error_code ? { code: row.last_error_code, message: row.last_error_message } : null,
    submittedAt: iso(row.submitted_at),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    // Internal (not sent to clients): which Jira site the issue belongs to.
    cloudId: row.jira_cloud_id,
  };
}

export const postgresJiraRepository = {
  // ---- connection -------------------------------------------------------------

  /** @returns {Promise<object | null>} */
  async getConnection(client) {
    const { rows } = await run(`SELECT ${CONNECTION_COLUMNS} FROM jira_connections WHERE id = 1`, [], client);
    return rows[0] ? toConnection(rows[0]) : null;
  },

  /** Locks the connection row until the transaction ends (token refresh). */
  async getConnectionForUpdate(client) {
    const { rows } = await run(`SELECT ${CONNECTION_COLUMNS} FROM jira_connections WHERE id = 1 FOR UPDATE`, [], client);
    return rows[0] ? toConnection(rows[0]) : null;
  },

  /** Creates or replaces the connection (a new "Connect Jira"). */
  async saveConnection(c) {
    await run(
      `INSERT INTO jira_connections (id, status, cloud_id, site_url, site_name, account_id, account_name, scopes,
                                     access_token_encrypted, refresh_token_encrypted, access_token_expires_at,
                                     connected_at, refreshed_at, last_error)
       VALUES (1, 'active', $1, $2, $3, $4, $5, $6, $7, $8, $9, now(), NULL, NULL)
       ON CONFLICT (id) DO UPDATE SET
         status = 'active', cloud_id = EXCLUDED.cloud_id, site_url = EXCLUDED.site_url, site_name = EXCLUDED.site_name,
         account_id = EXCLUDED.account_id, account_name = EXCLUDED.account_name, scopes = EXCLUDED.scopes,
         access_token_encrypted = EXCLUDED.access_token_encrypted,
         refresh_token_encrypted = EXCLUDED.refresh_token_encrypted,
         access_token_expires_at = EXCLUDED.access_token_expires_at,
         connected_at = now(), refreshed_at = NULL, last_error = NULL`,
      [c.cloudId, c.siteUrl, c.siteName, c.accountId, c.accountName, c.scopes,
        c.accessTokenEncrypted, c.refreshTokenEncrypted, c.accessTokenExpiresAt]
    );
  },

  async updateTokens(client, { accessTokenEncrypted, refreshTokenEncrypted, accessTokenExpiresAt, scopes }) {
    await run(
      `UPDATE jira_connections
          SET access_token_encrypted = $1, refresh_token_encrypted = $2, access_token_expires_at = $3,
              scopes = COALESCE(NULLIF($4, ''), scopes), refreshed_at = now(), status = 'active', last_error = NULL
        WHERE id = 1`,
      [accessTokenEncrypted, refreshTokenEncrypted, accessTokenExpiresAt, scopes || ''],
      client
    );
  },

  /** Authorization expired or was revoked: the tokens are deleted and the user must reconnect. */
  async markReauthRequired(reason, client) {
    await run(
      `UPDATE jira_connections
          SET status = 'reauth_required', access_token_encrypted = NULL, refresh_token_encrypted = NULL,
              access_token_expires_at = NULL, last_error = $1
        WHERE id = 1`,
      [String(reason).slice(0, 60)],
      client
    );
  },

  /** @returns {Promise<boolean>} whether a connection existed */
  async deleteConnection() {
    const { rowCount } = await run('DELETE FROM jira_connections WHERE id = 1', []);
    return rowCount > 0;
  },

  // ---- OAuth states -----------------------------------------------------------

  async saveOAuthState(stateHash, returnTo, ttlSeconds) {
    // Old, expired attempts are cleaned up on the way.
    await run('DELETE FROM jira_oauth_states WHERE expires_at < now()', []);
    await run(
      `INSERT INTO jira_oauth_states (state_hash, return_to, expires_at)
       VALUES ($1, $2, now() + make_interval(secs => $3))`,
      [stateHash, returnTo, ttlSeconds]
    );
  },

  /**
   * Deletes the state (single use) and returns it if it existed and had not expired.
   * @returns {Promise<{ returnTo: string } | null>}
   */
  async consumeOAuthState(stateHash) {
    const { rows } = await run(
      'DELETE FROM jira_oauth_states WHERE state_hash = $1 RETURNING return_to, expires_at > now() AS valid',
      [stateHash]
    );
    return rows[0]?.valid ? { returnTo: rows[0].return_to } : null;
  },

  // ---- submissions ------------------------------------------------------------

  async findSubmissionByReport(reportId, client) {
    const { rows } = await run(`SELECT ${SUBMISSION_COLUMNS} FROM jira_submissions WHERE report_id = $1`, [reportId], client);
    return rows[0] ? toSubmission(rows[0]) : null;
  },

  async findSubmissionByReportForUpdate(client, reportId) {
    const { rows } = await run(
      `SELECT ${SUBMISSION_COLUMNS}, updated_at < now() - interval '2 minutes' AS stale
         FROM jira_submissions WHERE report_id = $1 FOR UPDATE`,
      [reportId],
      client
    );
    return rows[0] ? { ...toSubmission(rows[0]), stale: rows[0].stale } : null;
  },

  /** All submissions of a capture (newest report version first). */
  async listSubmissionsByCapture(captureId) {
    const { rows } = await run(
      `SELECT ${SUBMISSION_COLUMNS} FROM jira_submissions WHERE capture_id = $1 ORDER BY report_version DESC`,
      [captureId]
    );
    return rows.map(toSubmission);
  },

  /** Starts (or restarts) a submission attempt: status "pending". */
  async reserveSubmission(client, { captureId, reportId, reportVersion, trackingLabel, cloudId, projectKey, issueTypeId }) {
    const { rows } = await run(
      `INSERT INTO jira_submissions (capture_id, report_id, report_version, status, tracking_label,
                                     jira_cloud_id, jira_project_key, jira_issue_type_id)
       VALUES ($1, $2, $3, 'pending', $4, $5, $6, $7)
       ON CONFLICT (report_id) DO UPDATE SET
         status = 'pending', attempts = jira_submissions.attempts + 1,
         jira_cloud_id = EXCLUDED.jira_cloud_id, jira_project_key = EXCLUDED.jira_project_key,
         jira_issue_type_id = EXCLUDED.jira_issue_type_id, last_error_code = NULL, last_error_message = NULL
       RETURNING ${SUBMISSION_COLUMNS}`,
      [captureId, reportId, reportVersion, trackingLabel, cloudId, projectKey, issueTypeId],
      client
    );
    return toSubmission(rows[0]);
  },

  async markCreated(id, { issueId, issueKey, issueUrl }) {
    const { rows } = await run(
      `UPDATE jira_submissions
          SET status = 'created', jira_issue_id = $2, jira_issue_key = $3, jira_issue_url = $4,
              submitted_at = now(), last_error_code = NULL, last_error_message = NULL
        WHERE id = $1 RETURNING ${SUBMISSION_COLUMNS}`,
      [id, issueId, issueKey, issueUrl]
    );
    return toSubmission(rows[0]);
  },

  /** status: "failed" (Jira refused) or "unknown" (no clear answer). */
  async markFailed(id, status, { code, message }) {
    const { rows } = await run(
      `UPDATE jira_submissions SET status = $2, last_error_code = $3, last_error_message = $4
        WHERE id = $1 RETURNING ${SUBMISSION_COLUMNS}`,
      [id, status, String(code).slice(0, 60), String(message).slice(0, 500)]
    );
    return toSubmission(rows[0]);
  },

  async setAttachmentResult(id, status, note) {
    const { rows } = await run(
      `UPDATE jira_submissions SET attachment_status = $2, attachment_note = $3 WHERE id = $1 RETURNING ${SUBMISSION_COLUMNS}`,
      [id, status, String(note || '').slice(0, 300)]
    );
    return toSubmission(rows[0]);
  },
};
