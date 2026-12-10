// All calls from the extension to the BugSnap AI backend.
import { API_BASE_URL } from './config.js';

const SAVE_TIMEOUT_MS = 30_000;
const UPLOAD_TIMEOUT_MS = 120_000;

export class ApiError extends Error {
  /**
   * @param {string} message - Safe to show to the user.
   * @param {{ status?: number, details?: Array<{ field: string, message: string }> }} [options]
   */
  constructor(message, { status = 0, details = [] } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.details = details;
  }
}

async function request(path, options = {}, timeoutMs = SAVE_TIMEOUT_MS) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  let response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, { ...options, signal: controller.signal });
  } catch (error) {
    if (error.name === 'AbortError') {
      throw new ApiError('The BugSnap AI backend took too long to respond. Please try again.');
    }
    throw new ApiError(
      `Cannot reach the BugSnap AI backend at ${API_BASE_URL}. ` +
        'Start it with "npm run dev:backend", then try again. Your report has not been lost.'
    );
  } finally {
    clearTimeout(timeoutId);
  }

  const body = await response.json().catch(() => null);
  if (!response.ok) {
    throw new ApiError(body?.error?.message || `The backend returned an error (HTTP ${response.status}).`, {
      status: response.status,
      details: Array.isArray(body?.error?.details) ? body.error.details : [],
    });
  }
  return body;
}

export function saveCapture(payload) {
  return request('/api/captures', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export function getCapture(captureId) {
  return request(`/api/captures/${encodeURIComponent(captureId)}`);
}

// The API returns paths like /api/captures/<id>/screenshot; make them absolute.
export function toApiUrl(path) {
  return `${API_BASE_URL}${path}`;
}

/**
 * Uploads an Instant Replay clip for a saved capture (only after the tester saved the bug).
 * @param {string} captureId
 * @param {Blob} blob - WebM video
 * @param {{ durationMs: number, startedAt?: string, endedAt?: string, width?: number, height?: number }} meta
 */
export function uploadRecording(captureId, blob, meta) {
  const headers = { 'Content-Type': 'video/webm', 'X-Recording-Duration-Ms': String(Math.round(meta.durationMs)) };
  if (meta.startedAt) headers['X-Recording-Started-At'] = meta.startedAt;
  if (meta.endedAt) headers['X-Recording-Ended-At'] = meta.endedAt;
  if (meta.width) headers['X-Recording-Width'] = String(meta.width);
  if (meta.height) headers['X-Recording-Height'] = String(meta.height);
  return request(`/api/captures/${encodeURIComponent(captureId)}/recording`, { method: 'POST', headers, body: blob }, UPLOAD_TIMEOUT_MS);
}
