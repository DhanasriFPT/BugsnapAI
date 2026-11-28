// Milestone 8: the complete BugSnap AI workflow in one test, the way a QA engineer
// would demonstrate it:
//
//   capture a bug with the extension → save evidence → open the dashboard from the
//   popup → find the bug → open it → generate the AI report → review it → approve
//   it → export PDF and JSON, all on the bug's one details page.
//
// The extension and the dashboard share one backend (5100). The dashboard here is
// the PRODUCTION build (port 5175), so this also checks the release build works.
// Gemini is the deterministic fake (tests/mocks/fakeGeminiServer.js).
import fs from 'node:fs/promises';
import { test, expect } from './fixtures/extension.js';
import { TEST_BACKEND_URL, WORKFLOW_FRONTEND_URL } from '../../playwright.config.js';
import { readPdf } from '../helpers/pdfText.js';

const ERROR_PAGE_URL = 'http://localhost:5500/js-error-page.html';
const TYPE_ERROR_TEXT = "Cannot read properties of undefined (reading 'items')";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

test.use({ dashboardUrl: `${WORKFLOW_FRONTEND_URL}/` });

test('M8-E2E: capture → dashboard → generate AI report → review → approve → export', async ({ context, captureFrom, openPopup }) => {
  test.setTimeout(90_000);
  const title = `Checkout total missing ${Date.now()}`;
  const email = 'shopper.demo@example.com';

  // 1. Capture the bug on a page with real JavaScript errors.
  const { capturePage } = await captureFrom(ERROR_PAGE_URL);
  await capturePage.getByLabel('Bug title').fill(title);
  await capturePage.getByLabel('Description').fill(`Signed in as ${email}, opened the checkout and the cart total never appeared.`);
  await capturePage.getByLabel('Expected result').fill('The cart total is shown.');
  await capturePage.getByLabel('Actual result').fill('A red error banner is shown instead of the total.');

  // 2. Save the evidence.
  await capturePage.getByRole('button', { name: 'Capture and Save' }).click();
  const idElement = capturePage.locator('#evidence-id');
  await expect(idElement).toHaveText(UUID_PATTERN);
  const captureId = (await idElement.textContent()).trim();
  await expect(capturePage.getByRole('status').filter({ hasText: 'Bug evidence saved' })).toBeVisible();

  // 3. Open the dashboard from the extension popup.
  const popup = await openPopup();
  const [dashboard] = await Promise.all([
    context.waitForEvent('page'),
    popup.getByRole('button', { name: 'Open Dashboard' }).click(),
  ]);
  await dashboard.waitForLoadState();
  expect(dashboard.url()).toBe(`${WORKFLOW_FRONTEND_URL}/`);

  // Find the new bug with the search box; it starts as New (no AI report yet).
  await dashboard.getByRole('searchbox').fill(title);
  const row = dashboard.getByTestId('capture-row').filter({ hasText: title });
  await expect(row).toHaveCount(1);
  await expect(row.locator('.status-badge')).toHaveText('New');

  // 4. Open the bug: the saved evidence is all there.
  await dashboard.getByRole('link', { name: `View: ${title}` }).click();
  await expect(dashboard).toHaveURL(`${WORKFLOW_FRONTEND_URL}/captures/${captureId}`);
  await expect(dashboard.getByRole('heading', { level: 1, name: title })).toBeVisible();
  await expect(dashboard.getByTestId('capture-id')).toHaveText(captureId);
  // JavaScript errors are listed under a "Show N errors" toggle in the evidence column.
  await dashboard.getByRole('complementary', { name: 'Evidence' }).getByText(/^Show \d+ errors?$/).click();
  await expect(dashboard.getByText(TYPE_ERROR_TEXT).first()).toBeVisible();
  const screenshot = dashboard.getByRole('img', { name: /Screenshot of/ });
  await expect.poll(() => screenshot.evaluate((img) => img.naturalWidth)).toBeGreaterThan(100);

  // 5. Generate the AI report (on the same page, beside the evidence).
  await dashboard.getByRole('button', { name: 'Generate AI Report' }).click();
  const form = dashboard.getByRole('form', { name: 'Edit bug report' });
  await expect(form.getByLabel(/^Bug title/)).toHaveValue(`Draft: ${title}`);
  await expect(dashboard.locator('.bug-header .status-badge')).toHaveText('AI draft');
  // The email address was redacted before it reached the AI.
  await expect(dashboard.getByTestId('ai-redactions')).toContainText('1 email address');

  // 6. Review the report.
  await form.getByLabel(/^Bug title/).fill('Cart total is missing on checkout (TypeError)');
  await form.getByLabel(/^Priority/).selectOption('high');
  await form.getByRole('button', { name: 'Add step' }).click();
  await form.getByLabel('Step 3', { exact: true }).fill('Look at the cart total');
  await dashboard.getByRole('button', { name: 'Save Changes' }).click();
  await expect(dashboard.getByTestId('report-status')).toHaveText('Reviewed');

  // 7. Approve it (with confirmation).
  await dashboard.getByRole('button', { name: 'Approve Report', exact: true }).click();
  await dashboard.getByRole('dialog').getByRole('button', { name: 'Approve report', exact: true }).click();
  await expect(dashboard.getByTestId('report-status')).toHaveText('Approved');
  await expect(dashboard.locator('.bug-header .status-badge')).toHaveText('Approved');

  // 8. Export PDF and JSON (step 4 appears on the same page once the report is approved).
  await dashboard.getByRole('link', { name: 'Export or Create FlowPilot Bug' }).click();
  const shortId = captureId.split('-')[0];

  const pdfDownload = dashboard.waitForEvent('download');
  await dashboard.getByRole('button', { name: 'Export PDF' }).click();
  const pdfFile = await pdfDownload;
  expect(pdfFile.suggestedFilename()).toBe(`bugsnap-report-${shortId}-v1.pdf`);
  const pdf = await readPdf(await fs.readFile(await pdfFile.path()));
  for (const expected of ['Cart total is missing on checkout (TypeError)', 'APPROVED', 'Priority: High', '3. Look at the cart total', TYPE_ERROR_TEXT, ERROR_PAGE_URL]) {
    expect(pdf.flatText, `PDF should contain "${expected}"`).toContain(expected);
  }
  expect(pdf.flatText).not.toContain(email);

  const jsonDownload = dashboard.waitForEvent('download');
  await dashboard.getByRole('button', { name: 'Export JSON' }).click();
  const jsonFile = await jsonDownload;
  expect(jsonFile.suggestedFilename()).toBe(`bugsnap-report-${shortId}-v1.json`);
  const jsonText = await fs.readFile(await jsonFile.path(), 'utf8');
  const exported = JSON.parse(jsonText);
  expect(exported.report).toMatchObject({ captureId, status: 'approved', priority: 'high', title: 'Cart total is missing on checkout (TypeError)' });
  expect(exported.evidence.page.url).toBe(ERROR_PAGE_URL);
  expect(exported.evidence.javascriptErrors.items.map((e) => e.message).join('\n')).toContain(TYPE_ERROR_TEXT);
  expect(exported.evidence.reportedByTester.description).toContain('[REDACTED_EMAIL]');
  expect(jsonText).not.toContain(email);
  await expect(dashboard.getByTestId('download-confirmation')).toContainText(`bugsnap-report-${shortId}-v1.json`);

  // The dashboard list now shows the bug as approved.
  await dashboard.getByRole('link', { name: 'Back to Dashboard' }).click();
  await dashboard.getByRole('searchbox').fill(title);
  await expect(dashboard.getByTestId('capture-row').filter({ hasText: title }).locator('.status-badge')).toHaveText('Approved');

  // The stored evidence is unchanged by review and export (the original email is kept).
  const stored = await (await dashboard.request.get(`${TEST_BACKEND_URL}/api/captures/${captureId}`)).json();
  expect(stored.description).toContain(email);
  expect(stored.status).toBe('approved');
});
