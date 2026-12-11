// Quality Analytics dashboard in the browser.
//
// Part 1 (TC15–TC29, mocked API): the page on the test dashboard (5174). GET /api/analytics/quality
// is answered with a CONTROLLED report built by the backend's own buildQualityReport(), so the
// response has the real shape and the numbers are known. Nothing is written to any database here
// (the 5101 database belongs to dashboard.spec.js, which checks exact totals).
// Part 2 (real backend, no mocks): the production build (5175 → 5100): record a module and
// reproduction attempts on a bug page, see them on the dashboard, drill down to the real bug list.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { test, expect } from '@playwright/test';
import { TEST_BACKEND_URL, WORKFLOW_FRONTEND_URL } from '../../playwright.config.js';
import { buildQualityReport } from '../../backend/analytics/qualityReport.js';
import { parseQualityQuery } from '../../backend/analytics/qualityFilters.js';
import { buildCapture } from '../helpers/captureData.js';

const ANALYTICS_URL = '**/api/analytics/quality?**';

function week(weekStart, created, approved, reproSuccess = 0, reproFailed = 0) {
  const start = new Date(`${weekStart}T00:00:00Z`);
  const end = new Date(start.getTime() + 7 * 86_400_000);
  const isoWeek = `2026-W${String(Math.ceil(((start - new Date('2025-12-29T00:00:00Z')) / 86_400_000 + 1) / 7)).padStart(2, '0')}`;
  return { weekStart, isoWeek, startInstant: start.toISOString(), endInstant: end.toISOString(), created, approved, reproSuccess, reproFailed };
}

/** A realistic, fully controlled report (24 bugs) — or an empty one. */
function mockReport({ empty = false, module = null } = {}) {
  const filters = parseQualityQuery({ range: '4w', tz: 'UTC', ...(module ? { module } : {}) }, new Date('2026-12-11T10:00:00Z'));
  if (empty) {
    return buildQualityReport(filters, {
      summary: { total: 0, open: 0, pendingReview: 0, approved: 0, critical: 0, criticalOpen: 0, notAssessed: 0, unassignedModule: 0, notAttempted: 0 },
      newThisWeek: 0,
      currentWeekStart: '2026-12-07',
      currentWeekStartInstant: '2026-12-07T00:00:00.000Z',
      previousTotal: 0,
      period: { fromInstant: '2026-11-16T00:00:00Z', toInstant: '2026-12-12T00:00:00Z' },
      byModule: [],
      bySeverity: [],
      byStatus: [],
      weekly: [week('2026-11-16', 0, 0), week('2026-11-23', 0, 0), week('2026-11-30', 0, 0), week('2026-12-07', 0, 0)],
      reproduction: { success: 0, failed: 0, inProgress: 0, inconclusive: 0, bugsWithCompletedAttempts: 0, bugsReproduced: 0 },
      reproductionByMethod: [],
      options: { projects: [{ value: 'shop.example.com', count: 24 }], modules: ['Authentication', 'Checkout', 'Reports'], methods: ['manual'] },
    });
  }
  const scale = module ? 0.25 : 1;
  const n = (x) => Math.round(x * scale);
  return buildQualityReport(filters, {
    summary: { total: n(24), open: n(16), pendingReview: n(8), approved: n(8), critical: n(4), criticalOpen: n(4), notAssessed: n(4), unassignedModule: module ? 0 : 4, notAttempted: n(8) },
    newThisWeek: n(5),
    currentWeekStart: '2026-12-07',
    currentWeekStartInstant: '2026-12-07T00:00:00.000Z',
    previousTotal: 20,
    period: { fromInstant: '2026-11-16T00:00:00Z', toInstant: '2026-12-12T00:00:00Z' },
    byModule: module
      ? [{ module, count: 6 }]
      : [
          { module: 'Authentication', count: 10 },
          { module: 'Checkout', count: 6 },
          { module: null, count: 4 },
          { module: 'Reports', count: 4 },
        ],
    bySeverity: [
      { severity: 'critical', count: n(4) },
      { severity: 'high', count: n(8) },
      { severity: 'medium', count: n(4) },
      { severity: 'low', count: n(4) },
      { severity: null, count: n(4) },
    ],
    byStatus: [
      { status: 'new', count: n(8) },
      { status: 'ai-draft', count: n(4) },
      { status: 'reviewed', count: n(4) },
      { status: 'approved', count: n(8) },
    ],
    weekly: [week('2026-11-16', n(7), 1, 3, 1), week('2026-11-23', n(0), 2), week('2026-11-30', n(12), 3, 5, 1), week('2026-12-07', n(5), 2, 2, 1)],
    reproduction: { success: 10, failed: 3, inProgress: 1, inconclusive: 1, bugsWithCompletedAttempts: 8, bugsReproduced: 7 },
    reproductionByMethod: [{ method: 'manual', success: 10, failed: 3 }],
    options: { projects: [{ value: 'shop.example.com', count: 24 }], modules: ['Authentication', 'Checkout', 'Reports'], methods: ['manual'] },
  });
}

/** Answers the analytics API; returns the list of requested URLs (to check filters and duplicates). */
async function mockAnalytics(page, respond = (url) => ({ json: mockReport({ module: url.searchParams.get('module') }) })) {
  const calls = [];
  await page.route(ANALYTICS_URL, async (route) => {
    const url = new URL(route.request().url());
    calls.push(url);
    const answer = respond(url);
    if (answer.status) await route.fulfill({ status: answer.status, json: answer.json });
    else await route.fulfill({ json: answer.json });
  });
  return calls;
}

test.describe('Quality Analytics dashboard (controlled data)', () => {
  test('TC15: the dashboard loads from the sidebar with all sections', async ({ page }) => {
    await mockAnalytics(page);
    await page.goto('/');
    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Quality Analytics' }).click();
    await expect(page).toHaveURL(/\/quality-analytics$/);
    await expect(page.getByRole('heading', { name: 'Quality Analytics', level: 1 })).toBeVisible();
    for (const id of ['chart-module', 'chart-severity', 'chart-status', 'chart-weekly', 'chart-reproduction', 'quality-insights']) {
      await expect(page.getByTestId(id)).toBeVisible();
    }
    await expect(page.getByTestId('analytics-period')).toContainText('Last 4 weeks');
  });

  test('TC16: KPI cards show the API numbers, with the period comparison', async ({ page }) => {
    await mockAnalytics(page);
    await page.goto('/quality-analytics');
    await expect(page.getByTestId('kpi-total')).toHaveText('24');
    await expect(page.getByTestId('kpi-total-delta')).toHaveText('+20% vs previous 26 days (20)');
    await expect(page.getByTestId('kpi-open')).toHaveText('16');
    await expect(page.getByTestId('kpi-critical')).toHaveText('4');
    await expect(page.getByTestId('kpi-approved')).toHaveText('8');
    await expect(page.getByTestId('kpi-repro')).toHaveText('76.9%');
    await expect(page.getByTestId('kpi-week')).toHaveText('5');
  });

  test('TC17: module chart: sorted bars, Unassigned shown, high module marked, exact tooltip', async ({ page }) => {
    await mockAnalytics(page);
    await page.goto('/quality-analytics');
    const bars = page.getByTestId('module-bar');
    await expect(bars).toHaveCount(4);
    await expect(bars.nth(0)).toContainText('Authentication');
    await expect(bars.nth(0)).toContainText('High');
    await expect(bars.nth(0)).toContainText('10');
    await expect(bars.nth(3)).toContainText('Unassigned');
    await bars.nth(1).hover();
    await expect(page.getByRole('tooltip')).toContainText('Checkout');
    await expect(page.getByRole('tooltip')).toContainText('6');
    await expect(page.getByRole('tooltip')).toContainText('25%');
  });

  test('TC18: severity donut: total in the centre, legend with counts and percentages', async ({ page }) => {
    await mockAnalytics(page);
    await page.goto('/quality-analytics');
    await expect(page.getByTestId('severity-total')).toHaveText('24');
    await expect(page.getByTestId('severity-segment')).toHaveCount(5);
    await expect(page.getByTestId('severity-legend-critical')).toContainText('Critical4');
    await expect(page.getByTestId('severity-legend-critical')).toContainText('16.7%');
    await expect(page.getByTestId('severity-legend-none')).toContainText('Not assessed');
    await page.getByTestId('severity-segment').first().hover();
    await expect(page.getByRole('tooltip')).toContainText('Severity');
    await expect(page.getByRole('tooltip')).toContainText('Percentage');
  });

  test('TC19: weekly trend: one column pair per week, zero weeks included, table view', async ({ page }) => {
    await mockAnalytics(page);
    await page.goto('/quality-analytics');
    await expect(page.getByTestId('week-column')).toHaveCount(4);
    await expect(page.getByTestId('chart-weekly')).toContainText('per ISO week (Monday–Sunday,');
    await page.getByTestId('chart-weekly').getByText('Show as table').click();
    const rows = page.getByTestId('chart-weekly').locator('tbody tr');
    await expect(rows).toHaveCount(4);
    await expect(rows.nth(1)).toContainText('0'); // the empty week is shown, not skipped
    await page.getByTestId('week-column').nth(2).hover();
    await expect(page.getByRole('tooltip')).toContainText('Created');
    await expect(page.getByRole('tooltip')).toContainText('12');
  });

  test('TC20: reproduction gauge shows the rate and its denominator; bug-level metric kept separate', async ({ page }) => {
    await mockAnalytics(page);
    await page.goto('/quality-analytics');
    await expect(page.getByTestId('repro-rate')).toHaveText('76.9%');
    await expect(page.getByTestId('repro-successful')).toHaveText('10');
    await expect(page.getByTestId('repro-failed')).toHaveText('3');
    await expect(page.getByTestId('repro-completed')).toHaveText('13');
    await expect(page.getByTestId('repro-bug-level')).toContainText('7 of 8 bugs with a completed attempt (87.5%)');
  });

  test('TC21: applying a filter makes ONE request, updates the address and every section', async ({ page }) => {
    const calls = await mockAnalytics(page);
    await page.goto('/quality-analytics');
    await expect(page.getByTestId('kpi-total')).toHaveText('24');
    const before = calls.length;
    await page.getByLabel('Module', { exact: true }).selectOption('Checkout');
    await page.getByLabel('Severity', { exact: true }).selectOption('critical');
    await page.getByLabel('Severity', { exact: true }).selectOption(''); // drafts do not request anything
    expect(calls.length).toBe(before);
    await page.getByRole('button', { name: 'Apply filters' }).click();
    await expect(page).toHaveURL(/module=Checkout/);
    await expect(page.getByTestId('kpi-total')).toHaveText('6');
    await expect(page.getByTestId('module-bar')).toHaveCount(1);
    await expect(page.getByTestId('severity-total')).toHaveText('6');
    expect(calls.length).toBe(before + 1);
    expect(calls.at(-1).searchParams.get('module')).toBe('Checkout');
    expect(calls.at(-1).searchParams.get('tz')).toBeTruthy();
    await expect(page.getByTestId('analytics-period')).toContainText('module Checkout');
    // Browser Back restores the previous filters.
    await page.goBack();
    await expect(page.getByTestId('kpi-total')).toHaveText('24');
    await expect(page.getByLabel('Module', { exact: true })).toHaveValue('');
  });

  test('TC22: reset clears every filter; invalid custom ranges cannot be applied', async ({ page }) => {
    const calls = await mockAnalytics(page);
    await page.goto('/quality-analytics?range=30d&module=Checkout&severity=high');
    await expect(page.getByLabel('Module', { exact: true })).toHaveValue('Checkout');
    await page.getByRole('button', { name: 'Reset filters' }).click();
    await expect(page).toHaveURL(/\/quality-analytics$/);
    await expect(page.getByLabel('Module', { exact: true })).toHaveValue('');
    await expect(page.getByLabel('Date range', { exact: true })).toHaveValue('90d');
    await expect.poll(() => calls.at(-1).searchParams.has('module')).toBe(false);

    await page.getByLabel('Date range', { exact: true }).selectOption('custom');
    await page.getByLabel('From', { exact: true }).fill('2026-12-01');
    await page.getByLabel('To', { exact: true }).fill('2026-11-01');
    await expect(page.getByRole('alert')).toHaveText('The end date must be on or after the start date.');
    await expect(page.getByRole('button', { name: 'Apply filters' })).toBeDisabled();
    await page.getByLabel('To', { exact: true }).fill('2026-12-05');
    await expect(page.getByRole('button', { name: 'Apply filters' })).toBeEnabled();
    await page.getByRole('button', { name: 'Apply filters' }).click();
    await expect(page).toHaveURL(/range=custom&from=2026-12-01&to=2026-12-05/);
  });

  test('TC23: drill-down from a chart opens All Bugs with the same filters, and back', async ({ page }) => {
    await mockAnalytics(page);
    await page.goto('/quality-analytics?range=4w');
    await page.getByTestId('module-bar').filter({ hasText: 'Checkout' }).click();
    await expect(page).toHaveURL(/\/bugs\?/);
    const url = new URL(page.url());
    expect(url.searchParams.get('module')).toBe('Checkout');
    expect(url.searchParams.get('createdFrom')).toBe('2026-11-16T00:00:00.000Z');
    expect(url.searchParams.get('createdTo')).toBe('2026-12-12T00:00:00.000Z');
    const bar = page.getByTestId('drilldown-bar');
    await expect(bar).toContainText('Opened from Quality Analytics');
    await expect(bar).toContainText('Module: Checkout');
    await bar.getByRole('link', { name: 'Back to Quality Analytics' }).click();
    await expect(page).toHaveURL(/\/quality-analytics\?range=4w$/);

    // A status segment drills down with the matching status filter chip.
    await page.getByTestId('status-legend-approved').click();
    await expect(page).toHaveURL(/status=approved/);
    await expect(page.getByRole('group', { name: 'Filter by status' }).getByRole('button', { name: /^Approved/ })).toHaveAttribute('aria-pressed', 'true');
    // KPI "Open Bugs" uses the list's "Open (not approved)" filter.
    await page.goto('/quality-analytics');
    await page.getByRole('link', { name: /^Open Bugs: 16/ }).click();
    await expect(page.getByRole('group', { name: 'Filter by status' }).getByRole('button', { name: /^Open \(not approved\)/ })).toHaveAttribute('aria-pressed', 'true');
  });

  test('TC24: empty data shows meaningful messages, never 0% or 100% reproduction', async ({ page }) => {
    await mockAnalytics(page, () => ({ json: mockReport({ empty: true }) }));
    await page.goto('/quality-analytics?range=4w');
    await expect(page.getByTestId('analytics-empty')).toBeVisible();
    await expect(page.getByTestId('kpi-total')).toHaveText('0');
    await expect(page.getByTestId('kpi-repro')).toHaveText('—');
    await expect(page.getByTestId('repro-rate')).toHaveText('No reproduction attempts recorded');
    await expect(page.getByTestId('chart-module')).toContainText('No bugs match the selected filters.');
    await expect(page.getByTestId('chart-severity')).toContainText('No bugs match the selected filters.');
    await expect(page.getByTestId('insight-no-bugs')).toBeVisible();
  });

  test('TC25: an API failure shows an error with a working "Try again"', async ({ page }) => {
    let fail = true;
    await mockAnalytics(page, (url) =>
      fail ? { status: 500, json: { error: { message: 'Database is unavailable.' } } } : { json: mockReport({ module: url.searchParams.get('module') }) }
    );
    await page.goto('/quality-analytics');
    await expect(page.getByRole('alert')).toContainText('Could not load quality analytics');
    await expect(page.getByRole('alert')).toContainText('Database is unavailable.');
    fail = false;
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByTestId('kpi-total')).toHaveText('24');
  });

  test('TC26: responsive: no horizontal scrolling on a phone; charts stack', async ({ page }) => {
    await mockAnalytics(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/quality-analytics');
    await expect(page.getByTestId('kpi-total')).toHaveText('24');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    const [a, b] = await Promise.all([page.getByTestId('chart-module').boundingBox(), page.getByTestId('chart-severity').boundingBox()]);
    expect(b.y).toBeGreaterThan(a.y + a.height - 1); // stacked, not side by side
  });

  test('TC27: keyboard: chart marks are focusable, show their values, and open on Enter', async ({ page }) => {
    await mockAnalytics(page);
    await page.goto('/quality-analytics');
    const first = page.getByTestId('module-bar').first();
    await first.focus();
    await expect(page.getByRole('tooltip')).toContainText('Authentication');
    await expect(first).toHaveAccessibleName(/Authentication: 10 bugs \(41.7%\), high\. Open these bugs\./);
    const segment = page.getByTestId('severity-segment').first();
    await segment.focus();
    await expect(page.getByRole('tooltip')).toContainText('Critical');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/bugs\?.*severity=critical/);
  });

  test('TC28 + TC29: export links carry exactly the applied filters', async ({ page }) => {
    await mockAnalytics(page);
    await page.goto('/quality-analytics?range=30d&severity=high');
    for (const [id, format] of [
      ['export-csv', 'csv'],
      ['export-pdf', 'pdf'],
    ]) {
      const href = new URL(await page.getByTestId(id).getAttribute('href'));
      expect(href.pathname).toBe(`/api/analytics/quality/export.${format}`);
      expect(href.searchParams.get('range')).toBe('30d');
      expect(href.searchParams.get('severity')).toBe('high');
      expect(href.searchParams.get('tz')).toBeTruthy();
    }
  });
});

test.describe('Quality Analytics with the real backend (no mocks)', () => {
  test.use({ baseURL: WORKFLOW_FRONTEND_URL });

  test('bug page → module + reproduction → dashboard → drill-down → CSV/PDF downloads (TC28, TC29, TC30)', async ({ page, request }) => {
    const project = `e2e-${crypto.randomUUID().slice(0, 8)}.analytics.test`;
    const create = await request.post(`${TEST_BACKEND_URL}/api/captures`, {
      data: buildCapture({ title: 'Analytics e2e bug', page: { url: `https://${project}/pay`, title: 'Pay' } }),
    });
    const bug = await create.json();
    const other = await (
      await request.post(`${TEST_BACKEND_URL}/api/captures`, { data: buildCapture({ title: 'Other bug same site', page: { url: `https://${project}/home`, title: 'Home' } }) })
    ).json();

    // Existing workflow still works: the bug page opens, with the new section at the end.
    await page.goto(`/captures/${bug.id}`);
    await expect(page.getByRole('heading', { name: 'Analytics e2e bug' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Generate AI Report' })).toBeVisible();
    const triage = page.getByTestId('triage-panel');
    await triage.getByLabel('Module', { exact: true }).fill('Payments');
    await triage.getByRole('button', { name: 'Save module' }).click();
    await expect(triage.getByText('Module saved.')).toBeVisible();
    const outcomes = ['success', 'success', 'failed'];
    for (const [i, outcome] of outcomes.entries()) {
      await triage.getByLabel('Outcome', { exact: true }).selectOption(outcome);
      await triage.getByRole('button', { name: 'Record attempt' }).click();
      await expect(triage.getByTestId('reproduction-attempt')).toHaveCount(i + 1);
    }
    await expect(triage.getByTestId('reproduction-attempt')).toHaveCount(3);
    await expect(triage).toContainText('Reproduced in 2 of 3 completed attempts.');

    // The dashboard, filtered to this project, shows exactly these real numbers.
    await page.goto(`/quality-analytics?range=7d&project=${project}`);
    await expect(page.getByTestId('kpi-total')).toHaveText('2');
    await expect(page.getByTestId('repro-rate')).toHaveText('66.7%');
    await expect(page.getByTestId('repro-completed')).toHaveText('3');
    await expect(page.getByTestId('module-bar')).toHaveCount(2);

    // Drill down: the Payments bar opens the real list with only that bug.
    await page.getByTestId('module-bar').filter({ hasText: 'Payments' }).click();
    await expect(page.getByTestId('capture-row')).toHaveCount(1);
    await expect(page.getByTestId('capture-row')).toContainText('Analytics e2e bug');
    await page.getByRole('button', { name: 'Clear these filters' }).click();
    await expect(page.getByTestId('drilldown-bar')).toHaveCount(0);

    // Exports download with the same filters and numbers.
    await page.goto(`/quality-analytics?range=7d&project=${project}`);
    await expect(page.getByTestId('kpi-total')).toHaveText('2');
    const [csvDownload] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export-csv').click()]);
    expect(csvDownload.suggestedFilename()).toMatch(/^bugsnap-quality-analytics-.+\.csv$/);
    const csv = await fs.readFile(await csvDownload.path(), 'utf8');
    expect(csv).toContain('summary,,total_bugs,2');
    expect(csv).toContain('bugs_by_module,Payments,count,1');
    const [pdfDownload] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export-pdf').click()]);
    expect(pdfDownload.suggestedFilename()).toMatch(/\.pdf$/);
    expect((await fs.readFile(await pdfDownload.path())).subarray(0, 5).toString()).toBe('%PDF-');

    for (const id of [bug.id, other.id]) await request.delete(`${TEST_BACKEND_URL}/api/captures/${id}`);
  });
});
