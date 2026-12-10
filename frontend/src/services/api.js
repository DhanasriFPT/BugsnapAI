// All HTTP calls to the backend go through this file, so components never
// need to know the backend URL or how errors are handled.
export const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || 'http://localhost:5000';

// Fired after a capture was deleted or changed status, so other parts of the page
// (e.g. the sidebar counts) can reload.
export const CAPTURES_CHANGED_EVENT = 'bugsnap:captures-changed';
const announceChange = (result) => {
  window.dispatchEvent(new Event(CAPTURES_CHANGED_EVENT));
  return result;
};

export class ApiError extends Error {
  /**
   * @param {string} message
   * @param {number} [status]
   * @param {{ code?: string, details?: Array<{ field: string, message: string }>, retryAfterSeconds?: number }} [extra]
   */
  constructor(message, status = 0, { code = '', details = [], retryAfterSeconds = 0 } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export async function request(path, options = {}) {
  let response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, options);
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    throw new ApiError(`Cannot reach the backend at ${API_BASE_URL}. Is it running?`);
  }

  if (response.status === 204) return null;

  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const message = body?.error?.message || `Request failed with status ${response.status}`;
    throw new ApiError(message, response.status, {
      code: body?.error?.code,
      details: Array.isArray(body?.error?.details) ? body.error.details : [],
      retryAfterSeconds: Number(response.headers.get('Retry-After')) || 0,
    });
  }
  return body;
}

export function fetchHealth(signal) {
  return request('/api/health', { signal });
}

/** @returns {Promise<Array<object>>} capture summaries, newest first */
export async function fetchCaptures(signal) {
  const body = await request('/api/captures', { signal });
  return body.captures;
}

export function fetchCapture(id, signal) {
  return request(`/api/captures/${encodeURIComponent(id)}`, { signal });
}

export function deleteCapture(id) {
  return request(`/api/captures/${encodeURIComponent(id)}`, { method: 'DELETE' }).then(announceChange);
}

/** Runs the AI analysis; resolves with the saved draft report. */
export function analyzeCapture(id) {
  return request(`/api/captures/${encodeURIComponent(id)}/analyze`, { method: 'POST' }).then(announceChange);
}

/** @returns {Promise<object | null>} the newest AI report, or null if the capture has none yet */
export async function fetchLatestReport(id, signal) {
  try {
    // optional=true: "not analyzed yet" comes back as 204 (null), not as a failed request.
    return await request(`/api/captures/${encodeURIComponent(id)}/report?optional=true`, { signal });
  } catch (error) {
    if (error.code === 'REPORT_NOT_FOUND') return null;
    throw error;
  }
}

// The API returns paths like /api/captures/<id>/screenshot; make them absolute.
/** Deletes the Instant Replay screen recording of a bug (the bug itself is kept). */
export function deleteRecording(id) {
  return request(`/api/captures/${encodeURIComponent(id)}/recording`, { method: 'DELETE' });
}

export function toApiUrl(path) {
  return `${API_BASE_URL}${path}`;
}

const reportPath = (id, suffix = '') => `/api/captures/${encodeURIComponent(id)}/report${suffix}`;
const jsonBody = (method, body) => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

/** Saves the reviewer's edits; resolves with the updated report (status "reviewed"). */
export function saveReport(id, { revision, report }) {
  return request(reportPath(id), jsonBody('PUT', { revision, report }));
}

/** Explicit approval of the saved report revision. */
export function approveReport(id, revision) {
  return request(reportPath(id, '/approve'), jsonBody('POST', { confirm: true, revision })).then(announceChange);
}

/** Approved → reviewed, so the report can be edited again. */
export function reopenReport(id, revision) {
  return request(reportPath(id, '/reopen'), jsonBody('POST', { revision })).then(announceChange);
}

function fileNameFrom(response, fallback) {
  const match = /filename="([^"]+)"/.exec(response.headers.get('Content-Disposition') || '');
  return match ? match[1] : fallback;
}

/**
 * Downloads an export of the approved report and hands it to the browser as a file.
 * @param {'pdf' | 'json'} format
 * @returns {Promise<{ fileName: string, sizeBytes: number }>}
 */
export async function downloadReportExport(id, format, { includeScreenshot = false } = {}) {
  const query = format === 'pdf' && includeScreenshot ? '?screenshot=true' : '';
  let response;
  try {
    response = await fetch(`${API_BASE_URL}${reportPath(id, `/export.${format}`)}${query}`);
  } catch {
    throw new ApiError(`Cannot reach the backend at ${API_BASE_URL}. Is it running?`);
  }
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new ApiError(body?.error?.message || `Export failed with status ${response.status}`, response.status, {
      code: body?.error?.code,
    });
  }

  const blob = await response.blob();
  const fileName = fileNameFrom(response, `bugsnap-report.${format}`);
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Give the browser a moment to start the download before releasing the data.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return { fileName, sizeBytes: blob.size };
}

// ---- Jira (Milestone 9) ----------------------------------------------------------
// Tokens never reach the browser: every Jira call goes through the backend.

/** Connection status (non-sensitive fields only). */
export function fetchJiraStatus(signal) {
  return request('/api/jira/status', { signal });
}

/**
 * The backend URL that starts "Connect Jira". The browser NAVIGATES there (it is a
 * redirect to Atlassian's consent page, not an API call).
 * @param {string} [returnTo] - dashboard path to come back to, e.g. /captures/<id>/jira
 */
export function jiraConnectUrl(returnTo) {
  const query = returnTo ? `?returnTo=${encodeURIComponent(returnTo)}` : '';
  return `${API_BASE_URL}/api/jira/oauth/connect${query}`;
}

export function disconnectJira() {
  return request('/api/jira/disconnect', jsonBody('POST', { confirm: true }));
}

export function fetchJiraProjects(signal) {
  return request('/api/jira/projects', { signal });
}

export function fetchJiraIssueTypes(projectKey, signal) {
  return request(`/api/jira/projects/${encodeURIComponent(projectKey)}/issue-types`, { signal });
}

export function fetchJiraFields(projectKey, issueTypeId, signal) {
  return request(
    `/api/jira/projects/${encodeURIComponent(projectKey)}/issue-types/${encodeURIComponent(issueTypeId)}/fields`,
    { signal }
  );
}

/** The Jira draft of the capture's approved report, and any issue already created. */
/** @returns {Promise<object | null>} null when the capture has no report yet */
export function fetchCaptureJira(id, signal) {
  return request(`/api/captures/${encodeURIComponent(id)}/jira?optional=true`, { signal });
}

/** Creates the Jira issue. Only called after the user confirmed. */
export function submitToJira(id, submission) {
  return request(`/api/captures/${encodeURIComponent(id)}/jira`, jsonBody('POST', { confirm: true, ...submission }));
}

// ---- FlowPilot / FDETracker (Milestone 9) ------------------------------------------------
// The FlowPilot account and its token stay on the backend; the dashboard only sees results.

/** Connection checks: sign-in, permissions and the target project (never credentials). */
export function fetchFlowPilotStatus(signal) {
  return request('/api/flowpilot/status', { signal });
}

/** @returns {Promise<object | null>} the FlowPilot draft of the approved report, null when there is no report yet */
export function fetchCaptureFlowPilot(id, signal) {
  return request(`/api/captures/${encodeURIComponent(id)}/flowpilot?optional=true`, { signal });
}

/** Creates the Bug work item in FlowPilot. Only called after the user confirmed. */
export function submitToFlowPilot(id, submission) {
  return request(`/api/captures/${encodeURIComponent(id)}/flowpilot`, jsonBody('POST', { confirm: true, ...submission }));
}
