// Shared helpers for the Jira tests (Milestone 9).
// Everything runs against the fake Jira server (tests/mocks/fakeJiraServer.js):
// no real Jira account is needed.
import { expect } from '@playwright/test';
import { FAKE_JIRA_URL, JIRA_BACKEND_URL, JIRA_DATABASE } from '../../playwright.config.js';
import { buildCapture } from '../helpers/captureData.js';

export { FAKE_JIRA_URL, JIRA_BACKEND_URL };
export const api = (path, base = JIRA_BACKEND_URL) => `${base}${path}`;
export const FAKE_SITE_URL = 'https://bugsnap-test.atlassian.net';

// ---- fake Jira controls ------------------------------------------------------------------

export async function fakeJira(request, path, data) {
  const response = await request.post(`${FAKE_JIRA_URL}${path}`, { data: data ?? {} });
  expect(response.ok(), `fake Jira ${path}`).toBeTruthy();
  return response.json();
}

export async function fakeState(request) {
  return (await request.get(`${FAKE_JIRA_URL}/__state`)).json();
}

/** A clean start: no Jira connection in BugSnap AI, nothing in the fake Jira. */
export async function resetJira(request) {
  await fakeJira(request, '/__reset');
  const response = await request.post(api('/api/jira/disconnect'), { data: { confirm: true } });
  expect(response.status()).toBe(200);
}

// ---- OAuth -------------------------------------------------------------------------------------

/**
 * Walks the OAuth redirects step by step, like a browser would:
 * BugSnap AI connect → fake Atlassian consent → BugSnap AI callback → dashboard.
 * `request` keeps the state cookie between the steps.
 * @returns {Promise<{ connect: object, authorizeUrl: URL, callbackUrl: URL, finalUrl: URL }>}
 */
export async function walkOAuth(request, { returnTo } = {}) {
  const query = returnTo ? `?returnTo=${encodeURIComponent(returnTo)}` : '';
  const connect = await request.get(api(`/api/jira/oauth/connect${query}`), { maxRedirects: 0 });
  expect(connect.status()).toBe(302);
  const authorizeUrl = new URL(connect.headers().location);

  const consent = await request.get(authorizeUrl.toString(), { maxRedirects: 0 });
  expect(consent.status()).toBe(302);
  const callbackUrl = new URL(consent.headers().location);

  const callback = await request.get(callbackUrl.toString(), { maxRedirects: 0 });
  expect(callback.status()).toBe(302);
  return { connect, authorizeUrl, callbackUrl, finalUrl: new URL(callback.headers().location) };
}

export async function connectJira(request) {
  const { finalUrl } = await walkOAuth(request);
  expect(finalUrl.searchParams.get('jira'), `connect failed: ${finalUrl}`).toBe('connected');
}

export async function jiraStatus(request) {
  return (await request.get(api('/api/jira/status'))).json();
}

// ---- database (to check what is stored) -------------------------------------------------------

let backendDb;
/** Backend database module connected to the Jira TEST database. */
export async function jiraDb() {
  if (!backendDb) {
    process.env.DB_NAME = JIRA_DATABASE;
    backendDb = await import('../../backend/db/pool.js');
  }
  return backendDb;
}

// ---- captures and approved reports -----------------------------------------------------------

/** A complete review that can be approved (severity critical → Jira "Highest"). */
export function completeReview(overrides = {}) {
  return {
    title: 'Coupon is not applied at checkout',
    description: 'After applying the SPRING coupon the order total is not updated. Reported by buyer@example.com.',
    reproductionSteps: ['Open https://shop.example.com/checkout', 'Apply coupon SPRING', 'Look at the order total'],
    expectedResult: 'The total is reduced by 10%.',
    actualResult: 'The total stays the same and an error banner is shown.',
    severity: 'critical',
    priority: 'high',
    observedEvidence: [
      { fact: 'TypeError: x is undefined was thrown at app.js:10:5', source: 'javascript_errors' },
      { fact: 'Reproduced twice on staging', source: 'reviewer' },
    ],
    possibleCauses: [{ hypothesis: 'The coupon response is read before it has loaded.', confidence: 'medium', basedOn: 'The TypeError.' }],
    ...overrides,
  };
}

/** Creates a capture, analyzes it (fake Gemini), saves a complete review and approves it. */
export async function createApprovedCapture(request, { capture = {}, review = {}, approve = true, base } = {}) {
  const created = await request.post(api('/api/captures', base), { data: buildCapture({ title: 'Jira test capture', ...capture }) });
  expect(created.status()).toBe(201);
  const { id } = await created.json();
  expect((await request.post(api(`/api/captures/${id}/analyze`, base))).status()).toBe(201);
  const saved = await request.put(api(`/api/captures/${id}/report`, base), { data: { revision: 0, report: completeReview(review) } });
  expect(saved.status()).toBe(200);
  let report = await saved.json();
  if (approve) {
    const approved = await request.post(api(`/api/captures/${id}/report/approve`, base), { data: { confirm: true, revision: report.revision } });
    expect(approved.status()).toBe(200);
    report = await approved.json();
  }
  return { id, report };
}

export async function getCaptureJira(request, id, base) {
  const response = await request.get(api(`/api/captures/${id}/jira`, base));
  expect(response.status()).toBe(200);
  return response.json();
}

/** A valid submission body for the QA project's Bug issue type, built from the draft. */
export async function submissionFor(request, id, overrides = {}, base) {
  const { draft, report } = await getCaptureJira(request, id, base);
  return {
    confirm: true,
    revision: report.revision,
    projectKey: 'QA',
    issueTypeId: '10001',
    summary: draft.summary,
    description: draft.description,
    priorityId: '1',
    labels: draft.labels,
    attachScreenshot: true,
    ...overrides,
  };
}

export const submit = (request, id, body, base) => request.post(api(`/api/captures/${id}/jira`, base), { data: body });

export async function expectError(response, status, code) {
  expect(response.status(), await response.text()).toBe(status);
  const body = await response.json();
  expect(body.error.code).toBe(code);
  return body.error;
}
