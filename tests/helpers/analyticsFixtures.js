// Controlled fixtures for Quality Analytics tests. They write ONLY to a test database (through the
// `query` function given by tests/db/helpers.js → loadBackend, connected to bugsnap_ai_test).
//
// Every fixture set uses its own made-up website host (= analytics "project"), e.g.
// tc07-1a2b3c.analytics.test, so tests can run in parallel with every other test that writes to the
// same database and still assert EXACT numbers by filtering on their project.
import crypto from 'node:crypto';

export const uniqueProject = (label) => `${label.toLowerCase()}-${crypto.randomUUID().slice(0, 8)}.analytics.test`;

const REVIEW = { title: 'Fixture', description: 'Fixture report', reproductionSteps: ['Open the page'], expectedResult: 'Works', actualResult: 'Fails' };

/**
 * Inserts one bug (capture + its report versions) exactly as the real workflow would leave it.
 * @param {(text: string, params?: any[]) => Promise<any>} query
 * @param {object} bug
 * @param {string} bug.project - host of the page URL
 * @param {string} bug.createdAt - ISO instant
 * @param {string|null} [bug.module]
 * @param {'low'|'medium'|'high'|'critical'|null} [bug.severity] - of the LATEST report (null = no report)
 * @param {'new'|'ai-draft'|'reviewed'|'approved'} [bug.status]
 * @param {string} [bug.approvedAt] - ISO instant, for status "approved"
 * @param {number} [bug.versions] - number of report versions (older ones have other severities)
 * @returns {Promise<string>} capture id
 */
export async function insertBug(query, { project, createdAt, module = null, severity = null, status, approvedAt, versions = 1, path = '/' }) {
  const id = crypto.randomUUID();
  const bugStatus = status ?? (severity ? 'ai-draft' : 'new');
  const captureStatus = bugStatus === 'new' ? 'draft' : bugStatus === 'approved' ? 'approved' : 'analyzed';
  await query(
    `INSERT INTO captures (id, status, title, description, page_url, page_title, captured_at, screenshot_file_name,
                           screenshot_mime_type, screenshot_size_bytes, module, created_at, updated_at)
     VALUES ($1, $2, 'Analytics fixture bug', 'Created by a Quality Analytics test.', $3, 'Fixture', $4, $5, 'image/png', 68, $6, $4, $4)`,
    [id, captureStatus, `https://${project}${path}`, createdAt, `${id}.png`, module]
  );
  if (bugStatus === 'new') return id;

  // Older versions first (deliberately with a DIFFERENT severity: only the latest may count).
  for (let v = 1; v < versions; v += 1) {
    await query(`INSERT INTO reports (capture_id, version, status, source, severity, content, created_at) VALUES ($1, $2, 'draft', 'ai', $3, '{}', $4)`, [
      id,
      v,
      severity === 'low' ? 'critical' : 'low',
      createdAt,
    ]);
  }
  const reportStatus = bugStatus === 'ai-draft' ? 'draft' : bugStatus;
  await query(
    `INSERT INTO reports (capture_id, version, status, source, severity, content, review, priority, reviewed_at, approved_at, created_at)
     VALUES ($1, $2, $3, 'ai', $4, '{}', $5, $6, $7, $8, $9)`,
    [
      id,
      versions,
      reportStatus,
      severity,
      reportStatus === 'draft' ? null : JSON.stringify(REVIEW),
      reportStatus === 'approved' ? 'high' : null,
      reportStatus === 'draft' ? null : approvedAt ?? createdAt,
      reportStatus === 'approved' ? approvedAt ?? createdAt : null,
      createdAt,
    ]
  );
  return id;
}

/** Inserts reproduction attempts: [{ outcome, method?, attemptedAt? }]. */
export async function insertAttempts(query, captureId, attempts) {
  for (const a of attempts) {
    await query(
      `INSERT INTO capture_reproduction_attempts (capture_id, outcome, method, attempted_at) VALUES ($1, $2, $3, COALESCE($4::timestamptz, now()))`,
      [captureId, a.outcome, a.method ?? 'manual', a.attemptedAt ?? null]
    );
  }
}

/** Removes everything a fixture set created (attempts and reports go with their capture). */
export async function deleteProject(query, project) {
  await query(`DELETE FROM captures WHERE page_url LIKE $1`, [`https://${project}/%`]);
}
