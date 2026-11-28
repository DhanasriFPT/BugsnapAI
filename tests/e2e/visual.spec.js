// Visual and responsive checks of every screen (stabilization pass).
//
// For each screen, at desktop, tablet and phone widths:
//   - no horizontal overflow (nothing wider than the window),
//   - no JavaScript errors in the browser console,
//   - a full-page screenshot saved to test-summary/screenshots/<name>.png for review.
//
// Dashboard screens use the PRODUCTION build (5175) wired to the 5100 backend, which other
// tests also use, so "empty", "loading" and "error" states are produced with mocked responses.
import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from './fixtures/extension.js';
import { TEST_BACKEND_URL, WORKFLOW_FRONTEND_URL } from '../../playwright.config.js';
import { buildCapture } from '../helpers/captureData.js';

test.use({ dashboardUrl: `${WORKFLOW_FRONTEND_URL}/` });
test.describe.configure({ mode: 'default' }); // in order, one worker; a failure doesn't skip the rest

const SHOTS_DIR = path.resolve('test-summary', 'screenshots');
const VIEWPORTS = {
  desktop: { width: 1440, height: 900 },
  tablet: { width: 820, height: 1180 },
  phone: { width: 390, height: 844 },
};
const api = (p) => `${TEST_BACKEND_URL}${p}`;
const app = (p) => `${WORKFLOW_FRONTEND_URL}${p}`;

const LONG_DESCRIPTION =
  'When a signed-in customer applies the SPRING coupon on the checkout page the order total does not change. ' +
  'This happens on every attempt and with every product in the cart. ' +
  'AVeryLongWordWithoutAnySpacesThatCouldBreakTheLayoutIfTextWrappingIsNotHandledProperly_0123456789_abcdefghijklmnop. '.repeat(2) +
  'After refreshing the page the coupon field is empty again and the console shows a TypeError. '.repeat(6);

let seeded;

/** Watches a page for console errors and uncaught exceptions. */
function watchErrors(page, { ignoreNetwork = false } = {}) {
  const errors = [];
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    // Failed requests are reported below with their URL.
    if (/Failed to load resource/.test(message.text())) return;
    if (ignoreNetwork && /net::ERR/.test(message.text())) return;
    errors.push(`console: ${message.text()}`);
  });
  page.on('response', (response) => {
    if (response.status() >= 400 && !ignoreNetwork) errors.push(`HTTP ${response.status()} ${response.url()}`);
  });
  return errors;
}

async function expectNoHorizontalOverflow(page, name) {
  const overflow = await page.evaluate(() => {
    const doc = document.documentElement;
    const offenders = [];
    if (doc.scrollWidth > doc.clientWidth + 1) {
      for (const el of document.querySelectorAll('body *')) {
        const rect = el.getBoundingClientRect();
        if (rect.right > doc.clientWidth + 1 && rect.width > 0) {
          offenders.push(`${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]} (right ${Math.round(rect.right)})`);
          if (offenders.length >= 5) break;
        }
      }
    }
    return { scrollWidth: doc.scrollWidth, clientWidth: doc.clientWidth, offenders };
  });
  expect(overflow.scrollWidth, `${name}: horizontal overflow from ${overflow.offenders.join(', ')}`).toBeLessThanOrEqual(overflow.clientWidth + 1);
}

async function shoot(page, name) {
  fs.mkdirSync(SHOTS_DIR, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS_DIR, `${name}.png`), fullPage: true });
}

/** Opens `url`, waits for `ready`, checks overflow and errors, saves a screenshot. */
async function checkScreen(page, { name, url, ready, viewport, ignoreNetwork = false, before }) {
  await page.setViewportSize(VIEWPORTS[viewport]);
  const errors = watchErrors(page, { ignoreNetwork });
  if (before) await before(page);
  await page.goto(url);
  await ready(page);
  await expectNoHorizontalOverflow(page, `${name}-${viewport}`);
  await shoot(page, `${name}-${viewport}`);
  expect(errors, `${name}-${viewport} console errors`).toEqual([]);
}

test.beforeAll(async ({ browser, request }) => {
  // A tall, wide screenshot (2400×3200) to check large images stay inside their frame.
  const shotPage = await browser.newPage({ viewport: { width: 2400, height: 3200 } });
  await shotPage.setContent(
    '<body style="margin:0;font:48px sans-serif;background:linear-gradient(#e0e7ff,#fff);height:3200px">' +
      '<h1 style="padding:60px">Checkout — large screenshot</h1></body>'
  );
  const largeScreenshot = `data:image/png;base64,${(await shotPage.screenshot()).toString('base64')}`;
  await shotPage.close();

  const create = async (overrides) => {
    const response = await request.post(api('/api/captures'), { data: buildCapture(overrides) });
    expect(response.status()).toBe(201);
    return response.json();
  };

  const approved = await create({
    title: 'Visual check: coupon is not applied at checkout and the total stays the same for every product',
    description: LONG_DESCRIPTION,
    screenshot: largeScreenshot,
  });
  expect((await request.post(api(`/api/captures/${approved.id}/analyze`))).status()).toBe(201);
  const review = {
    title: 'Coupon is not applied at checkout',
    description: LONG_DESCRIPTION,
    reproductionSteps: ['Open https://shop.example.com/checkout', 'Apply coupon SPRING', 'Look at the order total'],
    expectedResult: 'The total is reduced by 10%.',
    actualResult: 'The total stays the same and an error banner is shown.',
    severity: 'critical',
    priority: 'high',
    observedEvidence: [{ fact: 'TypeError: x is undefined was thrown at app.js:10:5', source: 'javascript_errors' }],
    possibleCauses: [{ hypothesis: 'The coupon response is read before it has loaded.', confidence: 'medium', basedOn: 'The TypeError.' }],
  };
  const saved = await (await request.put(api(`/api/captures/${approved.id}/report`), { data: { revision: 0, report: review } })).json();
  expect((await request.post(api(`/api/captures/${approved.id}/report/approve`), { data: { confirm: true, revision: saved.revision } })).status()).toBe(200);

  const analyzed = await create({ title: 'Visual check: search results are empty' });
  expect((await request.post(api(`/api/captures/${analyzed.id}/analyze`))).status()).toBe(201);
  const draft = await create({ title: 'Visual check: login button does nothing', jsErrors: { included: false } });
  for (let i = 1; i <= 8; i += 1) await create({ title: `Visual check: long table row ${i}` });

  seeded = { approved, analyzed, draft };
});

for (const viewport of Object.keys(VIEWPORTS)) {
  test.describe(`Screens at ${viewport} width`, () => {
    test(`V-01 ${viewport}: dashboard with data, search and long table`, async ({ page }) => {
      await checkScreen(page, {
        name: 'dashboard',
        url: app('/'),
        viewport,
        ready: async (p) => {
          await expect(p.getByTestId('capture-row').first()).toBeVisible();
          await expect(p.getByTestId('stat-total')).not.toHaveText('0');
          // The browser asks for a tab icon on every page; it must exist (no 404 in the console).
          const icon = await p.request.get(app(await p.locator('link[rel="icon"]').getAttribute('href')));
          expect(icon.status()).toBe(200);
        },
      });
    });

    test(`V-02 ${viewport}: dashboard empty, loading and error states`, async ({ page }) => {
      await checkScreen(page, {
        name: 'dashboard-empty',
        url: app('/'),
        viewport,
        before: (p) => p.route(api('/api/captures'), (route) => route.fulfill({ json: { captures: [] } })),
        ready: (p) => expect(p.getByText('No bugs captured yet')).toBeVisible(),
      });
      await checkScreen(page, {
        name: 'dashboard-capture-guide',
        url: app('/'),
        viewport,
        before: (p) => p.route(api('/api/captures'), (route) => route.fulfill({ json: { captures: [] } })),
        ready: async (p) => {
          await p.getByRole('button', { name: 'How to Capture a Bug' }).click();
          await expect(p.getByRole('region', { name: 'How to Capture a Bug' })).toBeVisible();
        },
      });
      await page.unrouteAll();
      await checkScreen(page, {
        name: 'dashboard-error',
        url: app('/'),
        viewport,
        ignoreNetwork: true,
        before: (p) => p.route(api('/api/captures'), (route) => route.fulfill({ status: 503, json: { error: { message: 'The database is unavailable. Please try again later.' } } })),
        ready: (p) => expect(p.getByRole('alert')).toContainText('database is unavailable'),
      });
      await page.unrouteAll();
      await checkScreen(page, {
        name: 'dashboard-loading',
        url: app('/'),
        viewport,
        before: (p) => p.route(api('/api/captures'), () => {}), // never answers
        ready: (p) => expect(p.getByText('Loading bugs…')).toBeVisible(),
      });
    });

    test(`V-03 ${viewport}: bug details with a long description and a large screenshot`, async ({ page }) => {
      await checkScreen(page, {
        name: 'details-evidence',
        url: app(`/captures/${seeded.approved.id}`),
        viewport,
        ready: async (p) => {
          await expect(p.getByRole('heading', { level: 1 })).toBeVisible();
          const image = p.locator('.screenshot-frame img');
          await expect(image).toBeVisible();
          await expect.poll(() => image.evaluate((img) => img.complete && img.naturalWidth)).toBeGreaterThan(0);
          // The large image is scaled into its frame.
          const [imageBox, frameBox] = [await image.boundingBox(), await p.locator('.screenshot-frame').boundingBox()];
          expect(imageBox.width).toBeLessThanOrEqual(frameBox.width + 1);
        },
      });
    });

    test(`V-04 ${viewport}: one-page bug details in every status, export and FlowPilot`, async ({ page }) => {
      const id = seeded.approved.id;
      await checkScreen(page, {
        name: 'details-new',
        url: app(`/captures/${seeded.draft.id}`),
        viewport,
        ready: (p) => expect(p.getByRole('button', { name: 'Generate AI Report' })).toBeVisible(),
      });
      await checkScreen(page, {
        name: 'details-ai-draft',
        url: app(`/captures/${seeded.analyzed.id}`),
        viewport,
        ready: async (p) => {
          await expect(p.getByRole('button', { name: 'Save Changes' })).toBeVisible();
          await expect(p.getByTestId('ai-severity')).toBeVisible();
        },
      });
      await checkScreen(page, {
        name: 'details-approved',
        url: app(`/captures/${id}`),
        viewport,
        ready: (p) => expect(p.getByTestId('report-status')).toHaveText('Approved'),
      });
      await checkScreen(page, {
        name: 'details-export',
        url: app(`/captures/${id}/export`),
        viewport,
        ready: (p) => expect(p.getByRole('button', { name: 'Export PDF' })).toBeVisible(),
      });
      await checkScreen(page, {
        name: 'details-flowpilot-not-configured',
        url: app(`/captures/${id}/flowpilot`),
        viewport,
        ready: (p) => expect(p.getByText('FlowPilot is not set up')).toBeVisible(),
      });
    });

    test(`V-05 ${viewport}: settings (FlowPilot not configured), not found and capture error`, async ({ page }) => {
      await checkScreen(page, {
        name: 'settings',
        url: app('/settings'),
        viewport,
        ready: (p) => expect(p.getByTestId('flowpilot-connection-status')).toHaveText('Not set up'),
      });
      await checkScreen(page, {
        name: 'not-found',
        url: app('/no-such-page'),
        viewport,
        ready: (p) => expect(p.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible(),
      });
      await checkScreen(page, {
        name: 'details-error',
        url: app(`/captures/${seeded.draft.id}`),
        viewport,
        ignoreNetwork: true,
        before: (p) => p.route(api(`/api/captures/${seeded.draft.id}`), (route) => route.fulfill({ status: 503, json: { error: { message: 'The database is unavailable. Please try again later.' } } })),
        ready: (p) => expect(p.getByText('Could not load this bug')).toBeVisible(),
      });
    });
  });
}

for (const viewport of Object.keys(VIEWPORTS)) {
  test(`V-06 ${viewport}: sidebar list pages and Help`, async ({ page }) => {
    const pages = [
      ['list-all-bugs', '/bugs', 'All Bugs'],
      ['list-pending-review', '/bugs?status=pending', 'All Bugs'],
      ['list-approved-reports', '/approved', 'Approved Reports'],
      ['help', '/help', 'Help'],
    ];
    for (const [name, url, heading] of pages) {
      await checkScreen(page, {
        name,
        url: app(url),
        viewport,
        ready: async (p) => {
          await expect(p.getByRole('heading', { level: 1, name: heading, exact: true })).toBeVisible();
          await expect(p.locator('.nav-count').first()).toBeVisible(); // counts loaded
          if (url === '/help') await expect(p.getByTestId('help-system-status')).toContainText('Online');
          else await expect(p.locator('.state-message[aria-busy="true"]')).toHaveCount(0);
        },
      });
    }
  });
}

test.describe('Chrome extension screens', () => {
  test('V-10: popup, capture form and evidence preview', async ({ context, openPopup, captureFrom }) => {
    const site = await context.newPage();
    await site.goto('http://localhost:5500/');
    const popup = await openPopup(site);
    const popupErrors = watchErrors(popup);
    await expect(popup.getByRole('button', { name: 'Capture Bug' })).toBeEnabled();
    fs.mkdirSync(SHOTS_DIR, { recursive: true });
    await popup.locator('.popup').screenshot({ path: path.join(SHOTS_DIR, 'extension-popup.png') });
    // Chrome popups are at most 800×600: the popup must fit.
    const box = await popup.locator('.popup').boundingBox();
    expect(box.width).toBeLessThanOrEqual(800);
    expect(box.height).toBeLessThanOrEqual(600);
    expect(popupErrors).toEqual([]);

    const restricted = await openPopup();
    await expect(restricted.locator('#restricted-notice')).toBeVisible();
    await restricted.locator('.popup').screenshot({ path: path.join(SHOTS_DIR, 'extension-popup-restricted.png') });

    const { capturePage } = await captureFrom('http://localhost:5500/js-error-page.html');
    const formErrors = watchErrors(capturePage);
    await capturePage.setViewportSize(VIEWPORTS.desktop);
    await expect(capturePage.getByLabel('Bug title')).toBeVisible();
    // The form opens with suggestions from the evidence.
    await expect(capturePage.getByLabel('Bug title')).not.toHaveValue('');
    await expectNoHorizontalOverflow(capturePage, 'capture-form-suggested');
    await shoot(capturePage, 'extension-capture-form-suggested-desktop');
    // Cleared fields → validation errors.
    await capturePage.getByLabel('Bug title').fill('');
    await capturePage.getByLabel('Description').fill('');
    await capturePage.getByRole('button', { name: 'Capture and Save' }).click();
    await expect(capturePage.locator('#bug-title-error')).not.toBeEmpty();
    await expectNoHorizontalOverflow(capturePage, 'capture-form');
    await shoot(capturePage, 'extension-capture-form-desktop');
    await capturePage.setViewportSize(VIEWPORTS.tablet);
    await expectNoHorizontalOverflow(capturePage, 'capture-form-tablet');
    await shoot(capturePage, 'extension-capture-form-tablet');

    await capturePage.setViewportSize(VIEWPORTS.desktop);
    await capturePage.getByLabel('Bug title').fill('Visual check: cart total missing');
    await capturePage.getByLabel('Description').fill(LONG_DESCRIPTION);
    await capturePage.getByRole('button', { name: 'Capture and Save' }).click();
    await expect(capturePage.locator('#evidence-id')).not.toBeEmpty();
    await expect.poll(() => capturePage.locator('#evidence-screenshot').evaluate((img) => img.complete && img.naturalWidth)).toBeGreaterThan(0);
    await expectNoHorizontalOverflow(capturePage, 'evidence-preview');
    await shoot(capturePage, 'extension-evidence-preview-desktop');
    await capturePage.setViewportSize(VIEWPORTS.tablet);
    await expectNoHorizontalOverflow(capturePage, 'evidence-preview-tablet');
    await shoot(capturePage, 'extension-evidence-preview-tablet');
    expect(formErrors).toEqual([]);
  });
});
