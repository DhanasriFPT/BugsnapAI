// All calls from the extension to the BugSnap AI backend.
import { API_BASE_URL } from './config.js';

const SAVE_TIMEOUT_MS = 30_000;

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

async function request(path, options = {}) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), SAVE_TIMEOUT_MS);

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
