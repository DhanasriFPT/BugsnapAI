// Milestone 9 (FlowPilot edition): Settings → FlowPilot integration, and Create FlowPilot Bug in
// step 4 of the one-page bug details (the hidden Jira screens are covered by tests/jira), in a real
// browser against the FlowPilot test backend (5112) and the fake FlowPilot.
import { test, expect } from '@playwright/test';
import { FLOWPILOT_TEST_ENV } from '../../playwright.config.js';
import { createApprovedCapture, fakeFlowPilot, fakeState, FLOWPILOT_WEB_URL, resetFlowPilot } from './helpers.js';

test.beforeEach(async ({ request }) => {
  await resetFlowPilot(request);
});

// Required fields show " *" after the label.
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const flowPilotForm = (page) => page.getByRole('form', { name: 'Create FlowPilot Bug' });
const field = (page, label) => flowPilotForm(page).getByLabel(new RegExp(`^${escapeRegExp(label)}( \\*)?$`));
const createButton = (page) => flowPilotForm(page).getByRole('button', { name: 'Create FlowPilot Bug' });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test.describe('Settings → FlowPilot integration', () => {
  test('FP-01: shows a connected account, its role, the project and passing checks; never the credentials', async ({ page }) => {
    await page.goto('/settings');

    await expect(page.getByRole('heading', { name: 'FlowPilot integration' })).toBeVisible();
    await expect(page.getByTestId('flowpilot-connection-status')).toHaveText('Connected');
    await expect(page.getByTestId('flowpilot-account')).toHaveText('BugSnap AI Bot (role: BugSnap Integration)');
    await expect(page.getByTestId('flowpilot-project')).toContainText('BugSnap AI (BUGSNAP)');
    await expect(page.getByTestId('flowpilot-web-url')).toHaveAttribute('href', FLOWPILOT_WEB_URL);
    const checks = page.getByRole('list', { name: 'FlowPilot checks' }).getByRole('listitem');
    await expect(checks).toHaveCount(3);
    await expect(checks.filter({ has: page.locator('.check-missing') })).toHaveCount(0);
    await expect(page.locator('.check-ok')).toHaveCount(3);
    // The Atlassian Jira settings are hidden.
    await expect(page.getByRole('heading', { name: 'Jira integration' })).toHaveCount(0);

    const html = await page.content();
    for (const secret of [FLOWPILOT_TEST_ENV.FLOWPILOT_EMAIL, FLOWPILOT_TEST_ENV.FLOWPILOT_PASSWORD]) expect(html).not.toContain(secret);
  });

  test('FP-02: problems are explained, and "Check again" picks up a fix', async ({ page, request }) => {
    await fakeFlowPilot(request, '/__config', { permissions: ['projects:view', 'work_items:view'], roleName: 'Viewer' });
    await page.goto('/settings');

    await expect(page.getByTestId('flowpilot-connection-status')).toHaveText('Needs attention');
    await expect(page.locator('.check-missing')).toContainText('work_items:create');

    await fakeFlowPilot(request, '/__config', { permissions: ['projects:view', 'work_items:view', 'work_items:create'], roleName: 'BugSnap Integration' });
    await page.getByRole('button', { name: 'Check again' }).click();
    await expect(page.getByTestId('flowpilot-connection-status')).toHaveText('Connected');
  });

  test('FP-03: extra permissions are pointed out (least privilege)', async ({ page, request }) => {
    await fakeFlowPilot(request, '/__config', { roleName: 'Administrator', permissions: ['projects:view', 'work_items:view', 'work_items:create', 'users:manage'] });
    await page.goto('/settings');

    await expect(page.getByTestId('flowpilot-connection-status')).toHaveText('Connected');
    await expect(page.getByTestId('flowpilot-extra-permissions')).toContainText('users:manage');
  });
});

test.describe('Bug details step 4: Create FlowPilot Bug', () => {
  test('FP-10: a report that is not approved cannot be sent; Jira is hidden', async ({ page, request }) => {
    const { id } = await createApprovedCapture(request, { approve: false });

    await page.goto(`/captures/${id}/flowpilot`);

    await expect(page.getByTestId('step4-locked')).toContainText('Approve the report to download it as PDF or JSON or to create a FlowPilot Bug');
    await expect(page.getByRole('button', { name: 'Create FlowPilot Bug' })).toHaveCount(0);
    await expect(page.getByRole('form', { name: 'Send to Jira' })).toHaveCount(0);
    await page.goto(`/captures/${id}/jira`);
    await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible();
  });

  test('FP-11: on the bug page: prefilled form, reviewer priority editable, explicit confirmation, result with Open in FlowPilot', async ({ page, request }) => {
    const { id } = await createApprovedCapture(request); // reviewer priority "highest"
    await page.goto(`/captures/${id}`);
    await expect(page.getByRole('link', { name: 'Send to Jira' })).toHaveCount(0);
    // Export and Create FlowPilot Bug are both in step 4 of the same page.
    await expect(page.getByRole('button', { name: 'Export PDF' })).toBeVisible();
    await expect(flowPilotForm(page)).toBeVisible();

    // Prefilled from the approved report.
    await expect(page.getByTestId('flowpilot-target-project')).toHaveText('BugSnap AI (BUGSNAP)');
    await expect(field(page, 'Title')).toHaveValue('Coupon is not applied at checkout');
    const description = await field(page, 'Description').inputValue();
    expect(description).toContain('Steps to reproduce\n------------------\n1. Open https://shop.example.com/checkout');
    expect(description).toContain('Possible causes (AI-generated hypotheses, not confirmed)');
    expect(description).toContain(`- Capture ID: ${id}`);
    await expect(field(page, 'Priority')).toHaveValue('CRITICAL'); // reviewer chose Highest
    await expect(page.getByText('Chosen by the QA reviewer: Highest')).toBeVisible();
    await expect(field(page, 'Labels')).toHaveValue('bugsnap-ai, severity-high');
    await expect(page.getByLabel(/Attach the screenshot/)).toBeChecked();

    // The QA engineer changes the priority and the title.
    await field(page, 'Priority').selectOption('HIGH');
    await field(page, 'Title').fill('Coupon SPRING is ignored at checkout');

    // Cancel: nothing is sent.
    await createButton(page).click();
    const dialog = page.getByRole('dialog', { name: 'Create this FlowPilot Bug?' });
    await expect(dialog).toContainText('BugSnap AI (BUGSNAP)');
    await expect(dialog).toContainText('Priority: High');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    expect((await fakeState(request)).workItems).toHaveLength(0);

    // Confirm: created.
    await createButton(page).click();
    await dialog.getByRole('button', { name: 'Create FlowPilot Bug' }).click();

    await expect(page.getByTestId('flowpilot-result')).toContainText('Bug created in FlowPilot');
    await expect(page.getByTestId('flowpilot-work-item-key')).toHaveText('BUGSNAP-1');
    const [item] = (await fakeState(request)).workItems;
    expect(item).toMatchObject({ type: 'BUG', priority: 'HIGH', title: 'Coupon SPRING is ignored at checkout' });
    const url = `${FLOWPILOT_WEB_URL}/work-items/${item.id}`;
    await expect(page.getByTestId('flowpilot-work-item-url')).toHaveText(url);
    await expect(page.getByTestId('flowpilot-attachment-status')).toHaveText('Screenshot attached to the work item.');
    const open = page.getByRole('link', { name: 'Open in FlowPilot' });
    await expect(open).toHaveAttribute('href', url);
    await expect(open).toHaveAttribute('target', '_blank');
    await expect(open).toHaveAttribute('rel', /noopener/);

    // Saved with the report: reloading shows the result, not the form.
    await page.reload();
    await expect(page.getByTestId('flowpilot-work-item-key')).toHaveText('BUGSNAP-1');
    await expect(field(page, 'Title')).toHaveCount(0);
  });

  test('FP-12: a failure keeps the form and allows a retry without a duplicate Bug', async ({ page, request }) => {
    const { id } = await createApprovedCapture(request);
    await fakeFlowPilot(request, '/__fail', { path: '^/api/work-items$', method: 'POST', status: 503 });
    await page.goto(`/captures/${id}/flowpilot`);
    await field(page, 'Title').fill('My carefully edited title');

    await createButton(page).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Create FlowPilot Bug' }).click();

    await expect(page.getByTestId('flowpilot-submit-error')).toContainText('FlowPilot is unavailable');
    await expect(page.getByTestId('flowpilot-submit-error')).toContainText('retrying is safe');
    await expect(field(page, 'Title')).toHaveValue('My carefully edited title');

    await page.getByRole('button', { name: 'Try again' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Create FlowPilot Bug' }).click();

    await expect(page.getByTestId('flowpilot-work-item-key')).toHaveText('BUGSNAP-1');
    expect((await fakeState(request)).workItems).toHaveLength(1);
  });

  test('FP-13: authentication failure: step 4 explains it and points to Settings', async ({ page, request }) => {
    const { id } = await createApprovedCapture(request);
    await fakeFlowPilot(request, '/__config', { password: 'rotated-by-admin' });

    await page.goto(`/captures/${id}/flowpilot`);

    await expect(page.getByText('FlowPilot is not reachable')).toBeVisible();
    await expect(page.getByText('FlowPilot rejected the BugSnap AI account')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Open Settings' })).toBeVisible();
    await sleep(1700); // let the sign-in pause (FLOWPILOT_LOGIN_COOLDOWN_MS) end for the next test
  });
});

test.describe('FlowPilot screens at 820 px', () => {
  test.use({ viewport: { width: 820, height: 1180 } });

  test('FP-20: the form and the result fit without horizontal scrolling', async ({ page, request }) => {
    const { id } = await createApprovedCapture(request);
    await page.goto(`/captures/${id}/flowpilot`);
    await expect(field(page, 'Title')).toBeVisible();
    const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1);
    expect(await fits()).toBe(true);

    await createButton(page).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Create FlowPilot Bug' }).click();
    await expect(page.getByTestId('flowpilot-result')).toBeVisible();
    expect(await fits()).toBe(true);

    await page.goto('/settings');
    await expect(page.getByTestId('flowpilot-connection-status')).toHaveText('Connected');
    expect(await fits()).toBe(true);
  });
});
