// Milestone 9 (FlowPilot edition): connection checks, mapping, Bug creation, duplicates,
// authentication failures, timeouts and screenshot attachments — against the fake FlowPilot.
import { test, expect, request as playwrightRequest } from '@playwright/test';
import { FLOWPILOT_DATABASE, FLOWPILOT_TEST_ENV, TEST_BACKEND_URL } from '../../playwright.config.js';
import { startBackend } from '../db/helpers.js';
import {
  api,
  createApprovedCapture,
  expectError,
  fakeFlowPilot,
  fakeState,
  flowPilotDb,
  flowPilotStatus,
  FLOWPILOT_WEB_URL,
  getCaptureFlowPilot,
  PROJECT_ID,
  resetFlowPilot,
  submissionFor,
  submit,
} from './helpers.js';

test.beforeEach(async ({ request }) => {
  await resetFlowPilot(request);
});

const items = async (request) => (await fakeState(request)).workItems;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test.describe('FlowPilot connection status', () => {
  test('F-01: without settings, FlowPilot is "not configured" and names only the missing settings', async ({ request }) => {
    const status = await (await request.get(`${TEST_BACKEND_URL}/api/flowpilot/status`)).json();

    expect(status).toMatchObject({ configured: false, status: 'not-configured', connected: false });
    expect(status.missingSettings).toEqual(['FLOWPILOT_EMAIL', 'FLOWPILOT_PASSWORD']);
    expect((await (await request.get(`${TEST_BACKEND_URL}/api/health`)).json()).flowpilot).toEqual({ configured: false });
  });

  test('F-02: a correctly set-up account is "connected": sign-in, least-privilege permissions, owned active project', async ({ request }) => {
    const response = await request.get(api('/api/flowpilot/status'));
    expect(response.headers()['cache-control']).toBe('no-store');
    const status = await response.json();

    expect(status).toMatchObject({
      configured: true,
      status: 'connected',
      connected: true,
      apiUrl: FLOWPILOT_TEST_ENV.FLOWPILOT_API_URL,
      webUrl: FLOWPILOT_WEB_URL,
      projectKey: 'BUGSNAP',
      account: { name: 'BugSnap AI Bot', role: 'BugSnap Integration' },
      project: { id: PROJECT_ID, key: 'BUGSNAP', name: 'BugSnap AI', status: 'ACTIVE', url: `${FLOWPILOT_WEB_URL}/projects/${PROJECT_ID}` },
      extraPermissions: [],
    });
    expect(status.checks.map((c) => [c.id, c.ok])).toEqual([['account', true], ['permissions', true], ['project', true]]);

    // Never the email, password or token.
    const text = JSON.stringify(status);
    const fake = await fakeState(request);
    for (const secret of [FLOWPILOT_TEST_ENV.FLOWPILOT_EMAIL, FLOWPILOT_TEST_ENV.FLOWPILOT_PASSWORD, ...fake.validTokens]) {
      expect(text).not.toContain(secret);
    }
  });

  test('F-03: missing permissions are named, and creating a Bug is refused before anything is sent', async ({ request }) => {
    await fakeFlowPilot(request, '/__config', { permissions: ['projects:view', 'work_items:view'] });
    const { id } = await createApprovedCapture(request);

    const status = await flowPilotStatus(request);
    expect(status).toMatchObject({ status: 'needs-attention', connected: false });
    expect(status.checks.find((c) => c.id === 'permissions')).toMatchObject({ ok: false, message: expect.stringContaining('work_items:create') });

    const error = await expectError(await submit(request, id, await submissionFor(request, id)), 409, 'FLOWPILOT_NOT_READY');
    expect(error.details[0].message).toContain('work_items:create');
    expect(await items(request)).toHaveLength(0);
  });

  test('F-04: extra permissions are reported (least privilege), without blocking', async ({ request }) => {
    await fakeFlowPilot(request, '/__config', {
      roleName: 'Member',
      permissions: ['dashboard:view', 'projects:view', 'projects:create', 'projects:edit', 'work_items:view', 'work_items:create', 'work_items:edit', 'work_items:delete'],
    });

    const status = await flowPilotStatus(request);

    expect(status.connected).toBe(true);
    expect(status.extraPermissions).toEqual(['projects:create', 'projects:edit', 'work_items:delete', 'work_items:edit']);
  });

  test('F-05: the project must exist, be owned by the account and be active', async ({ request }) => {
    for (const [config, text] of [
      [{ projectMissing: true }, 'No project with key BUGSNAP'],
      [{ projectOwner: 'other' }, 'owned by Priya Admin'],
      [{ projectStatus: 'INACTIVE' }, 'is inactive'],
    ]) {
      await resetFlowPilot(request);
      await fakeFlowPilot(request, '/__config', config);
      const status = await flowPilotStatus(request);
      expect(status.status, JSON.stringify(config)).toBe('needs-attention');
      expect(status.checks.find((c) => c.id === 'project')).toMatchObject({ ok: false, message: expect.stringContaining(text) });
    }
  });

  test('F-06: authentication failure: wrong password gives a clear error, and sign-in attempts are paused', async ({ request }) => {
    await fakeFlowPilot(request, '/__config', { password: 'changed-by-an-admin' });

    const first = await flowPilotStatus(request);
    expect(first).toMatchObject({ status: 'error', connected: false, error: { code: 'FLOWPILOT_AUTH_FAILED' } });
    expect(first.error.message).toContain('FLOWPILOT_EMAIL and FLOWPILOT_PASSWORD');
    const loginsAfterFirst = (await fakeState(request)).loginCount;

    await flowPilotStatus(request); // within the pause: no new sign-in attempt
    expect((await fakeState(request)).loginCount).toBe(loginsAfterFirst);

    await fakeFlowPilot(request, '/__config', { password: FLOWPILOT_TEST_ENV.FLOWPILOT_PASSWORD });
    await sleep(1700); // FLOWPILOT_LOGIN_COOLDOWN_MS in tests
    expect((await flowPilotStatus(request)).status).toBe('connected');
  });

  test('F-07: FlowPilot unavailable or slow: clear errors instead of hanging', async ({ request }) => {
    await fakeFlowPilot(request, '/__fail', { path: '^/api/auth/login$', status: 503 });
    expect(await flowPilotStatus(request)).toMatchObject({ status: 'error', error: { code: 'FLOWPILOT_UNAVAILABLE' } });

    await resetFlowPilot(request);
    await fakeFlowPilot(request, '/__fail', { path: '^/api/auth/login$', delayMs: 3000, status: 200 });
    expect(await flowPilotStatus(request)).toMatchObject({ status: 'error', error: { code: 'FLOWPILOT_TIMEOUT' } });
  });
});

test.describe('Report → FlowPilot draft', () => {
  test('F-10: only approved reports get a draft; the reviewer\'s priority becomes the FlowPilot priority', async ({ request }) => {
    const pending = await createApprovedCapture(request, { approve: false });
    expect(await getCaptureFlowPilot(request, pending.id)).toMatchObject({ report: { status: 'reviewed' }, draft: null, submission: null });

    for (const [reviewPriority, flowPilotPriority] of [['highest', 'CRITICAL'], ['high', 'HIGH'], ['medium', 'MEDIUM'], ['low', 'LOW'], ['lowest', 'LOW']]) {
      const { id } = await createApprovedCapture(request, { review: { priority: reviewPriority } });
      const { draft } = await getCaptureFlowPilot(request, id);
      expect(draft, reviewPriority).toMatchObject({ priority: flowPilotPriority, reviewPriority, severity: 'high' });
    }
  });

  test('F-11: the draft is sanitized plain text that keeps evidence and AI hypotheses apart', async ({ request }) => {
    const { id, report } = await createApprovedCapture(request);

    const { draft } = await getCaptureFlowPilot(request, id);

    expect(draft.title).toBe('Coupon is not applied at checkout');
    expect(draft.labels).toEqual(['bugsnap-ai', 'severity-high']);
    expect(draft.trackingLabel).toBe(`bugsnap-${report.id.replace(/-/g, '').slice(0, 12)}`);
    expect(draft.screenshot).toMatchObject({ mimeType: 'image/png', attachable: true });
    const d = draft.description;
    expect(d).not.toContain('## '); // FlowPilot shows plain text
    expect(d).toContain('Steps to reproduce\n------------------\n1. Open https://shop.example.com/checkout');
    const evidenceAt = d.indexOf('Observed evidence (from the captured data)');
    const causesAt = d.indexOf('Possible causes (AI-generated hypotheses, not confirmed)');
    expect(evidenceAt).toBeGreaterThan(-1);
    expect(causesAt).toBeGreaterThan(evidenceAt);
    expect(d).toContain(`- Capture ID: ${id}`);
    expect(d).toContain('[REDACTED_EMAIL]');
    expect(d).not.toContain('buyer@example.com');
  });
});

test.describe('Creating Bug work items', () => {
  test('F-20: creates a BUG with the reviewer-selected priority, stores the link and attaches the screenshot', async ({ request }) => {
    const { id, report } = await createApprovedCapture(request);
    // The QA reviewer changes the priority before sending.
    const body = await submissionFor(request, id, { priority: 'HIGH', title: 'Edited: coupon ignored', labels: ['bugsnap-ai', 'checkout'] });

    const response = await submit(request, id, body);

    expect(response.status()).toBe(201);
    const submission = await response.json();
    const [item] = await items(request);
    expect(submission).toMatchObject({
      captureId: id,
      reportId: report.id,
      reportVersion: 1,
      status: 'created',
      projectKey: 'BUGSNAP',
      priority: 'HIGH',
      workItem: { id: item.id, key: 'BUGSNAP-1', url: `${FLOWPILOT_WEB_URL}/work-items/${item.id}` },
      attachment: { status: 'attached', note: '' },
      linkedExisting: false,
    });
    expect(item).toMatchObject({
      type: 'BUG',
      status: 'TODO',
      priority: 'HIGH',
      title: 'Edited: coupon ignored',
      project_id: PROJECT_ID,
      labels: ['bugsnap-ai', 'checkout', `bugsnap-${report.id.replace(/-/g, '').slice(0, 12)}`],
    });
    expect(item.description).toContain('Possible causes (AI-generated hypotheses, not confirmed)');
    const [attachment] = (await fakeState(request)).attachments;
    expect(attachment).toMatchObject({ work_item_id: item.id, original_file_name: `bugsnap-screenshot-${id.split('-')[0]}.png`, first_bytes: '89504e470d0a1a0a' });

    // Stored in BugSnap AI and linked to the report.
    const db = await flowPilotDb();
    const { rows } = await db.query('SELECT * FROM flowpilot_submissions WHERE report_id = $1', [report.id]);
    expect(rows[0]).toMatchObject({ status: 'created', work_item_id: item.id, work_item_key: 'BUGSNAP-1', work_item_url: `${FLOWPILOT_WEB_URL}/work-items/${item.id}` });
    expect(rows[0].submitted_at).toBeInstanceOf(Date);
    const data = await getCaptureFlowPilot(request, id);
    expect(data.submission).toMatchObject({ status: 'created', workItem: { key: 'BUGSNAP-1' } });
    expect(JSON.stringify(data)).not.toContain(PROJECT_ID); // internal FlowPilot project ID not exposed here
  });

  test('F-21: nothing is sent without confirmation, and unapproved or stale reports are refused', async ({ request }) => {
    const { id } = await createApprovedCapture(request);
    const body = await submissionFor(request, id);

    await expectError(await submit(request, id, { ...body, confirm: undefined }), 400, 'FLOWPILOT_NOT_CONFIRMED');
    await expectError(await submit(request, id, { ...body, revision: body.revision - 1 }), 409, 'REPORT_CONFLICT');
    const unapproved = await createApprovedCapture(request, { approve: false });
    await expectError(await submit(request, unapproved.id, { ...body, revision: unapproved.report.revision }), 409, 'REPORT_NOT_APPROVED');
    expect(await items(request)).toHaveLength(0);
  });

  test('F-22: request validation: title, priority and labels', async ({ request }) => {
    const { id } = await createApprovedCapture(request);
    const body = await submissionFor(request, id);
    const cases = [
      [{ title: '' }, 'title'],
      [{ title: 'x'.repeat(201) }, 'title'],
      [{ title: 'two\nlines' }, 'title'],
      [{ priority: 'HIGHEST' }, 'priority'],
      [{ priority: 'high' }, 'priority'],
      [{ labels: ['x'.repeat(51)] }, 'labels[0]'],
      [{ labels: Array.from({ length: 20 }, (_, i) => `l${i}`) }, 'labels'],
      [{ description: 'x'.repeat(10_001) }, 'description'],
    ];
    for (const [override, field] of cases) {
      const error = await expectError(await submit(request, id, { ...body, ...override }), 400, 'VALIDATION_FAILED');
      expect(error.details.map((d) => d.field), JSON.stringify(override).slice(0, 40)).toContain(field);
    }
    expect(await items(request)).toHaveLength(0);
  });

  test('F-23: duplicate submission: a second send is refused; simultaneous sends create exactly one Bug', async ({ request }) => {
    const first = await createApprovedCapture(request);
    const body = await submissionFor(request, first.id);
    expect((await submit(request, first.id, body)).status()).toBe(201);
    const error = await expectError(await submit(request, first.id, body), 409, 'FLOWPILOT_ALREADY_SUBMITTED');
    expect(error.message).toContain('BUGSNAP-1');

    const second = await createApprovedCapture(request);
    const secondBody = await submissionFor(request, second.id);
    const statuses = (await Promise.all([1, 2, 3].map(() => submit(request, second.id, secondBody)))).map((r) => r.status()).sort();
    expect(statuses).toEqual([201, 409, 409]);
    expect(await items(request)).toHaveLength(2);
  });

  test('F-24: expired token: BugSnap AI signs in again and retries once; one Bug is created', async ({ request }) => {
    const { id } = await createApprovedCapture(request);
    const body = await submissionFor(request, id);
    const loginsBefore = (await fakeState(request)).loginCount;
    await fakeFlowPilot(request, '/__expire-tokens');

    expect((await submit(request, id, body)).status()).toBe(201);

    expect((await fakeState(request)).loginCount).toBe(loginsBefore + 1);
    expect(await items(request)).toHaveLength(1);
  });

  test('F-25: a token close to expiry is renewed before use', async ({ request }) => {
    await fakeFlowPilot(request, '/__config', { tokenTtlSeconds: 30 }); // inside the 60-second margin
    await flowPilotStatus(request);
    const logins = (await fakeState(request)).loginCount;

    await flowPilotStatus(request);

    expect((await fakeState(request)).loginCount).toBeGreaterThan(logins);
  });

  test('F-26: timeout AFTER FlowPilot created the Bug: the retry links it instead of creating a duplicate', async ({ request }) => {
    test.setTimeout(30_000);
    const { id } = await createApprovedCapture(request);
    const body = await submissionFor(request, id);
    await fakeFlowPilot(request, '/__fail', { path: '^/api/work-items$', method: 'POST', mode: 'create-then-hang', delayMs: 4000 });

    const error = await expectError(await submit(request, id, body), 504, 'FLOWPILOT_RESULT_UNKNOWN');
    expect(error.message).toContain('retrying is safe');
    expect(await items(request)).toHaveLength(1);
    expect((await getCaptureFlowPilot(request, id)).submission.status).toBe('unknown');

    const retry = await submit(request, id, body);

    expect(retry.status()).toBe(201);
    expect(await retry.json()).toMatchObject({ status: 'created', linkedExisting: true, workItem: { key: 'BUGSNAP-1' } });
    expect(await items(request)).toHaveLength(1);
  });

  test('F-27: FlowPilot unavailable (503) on create: result unknown; the retry checks, then creates once', async ({ request }) => {
    const { id } = await createApprovedCapture(request);
    const body = await submissionFor(request, id);
    await fakeFlowPilot(request, '/__fail', { path: '^/api/work-items$', method: 'POST', status: 503 });

    await expectError(await submit(request, id, body), 502, 'FLOWPILOT_RESULT_UNKNOWN');
    const retry = await submit(request, id, body);

    expect(retry.status()).toBe(201);
    expect((await retry.json()).linkedExisting).toBe(false);
    const state = await fakeState(request);
    expect(state.requests.some((r) => r.method === 'GET' && r.path === '/api/work-items')).toBe(true); // checked first
    expect(state.workItems).toHaveLength(1);
  });

  test('F-28: FlowPilot refusals (permission, validation, rate limit) fail cleanly and can be retried', async ({ request }) => {
    const { id } = await createApprovedCapture(request);
    const body = await submissionFor(request, id);

    await fakeFlowPilot(request, '/__fail', { path: '^/api/work-items$', method: 'POST', status: 403, body: { detail: 'Permission required: work_items:create' } });
    const forbidden = await expectError(await submit(request, id, body), 403, 'FLOWPILOT_PERMISSION_DENIED');
    expect(forbidden.message).toContain('Permission required: work_items:create');

    await fakeFlowPilot(request, '/__fail', {
      path: '^/api/work-items$', method: 'POST', status: 422,
      body: { detail: 'Request validation failed', errors: [{ field: 'body.title', message: 'Contact admin@example.com', type: 'value_error' }] },
    });
    const rejected = await expectError(await submit(request, id, body), 422, 'FLOWPILOT_REJECTED');
    expect(rejected.details).toEqual([{ field: 'body.title', message: 'Contact [REDACTED_EMAIL]' }]);

    await fakeFlowPilot(request, '/__fail', { path: '^/api/work-items$', method: 'POST', status: 429, headers: { 'Retry-After': '12' } });
    const limited = await submit(request, id, body);
    await expectError(limited, 429, 'FLOWPILOT_RATE_LIMITED');
    expect(limited.headers()['retry-after']).toBe('12');

    expect((await getCaptureFlowPilot(request, id)).submission.status).toBe('failed');
    expect((await submit(request, id, body)).status()).toBe(201);
    expect(await items(request)).toHaveLength(1);
  });

  test('F-29: inactive project or wrong password at submit time: nothing is created', async ({ request }) => {
    const { id } = await createApprovedCapture(request);
    const body = await submissionFor(request, id);

    await fakeFlowPilot(request, '/__config', { projectStatus: 'INACTIVE' });
    await expectError(await submit(request, id, body), 409, 'FLOWPILOT_NOT_READY');

    await resetFlowPilot(request);
    await fakeFlowPilot(request, '/__config', { password: 'rotated' });
    await expectError(await submit(request, id, body), 502, 'FLOWPILOT_AUTH_FAILED');
    expect(await items(request)).toHaveLength(0);
    await sleep(1700);
  });
});

test.describe('Screenshot attachments', () => {
  test('F-30: a failed upload keeps the Bug and reports why; not requested → no upload', async ({ request }) => {
    const { id } = await createApprovedCapture(request);
    await fakeFlowPilot(request, '/__fail', { path: '/attachments$', method: 'POST', status: 500 });

    const submission = await (await submit(request, id, await submissionFor(request, id))).json();

    expect(submission).toMatchObject({ status: 'created', attachment: { status: 'failed' } });
    expect(submission.attachment.note).toContain('FlowPilot is unavailable');
    expect(await items(request)).toHaveLength(1);

    const other = await createApprovedCapture(request);
    const plain = await (await submit(request, other.id, await submissionFor(request, other.id, { attachScreenshot: false }))).json();
    expect(plain.attachment).toEqual({ status: 'not_requested', note: '' });
    expect((await fakeState(request)).requests.filter((r) => r.path.endsWith('/attachments'))).toHaveLength(1);
  });

  test('F-31: a screenshot file that is not a real image is not uploaded', async ({ request }) => {
    const { id } = await createApprovedCapture(request);
    const db = await flowPilotDb();
    const { rows } = await db.query('SELECT screenshot_file_name FROM captures WHERE id = $1', [id]);
    const fs = await import('node:fs/promises');
    const path = await import('node:path');
    await fs.writeFile(path.join(FLOWPILOT_TEST_ENV.UPLOADS_DIR, 'screenshots', rows[0].screenshot_file_name), '<html>not a png</html>');

    const submission = await (await submit(request, id, await submissionFor(request, id))).json();

    expect(submission.attachment).toEqual({ status: 'skipped', note: 'The screenshot file is not a valid image.' });
    expect((await fakeState(request)).attachments).toHaveLength(0);
  });
});

test.describe('Secrets stay out of logs and responses', () => {
  test('F-40: the backend log never contains the FlowPilot password or token; an unreachable FlowPilot is explained', async ({ request }) => {
    test.setTimeout(60_000);
    const port = 5113;
    const backend = await startBackend({ port, env: { ...FLOWPILOT_TEST_ENV, PORT: String(port), DB_NAME: FLOWPILOT_DATABASE } });
    const unreachable = await startBackend({ port: 5114, env: { ...FLOWPILOT_TEST_ENV, PORT: '5114', DB_NAME: FLOWPILOT_DATABASE, FLOWPILOT_API_URL: 'http://localhost:5999' } });
    try {
      const B = backend.url;
      const ctx = await playwrightRequest.newContext();
      const { id } = await createApprovedCapture(ctx, { base: B });
      await fakeFlowPilot(request, '/__expire-tokens');
      expect((await ctx.post(`${B}/api/captures/${id}/flowpilot`, { data: await submissionFor(ctx, id, {}, B) })).status()).toBe(201);
      await fakeFlowPilot(request, '/__config', { password: 'rotated' });
      await fakeFlowPilot(request, '/__expire-tokens');
      expect((await (await ctx.get(`${B}/api/flowpilot/status`)).json()).status).toBe('error');

      const down = await (await ctx.get(`${unreachable.url}/api/flowpilot/status`)).json();
      expect(down).toMatchObject({ status: 'error', error: { code: 'FLOWPILOT_UNAVAILABLE' } });
      expect(down.error.message).toContain('cannot be reached at http://localhost:5999');
      await ctx.dispose();

      const log = backend.output();
      const fake = await fakeState(request);
      expect(log).toContain('created FlowPilot work item BUGSNAP-');
      expect(log).toContain('FlowPilot rejected the BugSnap AI account');
      for (const secret of [FLOWPILOT_TEST_ENV.FLOWPILOT_PASSWORD, 'rotated', ...fake.validTokens, 'fake-signature-', 'Bearer ']) {
        expect(log, `log contains ${secret}`).not.toContain(secret);
      }
    } finally {
      await backend.stop();
      await unreachable.stop();
      await fakeFlowPilot(request, '/__reset');
    }
  });
});
