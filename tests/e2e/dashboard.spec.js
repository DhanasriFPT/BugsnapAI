// Screen 4 (Dashboard), 5 (Bug details), 6 (AI analysis), 7 (Report editor) and 8 (Export).
// These tests use their own backend (port 5101) and database, which no
// other test writes to, so the card totals are exact. They run one at a time.
import { test, expect } from '@playwright/test';
import { DASHBOARD_BACKEND_URL } from '../../playwright.config.js';
import fs from 'node:fs/promises';
import { buildCapture, UUID_PATTERN } from '../helpers/captureData.js';
import { readPdf } from '../helpers/pdfText.js';

test.describe.configure({ mode: 'serial' });

const api = (p) => `${DASHBOARD_BACKEND_URL}${p}`;
let screenshotDataUrl;

// Deletes every capture through the real API.
async function deleteAllCaptures(request) {
  const { captures } = await (await request.get(api('/api/captures'))).json();
  for (const capture of captures) {
    expect((await request.delete(api(`/api/captures/${capture.id}`))).status()).toBe(204);
  }
}

// Creates a capture through the real API; other statuses are set with PUT.
async function seedCapture(request, overrides = {}, status = 'draft') {
  const response = await request.post(api('/api/captures'), {
    data: buildCapture({ screenshot: screenshotDataUrl, ...overrides }),
  });
  expect(response.status()).toBe(201);
  const capture = await response.json();
  if (status !== 'draft') {
    const update = await request.put(api(`/api/captures/${capture.id}`), { data: { status } });
    expect(update.status()).toBe(200);
  }
  return capture;
}

// The seeded data set used by most tests (newest last), made through the real API:
// login = New (no AI report), checkout = AI draft (real analysis), search = Approved
// (real review and approval), cart = New.
async function seedStandardSet(request) {
  const login = await seedCapture(request, { title: 'Login button does nothing' }, 'draft');
  const checkout = await seedAnalyzed(request, { title: 'Checkout total is wrong' });
  const search = await seedApproved(request, { title: 'Search results are empty' });
  const cart = await seedCapture(
    request,
    { title: 'Cart page crashes on CHECKOUT', expectedResult: '', jsErrors: { included: false } },
    'draft'
  );
  return { login, checkout, search, cart };
}

const rows = (page) => page.getByTestId('capture-row');
const stat = (page, tone) => page.getByTestId(`stat-${tone}`);

test.beforeAll(async ({ browser }) => {
  // A real screenshot-like PNG (400×240) so the image tests are meaningful.
  const page = await browser.newPage({ viewport: { width: 400, height: 240 } });
  await page.setContent('<body style="margin:0;background:#0c66e4;color:#fff;font:32px sans-serif;padding:40px">Test screenshot</body>');
  screenshotDataUrl = `data:image/png;base64,${(await page.screenshot()).toString('base64')}`;
  await page.close();
});

test.beforeEach(async ({ request }) => {
  await deleteAllCaptures(request);
});

test.describe('Screen 4: dashboard', () => {
  test('D4-01: dashboard loads and shows the empty state', async ({ page }) => {
    await page.goto('/');

    await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible();
    await expect(page.getByText('No bugs captured yet')).toBeVisible();
    for (const tone of ['total', 'pending', 'approved']) {
      await expect(stat(page, tone)).toHaveText('0');
    }
    // Exactly three cards, and no charts.
    await expect(page.locator('.stat-card')).toHaveCount(3);
    await expect(page.locator('.stat-label')).toHaveText(['Total Bugs', 'Pending Review', 'Approved Reports']);
    await expect(page.locator('canvas, svg.chart')).toHaveCount(0);
  });

  test('D4-02: shows a loading state while captures load', async ({ page }) => {
    let release;
    const released = new Promise((resolve) => (release = resolve));
    await page.route('**/api/captures', async (route) => {
      await released;
      await route.continue();
    });

    await page.goto('/');
    await expect(page.getByText('Loading bugs…')).toBeVisible();
    await expect(stat(page, 'total')).toHaveText('—');

    release();
    await expect(page.getByText('No bugs captured yet')).toBeVisible();
  });

  test('D4-03: bugs appear with correct totals, status and severity, newest first', async ({ page, request }) => {
    const seeded = await seedStandardSet(request);
    await page.goto('/');

    await expect(rows(page)).toHaveCount(4);
    await expect(stat(page, 'total')).toHaveText('4');
    await expect(stat(page, 'pending')).toHaveText('1'); // the AI draft
    await expect(stat(page, 'approved')).toHaveText('1');

    await expect(rows(page).first()).toContainText(seeded.cart.title);
    await expect(rows(page).last()).toContainText(seeded.login.title);
    const checkoutRow = rows(page).filter({ hasText: seeded.checkout.title });
    await expect(checkoutRow.locator('.status-badge')).toHaveText('AI draft');
    await expect(checkoutRow.locator('.severity')).toBeVisible(); // the AI's suggested severity
    await expect(checkoutRow).toContainText('shop.example.com');
    const approvedRow = rows(page).filter({ hasText: seeded.search.title });
    await expect(approvedRow.locator('.status-badge')).toHaveText('Approved');
    await expect(approvedRow.locator('.severity')).toHaveText('High'); // the reviewer's severity
    await expect(rows(page).filter({ hasText: seeded.login.title }).locator('.status-badge')).toHaveText('New');
  });

  test('D4-03b: Pending Review counts AI drafts and reviewed reports once each, never approved or new bugs', async ({ page, request }) => {
    await seedStandardSet(request); // 2 New, 1 AI draft, 1 Approved
    // A reviewed report (saved by QA, not approved) …
    const reviewed = await seedAnalyzed(request, { title: 'Reviewed but not approved' });
    expect((await request.put(api(`/api/captures/${reviewed.id}/report`), { data: { revision: 0, report: completeReview() } })).status()).toBe(200);
    // … and a bug analyzed twice (two report versions) still counts once.
    const twice = await seedAnalyzed(request, { title: 'Analyzed twice' });
    expect((await request.post(api(`/api/captures/${twice.id}/analyze`))).status()).toBe(201);

    await page.goto('/');
    await expect(stat(page, 'total')).toHaveText('6');
    await expect(stat(page, 'pending')).toHaveText('3'); // AI draft + reviewed + analyzed twice
    await expect(stat(page, 'approved')).toHaveText('1');

    // The card opens exactly those bugs.
    await page.getByRole('link', { name: 'Pending Review: 3' }).click();
    await expect(page).toHaveURL(/\/bugs\?status=pending$/);
    await expect(rows(page)).toHaveCount(3);
    await expect(rows(page).filter({ hasText: 'Reviewed but not approved' }).locator('.status-badge')).toHaveText('Reviewed');
  });

  test('D4-03c: How to Capture a Bug explains the extension steps (it does not capture)', async ({ page }) => {
    await page.goto('/');
    const button = page.getByRole('button', { name: 'How to Capture a Bug' });
    await expect(button).toHaveAttribute('aria-expanded', 'false');
    await button.click();
    await expect(button).toHaveAttribute('aria-expanded', 'true');

    const guide = page.getByRole('region', { name: 'How to Capture a Bug' });
    await expect(guide.locator('ol li')).toHaveText([
      'Open the webpage where the bug occurs.',
      'Click the BugSnap AI Chrome extension.',
      'Click Capture and Save.',
      'Open the BugSnap AI dashboard.',
      'Find the captured bug under All Bugs.',
    ]);
    await guide.getByRole('button', { name: 'Close' }).click();
    await expect(guide).toBeHidden();
    await expect(page.getByRole('button', { name: /^Capture Bug$/ })).toHaveCount(0);
  });

  test('D4-04: search filters by title (case-insensitive)', async ({ page, request }) => {
    await seedStandardSet(request);
    await page.goto('/');
    await expect(rows(page)).toHaveCount(4);

    await page.getByLabel('Search by title').fill('checkout');

    await expect(rows(page)).toHaveCount(2);
    await expect(rows(page).filter({ hasText: 'Checkout total is wrong' })).toHaveCount(1);
    await expect(rows(page).filter({ hasText: 'Cart page crashes on CHECKOUT' })).toHaveCount(1);
    // Cards always show the totals of all bugs.
    await expect(stat(page, 'total')).toHaveText('4');
    // All Bugs says how many of how many match.
    await page.goto('/bugs');
    await page.getByLabel('Search by title').fill('checkout');
    await expect(rows(page)).toHaveCount(2);
    await expect(page.locator('.panel-count')).toHaveText('2 of 4');
  });

  test('D4-05: no-results message and Clear filters', async ({ page, request }) => {
    await seedStandardSet(request);
    await page.goto('/');

    await page.getByLabel('Search by title').fill('no such bug zzz');

    await expect(rows(page)).toHaveCount(0);
    await expect(page.getByText('No bugs match your filters')).toBeVisible();

    await page.getByRole('button', { name: 'Clear filters' }).click();
    await expect(rows(page)).toHaveCount(4);
    await expect(page.getByLabel('Search by title')).toHaveValue('');
  });

  test('D4-06: status filters work on their own and with search', async ({ page, request }) => {
    await seedStandardSet(request);
    await page.goto('/');
    const filters = page.getByRole('group', { name: 'Filter by status' });
    const filter = (name) => filters.getByRole('button', { name: new RegExp(`^${name}`) });
    await expect(filters.getByRole('button')).toHaveCount(4); // All, New, Pending review, Approved

    await filter('Pending review').click();
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page)).toContainText('Checkout total is wrong');

    await filter('Approved').click();
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page)).toContainText('Search results are empty');

    await filter('New').click();
    await expect(rows(page)).toHaveCount(2);

    await page.getByLabel('Search by title').fill('cart');
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page)).toContainText('Cart page crashes on CHECKOUT');

    await filter('All').click();
    await page.getByLabel('Search by title').fill('');
    await expect(rows(page)).toHaveCount(4);
  });

  test('D4-07: Cancel in the delete confirmation keeps the capture', async ({ page, request }) => {
    const { checkout } = await seedStandardSet(request);
    await page.goto('/');

    await page.getByRole('button', { name: `Delete: ${checkout.title}` }).click();

    const dialog = page.getByRole('dialog', { name: 'Delete this bug?' });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText(checkout.title);
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused(); // safe default

    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    await expect(rows(page)).toHaveCount(4);
    expect((await request.get(api(`/api/captures/${checkout.id}`))).status()).toBe(200);

    // Escape also cancels.
    await page.getByRole('button', { name: `Delete: ${checkout.title}` }).click();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(rows(page)).toHaveCount(4);
  });

  test('D4-08: confirmed delete removes the capture everywhere', async ({ page, request }) => {
    const { checkout } = await seedStandardSet(request);
    await page.goto('/');

    await page.getByRole('button', { name: `Delete: ${checkout.title}` }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();

    await expect(page.getByRole('dialog')).toBeHidden();
    await expect(page.getByRole('status').filter({ hasText: `Deleted "${checkout.title}".` })).toBeVisible();
    await expect(rows(page)).toHaveCount(3);
    await expect(rows(page).filter({ hasText: checkout.title })).toHaveCount(0);
    await expect(stat(page, 'total')).toHaveText('3');
    await expect(stat(page, 'pending')).toHaveText('0');

    // Really gone on the backend, and still gone after a reload.
    expect((await request.get(api(`/api/captures/${checkout.id}`))).status()).toBe(404);
    expect((await request.get(api(`/api/captures/${checkout.id}/screenshot`))).status()).toBe(404);
    await page.reload();
    await expect(rows(page)).toHaveCount(3);
    await expect(rows(page).filter({ hasText: checkout.title })).toHaveCount(0);
  });

  test('D4-09: a failed delete shows an error and keeps the row', async ({ page, request }) => {
    const { login } = await seedStandardSet(request);
    await page.goto('/');
    await page.route('**/api/captures/*', (route) =>
      route.request().method() === 'DELETE'
        ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"message":"Internal server error."}}' })
        : route.continue()
    );

    await page.getByRole('button', { name: `Delete: ${login.title}` }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: 'Delete' }).click();

    await expect(dialog.getByRole('alert')).toHaveText('Could not delete the bug: Internal server error.');
    await expect(dialog.getByRole('button', { name: 'Delete' })).toBeEnabled();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(rows(page)).toHaveCount(4);
  });

  test('D4-10: backend errors are shown with a retry', async ({ page, request }) => {
    await seedStandardSet(request);
    await page.route('**/api/captures', (route) =>
      route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"message":"Internal server error."}}' })
    );

    await page.goto('/');
    const alert = page.getByRole('alert');
    await expect(alert).toContainText('Could not load bugs');
    await expect(alert).toContainText('Internal server error.');
    await expect(page.getByLabel('Search by title')).toBeDisabled();

    await page.unroute('**/api/captures');
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(rows(page)).toHaveCount(4);
  });

  test('D4-11: an unreachable backend is explained', async ({ page }) => {
    await page.route('**/api/captures', (route) => route.abort('connectionrefused'));

    await page.goto('/');

    await expect(page.getByRole('alert')).toContainText(`Cannot reach the backend at ${DASHBOARD_BACKEND_URL}`);
  });
});

// One page per bug: evidence beside the report, actions by status (no tabs).
const evidence = (page) => page.getByRole('complementary', { name: 'Evidence' });
const bugStatus = (page) => page.locator('.bug-header .status-badge');
const currentStep = (page) => page.getByRole('list', { name: 'Bug workflow' }).locator('[aria-current="step"]');

test.describe('Bug details: evidence', () => {
  test('D5-01: View opens the bug: title, status, workflow step and the full evidence', async ({ page, request }) => {
    const { checkout } = await seedStandardSet(request);
    await page.goto('/');

    await page.getByRole('link', { name: `View: ${checkout.title}` }).click();

    await expect(page).toHaveURL(`/captures/${checkout.id}`);
    // The details page belongs to the list it was opened from.
    await expect(
      page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Dashboard', exact: true })
    ).toHaveClass(/active/);
    await expect(page.getByRole('link', { name: 'Back to Dashboard' })).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: checkout.title })).toBeVisible();
    await expect(bugStatus(page)).toHaveText('AI draft');
    await expect(currentStep(page)).toContainText('Review and Approve');

    const box = evidence(page);
    await expect(box.locator('.entered-list')).toContainText('The checkout page shows an error.');
    await expect(box.locator('.entered-list')).toContainText('Order total is shown.');
    await expect(box.locator('.entered-list')).toContainText('Error banner is shown.');
    await expect(box).toContainText('1 JavaScript error collected.');
    await box.getByText('Show 1 error').click();
    await expect(box.getByText('TypeError: x is undefined', { exact: true })).toBeVisible();
    await expect(box).toContainText('https://shop.example.com/app.js:10:5');

    const info = box.locator('.info-list');
    await expect(info.getByRole('link', { name: 'https://shop.example.com/checkout' })).toBeVisible();
    await expect(info).toContainText('Google Chrome 157.0.8103.51');
    await expect(info).toContainText('Windows 11');
    await expect(info).toContainText('1920 × 1080 px');
    await expect(info).toContainText('Asia/Calcutta');
    await expect(page.getByTestId('capture-id')).toHaveText(checkout.id);
    expect(checkout.id).toMatch(UUID_PATTERN);
    await expect(info).toContainText('Captured at');
    await expect(info).toContainText('Saved at');
  });

  test('D5-02: the screenshot is loaded from the backend', async ({ page, request }) => {
    const { login } = await seedStandardSet(request);
    await page.goto(`/captures/${login.id}`);

    const image = page.getByRole('img', { name: /Screenshot of/ });
    await expect(image).toHaveAttribute('src', api(`/api/captures/${login.id}/screenshot`));
    await expect.poll(() => image.evaluate((img) => img.naturalWidth)).toBe(400);
    await expect(page.getByRole('link', { name: /Open full size/ })).toHaveAttribute(
      'href',
      api(`/api/captures/${login.id}/screenshot`)
    );
  });

  test('D5-04: missing optional evidence is labelled clearly', async ({ page, request }) => {
    const { cart } = await seedStandardSet(request);
    await page.goto(`/captures/${cart.id}`);

    await expect(evidence(page).locator('.entered-list')).toContainText('Not provided');
    await expect(evidence(page)).toContainText('JavaScript errors were not included in this capture.');
  });

  test('D5-05: unknown or deleted bugs show "Bug not found"', async ({ page }) => {
    await page.goto('/captures/00000000-0000-4000-8000-000000000000');

    await expect(page.getByText('Bug not found')).toBeVisible();
    await page.getByRole('link', { name: 'Back to All Bugs' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'All Bugs' })).toBeVisible();
  });

  test('D5-06: a details load failure is shown with a retry', async ({ page, request }) => {
    const { login } = await seedStandardSet(request);
    await page.route(`**/api/captures/${login.id}`, (route) =>
      route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"message":"Internal server error."}}' })
    );

    await page.goto(`/captures/${login.id}`);
    await expect(page.getByRole('alert')).toContainText('Could not load this bug');

    await page.unroute(`**/api/captures/${login.id}`);
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByRole('heading', { level: 1, name: login.title })).toBeVisible();
  });

  test('D5-07: one page with no tabs; old tab addresses open the matching section', async ({ page, request }) => {
    const { search } = await seedStandardSet(request); // approved
    await page.goto(`/captures/${search.id}`);

    await expect(page.getByRole('navigation', { name: 'Bug sections' })).toHaveCount(0);
    // Evidence, report and export are all on the page at once.
    await expect(page.getByRole('img', { name: /Screenshot of/ })).toBeVisible();
    await expect(page.getByRole('form', { name: 'Edit bug report' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Export or Create FlowPilot Bug' })).toBeVisible();

    for (const [tab, section] of [['analysis', 'report'], ['report', 'report'], ['export', 'export'], ['flowpilot', 'flowpilot']]) {
      await page.goto(`/captures/${search.id}/${tab}`);
      await expect(page).toHaveURL(`/captures/${search.id}#${section}`);
      await expect(page.locator(`#${section}`)).toBeInViewport();
    }
    await page.goto(`/captures/${search.id}/jira`); // Jira is hidden in this build
    await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  });
});

test.describe('Bug details: generate AI report', () => {
  const notes = (page) => page.locator('.ai-notes');

  test('S6-01: Generate AI Report shows progress, then the AI draft beside the evidence', async ({ page, request }) => {
    const capture = await seedCapture(request, { title: 'Checkout total is wrong [mock:slow]' });
    await page.goto(`/captures/${capture.id}`);
    await expect(bugStatus(page)).toHaveText('New');
    await expect(currentStep(page)).toContainText('Generate AI Report');

    await page.getByRole('button', { name: 'Generate AI Report' }).click();

    // Loading indicator while the (slow) fake Gemini works; no second click possible.
    await expect(page).toHaveURL(`/captures/${capture.id}`);
    await expect(page.getByText('Analyzing evidence with Gemini…')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Generate AI Report' })).toHaveCount(0);

    // What the AI concluded, clearly labelled as AI output.
    await expect(notes(page)).toContainText('AI suggestion');
    await expect(notes(page)).toContainText('Evidence sufficient');
    await expect(notes(page)).toContainText('1 JavaScript error(s) were recorded');
    await expect(page.getByTestId('ai-severity')).toHaveText('High');
    await expect(notes(page).getByText('Missing information')).toBeVisible();
    await expect(notes(page)).toContainText('AI-generated draft — check it against the evidence before approving.');
    await expect(notes(page)).toContainText('fake-gemini-model');
    // The draft report itself: observed facts and unconfirmed hypotheses kept apart.
    await expect(field(page, 'Bug title')).toHaveValue('Draft: Checkout total is wrong');
    await expect(field(page, 'Evidence 3')).toHaveValue('JavaScript error: TypeError: x is undefined');
    await expect(page.getByText('AI hypotheses, not confirmed root causes. Optional.')).toBeVisible();
    await expect(editorForm(page).getByText('AI suggested: high.')).toBeVisible();

    // Never approved automatically.
    await expect(reportStatus(page)).toHaveText('Draft');
    await expect(bugStatus(page)).toHaveText('AI draft');
    await expect(currentStep(page)).toContainText('Review and Approve');
    await expect(page.getByTestId('step4-locked')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Export PDF' })).toHaveCount(0);
    expect((await (await request.get(api(`/api/captures/${capture.id}/report`))).json()).status).toBe('draft');
  });

  test('S6-02: the dashboard counts the bug as pending review', async ({ page, request }) => {
    const capture = await seedCapture(request, { title: 'Count me as pending' });
    expect((await request.post(api(`/api/captures/${capture.id}/analyze`))).status()).toBe(201);

    await page.goto('/');

    await expect(stat(page, 'pending')).toHaveText('1');
    await expect(stat(page, 'approved')).toHaveText('0');
    await expect(rows(page).filter({ hasText: 'Count me as pending' }).locator('.status-badge')).toHaveText('AI draft');
  });

  test('S6-03: an existing report is shown when the page opens, and can be regenerated', async ({ page, request }) => {
    const capture = await seedCapture(request, { title: 'Already analyzed' });
    await request.post(api(`/api/captures/${capture.id}/analyze`));

    await page.goto(`/captures/${capture.id}`);
    await expect(page.locator('.editor-status')).toContainText('Version 1');

    await page.getByRole('button', { name: 'Regenerate AI Report (creates v2)' }).click();
    await expect(page.locator('.editor-status')).toContainText('Version 2');
    await expect(reportStatus(page)).toHaveText('Draft');
  });

  test('S6-04: before generating, the page explains what will be shared and offers one button', async ({ page, request }) => {
    const capture = await seedCapture(request, { title: 'Never analyzed' });
    await page.goto(`/captures/${capture.id}`);

    await expect(page.getByRole('heading', { name: 'Generate AI Report' })).toBeVisible();
    await expect(page.locator('.generate-card')).toContainText('The screenshot is not shared');
    await expect(page.locator('.generate-card')).toContainText('listed as missing information');
    await expect(page.getByRole('button', { name: 'Generate AI Report' })).toHaveCount(1);
    // Nothing to review, approve or export yet.
    await expect(page.getByRole('form', { name: 'Edit bug report' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Approve Report' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Export PDF' })).toHaveCount(0);
  });

  test('S6-05: a rate limit is explained and can be retried', async ({ page, request }) => {
    const capture = await seedCapture(request, { title: 'Busy AI [mock:rate-limit]' });
    await page.goto(`/captures/${capture.id}`);

    await page.getByRole('button', { name: 'Generate AI Report' }).click();

    const alert = page.getByRole('alert');
    await expect(alert).toContainText('The AI report could not be generated');
    await expect(alert).toContainText('The AI service rate limit was reached.');
    await expect(alert).toContainText('You can try again in about 30 seconds.');
    await expect(alert.getByRole('button', { name: 'Try again' })).toBeVisible();
    await expect(bugStatus(page)).toHaveText('New'); // nothing changed
    // The evidence is still there.
    await expect(page.getByRole('img', { name: /Screenshot of/ })).toBeVisible();
  });

  test('S6-06: insufficient evidence lists what to add, without calling the AI', async ({ page, request }) => {
    const capture = await seedCapture(request, {
      title: 'Thin capture',
      description: 'Broken.',
      expectedResult: '',
      actualResult: '',
      jsErrors: { included: false },
    });
    await page.goto(`/captures/${capture.id}`);

    await page.getByRole('button', { name: 'Generate AI Report' }).click();

    const alert = page.getByRole('alert');
    await expect(alert).toContainText('Not enough evidence for an AI report');
    await expect(alert).toContainText('Nothing was sent to the AI.');
    await expect(alert).toContainText('The expected result');
    await expect(alert.getByRole('button', { name: 'Try again' })).toHaveCount(0);
  });

  test('S6-07: the report says which sensitive values were redacted', async ({ page, request }) => {
    const capture = await seedCapture(request, {
      title: 'Login fails with saved password',
      description: 'Signing in as qa.tester@example.com with password=Winter2026! shows a blank page.',
    });
    await page.goto(`/captures/${capture.id}`);

    await page.getByRole('button', { name: 'Generate AI Report' }).click();

    await expect(page.getByTestId('ai-redactions')).toHaveText('2 values (1 email address, 1 password/secret value)');
    // The AI never saw the values, so they cannot appear in the generated report.
    await expect(page.locator('.bug-main')).not.toContainText('qa.tester@example.com');
    await expect(page.locator('.bug-main')).not.toContainText('Winter2026!');
  });
});

// ---------------------------------------------------------------------------
// Milestone 7
// ---------------------------------------------------------------------------

// A capture with an AI draft report (the fake Gemini answers instantly).
async function seedAnalyzed(request, overrides = {}) {
  const capture = await seedCapture(request, overrides);
  expect((await request.post(api(`/api/captures/${capture.id}/analyze`))).status()).toBe(201);
  return capture;
}

const completeReview = (overrides = {}) => ({
  title: 'Coupon is not applied at checkout',
  description: 'Applying a coupon does not change the order total.',
  reproductionSteps: ['Open the checkout', 'Apply coupon SPRING'],
  expectedResult: 'Total is reduced by 10%.',
  actualResult: 'Total is unchanged.',
  severity: 'high',
  priority: 'high',
  observedEvidence: [{ fact: 'TypeError: x is undefined', source: 'javascript_errors' }],
  possibleCauses: [],
  ...overrides,
});

// Saves and approves through the API (for tests that start from an approved report).
async function seedApproved(request, overrides = {}, review = {}) {
  const capture = await seedAnalyzed(request, overrides);
  const saved = await request.put(api(`/api/captures/${capture.id}/report`), { data: { revision: 0, report: completeReview(review) } });
  expect(saved.status()).toBe(200);
  const approved = await request.post(api(`/api/captures/${capture.id}/report/approve`), { data: { confirm: true, revision: 1 } });
  expect(approved.status()).toBe(200);
  return capture;
}

const editorForm = (page) => page.getByRole('form', { name: 'Edit bug report' });
// Labels of required fields end with a visual ' *'.
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const field = (page, label) => editorForm(page).getByLabel(new RegExp(`^${escapeRegExp(label)}( \\*)?$`));
const reportStatus = (page) => page.getByTestId('report-status');
const saveButton = (page) => page.getByRole('button', { name: 'Save Changes', exact: true });
const approveButton = (page) => page.getByRole('button', { name: 'Approve Report', exact: true });

test.describe('Bug details: review and approve', () => {
  test('S7-01: the AI draft loads into editable fields on the same page', async ({ page, request }) => {
    const capture = await seedAnalyzed(request, { title: 'Checkout total is wrong' });
    await page.goto(`/captures/${capture.id}`);

    await expect(reportStatus(page)).toHaveText('Draft');
    await expect(field(page, 'Bug title')).toHaveValue('Draft: Checkout total is wrong');
    await expect(field(page, 'Description')).toHaveValue(/1 JavaScript error\(s\) were recorded/);
    await expect(field(page, 'Severity')).toHaveValue('high');
    await expect(field(page, 'Priority')).toHaveValue('');
    await expect(field(page, 'Step 1')).toHaveValue('Open https://shop.example.com/checkout');
    await expect(field(page, 'Expected result')).toHaveValue('Order total is shown.');
    await expect(field(page, 'Actual result')).toHaveValue('Error banner is shown.');
    await expect(field(page, 'Evidence 3')).toHaveValue('JavaScript error: TypeError: x is undefined');
    await expect(field(page, 'Cause 1 hypothesis')).toHaveValue('The page script may be reading data that has not loaded yet.');
    // Nothing to save yet, and an unreviewed draft cannot be approved.
    await expect(saveButton(page)).toBeDisabled();
    await expect(approveButton(page)).toBeDisabled();
    await expect(page.getByTestId('approve-blocker')).toHaveText('Review and save the AI draft before approving.');
  });

  test('S7-02: every field is editable, and saved changes persist after a refresh', async ({ page, request }) => {
    const capture = await seedAnalyzed(request, { title: 'Edit everything' });
    await page.goto(`/captures/${capture.id}`);

    await field(page, 'Bug title').fill('Coupon is ignored at checkout');
    await field(page, 'Description').fill('The SPRING coupon is accepted but the total does not change.');
    await field(page, 'Severity').selectOption('critical');
    await field(page, 'Priority').selectOption('highest');
    await field(page, 'Step 2').fill('Apply coupon SPRING');
    await editorForm(page).getByRole('button', { name: 'Add step' }).click();
    await field(page, 'Step 3').fill('Look at the total');
    await field(page, 'Expected result').fill('Total drops by 10%.');
    await field(page, 'Actual result').fill('Total is unchanged.');
    await editorForm(page).getByRole('button', { name: 'Remove evidence 1' }).click();
    await editorForm(page).getByRole('button', { name: 'Add evidence' }).click();
    await field(page, 'Evidence 3').fill('Reproduced on staging');
    await field(page, 'Cause 1 confidence').selectOption('high');
    await field(page, 'Cause 1 based on').fill('Stack trace points at the coupon code');
    await expect(page.getByTestId('unsaved-indicator')).toBeVisible();

    await saveButton(page).click();

    await expect(page.getByTestId('editor-notice')).toHaveText(/Changes saved\. The report is now Reviewed\./);
    await expect(reportStatus(page)).toHaveText('Reviewed');
    await expect(bugStatus(page)).toHaveText('Reviewed');
    await expect(page.getByTestId('unsaved-indicator')).toHaveCount(0);

    await page.reload();

    await expect(reportStatus(page)).toHaveText('Reviewed');
    await expect(field(page, 'Bug title')).toHaveValue('Coupon is ignored at checkout');
    await expect(field(page, 'Severity')).toHaveValue('critical');
    await expect(page.locator('.bug-header .severity')).toHaveText('Critical'); // the header follows the review
    await expect(field(page, 'Priority')).toHaveValue('highest');
    await expect(field(page, 'Step 3')).toHaveValue('Look at the total');
    await expect(field(page, 'Evidence 1')).toHaveValue(/The bug was captured on/); // first item was removed
    await expect(field(page, 'Evidence 3')).toHaveValue('Reproduced on staging');
    await expect(field(page, 'Evidence 3 source')).toHaveValue('reviewer');
    await expect(field(page, 'Cause 1 based on')).toHaveValue('Stack trace points at the coupon code');
    // The original AI draft is still available for comparison.
    await page.getByRole('heading', { name: 'Original AI draft' }).click();
    await expect(page.locator('.original-draft')).toContainText('Draft: Edit everything');
  });

  test('S7-03: steps can be reordered', async ({ page, request }) => {
    const capture = await seedAnalyzed(request, { title: 'Reorder steps' });
    await page.goto(`/captures/${capture.id}`);
    const first = await field(page, 'Step 1').inputValue();

    await editorForm(page).getByRole('button', { name: 'Move step 1 down' }).click();

    await expect(field(page, 'Step 2')).toHaveValue(first);
    await expect(editorForm(page).getByRole('button', { name: 'Move step 1 up' })).toBeDisabled();
  });

  test('S7-04: a report without a title cannot be saved', async ({ page, request }) => {
    const capture = await seedAnalyzed(request, { title: 'Blank title' });
    await page.goto(`/captures/${capture.id}`);

    await field(page, 'Bug title').fill('   ');
    await saveButton(page).click();

    await expect(editorForm(page).getByText('Bug title is required.')).toBeVisible();
    await expect(field(page, 'Bug title')).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByTestId('editor-error')).toContainText('Fix the highlighted fields');
    expect((await (await request.get(api(`/api/captures/${capture.id}/report`))).json()).status).toBe('draft');
  });

  test('S7-05: an incomplete report cannot be approved; the checklist says why', async ({ page, request }) => {
    const capture = await seedAnalyzed(request, { title: 'Missing priority' });
    await page.goto(`/captures/${capture.id}`);
    const checklist = page.getByRole('list', { name: 'Approval checklist' });

    await field(page, 'Expected result').fill('');
    await saveButton(page).click();
    await expect(reportStatus(page)).toHaveText('Reviewed');

    await expect(approveButton(page)).toBeDisabled();
    await expect(page.getByTestId('approve-blocker')).toHaveText('Complete the checklist before approving.');
    await expect(checklist.locator('.check-missing')).toHaveText(['Expected result(missing)', 'Priority(missing)']);

    await field(page, 'Expected result').fill('Order total is shown.');
    await field(page, 'Priority').selectOption('medium');
    await expect(page.getByTestId('approve-blocker')).toHaveText('Save your changes before approving.');
    await expect(approveButton(page)).toBeDisabled();
    await saveButton(page).click();
    await expect(checklist.locator('.check-missing')).toHaveCount(0);
    await expect(approveButton(page)).toBeEnabled();
  });

  test('S7-06: approval needs confirmation, then the report is read-only and export appears', async ({ page, request }) => {
    const capture = await seedAnalyzed(request, { title: 'Approve in the browser' });
    await page.goto(`/captures/${capture.id}`);
    await field(page, 'Priority').selectOption('high');
    await saveButton(page).click();
    await expect(reportStatus(page)).toHaveText('Reviewed');
    await expect(page.getByTestId('step4-locked')).toBeVisible();

    // Cancel keeps it reviewed.
    await approveButton(page).click();
    const dialog = page.getByRole('dialog', { name: 'Approve this report?' });
    await expect(dialog).toContainText('Approved reports are read-only');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    await expect(reportStatus(page)).toHaveText('Reviewed');

    await approveButton(page).click();
    await dialog.getByRole('button', { name: 'Approve report', exact: true }).click();

    await expect(dialog).toBeHidden();
    await expect(reportStatus(page)).toHaveText('Approved');
    await expect(page.getByText(/— read-only/)).toBeVisible();
    await expect(field(page, 'Bug title')).toBeDisabled();
    await expect(approveButton(page)).toHaveCount(0);
    await expect(saveButton(page)).toHaveCount(0);
    await expect(bugStatus(page)).toHaveText('Approved'); // the bug too
    await expect(currentStep(page)).toContainText('Export or Create FlowPilot Bug');
    // Step 4 is now available on the same page.
    await expect(page.getByTestId('step4-locked')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Export PDF' })).toBeVisible();
    await expect(page.getByRole('button', { name: /Regenerate AI Report/ })).toBeDisabled();

    await page.goto('/');
    await expect(stat(page, 'approved')).toHaveText('1');
    await expect(stat(page, 'pending')).toHaveText('0');
  });

  test('S7-07: an approved report can be reopened for editing', async ({ page, request }) => {
    const capture = await seedApproved(request, { title: 'Reopen in the browser' });
    await page.goto(`/captures/${capture.id}`);
    await expect(field(page, 'Bug title')).toBeDisabled();

    await page.getByRole('button', { name: 'Reopen for editing' }).click();

    await expect(reportStatus(page)).toHaveText('Reviewed');
    await expect(field(page, 'Bug title')).toBeEnabled();
    await expect(bugStatus(page)).toHaveText('Reviewed');
    await expect(page.getByTestId('step4-locked')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Export PDF' })).toHaveCount(0);
  });

  test('S7-08: unsaved edits are flagged, block regenerating, and can be discarded', async ({ page, request }) => {
    const capture = await seedAnalyzed(request, { title: 'Keep my edits' });
    await page.goto(`/captures/${capture.id}`);
    const regenerate = page.getByRole('button', { name: /Regenerate AI Report/ });
    await expect(regenerate).toBeEnabled();

    await field(page, 'Bug title').fill('Work in progress');
    await expect(page.locator('.bug-header')).toContainText('Unsaved changes');
    // Regenerating would replace the edits, so it waits until they are saved or discarded.
    await expect(regenerate).toBeDisabled();

    await page.getByRole('button', { name: 'Discard changes' }).click();
    await expect(field(page, 'Bug title')).toHaveValue('Draft: Keep my edits');
    await expect(regenerate).toBeEnabled();
  });

  test('S7-09: a bug without a report opened at the old Report editor address offers Generate AI Report', async ({ page, request }) => {
    const capture = await seedCapture(request, { title: 'Nothing to edit' });
    await page.goto(`/captures/${capture.id}/report`);

    await expect(page).toHaveURL(`/captures/${capture.id}#report`);
    await expect(page.getByRole('button', { name: 'Generate AI Report' })).toBeVisible();
    await expect(page.getByRole('form', { name: 'Edit bug report' })).toHaveCount(0);
  });
});

test.describe('Bug details: export and FlowPilot', () => {
  test('S8-01: reports that are not approved cannot be exported', async ({ page, request }) => {
    const capture = await seedAnalyzed(request, { title: 'Not approved' });
    await page.goto(`/captures/${capture.id}/export`);

    await expect(page.getByTestId('step4-locked')).toHaveText(/Approve the report to download it as PDF or JSON or to create a FlowPilot Bug/);
    await expect(page.getByRole('button', { name: 'Export PDF' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Create FlowPilot Bug' })).toHaveCount(0);
  });

  // This backend has no FlowPilot settings, so the FlowPilot section explains that it is not set up
  // (tests/flowpilot cover the rest; the hidden Jira screens are covered by tests/jira).
  test('S8-02: an approved report offers PDF, JSON and Create FlowPilot Bug on the same page', async ({ page, request }) => {
    const capture = await seedApproved(request, { title: 'Ready to export' });
    await page.goto(`/captures/${capture.id}`);

    await expect(reportStatus(page)).toHaveText('Approved');
    await expect(page.locator('.bug-header .severity')).toHaveText('High');
    await expect(page.getByRole('button', { name: 'Export PDF' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Export JSON' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Send to Jira' })).toHaveCount(0); // Jira hidden
    await expect(page.locator('#flowpilot')).toContainText('FlowPilot is not set up');

    await page.getByRole('link', { name: 'Export or Create FlowPilot Bug' }).click();
    await expect(page.locator('#export')).toBeInViewport();
  });

  test('S8-03: Export PDF downloads the report and confirms it', async ({ page, request }) => {
    const capture = await seedApproved(request, { title: 'Download PDF' });
    await page.goto(`/captures/${capture.id}/export`);

    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export PDF' }).click();
    const download = await downloadPromise;

    const fileName = `bugsnap-report-${capture.id.split('-')[0]}-v1.pdf`;
    expect(download.suggestedFilename()).toBe(fileName);
    const pdf = await readPdf(await fs.readFile(await download.path()));
    expect(pdf.flatText).toContain('Coupon is not applied at checkout');
    expect(pdf.flatText).toContain('Priority: High');
    expect(pdf.imageCount).toBe(0);
    await expect(page.getByTestId('download-confirmation')).toContainText(`Downloaded ${fileName}`);
  });

  test('S8-04: the PDF can include the screenshot, with a warning', async ({ page, request }) => {
    const capture = await seedApproved(request, { title: 'PDF with screenshot' });
    await page.goto(`/captures/${capture.id}/export`);

    await page.getByLabel('Include screenshot').check();
    await expect(page.getByText('Screenshots are images and are not redacted.')).toBeVisible();
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export PDF' }).click();

    const pdf = await readPdf(await fs.readFile(await (await downloadPromise).path()));
    expect(pdf.imageCount).toBe(1);
  });

  test('S8-05: Export JSON downloads valid, sanitized JSON', async ({ page, request }) => {
    const capture = await seedApproved(
      request,
      { title: 'Download JSON', description: 'Logged in as buyer@example.com with password=Autumn2026! and the coupon failed.' },
      { actualResult: 'Card 4111 1111 1111 1111 was charged the full price.' }
    );
    await page.goto(`/captures/${capture.id}/export`);

    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export JSON' }).click();
    const download = await downloadPromise;

    expect(download.suggestedFilename()).toBe(`bugsnap-report-${capture.id.split('-')[0]}-v1.json`);
    const text = await fs.readFile(await download.path(), 'utf8');
    const exported = JSON.parse(text);
    expect(exported.report).toMatchObject({ captureId: capture.id, status: 'approved', title: 'Coupon is not applied at checkout', priority: 'high' });
    expect(exported.report.actualResult).toBe('Card [REDACTED_CARD] was charged the full price.');
    for (const secret of ['buyer@example.com', 'Autumn2026!', '4111 1111 1111 1111']) {
      expect(text).not.toContain(secret);
    }
    await expect(page.getByTestId('download-confirmation')).toContainText('.json');
  });
});
