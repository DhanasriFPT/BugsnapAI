// Automatic page information in the capture form ("Captured Page Information"),
// and the full data flow:
//   original tab → popup → capture page → form → backend → saved capture → dashboard → bug details.
import { test, expect } from './fixtures/extension.js';
import { TEST_BACKEND_URL, WORKFLOW_FRONTEND_URL } from '../../playwright.config.js';

test.use({ dashboardUrl: `${WORKFLOW_FRONTEND_URL}/` });

const ERROR_PAGE_URL = 'http://localhost:5500/js-error-page.html';
const ERROR_PAGE_TITLE = 'BugSnap Test Shop – Checkout';
const NO_TITLE_URL = 'http://localhost:5500/no-title.html';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const info = (page) => page.getByRole('region', { name: 'Captured Page Information' });

async function fillAndSave(page, title) {
  await page.getByLabel('Bug title').fill(title);
  await page.getByLabel('Description').fill('Typed by the tester.');
  await page.getByRole('button', { name: 'Capture and Save' }).click();
  await expect(page.locator('#evidence-id')).toHaveText(UUID_PATTERN);
  return (await page.locator('#evidence-id').textContent()).trim();
}

/** Opens the popup on `site` and clicks Capture Bug; returns the capture page. */
async function capture(context, openPopup, site) {
  const popup = await openPopup(site);
  const [capturePage] = await Promise.all([context.waitForEvent('page'), popup.getByRole('button', { name: 'Capture Bug' }).click()]);
  await capturePage.waitForLoadState();
  return capturePage;
}

test.describe('Captured Page Information', () => {
  test('P-01: title, URL, browser, OS, time and screenshot are filled in automatically and read-only', async ({ context, openPopup }) => {
    const site = await context.newPage();
    await site.goto(ERROR_PAGE_URL);
    const viewport = await site.evaluate(() => ({ width: innerWidth * devicePixelRatio, height: innerHeight * devicePixelRatio }));

    const before = Date.now();
    const capturePage = await capture(context, openPopup, site);
    const after = Date.now();

    const section = info(capturePage);
    await expect(section).toBeVisible();
    await expect(section.locator('#info-page-title')).toHaveText(ERROR_PAGE_TITLE);
    await expect(section.locator('#info-page-url')).toHaveText(ERROR_PAGE_URL);
    await expect(section.locator('#info-browser')).toHaveText(/^(Chromium|Google Chrome) \d+/);
    await expect(section.locator('#info-os')).not.toHaveText('Not available');

    // Capture time: between the click and the form opening, and shown to the user.
    const capturedAt = Date.parse(await section.locator('#info-captured-at').getAttribute('datetime'));
    expect(capturedAt).toBeGreaterThanOrEqual(before - 1000);
    expect(capturedAt).toBeLessThanOrEqual(after);
    await expect(section.locator('#info-captured-at')).not.toBeEmpty();

    // Screenshot of the original tab: same size as that tab's visible area.
    await expect(section.locator('#info-screenshot')).toHaveText(`PNG, ${viewport.width} × ${viewport.height} px, visible part of this page`);
    const preview = capturePage.locator('#screenshot-preview');
    expect(await preview.evaluate((img) => [img.naturalWidth, img.naturalHeight])).toEqual([viewport.width, viewport.height]);

    // Nothing missing → no warnings; nothing editable in the section.
    await expect(section.locator('#page-info-notes')).toBeHidden();
    await expect(section.locator('input, textarea, select, [contenteditable="true"]')).toHaveCount(0);

    // The four report fields start with suggestions built only from this evidence, and stay editable.
    for (const label of ['Bug title', 'Description', 'Expected result', 'Actual result']) {
      await expect(capturePage.getByLabel(label)).toBeEditable();
    }
  });

  test('P-09: the report fields are pre-filled from the captured evidence (page with JavaScript errors)', async ({ context, openPopup }) => {
    const site = await context.newPage();
    await site.goto(ERROR_PAGE_URL);
    const capturePage = await capture(context, openPopup, site);

    // The page raises an unhandled rejection and a TypeError; browsers report the rejection
    // asynchronously, so either can be the first recorded error. The title uses the first one.
    const TYPE_ERROR = "Uncaught TypeError: Cannot read properties of undefined (reading 'items')";
    const REJECTION = 'Unhandled promise rejection: Error: Payment service unavailable (test rejection)';
    const title = await capturePage.getByLabel('Bug title').inputValue();
    expect([`${TYPE_ERROR} on ${ERROR_PAGE_TITLE}`, `${REJECTION} on ${ERROR_PAGE_TITLE}`]).toContain(title);
    const firstError = title.startsWith(TYPE_ERROR) ? TYPE_ERROR : REJECTION;
    const description = await capturePage.getByLabel('Description').inputValue();
    expect(description).toContain(`Reported on "${ERROR_PAGE_TITLE}" (${ERROR_PAGE_URL}).`);
    expect(description).toMatch(/Captured .+ in (Chromium|Google Chrome) \d/);
    expect(description).toContain('2 JavaScript errors were recorded on the page:');
    expect(description).toContain(`- ${TYPE_ERROR}`);
    expect(description).toContain(`- ${REJECTION}`);
    expect(description).toContain(`Steps to reproduce:\n1. Open ${ERROR_PAGE_URL}`);
    await expect(capturePage.getByLabel('Expected result')).toHaveValue('The page works without JavaScript errors.');
    await expect(capturePage.getByLabel('Actual result')).toHaveValue(`The page reported 2 JavaScript errors, starting with: ${firstError}`);
    await expect(capturePage.locator('#bug-title-suggestion')).toHaveText(/Suggested from the captured evidence/);
    // Nothing comes from the page's form fields or the screenshot.
    expect(description).not.toContain('Card holder');
  });

  test('P-10: on a page without errors, nothing is invented for expected/actual result', async ({ context, openPopup }) => {
    const site = await context.newPage();
    await site.goto('http://localhost:5500/');
    const capturePage = await capture(context, openPopup, site);

    await expect(capturePage.getByLabel('Bug title')).toHaveValue('Problem on BugSnap AI Test Pages');
    expect(await capturePage.getByLabel('Description').inputValue()).toContain('No JavaScript errors were recorded on the page.');
    await expect(capturePage.getByLabel('Expected result')).toHaveValue('');
    await expect(capturePage.getByLabel('Actual result')).toHaveValue('');
    await expect(capturePage.locator('#expected-result-suggestion')).toHaveText(/Not suggested/);
    await expect(capturePage.locator('#actual-result-suggestion')).toHaveText(/Not suggested/);
  });

  test('P-11: edits are kept, unticking the errors updates only untouched suggestions, and the edited text is saved', async ({ context, openPopup, request }) => {
    const site = await context.newPage();
    await site.goto(ERROR_PAGE_URL);
    const capturePage = await capture(context, openPopup, site);

    await capturePage.getByLabel('Bug title').fill('My own title');
    await expect(capturePage.locator('#bug-title-suggestion')).toBeHidden();
    await capturePage.getByLabel('Include JavaScript errors').uncheck();

    await expect(capturePage.getByLabel('Bug title')).toHaveValue('My own title'); // never overwritten
    const description = await capturePage.getByLabel('Description').inputValue();
    expect(description).not.toContain('TypeError'); // errors left out of the untouched suggestion
    await expect(capturePage.getByLabel('Expected result')).toHaveValue('');
    await expect(capturePage.getByLabel('Actual result')).toHaveValue('');

    await capturePage.getByLabel('Actual result').fill('The total is missing.');
    const id = await (async () => {
      await capturePage.getByRole('button', { name: 'Capture and Save' }).click();
      await expect(capturePage.locator('#evidence-id')).toHaveText(UUID_PATTERN);
      return (await capturePage.locator('#evidence-id').textContent()).trim();
    })();
    const saved = await (await request.get(`${TEST_BACKEND_URL}/api/captures/${id}`)).json();
    expect(saved).toMatchObject({ title: 'My own title', description, expectedResult: '', actualResult: 'The total is missing.' });
  });

  test('P-02: the metadata is saved unchanged and the dashboard shows the same values', async ({ context, openPopup, request }) => {
    const site = await context.newPage();
    await site.goto(ERROR_PAGE_URL);
    const capturePage = await capture(context, openPopup, site);
    const section = info(capturePage);
    const shown = {
      title: await section.locator('#info-page-title').textContent(),
      url: await section.locator('#info-page-url').textContent(),
      browser: await section.locator('#info-browser').textContent(),
      capturedAt: await section.locator('#info-captured-at').getAttribute('datetime'),
    };

    const id = await fillAndSave(capturePage, `Metadata persistence ${Date.now()}`);

    // Backend record = what the form showed.
    const saved = await (await request.get(`${TEST_BACKEND_URL}/api/captures/${id}`)).json();
    expect(saved.page).toEqual({ url: shown.url, title: shown.title });
    expect(saved.capturedAt).toBe(shown.capturedAt);
    expect(`${saved.environment.browserName} ${saved.environment.browserVersion}`).toBe(shown.browser);
    expect(saved.environment.os).toBeTruthy();

    // Evidence preview after saving shows the same page.
    await expect(capturePage.locator('#ev-page-link')).toHaveText(shown.url);
    await expect(capturePage.locator('#ev-page-title')).toHaveText(shown.title);

    // Dashboard list and bug details show the same metadata.
    const dashboard = await context.newPage();
    await dashboard.goto(`${WORKFLOW_FRONTEND_URL}/`);
    const row = dashboard.getByTestId('capture-row').filter({ hasText: saved.title });
    await expect(row).toContainText('localhost:5500');
    await dashboard.getByRole('link', { name: `View: ${saved.title}` }).click();
    const details = dashboard.getByRole('complementary', { name: 'Evidence' });
    await expect(details.getByRole('link', { name: shown.url })).toBeVisible();
    await expect(details).toContainText(shown.title);
    await expect(details).toContainText(shown.browser);
    const capturedAtText = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(shown.capturedAt));
    await expect(details).toContainText(capturedAtText);
    await expect(dashboard.locator('.details-reported time')).toHaveAttribute('datetime', shown.capturedAt);
  });

  test('P-03: the title and URL are read when Capture Bug is clicked, not when the popup opened', async ({ context, openPopup }) => {
    const site = await context.newPage();
    await site.goto(ERROR_PAGE_URL);
    const popup = await openPopup(site);
    await site.evaluate(() => {
      document.title = 'Checkout – step 2';
      history.pushState({}, '', '/js-error-page.html?step=2');
    });

    const [capturePage] = await Promise.all([context.waitForEvent('page'), popup.getByRole('button', { name: 'Capture Bug' }).click()]);

    await expect(info(capturePage).locator('#info-page-title')).toHaveText('Checkout – step 2');
    await expect(info(capturePage).locator('#info-page-url')).toHaveText('http://localhost:5500/js-error-page.html?step=2');
  });

  test('P-04: secrets in the URL are not collected', async ({ context, openPopup, request }) => {
    const site = await context.newPage();
    await site.goto('http://user:hunter2@localhost:5500/?token=SECRET-TOKEN-1&lang=en&password=SECRET-PASS-2#access_token=SECRET-TOKEN-3&state=ok');
    const capturePage = await capture(context, openPopup, site);

    const section = info(capturePage);
    await expect(section.locator('#info-page-url')).toHaveText('http://localhost:5500/?token=REDACTED&lang=en&password=REDACTED#access_token=REDACTED&state=ok');
    await expect(section.locator('#page-info-notes')).toContainText('4 sensitive values'); // token, password, access_token and the URL login

    const id = await fillAndSave(capturePage, 'URL secrets check');
    const saved = await (await request.get(`${TEST_BACKEND_URL}/api/captures/${id}`)).text();
    for (const secret of ['SECRET-TOKEN-1', 'SECRET-PASS-2', 'SECRET-TOKEN-3', 'hunter2']) expect(saved).not.toContain(secret);
    expect(saved).toContain('lang=en'); // harmless parameters are kept
  });
});

test.describe('Captured Page Information: missing or unreliable metadata', () => {
  test('P-05: a page without a title is shown as "Not available", never invented', async ({ context, openPopup, request }) => {
    const site = await context.newPage();
    await site.goto(NO_TITLE_URL);
    const capturePage = await capture(context, openPopup, site);

    const section = info(capturePage);
    await expect(section.locator('#info-page-title')).toHaveText('Not available');
    await expect(section.locator('#page-info-notes')).toContainText('This page has no title');
    await expect(section.locator('#info-page-url')).toHaveText(NO_TITLE_URL);

    const id = await fillAndSave(capturePage, 'Untitled page check');
    const saved = await (await request.get(`${TEST_BACKEND_URL}/api/captures/${id}`)).json();
    expect(saved.page).toEqual({ url: NO_TITLE_URL, title: '' });
  });

  test('P-06: if the page is no longer the visible tab, nothing is captured (screenshot would not match)', async ({ context, openPopup }) => {
    const site = await context.newPage();
    await site.goto(ERROR_PAGE_URL);
    const other = await context.newPage();
    await other.goto('http://localhost:5500/');
    const popup = await openPopup(site);
    // The user switches to another tab before clicking Capture Bug.
    await popup.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ url: 'http://localhost:5500/' });
      await chrome.tabs.update(tab.id, { active: true });
    });
    const pagesBefore = context.pages().length;

    await popup.getByRole('button', { name: 'Capture Bug' }).click();

    await expect(popup.getByRole('status')).toHaveText(/no longer the visible tab/);
    expect(context.pages().length).toBe(pagesBefore);
  });

  test('P-07: the page was closed before Capture Bug was clicked', async ({ context, openPopup }) => {
    const site = await context.newPage();
    await site.goto(ERROR_PAGE_URL);
    const popup = await openPopup(site);
    await site.close();

    await popup.getByRole('button', { name: 'Capture Bug' }).click();

    await expect(popup.getByRole('status')).toHaveText(/was closed/);
  });

  test('P-08: an incomplete draft is refused with a clear message instead of an empty form', async ({ context, extensionId }) => {
    const page = await context.newPage();
    await page.goto(`chrome-extension://${extensionId}/capture/capture.html`);
    const draftId = '11111111-2222-4333-8444-555555555555';
    await page.evaluate(async (id) => {
      await chrome.storage.session.set({
        [`captureDraft:${id}`]: { draftId: id, createdAt: new Date().toISOString(), capturedAt: new Date().toISOString(), page: { url: '', title: '' }, screenshot: '', jsErrors: { status: 'collected', items: [] } },
      });
    }, draftId);

    await page.goto(`chrome-extension://${extensionId}/capture/capture.html?draft=${draftId}`);

    await expect(page.locator('#error-message')).toContainText('This capture is incomplete');
    await expect(page.getByLabel('Bug title')).toBeHidden();
  });
});
