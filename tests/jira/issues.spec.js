// Milestone 9 — Jira projects, issue types, fields, field mapping and issue creation.
// Runs against the fake Jira Cloud API (mocked responses; no real Jira account).
import { test, expect } from '@playwright/test';
import {
  api,
  connectJira,
  createApprovedCapture,
  expectError,
  FAKE_SITE_URL,
  fakeJira,
  fakeState,
  getCaptureJira,
  jiraDb,
  resetJira,
  submissionFor,
  submit,
} from './helpers.js';

test.beforeEach(async ({ request }) => {
  await resetJira(request);
  await connectJira(request);
});

const issuesIn = async (request) => (await fakeState(request)).issues;

test.describe('Projects, issue types and fields', () => {
  test('J-20: project retrieval lists only projects where the user can create issues', async ({ request }) => {
    const response = await request.get(api('/api/jira/projects'));

    expect(response.status()).toBe(200);
    const body = await response.json();
    expect(body.projects.map((p) => p.key)).toEqual(['QA', 'CUST', 'NOATTACH']); // not READONLY
    expect(body.projects[0]).toEqual({ id: '10000', key: 'QA', name: 'QA Project', avatarUrl: `${FAKE_SITE_URL}/avatar/10000` });
    // BugSnap AI asks Jira for "projects where I can create issues".
    const projectRequest = (await fakeState(request)).requests.find((r) => r.path.endsWith('/project/search'));
    expect(projectRequest.query.action).toBe('create');
  });

  test('J-21: a user without create permission in any project gets an empty list', async ({ request }) => {
    await fakeJira(request, '/__config', { createProjectsVisible: false });

    const body = await (await request.get(api('/api/jira/projects'))).json();

    expect(body).toMatchObject({ projects: [], total: 0 });
  });

  test('J-22: issue types differ per project; sub-tasks are left out', async ({ request }) => {
    const qa = await (await request.get(api('/api/jira/projects/QA/issue-types'))).json();
    const cust = await (await request.get(api('/api/jira/projects/CUST/issue-types'))).json();

    expect(qa.issueTypes.map((t) => t.name)).toEqual(['Bug', 'Task']);
    expect(cust.issueTypes.map((t) => t.name)).toEqual(['Bug', 'Incident']);
    await expectError(await request.get(api('/api/jira/projects/NOPE/issue-types')), 404, 'JIRA_NOT_FOUND');
    await expectError(await request.get(api('/api/jira/projects/not-a-key/issue-types')), 400, 'VALIDATION_FAILED');
  });

  test('J-23: fields, required fields and priorities come from each project', async ({ request }) => {
    const qaBug = await (await request.get(api('/api/jira/projects/QA/issue-types/10001/fields'))).json();
    expect(qaBug).toMatchObject({
      priorityRequired: false,
      supports: { description: true, labels: true, priority: true },
      captureIdField: { fieldId: 'customfield_10050', name: 'BugSnap capture ID', kind: 'string' },
      inputFields: [],
      blockingFields: [],
      permissions: { createIssues: true, createAttachments: true },
      attachments: { enabled: true, uploadLimit: 10_485_760 },
    });
    expect(qaBug.priorities.map((p) => p.name)).toEqual(['Highest', 'High', 'Medium', 'Low', 'Lowest']);

    const qaTask = await (await request.get(api('/api/jira/projects/QA/issue-types/10002/fields'))).json();
    expect(qaTask.priorities).toBeNull(); // no Priority field on this screen
    expect(qaTask.supports.priority).toBe(false);

    const custBug = await (await request.get(api('/api/jira/projects/CUST/issue-types/10001/fields'))).json();
    expect(custBug.priorities.map((p) => p.name)).toEqual(['P1', 'P2', 'P3']);
    expect(custBug.priorityRequired).toBe(true);
    expect(custBug.inputFields).toEqual([
      { fieldId: 'customfield_10100', name: 'Team', kind: 'option', required: true, allowedValues: [{ id: '20001', name: 'Web' }, { id: '20002', name: 'Mobile' }] },
      { fieldId: 'customfield_10101', name: 'Story points', kind: 'number', required: true, allowedValues: [] },
    ]);

    const incident = await (await request.get(api('/api/jira/projects/CUST/issue-types/10004/fields'))).json();
    expect(incident.blockingFields).toEqual([{ fieldId: 'customfield_10200', name: 'Affected services' }]);

    const noAttach = await (await request.get(api('/api/jira/projects/NOATTACH/issue-types/10001/fields'))).json();
    expect(noAttach.permissions).toEqual({ createIssues: true, createAttachments: false });
  });

  test('J-24: Jira unavailable while loading projects gives a clear error', async ({ request }) => {
    await fakeJira(request, '/__fail', { path: 'project/search', status: 503 });

    const error = await expectError(await request.get(api('/api/jira/projects')), 502, 'JIRA_UNAVAILABLE');
    expect(error.message).toContain('Jira is unavailable');

    expect((await request.get(api('/api/jira/projects'))).status()).toBe(200); // recovers
  });

  test('J-25: a rate limit while loading projects returns 429 with Retry-After', async ({ request }) => {
    await fakeJira(request, '/__fail', { path: 'project/search', status: 429, headers: { 'Retry-After': '17' } });

    const response = await request.get(api('/api/jira/projects'));

    await expectError(response, 429, 'JIRA_RATE_LIMITED');
    expect(response.headers()['retry-after']).toBe('17');
  });

  test('J-26: Jira not connected → JIRA_NOT_CONNECTED for every Jira call', async ({ request }) => {
    await request.post(api('/api/jira/disconnect'), { data: { confirm: true } });
    await expectError(await request.get(api('/api/jira/projects')), 409, 'JIRA_NOT_CONNECTED');
    await expectError(await request.get(api('/api/jira/projects/QA/issue-types')), 409, 'JIRA_NOT_CONNECTED');
  });
});

test.describe('Field mapping and the Jira draft', () => {
  test('J-30: only approved reports get a draft', async ({ request }) => {
    const { id } = await createApprovedCapture(request, { approve: false });

    const data = await getCaptureJira(request, id);

    expect(data).toMatchObject({ report: { status: 'reviewed' }, draft: null, submission: null });
    const body = { confirm: true, revision: data.report.revision, projectKey: 'QA', issueTypeId: '10001', summary: 'x', description: '' };
    await expectError(await submit(request, id, body), 409, 'REPORT_NOT_APPROVED');
    expect(await issuesIn(request)).toHaveLength(0);
  });

  test('J-31: the draft maps the approved report, sanitized, without inventing anything', async ({ request }) => {
    const { id, report } = await createApprovedCapture(request);

    const { draft } = await getCaptureJira(request, id);

    expect(draft.summary).toBe('Coupon is not applied at checkout');
    expect(draft.labels).toEqual(['bugsnap-ai']);
    expect(draft.trackingLabel).toBe(`bugsnap-${report.id.replace(/-/g, '').slice(0, 12)}`);
    expect(draft).toMatchObject({ severity: 'critical', reportPriority: 'high', suggestedPriorityName: 'Highest' });
    expect(draft.screenshot).toEqual({ mimeType: 'image/png', sizeBytes: expect.any(Number), attachable: true });

    const d = draft.description;
    expect(d).toContain('## Description\nAfter applying the SPRING coupon');
    expect(d).toContain('## Steps to reproduce\n1. Open https://shop.example.com/checkout\n2. Apply coupon SPRING\n3. Look at the order total');
    expect(d).toContain('## Expected result\nThe total is reduced by 10%.');
    expect(d).toContain('## Actual result\nThe total stays the same');
    expect(d).toContain('## Environment\n- Page URL: https://shop.example.com/checkout');
    expect(d).toContain('- Browser: Google Chrome 157.0.8103.51');
    expect(d).toContain(`- Capture ID: ${id}`);
    expect(d).toContain('- Severity: Critical');
    // Observed evidence and AI hypotheses are separate sections, and hypotheses are labelled.
    const evidenceAt = d.indexOf('## Observed evidence (from the captured data)');
    const causesAt = d.indexOf('## Possible causes (AI-generated hypotheses, not confirmed)');
    expect(evidenceAt).toBeGreaterThan(-1);
    expect(causesAt).toBeGreaterThan(evidenceAt);
    expect(d.slice(evidenceAt, causesAt)).toContain('Reproduced twice on staging (source: QA reviewer)');
    expect(d.slice(evidenceAt, causesAt)).not.toContain('coupon response is read before');
    expect(d.slice(causesAt)).toContain('The coupon response is read before it has loaded. (confidence: medium).');
    // Sanitized like the exports.
    expect(d).toContain('[REDACTED_EMAIL]');
    expect(d).not.toContain('buyer@example.com');
  });

  test('J-32: missing information is left out, not made up', async ({ request }) => {
    const { id } = await createApprovedCapture(request, {
      capture: { environment: { browserName: 'Google Chrome' }, jsErrors: { included: false } },
      review: { possibleCauses: [] },
    });

    const { draft } = await getCaptureJira(request, id);

    expect(draft.description).not.toContain('## Possible causes');
    expect(draft.description).not.toContain('## JavaScript errors');
    expect(draft.description).not.toContain('Operating system');
    expect(draft.description).not.toContain('Timezone');
    expect(draft.description).toContain('- Browser: Google Chrome');
  });
});

test.describe('Creating Jira issues', () => {
  test('J-40: issue creation maps every field, stores the link and attaches the screenshot', async ({ request }) => {
    const { id, report } = await createApprovedCapture(request);
    const body = await submissionFor(request, id, { summary: 'Edited: coupon not applied', labels: ['bugsnap-ai', 'checkout'] });

    const response = await submit(request, id, body);

    expect(response.status()).toBe(201);
    const submission = await response.json();
    expect(submission).toMatchObject({
      captureId: id,
      reportId: report.id,
      reportVersion: 1,
      status: 'created',
      projectKey: 'QA',
      issue: { id: '10001', key: 'QA-1', url: `${FAKE_SITE_URL}/browse/QA-1` },
      attachment: { status: 'attached', note: '' },
      linkedExisting: false,
    });
    expect(Date.parse(submission.submittedAt)).toBeGreaterThan(Date.now() - 60_000);

    const [issue] = await issuesIn(request);
    expect(issue.fields.summary).toBe('Edited: coupon not applied');
    expect(issue.fields.issuetype).toEqual({ id: '10001' });
    expect(issue.fields.priority).toEqual({ id: '1' });
    // The user's labels plus the tracking label (duplicate protection).
    expect(issue.fields.labels).toEqual(['bugsnap-ai', 'checkout', `bugsnap-${report.id.replace(/-/g, '').slice(0, 12)}`]);
    expect(issue.fields.customfield_10050).toBe(id); // capture ID custom field
    // Description in Atlassian Document Format.
    expect(issue.fields.description).toMatchObject({ type: 'doc', version: 1 });
    const headings = issue.fields.description.content.filter((n) => n.type === 'heading').map((n) => n.content[0].text);
    expect(headings).toEqual(expect.arrayContaining(['Description', 'Steps to reproduce', 'Expected result', 'Actual result', 'Environment', 'BugSnap AI']));
    expect(issue.fields.description.content.some((n) => n.type === 'orderedList' && n.content.length === 3)).toBe(true);
    // Screenshot: a real PNG in the "file" field.
    expect(issue.attachments).toHaveLength(1);
    expect(issue.attachments[0]).toMatchObject({ mimeType: 'image/png', filename: `bugsnap-screenshot-${id.split('-')[0]}.png` });
    expect(issue.attachments[0].firstBytes).toBe('89504e470d0a1a0a');

    // Stored and linked to the report.
    const db = await jiraDb();
    const { rows } = await db.query('SELECT * FROM jira_submissions WHERE report_id = $1', [report.id]);
    expect(rows[0]).toMatchObject({ capture_id: id, jira_issue_id: '10001', jira_issue_key: 'QA-1', jira_issue_url: `${FAKE_SITE_URL}/browse/QA-1`, status: 'created' });
    expect(rows[0].submitted_at).toBeInstanceOf(Date);
    const data = await getCaptureJira(request, id);
    expect(data.submission).toMatchObject({ status: 'created', issue: { key: 'QA-1' } });
    expect(JSON.stringify(data)).not.toContain(rows[0].jira_cloud_id); // internal detail not exposed
  });

  test('J-41: nothing is sent without explicit confirmation', async ({ request }) => {
    const { id } = await createApprovedCapture(request);
    const body = await submissionFor(request, id);

    await expectError(await submit(request, id, { ...body, confirm: undefined }), 400, 'JIRA_NOT_CONFIRMED');
    await expectError(await submit(request, id, { ...body, confirm: 'yes' }), 400, 'JIRA_NOT_CONFIRMED');
    expect(await issuesIn(request)).toHaveLength(0);
  });

  test('J-42: duplicate submission: a second send is refused and no second issue is created', async ({ request }) => {
    const { id } = await createApprovedCapture(request);
    const body = await submissionFor(request, id);
    expect((await submit(request, id, body)).status()).toBe(201);

    const error = await expectError(await submit(request, id, body), 409, 'JIRA_ALREADY_SUBMITTED');

    expect(error.message).toContain('QA-1');
    expect(await issuesIn(request)).toHaveLength(1);
  });

  test('J-43: duplicate submission: two clicks at the same time create exactly one issue', async ({ request }) => {
    const { id } = await createApprovedCapture(request);
    const body = await submissionFor(request, id);

    const responses = await Promise.all([submit(request, id, body), submit(request, id, body), submit(request, id, body)]);

    const statuses = responses.map((r) => r.status()).sort();
    expect(statuses).toEqual([201, 409, 409]);
    expect(await issuesIn(request)).toHaveLength(1);
  });

  test('J-44: an edited (stale) report revision is refused', async ({ request }) => {
    const { id } = await createApprovedCapture(request);
    const body = await submissionFor(request, id);

    await expectError(await submit(request, id, { ...body, revision: body.revision - 1 }), 409, 'REPORT_CONFLICT');
    expect(await issuesIn(request)).toHaveLength(0);
  });

  test('J-45: permission failure: no create permission in the project', async ({ request }) => {
    const { id } = await createApprovedCapture(request);
    const body = await submissionFor(request, id, { projectKey: 'READONLY' });

    const error = await expectError(await submit(request, id, body), 403, 'JIRA_PERMISSION_DENIED');

    expect(error.message).toContain('READONLY');
    expect(await issuesIn(request)).toHaveLength(0);
  });

  test('J-46: permission failure from Jira on create is recorded as failed, and can be retried', async ({ request }) => {
    const { id } = await createApprovedCapture(request);
    const body = await submissionFor(request, id);
    await fakeJira(request, '/__fail', { path: '^/rest/api/3/issue$', method: 'POST', status: 403, body: { errorMessages: ['You do not have permission to create issues in this project.'], errors: {} } });

    const error = await expectError(await submit(request, id, body), 403, 'JIRA_PERMISSION_DENIED');
    expect(error.details).toEqual([{ field: 'jira', message: 'You do not have permission to create issues in this project.' }]);
    expect((await getCaptureJira(request, id)).submission).toMatchObject({ status: 'failed', lastError: { code: 'JIRA_PERMISSION_DENIED' } });

    expect((await submit(request, id, body)).status()).toBe(201);
    expect(await issuesIn(request)).toHaveLength(1);
  });

  test('J-47: rate limit on create: 429 with Retry-After, nothing created, retry works', async ({ request }) => {
    const { id } = await createApprovedCapture(request);
    const body = await submissionFor(request, id);
    await fakeJira(request, '/__fail', { path: '^/rest/api/3/issue$', method: 'POST', status: 429, headers: { 'Retry-After': '17' } });

    const response = await submit(request, id, body);

    await expectError(response, 429, 'JIRA_RATE_LIMITED');
    expect(response.headers()['retry-after']).toBe('17');
    expect((await getCaptureJira(request, id)).submission.status).toBe('failed');
    expect((await submit(request, id, body)).status()).toBe(201);
    expect(await issuesIn(request)).toHaveLength(1);
  });

  test('J-48: Jira unavailable (503) on create: result unknown; the retry checks Jira, then creates once', async ({ request }) => {
    const { id } = await createApprovedCapture(request);
    const body = await submissionFor(request, id);
    await fakeJira(request, '/__fail', { path: '^/rest/api/3/issue$', method: 'POST', status: 503 });

    const error = await expectError(await submit(request, id, body), 502, 'JIRA_RESULT_UNKNOWN');
    expect(error.message).toContain('retrying is safe');
    expect((await getCaptureJira(request, id)).submission.status).toBe('unknown');

    const retry = await submit(request, id, body);
    expect(retry.status()).toBe(201);
    expect((await retry.json()).linkedExisting).toBe(false);
    const fake = await fakeState(request);
    expect(fake.requests.some((r) => r.path.endsWith('/search/jql'))).toBe(true); // checked first
    expect(fake.issues).toHaveLength(1);
  });

  test('J-49: Jira times out AFTER creating the issue: the retry links it instead of creating a duplicate', async ({ request }) => {
    test.setTimeout(30_000);
    const { id } = await createApprovedCapture(request);
    const body = await submissionFor(request, id);
    await fakeJira(request, '/__fail', { path: '^/rest/api/3/issue$', method: 'POST', mode: 'create-then-hang', delayMs: 4000 });

    await expectError(await submit(request, id, body), 504, 'JIRA_RESULT_UNKNOWN');
    expect(await issuesIn(request)).toHaveLength(1); // Jira did create it

    const retry = await submit(request, id, body);

    expect(retry.status()).toBe(201);
    expect(await retry.json()).toMatchObject({ status: 'created', linkedExisting: true, issue: { key: 'QA-1' } });
    expect(await issuesIn(request)).toHaveLength(1); // still one
  });

  test('J-50: Jira field errors are passed on and the submission can be fixed', async ({ request }) => {
    const { id } = await createApprovedCapture(request);
    const body = await submissionFor(request, id);
    await fakeJira(request, '/__fail', {
      path: '^/rest/api/3/issue$',
      method: 'POST',
      status: 400,
      body: { errorMessages: [], errors: { summary: 'Summary contains a forbidden word. Contact admin@example.com.' } },
    });

    const error = await expectError(await submit(request, id, body), 422, 'JIRA_REJECTED');

    // Jira's message is shown, redacted like everything else.
    expect(error.details).toEqual([{ field: 'summary', message: 'Summary contains a forbidden word. Contact [REDACTED_EMAIL].' }]);
    expect((await submit(request, id, body)).status()).toBe(201);
  });

  test('J-51: expired token during submission: refreshed and the issue is created once', async ({ request }) => {
    const { id } = await createApprovedCapture(request);
    const body = await submissionFor(request, id);
    await fakeJira(request, '/__expire-access-tokens');

    expect((await submit(request, id, body)).status()).toBe(201);
    expect((await fakeState(request)).refreshes).toBe(1);
    expect(await issuesIn(request)).toHaveLength(1);
  });

  test('J-52: revoked authorization during submission: reconnect required, nothing created', async ({ request }) => {
    const { id } = await createApprovedCapture(request);
    const body = await submissionFor(request, id);
    await fakeJira(request, '/__revoke');

    await expectError(await submit(request, id, body), 409, 'JIRA_REAUTH_REQUIRED');
    expect(await issuesIn(request)).toHaveLength(0);
  });
});

test.describe('Project-specific fields and validation', () => {
  test('J-60: required custom fields must be filled; then they are sent with the right types', async ({ request }) => {
    const { id } = await createApprovedCapture(request);
    const base = await submissionFor(request, id, { projectKey: 'CUST', priorityId: '10' });

    const missing = await expectError(await submit(request, id, base), 400, 'VALIDATION_FAILED');
    expect(missing.details.map((d) => d.field)).toEqual(['extraFields.customfield_10100', 'extraFields.customfield_10101']);

    const response = await submit(request, id, { ...base, extraFields: { customfield_10100: '20002', customfield_10101: '3' } });
    expect(response.status()).toBe(201);
    const [issue] = await issuesIn(request);
    expect(issue.key).toBe('CUST-1');
    expect(issue.fields.customfield_10100).toEqual({ id: '20002' });
    expect(issue.fields.customfield_10101).toBe(3);
    expect(issue.fields.priority).toEqual({ id: '10' });
    expect(issue.fields.customfield_10050).toBeUndefined(); // not on this project's screen
  });

  test('J-61: priorities must belong to the chosen project', async ({ request }) => {
    const { id } = await createApprovedCapture(request);
    // "1" (Highest) exists in QA but not in CUST, whose priorities are P1-P3.
    const body = await submissionFor(request, id, { projectKey: 'CUST', priorityId: '1', extraFields: { customfield_10100: '20001', customfield_10101: 1 } });

    const error = await expectError(await submit(request, id, body), 400, 'VALIDATION_FAILED');

    expect(error.details).toEqual([{ field: 'priorityId', message: 'Choose one of the priorities of this Jira project.' }]);
  });

  test('J-62: an issue type with required fields BugSnap AI cannot fill is refused', async ({ request }) => {
    const { id } = await createApprovedCapture(request);
    const body = await submissionFor(request, id, { projectKey: 'CUST', issueTypeId: '10004', priorityId: '' });

    const error = await expectError(await submit(request, id, body), 400, 'VALIDATION_FAILED');

    expect(error.details[0].message).toContain('Affected services');
    expect(await issuesIn(request)).toHaveLength(0);
  });

  test('J-63: an issue type without a Priority field: no priority is sent', async ({ request }) => {
    const { id } = await createApprovedCapture(request);
    const withPriority = await submissionFor(request, id, { issueTypeId: '10002' });
    await expectError(await submit(request, id, withPriority), 400, 'VALIDATION_FAILED');

    expect((await submit(request, id, { ...withPriority, priorityId: '' })).status()).toBe(201);
    const [issue] = await issuesIn(request);
    expect(issue.fields.priority).toBeUndefined();
  });

  test('J-64: request validation: summary, labels and IDs', async ({ request }) => {
    const { id } = await createApprovedCapture(request);
    const body = await submissionFor(request, id);

    const cases = [
      [{ summary: '' }, 'summary'],
      [{ summary: 'a'.repeat(256) }, 'summary'],
      [{ summary: 'two\nlines' }, 'summary'],
      [{ labels: ['has space'] }, 'labels[0]'],
      [{ labels: Array.from({ length: 11 }, (_, i) => `l${i}`) }, 'labels'],
      [{ projectKey: 'qa; DROP TABLE' }, 'projectKey'],
      [{ issueTypeId: '../10001' }, 'issueTypeId'],
      [{ priorityId: 'high' }, 'priorityId'],
      [{ description: 'x'.repeat(30_001) }, 'description'],
      [{ extraFields: { 'summary': 'x' } }, 'extraFields.summary'],
    ];
    for (const [override, field] of cases) {
      const error = await expectError(await submit(request, id, { ...body, ...override }), 400, 'VALIDATION_FAILED');
      expect(error.details.map((d) => d.field), JSON.stringify(override).slice(0, 60)).toContain(field);
    }
    expect(await issuesIn(request)).toHaveLength(0);
  });
});

test.describe('Screenshot attachments', () => {
  test('J-70: no attachment permission: the issue is created and the screenshot is skipped with a reason', async ({ request }) => {
    const { id } = await createApprovedCapture(request);
    const body = await submissionFor(request, id, { projectKey: 'NOATTACH' });

    const submission = await (await submit(request, id, body)).json();

    expect(submission).toMatchObject({ status: 'created', issue: { key: 'NOATTACH-1' } });
    expect(submission.attachment).toEqual({ status: 'skipped', note: 'Your Jira account has no permission to add attachments in this project.' });
    expect((await issuesIn(request))[0].attachments).toHaveLength(0);
  });

  test('J-71: attachments turned off on the site: skipped', async ({ request }) => {
    await fakeJira(request, '/__config', { attachmentsEnabled: false });
    const { id } = await createApprovedCapture(request);

    const submission = await (await submit(request, id, await submissionFor(request, id))).json();

    expect(submission.attachment).toEqual({ status: 'skipped', note: 'Attachments are turned off on this Jira site.' });
  });

  test('J-72: a failed upload keeps the created issue and reports the attachment failure', async ({ request }) => {
    const { id } = await createApprovedCapture(request);
    await fakeJira(request, '/__fail', { path: '/attachments$', method: 'POST', status: 500 });

    const response = await submit(request, id, await submissionFor(request, id));

    expect(response.status()).toBe(201);
    const submission = await response.json();
    expect(submission).toMatchObject({ status: 'created', attachment: { status: 'failed' } });
    expect(submission.attachment.note).toContain('Jira is unavailable');
  });

  test('J-73: attachment not requested: no upload', async ({ request }) => {
    const { id } = await createApprovedCapture(request);

    const submission = await (await submit(request, id, await submissionFor(request, id, { attachScreenshot: false }))).json();

    expect(submission.attachment).toEqual({ status: 'not_requested', note: '' });
    expect((await fakeState(request)).requests.some((r) => r.path.endsWith('/attachments'))).toBe(false);
  });

  test('J-74: attachment type validation: a screenshot file that is not a real image is not uploaded', async ({ request }) => {
    const { id } = await createApprovedCapture(request);
    // Corrupt the stored file (simulates a tampered upload folder).
    const db = await jiraDb();
    const { rows } = await db.query('SELECT screenshot_file_name FROM captures WHERE id = $1', [id]);
    const fs = await import('node:fs/promises');
    const path = await import('node:path');
    const { JIRA_TEST_ENV } = await import('../../playwright.config.js');
    await fs.writeFile(path.join(JIRA_TEST_ENV.UPLOADS_DIR, 'screenshots', rows[0].screenshot_file_name), '<html>not a png</html>');

    const submission = await (await submit(request, id, await submissionFor(request, id))).json();

    expect(submission.attachment).toEqual({ status: 'skipped', note: 'The screenshot file is not a valid image.' });
    expect((await issuesIn(request))[0].attachments).toHaveLength(0);
  });
});
