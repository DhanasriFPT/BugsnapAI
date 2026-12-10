// Milestone 9 — Screens 9 (Settings → Jira), 10 (Send to Jira form) and 11 (result) in a
// real browser, against the Jira test backend (5110) and the fake Jira server.
import { test, expect } from '@playwright/test';
import { api, connectJira, createApprovedCapture, FAKE_SITE_URL, fakeJira, fakeState, resetJira } from './helpers.js';

test.beforeEach(async ({ request }) => {
  await resetJira(request);
});

const statusPill = (page) => page.getByTestId('jira-connection-status');
// Required fields show " *" after the label.
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const jiraForm = (page) => page.getByRole('form', { name: 'Send to Jira' });
const field = (page, label) => jiraForm(page).getByLabel(new RegExp(`^${escapeRegExp(label)}( \\*)?$`));

async function chooseProjectAndType(page, project, type) {
  await expect(field(page, 'Jira project')).toBeEnabled();
  await field(page, 'Jira project').selectOption({ label: project });
  await expect(field(page, 'Issue type')).toBeEnabled();
  await field(page, 'Issue type').selectOption({ label: type });
}

test.describe('Screen 9: Settings → Jira integration', () => {
  test('S9-01: connect Jira through the OAuth consent flow; no tokens reach the browser', async ({ page, context }) => {
    await page.goto('/settings');
    await expect(page.getByRole('heading', { name: 'Jira integration' })).toBeVisible();
    await expect(statusPill(page)).toHaveText('Not connected');

    await page.getByRole('link', { name: 'Connect Jira' }).click();

    await expect(page).toHaveURL('/settings'); // back from Atlassian, query cleaned
    await expect(page.getByTestId('jira-settings-notice')).toContainText('Jira connected');
    await expect(statusPill(page)).toHaveText('Connected');
    await expect(page.getByTestId('jira-site-url')).toHaveText(FAKE_SITE_URL);
    await expect(page.getByTestId('jira-account')).toHaveText('Quinn Tester');
    await expect(page.getByText('Create issues and attachments')).toBeVisible();
    await expect(page.getByText('quinn.tester@example.com')).toHaveCount(0);

    // Nothing secret in browser storage or readable cookies.
    const storage = await page.evaluate(() => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage }, cookie: document.cookie }));
    expect(storage).not.toMatch(/fake-(access|refresh|code)-/);
    const cookies = await context.cookies();
    for (const cookie of cookies) expect(cookie.value).not.toMatch(/fake-(access|refresh)-/);
  });

  test('S9-02: a denied consent shows a meaningful error', async ({ page, request }) => {
    await fakeJira(request, '/__config', { consent: 'deny' });
    await page.goto('/settings');

    await page.getByRole('link', { name: 'Connect Jira' }).click();

    await expect(page.getByTestId('jira-settings-notice')).toHaveText(/access was not granted/);
    await expect(statusPill(page)).toHaveText('Not connected');
  });

  test('S9-03: disconnect asks for confirmation, then deletes the connection', async ({ page, request }) => {
    await connectJira(request);
    await page.goto('/settings');
    await expect(statusPill(page)).toHaveText('Connected');

    await page.getByRole('button', { name: 'Disconnect Jira' }).click();
    const dialog = page.getByRole('dialog', { name: 'Disconnect Jira?' });
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(statusPill(page)).toHaveText('Connected');

    await page.getByRole('button', { name: 'Disconnect Jira' }).click();
    await dialog.getByRole('button', { name: 'Disconnect', exact: true }).click();

    await expect(statusPill(page)).toHaveText('Not connected');
    await expect(page.getByTestId('jira-settings-notice')).toContainText('saved tokens were deleted');
    expect((await (await request.get(api('/api/jira/status'))).json()).status).toBe('disconnected');
  });

  test('S9-04: a revoked authorization asks the user to reconnect', async ({ page, request }) => {
    await connectJira(request);
    await fakeJira(request, '/__revoke');
    await request.get(api('/api/jira/projects')); // discovers the revocation

    await page.goto('/settings');

    await expect(statusPill(page)).toHaveText('Reconnect required');
    await expect(page.getByRole('alert')).toContainText('no longer accepts the saved authorization');
    await expect(page.getByRole('link', { name: 'Reconnect Jira' })).toBeVisible();
  });

  test('S9-05: Settings is reachable from the side navigation', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Settings', exact: true }).click();
    await expect(page).toHaveURL('/settings');
    await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
  });
});

test.describe('Bug details step 4: Send to Jira (hidden unless enabled)', () => {
  test('S10-01: a report that is not approved cannot be sent', async ({ page, request }) => {
    await connectJira(request);
    const { id } = await createApprovedCapture(request, { approve: false });

    await page.goto(`/captures/${id}/jira`);

    await expect(page.getByTestId('step4-locked')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Send to Jira' })).toHaveCount(0);
  });

  test('S10-02: not connected: Connect Jira returns to the same capture', async ({ page, request }) => {
    const { id } = await createApprovedCapture(request);
    await page.goto(`/captures/${id}/jira`);

    await page.getByRole('link', { name: 'Connect Jira' }).click();

    await expect(page).toHaveURL(new RegExp(`/captures/${id}\\?jira=connected#jira$`));
    await expect(field(page, 'Jira project')).toBeVisible();
  });

  test('S10-03 / S11-01: prefilled form, explicit confirmation, success result with Open in Jira', async ({ page, request }) => {
    await connectJira(request);
    const { id } = await createApprovedCapture(request);
    await page.goto(`/captures/${id}`);
    // With Jira enabled, Send to Jira is part of step 4 next to Export and FlowPilot.
    await expect(page.getByRole('button', { name: 'Export PDF' })).toBeVisible();
    await expect(jiraForm(page)).toBeVisible();

    // Prefilled from the approved report.
    await chooseProjectAndType(page, 'QA Project (QA)', 'Bug');
    await expect(field(page, 'Summary')).toHaveValue('Coupon is not applied at checkout');
    const description = await field(page, 'Description').inputValue();
    expect(description).toContain('## Steps to reproduce\n1. Open https://shop.example.com/checkout');
    expect(description).toContain('## Possible causes (AI-generated hypotheses, not confirmed)');
    expect(description).toContain(`- Capture ID: ${id}`);
    await expect(field(page, 'Priority')).toHaveValue('1'); // critical → Highest
    await expect(page.getByText('Suggested from severity Critical → Highest')).toBeVisible();
    await expect(field(page, 'Labels')).toHaveValue('bugsnap-ai');
    await expect(page.getByLabel(/Attach the screenshot/)).toBeChecked();

    // Editable before sending.
    await field(page, 'Summary').fill('Coupon SPRING is ignored at checkout');
    await field(page, 'Priority').selectOption({ label: 'High' });
    await field(page, 'Labels').fill('bugsnap-ai checkout');

    // Cancel: nothing is sent.
    await page.getByRole('button', { name: 'Send to Jira' }).click();
    const dialog = page.getByRole('dialog', { name: 'Create this Jira issue?' });
    await expect(dialog).toContainText('QA Project (QA)');
    await expect(dialog).toContainText('Coupon SPRING is ignored at checkout');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    expect((await fakeState(request)).issues).toHaveLength(0);

    // Confirm: created.
    await page.getByRole('button', { name: 'Send to Jira' }).click();
    await dialog.getByRole('button', { name: 'Create issue' }).click();

    const result = page.getByTestId('jira-result');
    await expect(result).toContainText('Issue successfully created!');
    await expect(page.getByTestId('jira-issue-key')).toHaveText('QA-1');
    await expect(page.getByTestId('jira-issue-url')).toHaveText(`${FAKE_SITE_URL}/browse/QA-1`);
    await expect(page.getByTestId('jira-attachment-status')).toHaveText('Screenshot attached to the issue.');
    const open = page.getByRole('link', { name: 'Open in Jira' });
    await expect(open).toHaveAttribute('href', `${FAKE_SITE_URL}/browse/QA-1`);
    await expect(open).toHaveAttribute('target', '_blank');
    await expect(open).toHaveAttribute('rel', /noopener/);

    const [issue] = (await fakeState(request)).issues;
    expect(issue.fields.summary).toBe('Coupon SPRING is ignored at checkout');
    expect(issue.fields.priority).toEqual({ id: '2' });
    expect(issue.fields.labels.slice(0, 2)).toEqual(['bugsnap-ai', 'checkout']);

    // The link to the report is kept: reloading shows the result, not the form.
    await page.reload();
    await expect(page.getByTestId('jira-issue-key')).toHaveText('QA-1');
    await expect(field(page, 'Summary')).toHaveCount(0);
  });

  test('S10-04: a failure keeps the form data and allows a retry without duplicates', async ({ page, request }) => {
    await connectJira(request);
    const { id } = await createApprovedCapture(request);
    await fakeJira(request, '/__fail', { path: '^/rest/api/3/issue$', method: 'POST', status: 503 });
    await page.goto(`/captures/${id}/jira`);
    await chooseProjectAndType(page, 'QA Project (QA)', 'Bug');
    await field(page, 'Summary').fill('My carefully edited summary');

    await page.getByRole('button', { name: 'Send to Jira' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Create issue' }).click();

    await expect(page.getByTestId('jira-submit-error')).toContainText('Jira is unavailable');
    await expect(page.getByTestId('jira-submit-error')).toContainText('retrying is safe');
    await expect(field(page, 'Summary')).toHaveValue('My carefully edited summary');

    await page.getByRole('button', { name: 'Try again' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Create issue' }).click();

    await expect(page.getByTestId('jira-issue-key')).toHaveText('QA-1');
    expect((await fakeState(request)).issues).toHaveLength(1);
  });

  test('S10-05: rate limit message tells the user when to retry', async ({ page, request }) => {
    await connectJira(request);
    const { id } = await createApprovedCapture(request);
    await fakeJira(request, '/__fail', { path: '^/rest/api/3/issue$', method: 'POST', status: 429, headers: { 'Retry-After': '17' } });
    await page.goto(`/captures/${id}/jira`);
    await chooseProjectAndType(page, 'QA Project (QA)', 'Bug');

    await page.getByRole('button', { name: 'Send to Jira' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Create issue' }).click();

    await expect(page.getByTestId('jira-submit-error')).toContainText('rate limit reached');
    await expect(page.getByTestId('jira-submit-error')).toContainText('about 17 seconds');
  });

  test('S10-06: projects differ: required custom fields, project priorities and blocked issue types', async ({ page, request }) => {
    await connectJira(request);
    const { id } = await createApprovedCapture(request);
    await page.goto(`/captures/${id}/jira`);

    await chooseProjectAndType(page, 'Custom Fields Project (CUST)', 'Incident');
    await expect(page.getByTestId('jira-blocking-fields')).toContainText('Affected services');
    await expect(page.getByRole('button', { name: 'Send to Jira' })).toBeDisabled();

    await field(page, 'Issue type').selectOption({ label: 'Bug' });
    await expect(field(page, 'Team')).toBeVisible();
    await expect(field(page, 'Story points')).toBeVisible();
    // This project has P1-P3 only: no "Highest", so nothing is preselected.
    await expect(field(page, 'Priority')).toHaveValue('');
    await expect(page.getByText(/No “Highest” priority in this project/)).toBeVisible();

    await page.getByRole('button', { name: 'Send to Jira' }).click();
    await expect(page.getByText('Team is required by Jira.')).toBeVisible();
    await expect(page.getByText('Jira requires a priority for this issue type.')).toBeVisible();
    await expect(page.getByRole('dialog')).toBeHidden();

    await field(page, 'Priority').selectOption({ label: 'P1' });
    await field(page, 'Team').selectOption({ label: 'Mobile' });
    await field(page, 'Story points').fill('5');
    await page.getByRole('button', { name: 'Send to Jira' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Create issue' }).click();

    await expect(page.getByTestId('jira-issue-key')).toHaveText('CUST-1');
    const [issue] = (await fakeState(request)).issues;
    expect(issue.fields).toMatchObject({ priority: { id: '10' }, customfield_10100: { id: '20002' }, customfield_10101: 5 });
  });

  test('S10-07: a user who cannot create issues anywhere is told so', async ({ page, request }) => {
    await connectJira(request);
    await fakeJira(request, '/__config', { createProjectsVisible: false });
    const { id } = await createApprovedCapture(request);

    await page.goto(`/captures/${id}/jira`);

    await expect(page.getByTestId('jira-no-projects')).toContainText('cannot create issues in any project');
  });

  test('S10-08: no attachment permission: the screenshot option is disabled and explained', async ({ page, request }) => {
    await connectJira(request);
    const { id } = await createApprovedCapture(request);
    await page.goto(`/captures/${id}/jira`);

    await chooseProjectAndType(page, 'No Attachments Project (NOATTACH)', 'Bug');

    await expect(page.getByLabel(/Attach the screenshot/)).toBeDisabled();
    await expect(page.getByTestId('jira-no-attach-permission')).toBeVisible();
  });

  test('S10-09: a lost answer from Jira is resolved without a duplicate issue', async ({ page, request }) => {
    test.setTimeout(30_000);
    await connectJira(request);
    const { id } = await createApprovedCapture(request);
    await fakeJira(request, '/__fail', { path: '^/rest/api/3/issue$', method: 'POST', mode: 'create-then-hang', delayMs: 4000 });
    await page.goto(`/captures/${id}/jira`);
    await chooseProjectAndType(page, 'QA Project (QA)', 'Bug');

    await page.getByRole('button', { name: 'Send to Jira' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Create issue' }).click();
    await expect(page.getByTestId('jira-submit-error')).toContainText('did not respond in time');

    await page.getByRole('button', { name: 'Try again' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Create issue' }).click();

    await expect(page.getByTestId('jira-result')).toContainText('found in Jira and linked to this report');
    expect((await fakeState(request)).issues).toHaveLength(1);
  });
});
