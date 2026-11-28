// Low-level HTTP for Atlassian: one fetch with a timeout, and every failure turned
// into a JiraError with a "kind" that services map to clear API answers.
//
// Logging rule: messages contain the method, the path (no query string) and the
// HTTP status only, never a token, a request body or report content.
import config from '../config/env.js';
import { redactText } from '../ai/redact.js';

export class JiraError extends Error {
  /**
   * @param {'timeout'|'network'|'rate-limit'|'unauthorized'|'forbidden'|'not-found'|'bad-request'
   *        |'unavailable'|'invalid-response'|'invalid-grant'|'client-rejected'} kind
   * @param {string} message - For server logs only.
   * @param {{ status?: number, retryAfterSeconds?: number, jiraMessages?: Array<{field: string, message: string}> }} [extra]
   */
  constructor(kind, message, { status, retryAfterSeconds, jiraMessages } = {}) {
    super(message);
    this.name = 'JiraError';
    this.kind = kind;
    if (status) this.status = status;
    if (retryAfterSeconds) this.retryAfterSeconds = retryAfterSeconds;
    this.jiraMessages = jiraMessages || [];
  }

  /** True when Jira may have processed the request even though we got no clear answer. */
  get outcomeUnknown() {
    return ['timeout', 'network', 'unavailable', 'invalid-response'].includes(this.kind);
  }
}

/** Retry-After is either seconds or an HTTP date. */
export function parseRetryAfter(value) {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.max(1, Math.ceil(seconds));
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(1, Math.ceil((date - Date.now()) / 1000)) : undefined;
}

const MAX_MESSAGES = 5;
const MAX_MESSAGE_LENGTH = 300;

// Jira error bodies: { errorMessages: ["…"], errors: { summary: "…" } }.
// Messages are shown to the user, so they are shortened and redacted.
export function readJiraMessages(body) {
  const clean = (text) => redactText(String(text)).text.slice(0, MAX_MESSAGE_LENGTH);
  const messages = [];
  for (const message of Array.isArray(body?.errorMessages) ? body.errorMessages : []) {
    messages.push({ field: 'jira', message: clean(message) });
  }
  if (body?.errors && typeof body.errors === 'object') {
    for (const [field, message] of Object.entries(body.errors)) {
      messages.push({ field: clean(field).slice(0, 80), message: clean(message) });
    }
  }
  return messages.slice(0, MAX_MESSAGES);
}

function kindForStatus(status) {
  if (status === 429) return 'rate-limit';
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not-found';
  if (status >= 500) return 'unavailable';
  return 'bad-request';
}

/**
 * @param {string} url
 * @param {{ method?: string, headers?: object, body?: any, label?: string, timeoutMs?: number }} [options]
 * @returns {Promise<{ status: number, headers: Headers, body: any }>} only for 2xx answers
 * @throws {JiraError}
 */
export async function jiraFetch(url, { method = 'GET', headers = {}, body, label, timeoutMs = config.jira.timeoutMs } = {}) {
  const what = `${method} ${label || new URL(url).pathname}`;
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  let response;
  let text;
  try {
    response = await fetch(url, {
      method,
      headers: { Accept: 'application/json', ...headers },
      body,
      signal: controller.signal,
      redirect: 'error',
    });
    text = await response.text();
  } catch (error) {
    if (timedOut) throw new JiraError('timeout', `${what}: no response within ${timeoutMs} ms`);
    throw new JiraError('network', `${what}: network error (${error?.cause?.code || error?.name || 'unknown'})`);
  } finally {
    clearTimeout(timer);
  }

  let parsed = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = undefined; // not JSON
    }
  }

  if (!response.ok) {
    const kind = kindForStatus(response.status);
    throw new JiraError(kind, `${what}: HTTP ${response.status}`, {
      status: response.status,
      retryAfterSeconds: kind === 'rate-limit' ? parseRetryAfter(response.headers.get('Retry-After')) || 60 : undefined,
      jiraMessages: readJiraMessages(parsed),
    });
  }
  if (parsed === undefined) throw new JiraError('invalid-response', `${what}: answer is not JSON (HTTP ${response.status})`);
  return { status: response.status, headers: response.headers, body: parsed };
}
