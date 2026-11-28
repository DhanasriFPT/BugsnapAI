// Talks to the FlowPilot (FDETracker) API with the dedicated BugSnap AI account.
//
// FlowPilot has no API keys: POST /api/auth/login { email, password } returns a signed
// access token (JWT, 30 minutes by default) without a refresh token. So:
//   - the token is kept in this process's memory only (never stored, logged or sent to a browser),
//   - it is reused until a minute before it expires, then the backend signs in again,
//   - a 401 answer triggers ONE new sign-in and ONE retry (a 401 means FlowPilot did nothing),
//   - after FlowPilot rejects the email/password, no new sign-in is tried for a minute,
//     so a wrong password can't flood FlowPilot with login attempts.
//
// Logging rule: method, path and HTTP status only; never the password, the token or report text.
import config from '../config/env.js';
import { redactText } from '../ai/redact.js';

export class FlowPilotError extends Error {
  /**
   * @param {'not-configured'|'auth'|'forbidden'|'not-found'|'conflict'|'validation'|'too-large'
   *        |'unsupported-type'|'rate-limit'|'timeout'|'network'|'unavailable'|'invalid-response'} kind
   * @param {string} message - for server logs only
   * @param {{ status?: number, details?: Array<{ field: string, message: string }>, detail?: string, retryAfterSeconds?: number }} [extra]
   */
  constructor(kind, message, { status, details, detail, retryAfterSeconds } = {}) {
    super(message);
    this.name = 'FlowPilotError';
    this.kind = kind;
    if (status) this.status = status;
    this.details = details || [];
    this.detail = detail || '';
    if (retryAfterSeconds) this.retryAfterSeconds = retryAfterSeconds;
  }

  /** True when FlowPilot may have processed the request although we got no clear answer. */
  get outcomeUnknown() {
    return ['timeout', 'network', 'unavailable', 'invalid-response'].includes(this.kind);
  }
}

/** Names of the settings still missing (never their values). */
export function missingFlowPilotSettings() {
  const missing = [];
  if (!config.flowpilot.apiUrl) missing.push('FLOWPILOT_API_URL');
  if (!config.flowpilot.webUrl) missing.push('FLOWPILOT_WEB_URL');
  if (!config.flowpilot.email) missing.push('FLOWPILOT_EMAIL');
  if (!config.flowpilot.password) missing.push('FLOWPILOT_PASSWORD');
  if (!config.flowpilot.projectKey) missing.push('FLOWPILOT_PROJECT_KEY');
  return missing;
}

export const isFlowPilotConfigured = () => missingFlowPilotSettings().length === 0;

const clean = (text) => redactText(String(text ?? '')).text.slice(0, 300);

// FlowPilot errors: { detail: "…" } or { detail: "Request validation failed", errors: [{ field, message }] }.
function readDetails(body) {
  const details = [];
  if (Array.isArray(body?.errors)) {
    for (const error of body.errors.slice(0, 5)) details.push({ field: clean(error.field).slice(0, 80) || 'flowpilot', message: clean(error.message) });
  } else if (Array.isArray(body?.detail)) {
    for (const error of body.detail.slice(0, 5)) details.push({ field: clean((error.loc || []).join('.')) || 'flowpilot', message: clean(error.msg) });
  }
  return details;
}

function kindForStatus(status) {
  if (status === 401) return 'auth';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not-found';
  if (status === 409) return 'conflict';
  if (status === 413) return 'too-large';
  if (status === 415) return 'unsupported-type';
  if (status === 422 || status === 400) return 'validation';
  if (status === 429) return 'rate-limit';
  if (status >= 500) return 'unavailable';
  return 'validation';
}

/**
 * One HTTP request to FlowPilot with a timeout.
 * @returns {Promise<any>} the parsed JSON body (null for empty answers)
 * @throws {FlowPilotError}
 */
async function send(path, { method = 'GET', token, json, formData, query } = {}) {
  const url = new URL(`${config.flowpilot.apiUrl}${path}`);
  for (const [name, value] of Object.entries(query || {})) if (value !== undefined) url.searchParams.set(name, String(value));
  const what = `${method} ${path}`;

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, config.flowpilot.timeoutMs);

  let response;
  let text;
  try {
    response = await fetch(url, {
      method,
      headers: {
        Accept: 'application/json',
        ...(token && { Authorization: `Bearer ${token}` }),
        ...(json !== undefined && { 'Content-Type': 'application/json' }),
      },
      body: json !== undefined ? JSON.stringify(json) : formData,
      signal: controller.signal,
      redirect: 'error',
    });
    text = await response.text();
  } catch (error) {
    if (timedOut) throw new FlowPilotError('timeout', `${what}: no response within ${config.flowpilot.timeoutMs} ms`);
    throw new FlowPilotError('network', `${what}: network error (${error?.cause?.code || error?.name || 'unknown'})`);
  } finally {
    clearTimeout(timer);
  }

  let body = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = undefined;
    }
  }
  if (!response.ok) {
    const retryAfter = Number(response.headers.get('Retry-After'));
    throw new FlowPilotError(kindForStatus(response.status), `${what}: HTTP ${response.status}`, {
      status: response.status,
      details: readDetails(body),
      detail: typeof body?.detail === 'string' ? clean(body.detail) : '',
      retryAfterSeconds: response.status === 429 ? (Number.isFinite(retryAfter) && retryAfter > 0 ? Math.ceil(retryAfter) : 60) : undefined,
    });
  }
  if (body === undefined) throw new FlowPilotError('invalid-response', `${what}: answer is not JSON (HTTP ${response.status})`);
  return body;
}

// ---- session (token in memory only) -----------------------------------------------------

const EXPIRY_MARGIN_MS = 60_000;

let session = null; // { token, expiresAt, user }
let loginInFlight = null;
let lastLoginFailure = null; // { at, error }

/** Reads "exp" from the JWT payload (not verified: FlowPilot checks the signature). */
function tokenExpiry(token) {
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
    return Number.isFinite(payload.exp) ? payload.exp * 1000 : Date.now() + 10 * 60_000;
  } catch {
    return Date.now() + 10 * 60_000;
  }
}

async function login() {
  if (!isFlowPilotConfigured()) throw new FlowPilotError('not-configured', 'FlowPilot settings are missing');
  if (lastLoginFailure && Date.now() - lastLoginFailure.at < config.flowpilot.loginCooldownMs) throw lastLoginFailure.error;
  try {
    const body = await send('/api/auth/login', {
      method: 'POST',
      json: { email: config.flowpilot.email, password: config.flowpilot.password },
    });
    if (typeof body?.access_token !== 'string' || !body.user?.id) throw new FlowPilotError('invalid-response', 'Login answer without a token');
    lastLoginFailure = null;
    session = { token: body.access_token, expiresAt: tokenExpiry(body.access_token), user: body.user };
    return session;
  } catch (caught) {
    // FlowPilot answers 422 when the email itself is not acceptable (e.g. a reserved domain
    // such as ".test" or ".local"): for the user that is a sign-in problem, like a wrong password.
    const error =
      caught instanceof FlowPilotError && caught.kind === 'validation'
        ? new FlowPilotError('auth', `POST /api/auth/login: HTTP ${caught.status} (sign-in details not accepted)`, { status: caught.status })
        : caught;
    if (error instanceof FlowPilotError && error.kind === 'auth') {
      lastLoginFailure = { at: Date.now(), error };
      console.error(`[BugSnap AI] FlowPilot rejected the BugSnap AI account (HTTP ${error.status || 401}). Check FLOWPILOT_EMAIL / FLOWPILOT_PASSWORD.`);
    }
    throw error;
  }
}

/** A valid session, signing in when needed (one sign-in at a time). */
export async function getSession({ fresh = false } = {}) {
  if (!fresh && session && session.expiresAt - Date.now() > EXPIRY_MARGIN_MS) return session;
  if (!loginInFlight) {
    session = null;
    loginInFlight = login().finally(() => {
      loginInFlight = null;
    });
  }
  return loginInFlight;
}

/** Forgets the token and any login failure (used by tests and after settings changes). */
export function resetFlowPilotSession() {
  session = null;
  lastLoginFailure = null;
}

/**
 * Calls the FlowPilot API as the BugSnap AI account.
 * @param {string} path - e.g. "/api/projects"
 * @param {{ method?: string, json?: any, formData?: FormData, query?: object }} [options]
 */
export async function flowPilotApi(path, options = {}) {
  let current = await getSession();
  try {
    return await send(path, { ...options, token: current.token });
  } catch (error) {
    if (!(error instanceof FlowPilotError) || error.kind !== 'auth') throw error;
  }
  // 401: the token expired early or was revoked. Sign in again once and retry.
  current = await getSession({ fresh: true });
  return send(path, { ...options, token: current.token });
}
