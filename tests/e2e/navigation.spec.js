// Sidebar navigation: the five items, active highlighting, real count badges, the two list
// pages behind them (All Bugs with status filters, Approved Reports), old addresses that
// redirect, Help, and the 820 px (tablet) layout.
//
// Runs against the PRODUCTION build (5175) wired to the 5100 backend. That backend is
// shared with other tests, so tests that check exact numbers serve a fixed capture list
// through page.route (the dashboard code is the real one; only the HTTP answer is fixed).
import { test, expect } from '@playwright/test';
import { TEST_BACKEND_URL, WORKFLOW_FRONTEND_URL } from '../../playwright.config.js';
import { buildCapture } from '../helpers/captureData.js';

const app = (p) => `${WORKFLOW_FRONTEND_URL}${p}`;
const nav = (page) => page.getByRole('navigation', { name: 'Main navigation' });
const navLink = (page, name) => nav(page).getByRole('link', { name: new RegExp(`^${name}`) });
const rowTitles = (page) => page.getByTestId('capture-row').locator('.cell-title');
const chip = (page, name) => page.getByRole('group', { name: 'Filter by status' }).getByRole('button', { name: new RegExp(`^${name}`) });

const ITEMS = [
  { label: 'Dashboard', path: '/', heading: 'Dashboard' },
  { label: 'All Bugs', path: '/bugs', heading: 'All Bugs' },
  { label: 'Approved Reports', path: '/approved', heading: 'Approved Reports' },
  { label: 'Quality Analytics', path: '/quality-analytics', heading: 'Quality Analytics' },
  // AI QA Agent section
  { label: 'Overview', path: '/qa-agent', heading: 'AI QA Agent' },
  { label: 'New Features', path: '/qa-agent/features', heading: 'New Features' },
  { label: 'Generate Test Cases', path: '/qa-agent/generate', heading: 'Generate Test Cases' },
  { label: 'Test Case Repository', path: '/qa-agent/test-cases', heading: 'Test Case Repository' },
  { label: 'Automation', path: '/qa-agent/automation', heading: 'Automation' },
  { label: 'Test Runs', path: '/qa-agent/runs', heading: 'Test Runs' },
  { label: 'Execution Reports', path: '/qa-agent/reports', heading: 'Execution Reports' },
  { label: 'Execution History', path: '/qa-agent/history', heading: 'Execution History' },
  { label: 'Live Execution Monitor', path: '/qa-agent/monitor', heading: 'Live Execution Monitor' },
  { label: 'Defect Analysis', path: '/qa-agent/defects', heading: 'Defect Analysis' },
  { label: 'CI/CD Automation', path: '/qa-agent/ci', heading: 'CI/CD Automation' },
  { label: 'Agent Settings', path: '/qa-agent/settings', heading: 'Agent Settings' },
  { label: 'Settings', path: '/settings', heading: 'Settings' },
  { label: 'Help', path: '/help', heading: 'Help' },
];

function summary(id, title, status, report = null) {
  return {
    id,
    title,
    status,
    page: { url: 'https://shop.example.com/checkout', title: 'Checkout' },
    browser: 'Google Chrome 157',
    jsErrorCount: 1,
    report,
    capturedAt: '2026-11-19T10:00:00.000Z',
    createdAt: '2026-11-19T10:00:00.000Z',
  };
}

const id = (n) => `00000000-0000-4000-8000-00000000000${n}`;
// 2 New, 1 AI draft, 1 Reviewed, 2 Approved. "Reviewed one" also had an older draft report:
// the list carries only the LATEST report, so it is counted once.
const FIXED = [
  summary(id(1), 'New one', 'draft'),
  summary(id(2), 'New two', 'draft'),
  summary(id(3), 'AI draft one', 'analyzed', { status: 'draft', severity: 'high', version: 1 }),
  summary(id(4), 'Reviewed one', 'analyzed', { status: 'reviewed', severity: 'medium', version: 2 }),
  summary(id(5), 'Approved one', 'approved', { status: 'approved', severity: 'critical', version: 1 }),
  summary(id(6), 'Approved two', 'approved', { status: 'approved', severity: 'low', version: 3 }),
];

/** Serves a fixed capture list; DELETE removes from it, like the real API. */
async function serveFixedCaptures(page, captures = FIXED) {
  let list = [...captures];
  await page.route(`${TEST_BACKEND_URL}/api/captures`, (route) =>
    route.request().method() === 'GET' ? route.fulfill({ json: { captures: list } }) : route.fallback()
  );
  await page.route(new RegExp(`${TEST_BACKEND_URL}/api/captures/[0-9a-f-]{36}$`), (route) => {
    if (route.request().method() !== 'DELETE') return route.fallback();
    const removed = route.request().url().split('/').pop();
    list = list.filter((c) => c.id !== removed);
    return route.fulfill({ status: 204 });
  });
}

async function expectActive(page, label) {
  const active = nav(page).locator('.nav-item.active');
  await expect(active).toHaveCount(1);
  await expect(active).toContainText(label);
  await expect(active).toHaveAttribute('aria-current', 'page');
}

test.describe('Sidebar navigation', () => {
  test('N-01: exactly seventeen items (Dashboard, All Bugs, Approved Reports, the twelve AI QA Agent pages, Settings, Help), no placeholders', async ({ page }) => {
    await serveFixedCaptures(page);
    await page.goto(app('/'));

    await expect(nav(page).getByRole('link')).toHaveCount(ITEMS.length);
    await expect(nav(page).locator('.nav-label')).toHaveText(ITEMS.map((item) => item.label));
    for (const old of ['All Captures', 'Bug Reports', 'AI Analysis', 'Help & Support']) {
      await expect(nav(page).getByText(old, { exact: true })).toHaveCount(0);
    }
    await expect(nav(page).getByText('Soon')).toHaveCount(0);
    await expect(nav(page).locator('[aria-disabled="true"]')).toHaveCount(0);
  });

  test('N-02: every link opens its page and is the only highlighted item', async ({ page }) => {
    await serveFixedCaptures(page);
    await page.goto(app('/'));

    for (const item of ITEMS) {
      await navLink(page, item.label).click();
      await expect(page).toHaveURL(app(item.path));
      await expect(page.getByRole('heading', { level: 1, name: item.heading, exact: true })).toBeVisible();
      await expectActive(page, item.label);
    }
  });

  test('N-03: badges show real counts; All Bugs and Approved Reports list exactly those bugs', async ({ page }) => {
    await serveFixedCaptures(page);
    await page.goto(app('/'));

    await expect(page.getByTestId('nav-count-bugs')).toHaveText('6');
    await expect(page.getByTestId('nav-count-approved')).toHaveText('2');
    await expect(nav(page).locator('.nav-count')).toHaveCount(2); // no badge on Dashboard, Settings, Help

    await page.goto(app('/bugs'));
    await expect(rowTitles(page)).toHaveText(FIXED.map((c) => c.title));
    await page.goto(app('/approved'));
    await expect(rowTitles(page)).toHaveText(['Approved one', 'Approved two']);
    await expect(page.getByRole('group', { name: 'Filter by status' })).toHaveCount(0); // a fixed list
  });

  test('N-04: All Bugs shows status and severity, filters by status (kept in the address) and searches', async ({ page }) => {
    await serveFixedCaptures(page);
    await page.goto(app('/bugs'));

    const row = (title) => page.getByTestId('capture-row').filter({ hasText: title });
    await expect(row('New one').locator('.status-badge')).toHaveText('New');
    await expect(row('New one')).toContainText('Not set'); // no report → no severity
    await expect(row('AI draft one').locator('.status-badge')).toHaveText('AI draft');
    await expect(row('AI draft one').locator('.severity')).toHaveText('High');
    await expect(row('Reviewed one').locator('.status-badge')).toHaveText('Reviewed');
    await expect(row('Approved one').locator('.severity')).toHaveText('Critical');
    await expect(row('New one')).toContainText('shop.example.com');

    const expected = {
      All: FIXED.map((c) => c.title),
      New: ['New one', 'New two'],
      'AI draft': ['AI draft one'],
      Reviewed: ['Reviewed one'],
      Approved: ['Approved one', 'Approved two'],
    };
    for (const [name, titles] of Object.entries(expected)) {
      await chip(page, name).click();
      await expect(chip(page, name)).toHaveAttribute('aria-pressed', 'true');
      await expect(rowTitles(page)).toHaveText(titles);
      await expect(chip(page, name).locator('.chip-count')).toHaveText(String(titles.length));
    }
    await expect(page).toHaveURL(app('/bugs?status=approved'));
    await page.reload();
    await expect(rowTitles(page)).toHaveText(['Approved one', 'Approved two']);

    await chip(page, 'All').click();
    await expect(page).toHaveURL(app('/bugs'));
    await page.getByRole('searchbox').fill('two');
    await expect(rowTitles(page)).toHaveText(['New two', 'Approved two']);
    await page.getByRole('searchbox').fill('nothing like this');
    await expect(page.getByText('No bugs match your filters')).toBeVisible();
    await page.getByRole('button', { name: 'Clear filters' }).click();
    await expect(rowTitles(page)).toHaveCount(6);
  });

  test('N-05: old list addresses redirect to All Bugs with the matching filter', async ({ page }) => {
    await serveFixedCaptures(page);
    const redirects = [
      ['/captures', '/bugs', FIXED.map((c) => c.title)],
      ['/reports', '/bugs?status=pending', ['AI draft one', 'Reviewed one']],
      ['/analysis', '/bugs?status=new', ['New one', 'New two']],
    ];
    for (const [from, to, titles] of redirects) {
      await page.goto(app(from));
      await expect(page).toHaveURL(app(to));
      await expect(rowTitles(page)).toHaveText(titles);
      await expectActive(page, 'All Bugs');
    }
    // "Pending review" asked for by the address gets its own chip, so it can be seen and cleared.
    await page.goto(app('/bugs?status=pending'));
    await expect(chip(page, 'Pending review')).toHaveAttribute('aria-pressed', 'true');
  });

  test('N-06: selecting a bug opens its details; badges update after a delete and hide when the backend is down', async ({ page }) => {
    await serveFixedCaptures(page);
    await page.goto(app('/bugs'));
    await expect(page.getByRole('link', { name: 'View: AI draft one' })).toHaveAttribute('href', `/captures/${id(3)}`);
    await expect(page.getByRole('link', { name: 'AI draft one', exact: true })).toHaveAttribute('href', `/captures/${id(3)}`);

    await page.goto(app('/approved'));
    await expect(page.getByTestId('nav-count-approved')).toHaveText('2');
    await page.getByRole('button', { name: 'Delete: Approved one' }).click();
    await expect(page.getByRole('dialog')).toContainText('Delete this bug?');
    await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(page.getByTestId('capture-row')).toHaveCount(1);
    await expect(page.getByTestId('nav-count-approved')).toHaveText('1');
    await expect(page.getByTestId('nav-count-bugs')).toHaveText('5');

    await page.unrouteAll();
    await page.route(`${TEST_BACKEND_URL}/api/captures`, (route) => route.fulfill({ status: 503, json: { error: { message: 'down' } } }));
    await page.goto(app('/'));
    await expect(page.getByText('Could not load bugs')).toBeVisible();
    await expect(nav(page).locator('.nav-count')).toHaveCount(0); // no fake numbers
  });

  test('N-07: a bug opened from a list keeps that list highlighted; opened directly it belongs to All Bugs', async ({ page, request }) => {
    const created = await request.post(`${TEST_BACKEND_URL}/api/captures`, { data: buildCapture({ title: `Navigation check ${Date.now()}` }) });
    const capture = await created.json();

    await page.goto(app('/'));
    await page.getByRole('searchbox').fill(capture.title);
    await page.getByRole('link', { name: `View: ${capture.title}` }).click();
    await expect(page).toHaveURL(app(`/captures/${capture.id}`));
    await expectActive(page, 'Dashboard');

    await page.goto(app('/bugs'));
    await page.getByRole('searchbox').fill(capture.title);
    await page.getByRole('link', { name: capture.title, exact: true }).click();
    await expectActive(page, 'All Bugs');

    await page.goto(app(`/captures/${capture.id}`));
    await expectActive(page, 'All Bugs');

    await request.delete(`${TEST_BACKEND_URL}/api/captures/${capture.id}`);
  });

  test('N-08: Help explains the four-step workflow, the statuses and the real system status', async ({ page }) => {
    await page.goto(app('/help'));

    await expect(page.getByRole('heading', { name: 'How it works' })).toBeVisible();
    for (const step of ['Capture Bug', 'Generate AI Report', 'Review and Approve', 'Export or Create FlowPilot Bug']) {
      await expect(page.getByRole('heading', { level: 3, name: step, exact: true })).toBeVisible();
    }
    for (const status of ['New', 'AI draft', 'Reviewed', 'Approved']) {
      await expect(page.locator('.help-defs .status-badge', { hasText: status })).toHaveCount(1);
    }
    const status = page.getByTestId('help-system-status');
    await expect(status).toContainText('Online');
    await expect(status).toContainText('Connected');
    await expect(status).toContainText('Configured (fake-gemini-model)');
    await expect(status).toContainText('Not set up'); // FlowPilot on this backend
    await page.getByText('Settings → FlowPilot says "Not set up"').click();
    await expect(page.getByText('Add FLOWPILOT_EMAIL and FLOWPILOT_PASSWORD')).toBeVisible();
    await page.getByRole('link', { name: 'See bugs pending review' }).click();
    await expect(page).toHaveURL(app('/bugs?status=pending'));
  });

  test('N-09: Settings shows FlowPilot as Not set up, and the Jira settings are hidden', async ({ page }) => {
    await page.goto(app('/'));
    await navLink(page, 'Settings').click();
    await expect(page.getByTestId('flowpilot-connection-status')).toHaveText('Not set up');
    await expect(page.getByTestId('flowpilot-not-configured')).toContainText('FLOWPILOT_EMAIL');
    await expect(page.getByRole('heading', { name: 'Jira integration' })).toHaveCount(0);
  });
});

test.describe('Sidebar at 820 px (tablet)', () => {
  test.use({ viewport: { width: 820, height: 1180 } });

  test('N-10: icon rail with badges, working links, no horizontal scrolling on any page', async ({ page }) => {
    await serveFixedCaptures(page);
    await page.goto(app('/'));

    const box = await nav(page).boundingBox();
    expect(box.width).toBeLessThanOrEqual(80);
    await expect(page.getByTestId('nav-count-bugs')).toBeVisible();

    for (const item of ITEMS) {
      // Labels are visually hidden but still name the links.
      await navLink(page, item.label).click();
      await expect(page).toHaveURL(app(item.path));
      await expectActive(page, item.label);
      const widths = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
      expect(widths[0], `${item.path} scrolls horizontally`).toBeLessThanOrEqual(widths[1] + 1);
    }
  });
});
