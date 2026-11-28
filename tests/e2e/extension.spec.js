import { test, expect, readSourceManifest } from './fixtures/extension.js';
import { TEST_FRONTEND_URL } from '../../playwright.config.js';

const SAMPLE_SITE_URL = 'https://shop.example.test/checkout?step=2';
const SAMPLE_SITE_TITLE = 'Checkout <Sample Shop>';
const SAMPLE_SITE_HTML =
  '<!doctype html><meta charset="utf-8"><title>Checkout &lt;Sample Shop&gt;</title><h1>Shop</h1>';

// Serve a fake website so tests don't depend on the internet.
async function serveSampleSite(context) {
  await context.route('https://shop.example.test/**', (route) =>
    route.fulfill({ contentType: 'text/html; charset=utf-8', body: SAMPLE_SITE_HTML })
  );
}

test.describe('Chrome extension popup', () => {
  test.beforeEach(async ({ context }) => {
    await serveSampleSite(context);
  });

  test('M1-04: popup HTML loads with the BugSnap AI name and logo', async ({ openPopup }) => {
    const popup = await openPopup();

    await expect(popup).toHaveTitle('BugSnap AI');
    await expect(popup.getByRole('heading', { level: 1, name: 'BugSnap AI' })).toBeVisible();
    await expect(popup.locator('img.logo')).toBeVisible();
    // The logo image actually loaded (naturalWidth is 0 for a broken image).
    expect(await popup.locator('img.logo').evaluate((img) => img.naturalWidth)).toBeGreaterThan(0);
  });

  test('M2-01: shows the current website title and URL', async ({ context, openPopup }) => {
    const site = await context.newPage();
    await site.goto(SAMPLE_SITE_URL);

    const popup = await openPopup(site);

    // The title contains "<" and ">" and must be shown as plain text, not HTML.
    await expect(popup.locator('#page-title')).toHaveText(SAMPLE_SITE_TITLE);
    await expect(popup.locator('#page-url')).toHaveText(SAMPLE_SITE_URL);
    await expect(popup.locator('#restricted-notice')).toBeHidden();
    await expect(popup.getByRole('button', { name: 'Capture Bug' })).toBeEnabled();
  });

  // (M2-02 "Capture Bug placeholder" was replaced by the Milestone 3 capture tests in capture.spec.js.)

  test('M2-03: Open Dashboard opens the dashboard in a new tab', async ({ context, openPopup }) => {
    const popup = await openPopup();

    const [dashboard] = await Promise.all([
      context.waitForEvent('page'),
      popup.getByRole('button', { name: 'Open Dashboard' }).click(),
    ]);

    await dashboard.waitForLoadState();
    expect(dashboard.url()).toBe(`${TEST_FRONTEND_URL}/`);
    await expect(dashboard.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible();
  });

  test('M2-04: chrome:// pages disable capture and explain why', async ({ context, openPopup }) => {
    const chromePage = await context.newPage();
    await chromePage.goto('chrome://version');

    const popup = await openPopup(chromePage);

    await expect(popup.locator('#page-url')).toHaveText('chrome://version/');
    await expect(popup.locator('#restricted-notice')).toHaveText(
      'Browser system pages (such as chrome:// pages) cannot be captured.'
    );
    await expect(popup.getByRole('button', { name: 'Capture Bug' })).toBeDisabled();
  });

  test('M2-05: settings placeholder responds and version matches the manifest', async ({ openPopup }) => {
    const popup = await openPopup();

    await popup.getByRole('button', { name: 'Settings' }).click();
    await expect(popup.getByRole('status')).toHaveText('Settings are coming in a future milestone.');

    const { version } = readSourceManifest();
    await expect(popup.locator('#app-version')).toHaveText(version);
  });

  // Note: the Chrome Web Store cannot be opened under Playwright (Chromium moves it
  // to a protected process and the test loses the tab). Its detection is covered by
  // tests/unit/urlUtils.spec.js and the manual checklist in the README.
  test('M2-06: other unsupported pages (about:blank, data:) are protected', async ({
    context,
    openPopup,
  }) => {
    const blankPage = context.pages()[0]; // the browser's initial about:blank tab
    let popup = await openPopup(blankPage);
    await expect(popup.locator('#page-url')).toHaveText('about:blank');
    await expect(popup.locator('#restricted-notice')).toHaveText(/Browser system pages/);
    await expect(popup.getByRole('button', { name: 'Capture Bug' })).toBeDisabled();

    const dataPage = await context.newPage();
    await dataPage.goto('data:text/html,<title>Inline page</title>');
    popup = await openPopup(dataPage);
    await expect(popup.locator('#restricted-notice')).toHaveText(
      'Only http:// and https:// websites can be captured.'
    );
    await expect(popup.getByRole('button', { name: 'Capture Bug' })).toBeDisabled();
  });

  test('M2-07: a page that is still loading updates when it finishes', async ({
    context,
    openPopup,
  }) => {
    // The page HTML arrives immediately, but an image is held back so the
    // tab stays in the "loading" state until we release it.
    let releaseImage;
    const imageReleased = new Promise((resolve) => (releaseImage = resolve));
    await context.route('https://slow.example.test/**', async (route) => {
      if (route.request().url().endsWith('.png')) {
        await imageReleased;
        return route.fulfill({ status: 404, body: '' });
      }
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: '<!doctype html><title>Slow Page</title><img src="/slow.png">',
      });
    });

    const site = await context.newPage();
    await site.goto('https://slow.example.test/', { waitUntil: 'domcontentloaded' });

    try {
      const popup = await openPopup(site);
      const notice = popup.locator('#restricted-notice');
      const captureButton = popup.getByRole('button', { name: 'Capture Bug' });

      await expect(notice).toHaveText(/still loading/);
      await expect(captureButton).toBeDisabled();

      releaseImage();

      await expect(notice).toBeHidden();
      await expect(popup.locator('#page-title')).toHaveText('Slow Page');
      await expect(captureButton).toBeEnabled();
    } finally {
      releaseImage();
    }
  });
});

test.describe('Popup when tab information is unavailable', () => {
  // activeTab only, never granted (no toolbar click) → Chrome hides the tab URL and title.
  test.use({
    extensionPermissions: ['activeTab', 'storage'],
    extensionHostPermissions: [],
    includeContentScripts: false,
  });

  test('M2-08: missing title and URL are handled gracefully', async ({ context, openPopup }) => {
    await serveSampleSite(context);
    const site = await context.newPage();
    await site.goto(SAMPLE_SITE_URL);

    const popup = await openPopup(site);

    await expect(popup.locator('#page-title')).toHaveText('Title not available');
    await expect(popup.locator('#page-url')).toHaveText('URL not available');
    await expect(popup.locator('#restricted-notice')).toHaveText(/can't access this page/);
    await expect(popup.getByRole('button', { name: 'Capture Bug' })).toBeDisabled();
  });
});

test.describe('Popup running an outdated manifest', () => {
  // Reproduces "manifest.json changed but the extension was not reloaded".
  test.use({ extensionPermissions: [], extensionHostPermissions: [], includeContentScripts: false });

  test('M2-09: tells the user to reload the extension', async ({ context, openPopup }) => {
    await serveSampleSite(context);
    const site = await context.newPage();
    await site.goto(SAMPLE_SITE_URL);

    const popup = await openPopup(site);

    await expect(popup.locator('#restricted-notice')).toHaveText(
      /missing permission.*chrome:\/\/extensions.*Reload/
    );
    await expect(popup.getByRole('button', { name: 'Capture Bug' })).toBeDisabled();
  });
});

test.describe('Popup when the dashboard is not running', () => {
  // Nothing listens on this port, so the dashboard check fails.
  test.use({ dashboardUrl: 'http://localhost:5999/' });

  test('M2-10: shows how to start the dashboard instead of failing silently', async ({
    context,
    openPopup,
  }) => {
    const popup = await openPopup();
    const pagesBefore = context.pages().length;

    await popup.getByRole('button', { name: 'Open Dashboard' }).click();

    await expect(popup.getByRole('status')).toHaveText(
      /dashboard is not running at http:\/\/localhost:5999\/.*npm run dev:frontend/
    );
    await expect(popup.getByRole('button', { name: 'Open Dashboard' })).toBeEnabled();
    expect(context.pages().length).toBe(pagesBefore);
  });
});
