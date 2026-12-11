// Quality Analytics and bug triage (module, reproduction attempts) API calls.
import { API_BASE_URL, CAPTURES_CHANGED_EVENT, request } from './api.js';

const announce = (result) => {
  window.dispatchEvent(new Event(CAPTURES_CHANGED_EVENT));
  return result;
};
const json = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

/** @param {URLSearchParams} query - range, from, to, project, module, severity, status, method, tz */
export function fetchQualityAnalytics(query, signal) {
  return request(`/api/analytics/quality?${query.toString()}`, { signal });
}

/** Absolute download URL of an export with the same filters. */
export function qualityExportUrl(format, query) {
  return `${API_BASE_URL}/api/analytics/quality/export.${format}?${query.toString()}`;
}

export async function fetchModules(signal) {
  return (await request('/api/analytics/modules', { signal })).modules;
}

/** Sets (or clears, with null) the bug's module. */
export function updateCaptureModule(captureId, module) {
  return request(`/api/captures/${encodeURIComponent(captureId)}`, json('PUT', { module })).then(announce);
}

export async function fetchReproductions(captureId, signal) {
  return (await request(`/api/captures/${encodeURIComponent(captureId)}/reproductions`, { signal })).attempts;
}

export function createReproduction(captureId, attempt) {
  return request(`/api/captures/${encodeURIComponent(captureId)}/reproductions`, json('POST', attempt));
}

export function updateReproduction(captureId, attemptId, changes) {
  return request(`/api/captures/${encodeURIComponent(captureId)}/reproductions/${encodeURIComponent(attemptId)}`, json('PUT', changes));
}

export function deleteReproduction(captureId, attemptId) {
  return request(`/api/captures/${encodeURIComponent(captureId)}/reproductions/${encodeURIComponent(attemptId)}`, { method: 'DELETE' });
}
