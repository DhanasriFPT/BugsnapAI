import { test, expect } from './fixtures/extension.js';
import { TEST_BACKEND_URL as BACKEND_URL } from '../../playwright.config.js';
const ERROR_PAGE_URL = 'http://localhost:5500/js-error-page.html';
const ERROR_PAGE_TITLE = 'BugSnap Test Shop – Checkout';
const CLEAN_PAGE_URL = 'http://localhost:5500/';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// Deliberate errors produced by test-pages/js-error-page.html
const TYPE_ERROR_TEXT = "Cannot read properties of undefined (reading 'items')";
const REJECTION_TEXT = 'Payment service unavailable (test rejection)';

async function fillForm(page, { title = '', description = '', expected = '', actual = '' } = {}) {
  await page.getByLabel('Bug title').fill(title);
  await page.getByLabel('Description').fill(description);
  await page.getByLabel('Expected result').fill(expected);
  await page.getByLabel('Actual result').fill(actual);
}

// Clicks "Capture and Save" and waits until the evidence view shows the new ID.
// (Reading the ID immediately would race the save request.)
async function saveAndGetCaptureId(page) {
  await page.getByRole('button', { name: 'Capture and Save' }).click();
  const idElement = page.locator('#evidence-id');
  await expect(idElement).toHaveText(UUID_PATTERN);
  return (await idElement.textContent()).trim();
}

// Records every request the capture page sends to the save endpoint.
function trackSaveRequests(page) {
  const requests = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/api/captures')) requests.push(request);
  });
  return requests;
}

test.describe('Screen 2: capture form', () => {
  test('M3-01: captures a screenshot of the visible tab', async ({ captureFrom }) => {
    const { capturePage } = await captureFrom(ERROR_PAGE_URL);

    await expect(capturePage.getByRole('heading', { level: 1, name: 'Report Bug' })).toBeVisible();
    const preview = capturePage.locator('#screenshot-preview');
    await expect(preview).toBeVisible();
    await expect(preview).toHaveAttribute('src', /^data:image\/png;base64,/);
    // naturalWidth > 0 proves the image decoded (a broken image has width 0).
    const { width, height } = await preview.evaluate((img) => ({ width: img.naturalWidth, height: img.naturalHeight }));
    expect(width).toBeGreaterThan(100);
    expect(height).toBeGreaterThan(100);
    await expect(capturePage.locator('#form-captured-at')).not.toBeEmpty();
  });

  // Since the page-information fix the URL and title are shown in the read-only
  // "Captured Page Information" section (previously a read-only "Website URL" input).
  test('M3-02: shows the correct page URL and title', async ({ captureFrom }) => {
    const { capturePage } = await captureFrom(ERROR_PAGE_URL);

    const info = capturePage.getByRole('region', { name: 'Captured Page Information' });
    await expect(info.locator('#info-page-url')).toHaveText(ERROR_PAGE_URL);
    await expect(info.locator('#info-page-title')).toHaveText(ERROR_PAGE_TITLE);
    // Read-only: no input or editable element in the section.
    await expect(info.locator('input, textarea, [contenteditable="true"]')).toHaveCount(0);
  });

  test('M3-03: collects the page JavaScript errors and unhandled rejections', async ({ captureFrom }) => {
    const { capturePage } = await captureFrom(ERROR_PAGE_URL);

    await expect(capturePage.locator('#errors-summary')).toHaveText('2 JavaScript errors collected on this page.');
    const preview = capturePage.locator('#errors-preview li');
    await expect(preview).toHaveCount(2);
    await expect(preview.filter({ hasText: TYPE_ERROR_TEXT })).toHaveCount(1);
    await expect(preview.filter({ hasText: REJECTION_TEXT })).toHaveCount(1);
    await expect(capturePage.getByLabel('Include JavaScript errors')).toBeChecked();
  });

  test('M3-04: reports zero errors on a page without errors', async ({ captureFrom }) => {
    const { capturePage } = await captureFrom(CLEAN_PAGE_URL);

    await expect(capturePage.locator('#errors-summary')).toHaveText(
      'No JavaScript errors were detected on this page.'
    );
  });

  test('M3-05: missing title is rejected before saving', async ({ captureFrom }) => {
    const { capturePage } = await captureFrom(ERROR_PAGE_URL);
    const saveRequests = trackSaveRequests(capturePage);

    await fillForm(capturePage, { description: 'Checkout shows an error banner.' });
    await capturePage.getByRole('button', { name: 'Capture and Save' }).click();

    await expect(capturePage.locator('#bug-title-error')).toHaveText('Bug title is required.');
    await expect(capturePage.getByLabel('Bug title')).toHaveAttribute('aria-invalid', 'true');
    await expect(capturePage.getByLabel('Bug title')).toBeFocused();
    await expect(capturePage.getByRole('heading', { name: 'Report Bug' })).toBeVisible();
    expect(saveRequests).toHaveLength(0);
  });

  test('M3-06: missing description is rejected before saving', async ({ captureFrom }) => {
    const { capturePage } = await captureFrom(ERROR_PAGE_URL);
    const saveRequests = trackSaveRequests(capturePage);

    await fillForm(capturePage, { title: 'Checkout error', description: '   ' });
    await capturePage.getByRole('button', { name: 'Capture and Save' }).click();

    await expect(capturePage.locator('#bug-description-error')).toHaveText('Bug description is required.');
    await expect(capturePage.locator('#bug-title-error')).toBeHidden();
    await expect(capturePage.getByLabel('Description')).toBeFocused();
    expect(saveRequests).toHaveLength(0);
  });

  test('M3-07: Cancel discards the capture and closes the tab', async ({ captureFrom }) => {
    const { capturePage } = await captureFrom(ERROR_PAGE_URL);
    const draftUrl = capturePage.url();

    await Promise.all([capturePage.waitForEvent('close'), capturePage.getByRole('button', { name: 'Cancel' }).click()]);

    // Re-opening the same draft link shows that it no longer exists.
    const reopened = await capturePage.context().newPage();
    await reopened.goto(draftUrl);
    await expect(reopened.getByRole('heading', { name: 'Capture not available' })).toBeVisible();
  });
});

test.describe('Screen 3: evidence preview', () => {
  test('M3-08: saves the capture and shows the evidence', async ({ captureFrom, request }) => {
    const { site, capturePage } = await captureFrom(ERROR_PAGE_URL);

    await fillForm(capturePage, {
      title: 'Checkout shows an unexpected error',
      description: 'Open the checkout page.\nA red error banner appears.',
      expected: 'The cart total is shown.',
      actual: 'An error banner is shown and the total is missing.',
    });
    const captureId = await saveAndGetCaptureId(capturePage);

    // Save confirmation + unique capture ID
    await expect(capturePage.getByRole('status').filter({ hasText: 'Bug evidence saved' })).toBeVisible();
    expect(capturePage.url()).toContain(`?capture=${captureId}`);

    // Title, timestamp, page info
    await expect(capturePage.getByRole('heading', { level: 1 })).toHaveText('Checkout shows an unexpected error');
    await expect(capturePage.locator('#evidence-captured-at')).not.toBeEmpty();
    await expect(capturePage.locator('#ev-page-link')).toHaveText(ERROR_PAGE_URL);
    await expect(capturePage.locator('#ev-page-title')).toHaveText(ERROR_PAGE_TITLE);
    await expect(capturePage.locator('#ev-expected')).toHaveText('The cart total is shown.');

    // Screenshot is served back by the backend (proves it was stored)
    const screenshot = capturePage.locator('#evidence-screenshot');
    await expect(screenshot).toHaveAttribute('src', `${BACKEND_URL}/api/captures/${captureId}/screenshot`);
    await expect.poll(() => screenshot.evaluate((img) => img.naturalWidth)).toBeGreaterThan(100);

    // Browser information
    const environment = capturePage.locator('#ev-environment');
    await expect(environment).toContainText('Browser');
    await expect(environment).toContainText(/Chrom/);
    await expect(environment).toContainText('Timezone');
    await expect(environment).toContainText('Viewport');

    // JavaScript errors (Console tab)
    await expect(capturePage.locator('#ev-errors-summary')).toHaveText('2 JavaScript errors collected.');
    await capturePage.getByRole('tab', { name: /Console/ }).click();
    const entries = capturePage.locator('.console-entry');
    await expect(entries).toHaveCount(2);
    await expect(entries.filter({ hasText: TYPE_ERROR_TEXT })).toContainText('js-error-page.html');

    // The record really exists on the backend with the same data.
    const response = await request.get(`${BACKEND_URL}/api/captures/${captureId}`);
    expect(response.status()).toBe(200);
    const saved = await response.json();
    expect(saved.title).toBe('Checkout shows an unexpected error');
    expect(saved.page.url).toBe(ERROR_PAGE_URL);
    expect(saved.jsErrors.items).toHaveLength(2);
    expect(saved.environment.browserName).toMatch(/Chrom/);

    void site;
  });

  test('M3-09: unticking "Include JavaScript errors" saves no errors', async ({ captureFrom, request }) => {
    const { capturePage } = await captureFrom(ERROR_PAGE_URL);

    await fillForm(capturePage, { title: 'No errors please', description: 'Testing the checkbox.' });
    await capturePage.getByLabel('Include JavaScript errors').uncheck();
    const captureId = await saveAndGetCaptureId(capturePage);

    await expect(capturePage.locator('#ev-errors-summary')).toHaveText(
      'JavaScript errors were not included in this report.'
    );
    const response = await request.get(`${BACKEND_URL}/api/captures/${captureId}`);
    expect(response.status()).toBe(200);
    const saved = await response.json();
    expect(saved.jsErrors).toEqual({ included: false, status: 'not-included', note: '', droppedCount: 0, items: [] });
  });

  test('M3-10: form values typed into the website are never collected', async ({ context, openPopup, request }) => {
    const site = await context.newPage();
    await site.goto(ERROR_PAGE_URL);
    await site.getByLabel('Card holder name').fill('SECRET-CARD-HOLDER-1234');

    const popup = await openPopup(site);
    const [capturePage] = await Promise.all([
      context.waitForEvent('page'),
      popup.getByRole('button', { name: 'Capture Bug' }).click(),
    ]);
    await fillForm(capturePage, { title: 'Privacy check', description: 'Form values must not be stored.' });
    const captureId = await saveAndGetCaptureId(capturePage);

    const response = await request.get(`${BACKEND_URL}/api/captures/${captureId}`);
    expect(response.status()).toBe(200); // make sure we check the real record
    const saved = await response.text();
    expect(saved).toContain('Privacy check');
    expect(saved).not.toContain('SECRET-CARD-HOLDER-1234');
    expect(saved.toLowerCase()).not.toContain('cookie');
  });

  test('M3-11: reloading the evidence page shows the saved capture from the backend', async ({ captureFrom }) => {
    const { capturePage } = await captureFrom(CLEAN_PAGE_URL);
    await fillForm(capturePage, { title: 'Reload check', description: 'Evidence must survive a reload.' });
    const captureId = await saveAndGetCaptureId(capturePage);

    await capturePage.reload();

    await expect(capturePage.locator('#evidence-id')).toHaveText(captureId);
    await expect(capturePage.getByRole('heading', { level: 1 })).toHaveText('Reload check');
  });
});

test.describe('Capture failures', () => {
  test('M3-12: unsupported Chrome pages cannot be captured', async ({ context, openPopup }) => {
    const chromePage = await context.newPage();
    await chromePage.goto('chrome://version');
    const popup = await openPopup(chromePage);

    await expect(popup.getByRole('button', { name: 'Capture Bug' })).toBeDisabled();
    await expect(popup.locator('#restricted-notice')).toHaveText(/cannot be captured/);
  });

  test('M3-13: an unknown or expired capture link shows a clear message', async ({ context, extensionId }) => {
    const page = await context.newPage();
    await page.goto(`chrome-extension://${extensionId}/capture/capture.html?draft=00000000-0000-0000-0000-000000000000`);

    await expect(page.getByRole('heading', { name: 'Capture not available' })).toBeVisible();
    await expect(page.locator('#error-message')).toContainText('click Capture Bug again');
  });
});

test.describe('Capture failures: screenshot not allowed', () => {
  // No activeTab grant and no host access: Chrome refuses captureVisibleTab.
  test.use({ extensionPermissions: ['tabs', 'storage'], extensionHostPermissions: [], includeContentScripts: false });

  test('M3-14: a failed screenshot shows an error and opens no form', async ({ context, openPopup }) => {
    const site = await context.newPage();
    await site.goto(CLEAN_PAGE_URL);
    const popup = await openPopup(site);
    const pagesBefore = context.pages().length;

    await popup.getByRole('button', { name: 'Capture Bug' }).click();

    await expect(popup.getByRole('status')).toHaveText(/^Could not capture a screenshot/);
    await expect(popup.getByRole('button', { name: 'Capture Bug' })).toBeEnabled();
    expect(context.pages().length).toBe(pagesBefore);
  });
});

test.describe('Capture failures: error collection not active', () => {
  // Simulates a tab that was opened before the extension was installed/reloaded.
  test.use({ includeContentScripts: false });

  test('M3-15: explains why JavaScript errors are unavailable', async ({ captureFrom }) => {
    const { capturePage } = await captureFrom(ERROR_PAGE_URL);

    await expect(capturePage.locator('#errors-summary')).toContainText('was not active on this page');
    await expect(capturePage.getByLabel('Include JavaScript errors')).toBeDisabled();
    await expect(capturePage.getByLabel('Include JavaScript errors')).not.toBeChecked();
  });
});

test.describe('Capture failures: backend unavailable', () => {
  // Nothing listens on this port.
  test.use({ apiBaseUrl: 'http://localhost:5999' });

  test('M3-16: keeps the report and explains how to start the backend', async ({ captureFrom }) => {
    const { capturePage } = await captureFrom(ERROR_PAGE_URL);

    await fillForm(capturePage, { title: 'Backend down', description: 'Saving should fail gracefully.' });
    await capturePage.getByRole('button', { name: 'Capture and Save' }).click();

    await expect(capturePage.locator('#form-message')).toHaveText(
      /Cannot reach the BugSnap AI backend at http:\/\/localhost:5999.*npm run dev:backend.*not been lost/
    );
    // The user's input is still there and they can retry.
    await expect(capturePage.getByLabel('Bug title')).toHaveValue('Backend down');
    await expect(capturePage.getByRole('button', { name: 'Capture and Save' })).toBeEnabled();
    await expect(capturePage.getByRole('heading', { name: 'Report Bug' })).toBeVisible();
  });
});
