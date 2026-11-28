// Shared helpers for the FlowPilot tests. Everything runs against the fake FlowPilot
// (tests/mocks/fakeFlowPilotServer.js): no real FlowPilot or account is needed.
import { expect } from '@playwright/test';
import { FAKE_FLOWPILOT_URL, FLOWPILOT_BACKEND_URL, FLOWPILOT_DATABASE } from '../../playwright.config.js';
import { buildCapture } from '../helpers/captureData.js';

export { FAKE_FLOWPILOT_URL, FLOWPILOT_BACKEND_URL };
export const api = (path, base = FLOWPILOT_BACKEND_URL) => `${base}${path}`;
export const FLOWPILOT_WEB_URL = 'http://localhost:5173';
export const PROJECT_ID = '11111111-2222-4333-8444-555555555555';

export async function fakeFlowPilot(request, path, data) {
  const response = await request.post(`${FAKE_FLOWPILOT_URL}${path}`, { data: data ?? {} });
  expect(response.ok(), `fake FlowPilot ${path}`).toBeTruthy();
  return response.json();
}

export const fakeState = async (request) => (await request.get(`${FAKE_FLOWPILOT_URL}/__state`)).json();
export const flowPilotStatus = async (request) => (await request.get(api('/api/flowpilot/status'))).json();

/** A clean fake FlowPilot. (BugSnap AI's cached token becomes invalid: it signs in again.) */
export async function resetFlowPilot(request) {
  await fakeFlowPilot(request, '/__reset');
}

let backendDb;
/** Backend database module connected to the FlowPilot TEST database. */
export async function flowPilotDb() {
  if (!backendDb) {
    process.env.DB_NAME = FLOWPILOT_DATABASE;
    backendDb = await import('../../backend/db/pool.js');
  }
  return backendDb;
}

/** A complete review that can be approved. The reviewer chose priority "highest". */
export function completeReview(overrides = {}) {
  return {
    title: 'Coupon is not applied at checkout',
    description: 'After applying the SPRING coupon the order total is not updated. Reported by buyer@example.com.',
    reproductionSteps: ['Open https://shop.example.com/checkout', 'Apply coupon SPRING', 'Look at the order total'],
    expectedResult: 'The total is reduced by 10%.',
    actualResult: 'The total stays the same and an error banner is shown.',
    severity: 'high',
    priority: 'highest',
    observedEvidence: [
      { fact: 'TypeError: x is undefined was thrown at app.js:10:5', source: 'javascript_errors' },
      { fact: 'Reproduced twice on staging', source: 'reviewer' },
    ],
    possibleCauses: [{ hypothesis: 'The coupon response is read before it has loaded.', confidence: 'medium', basedOn: 'The TypeError.' }],
    ...overrides,
  };
}

/** Creates a capture, analyzes it (fake Gemini), saves a complete review and (optionally) approves it. */
export async function createApprovedCapture(request, { capture = {}, review = {}, approve = true, base } = {}) {
  const created = await request.post(api('/api/captures', base), { data: buildCapture({ title: 'FlowPilot test capture', ...capture }) });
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

export async function getCaptureFlowPilot(request, id, base) {
  const response = await request.get(api(`/api/captures/${id}/flowpilot`, base));
  expect(response.status()).toBe(200);
  return response.json();
}

/** A valid submission body built from the draft. */
export async function submissionFor(request, id, overrides = {}, base) {
  const { draft, report } = await getCaptureFlowPilot(request, id, base);
  return {
    confirm: true,
    revision: report.revision,
    title: draft.title,
    description: draft.description,
    priority: draft.priority,
    labels: draft.labels,
    attachScreenshot: true,
    ...overrides,
  };
}

export const submit = (request, id, body, base) => request.post(api(`/api/captures/${id}/flowpilot`, base), { data: body });

export async function expectError(response, status, code) {
  expect(response.status(), await response.text()).toBe(status);
  const body = await response.json();
  expect(body.error.code).toBe(code);
  return body.error;
}
