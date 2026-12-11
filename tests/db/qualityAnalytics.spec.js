// Quality Analytics calculations against the real SQL (bugsnap_ai_test), with controlled fixtures.
// Each test uses its own made-up website host as "project" and filters on it, so the numbers are
// exact even though other tests write to the same database. Only rows created here are deleted.
import { test, expect } from '@playwright/test';
import { loadBackend } from './helpers.js';
import { deleteProject, insertAttempts, insertBug, uniqueProject } from '../helpers/analyticsFixtures.js';

let backend;
let getQualityReport;
const projects = [];

test.beforeAll(async () => {
  backend = await loadBackend();
  ({ getQualityReport } = await import('../../backend/services/qualityAnalyticsService.js'));
});

test.afterAll(async () => {
  for (const project of projects) await deleteProject(backend.query, project);
});

function newProject(label) {
  const project = uniqueProject(label);
  projects.push(project);
  return project;
}

const bug = (project, fields) => insertBug(backend.query, { project, ...fields });
// A custom period in UTC, filtered on the fixture's project.
const report = (project, from, to, extra = {}) => getQualityReport({ range: 'custom', from, to, tz: 'UTC', project, ...extra });
const sum = (rows, key = 'count') => rows.reduce((total, row) => total + row[key], 0);

test.describe('Database: Quality Analytics', () => {
  test('migration 018 is applied and additive (module column, attempts table, indexes)', async () => {
    const { rows } = await backend.query("SELECT name FROM schema_migrations WHERE name = '018_add_quality_analytics.sql'");
    expect(rows).toHaveLength(1);
    const { rows: cols } = await backend.query("SELECT is_nullable FROM information_schema.columns WHERE table_name = 'captures' AND column_name = 'module'");
    expect(cols).toEqual([{ is_nullable: 'YES' }]);
    const { rows: idx } = await backend.query(
      "SELECT indexname FROM pg_indexes WHERE indexname IN ('captures_module_idx', 'reports_approved_at_idx', 'capture_reproduction_attempts_capture_idx', 'capture_reproduction_attempts_attempted_at_idx') ORDER BY 1"
    );
    expect(idx).toHaveLength(4);
  });

  test('TC01: total bug count counts every bug created in the period, and only those', async () => {
    const p = newProject('tc01');
    for (const day of ['01', '05', '10', '15', '20']) await bug(p, { createdAt: `2026-10-${day}T12:00:00Z` });
    await bug(p, { createdAt: '2026-09-30T23:59:59Z' }); // the day before
    await bug(p, { createdAt: '2026-10-21T00:00:00Z' }); // the day after
    const r = await report(p, '2026-10-01', '2026-10-20');
    expect(r.summary.totalBugs).toBe(5);
    expect(r.summary.openBugs).toBe(5);
    expect(r.summary.approvedBugs).toBe(0);
  });

  test('TC02: bugs grouped by module, sorted by count, Unassigned included and totals reconcile', async () => {
    const p = newProject('tc02');
    for (let i = 0; i < 3; i += 1) await bug(p, { createdAt: '2026-10-05T10:00:00Z', module: 'Checkout' });
    await bug(p, { createdAt: '2026-10-05T10:00:00Z', module: 'Login' });
    await bug(p, { createdAt: '2026-10-05T10:00:00Z', module: null });
    const r = await report(p, '2026-10-01', '2026-10-31');
    expect(r.byModule.map((m) => [m.label, m.count, m.percent])).toEqual([
      ['Checkout', 3, 60],
      ['Login', 1, 20],
      ['Unassigned', 1, 20],
    ]);
    expect(sum(r.byModule)).toBe(r.summary.totalBugs);
    expect(r.options.modules).toEqual(expect.arrayContaining(['Checkout', 'Login']));
  });

  test('TC03: bugs grouped by severity with percentages; every configured severity listed; not assessed kept', async () => {
    const p = newProject('tc03');
    await bug(p, { createdAt: '2026-10-05T10:00:00Z', severity: 'critical' });
    await bug(p, { createdAt: '2026-10-05T10:00:00Z', severity: 'critical' });
    await bug(p, { createdAt: '2026-10-05T10:00:00Z', severity: 'high' });
    await bug(p, { createdAt: '2026-10-05T10:00:00Z', severity: 'low' });
    await bug(p, { createdAt: '2026-10-05T10:00:00Z' }); // no report yet
    const r = await report(p, '2026-10-01', '2026-10-31');
    expect(r.bySeverity.map((s) => [s.label, s.count, s.percent])).toEqual([
      ['Critical', 2, 40],
      ['High', 1, 20],
      ['Medium', 0, 0],
      ['Low', 1, 20],
      ['Not assessed', 1, 20],
    ]);
    expect(sum(r.bySeverity)).toBe(5);
    expect(r.summary.criticalBugs).toBe(2);
    expect(r.summary.notAssessed).toBe(1);
  });

  test('TC04: weekly aggregation uses ISO weeks (Mon–Sun), includes weeks with zero bugs', async () => {
    const p = newProject('tc04');
    await bug(p, { createdAt: '2026-10-05T00:30:00Z' }); // Monday, week 41
    await bug(p, { createdAt: '2026-10-11T23:30:00Z' }); // Sunday, still week 41
    await bug(p, { createdAt: '2026-10-19T09:00:00Z' }); // week 43 (week 42 has none)
    const r = await report(p, '2026-10-05', '2026-10-25');
    expect(r.weekly.map((w) => [w.isoWeek, w.weekStart, w.created])).toEqual([
      ['2026-W41', '2026-10-05', 2],
      ['2026-W42', '2026-10-12', 0],
      ['2026-W43', '2026-10-19', 1],
    ]);
    expect(sum(r.weekly, 'created')).toBe(r.summary.totalBugs);
    expect(r.weekly.every((w) => w.partial === false)).toBe(true);
  });

  test('TC04b: approvals per week use the actual approval time, not the current status or creation date', async () => {
    const p = newProject('tc04b');
    // Created in week 41, approved in week 43.
    await bug(p, { createdAt: '2026-10-06T10:00:00Z', severity: 'high', status: 'approved', approvedAt: '2026-10-20T10:00:00Z' });
    // Reviewed (e.g. reopened after approval): approved_at is cleared, so it is not an approval.
    await bug(p, { createdAt: '2026-10-06T10:00:00Z', severity: 'high', status: 'reviewed' });
    const r = await report(p, '2026-10-05', '2026-10-25');
    expect(r.weekly.map((w) => [w.isoWeek, w.created, w.approved])).toEqual([
      ['2026-W41', 2, 0],
      ['2026-W42', 0, 0],
      ['2026-W43', 0, 1],
    ]);
    expect(r.summary.approvedBugs).toBe(1);
    expect(r.summary.openBugs).toBe(1);
  });

  test('TC05: reproduction success rate = successful / (successful + failed); in progress and inconclusive excluded', async () => {
    const p = newProject('tc05');
    const a = await bug(p, { createdAt: '2026-10-05T10:00:00Z' });
    const b = await bug(p, { createdAt: '2026-10-05T10:00:00Z' });
    await bug(p, { createdAt: '2026-10-05T10:00:00Z' }); // never attempted
    await insertAttempts(backend.query, a, [
      { outcome: 'success', attemptedAt: '2026-10-06T10:00:00Z' },
      { outcome: 'success', attemptedAt: '2026-10-07T10:00:00Z' },
      { outcome: 'failed', attemptedAt: '2026-10-08T10:00:00Z' },
    ]);
    await insertAttempts(backend.query, b, [
      { outcome: 'failed', attemptedAt: '2026-10-06T10:00:00Z', method: 'automated' },
      { outcome: 'in_progress', attemptedAt: '2026-10-06T11:00:00Z' },
      { outcome: 'inconclusive', attemptedAt: '2026-10-06T12:00:00Z' },
    ]);
    const r = await report(p, '2026-10-01', '2026-10-31');
    expect(r.reproduction).toMatchObject({
      successful: 2,
      failed: 2,
      completed: 4,
      inProgress: 1,
      inconclusive: 1,
      successRate: 50,
      // Bug level is a different metric: 1 of 2 bugs with a completed attempt was reproduced.
      bugsWithCompletedAttempts: 2,
      bugsReproduced: 1,
      bugReproductionRate: 50,
      bugsNotAttempted: 1,
    });
    expect(r.summary.reproductionSuccessRate).toBe(50);
    expect(r.reproduction.byMethod).toEqual([
      { method: 'automated', success: 0, failed: 1, completed: 1, successRate: 0 },
      { method: 'manual', success: 2, failed: 1, completed: 3, successRate: 66.7 },
    ]);
    // Method filter applies to the reproduction metrics only.
    const manual = await report(p, '2026-10-01', '2026-10-31', { method: 'manual' });
    expect(manual.reproduction.successRate).toBe(66.7);
    expect(manual.summary.totalBugs).toBe(3);
  });

  test('TC06: zero denominator → no rate (null), never 0% or 100%', async () => {
    const p = newProject('tc06');
    const a = await bug(p, { createdAt: '2026-10-05T10:00:00Z' });
    await insertAttempts(backend.query, a, [{ outcome: 'in_progress', attemptedAt: '2026-10-06T10:00:00Z' }, { outcome: 'inconclusive', attemptedAt: '2026-10-06T11:00:00Z' }]);
    const r = await report(p, '2026-10-01', '2026-10-31');
    expect(r.reproduction.completed).toBe(0);
    expect(r.reproduction.successRate).toBeNull();
    expect(r.reproduction.bugReproductionRate).toBeNull();
    expect(r.summary.reproductionSuccessRate).toBeNull();
    expect(r.insights.map((i) => i.id)).toContain('reproduction-none');
  });

  test('TC07: project filter returns only that project; options list both projects', async () => {
    const p1 = newProject('tc07a');
    const p2 = newProject('tc07b');
    await bug(p1, { createdAt: '2026-10-05T10:00:00Z' });
    await bug(p1, { createdAt: '2026-10-06T10:00:00Z' });
    await bug(p2, { createdAt: '2026-10-05T10:00:00Z' });
    expect((await report(p1, '2026-10-01', '2026-10-31')).summary.totalBugs).toBe(2);
    const r2 = await report(p2, '2026-10-01', '2026-10-31');
    expect(r2.summary.totalBugs).toBe(1);
    expect(r2.filters.project).toBe(p2);
    const values = r2.options.projects.map((x) => x.value);
    expect(values).toEqual(expect.arrayContaining([p1, p2]));
    // Project matching is case-insensitive (hosts are case-insensitive).
    expect((await report(p1.toUpperCase(), '2026-10-01', '2026-10-31')).summary.totalBugs).toBe(2);
  });

  test('TC08: date range boundaries are inclusive days in the reporting timezone', async () => {
    const p = newProject('tc08');
    await bug(p, { createdAt: '2026-10-01T00:00:00Z' }); // first instant of 1 Oct UTC
    await bug(p, { createdAt: '2026-10-31T23:59:59Z' }); // last second of 31 Oct UTC
    await bug(p, { createdAt: '2026-11-01T00:00:00Z' }); // outside
    await bug(p, { createdAt: '2026-09-30T23:59:59Z' }); // outside
    const utc = await report(p, '2026-10-01', '2026-10-31');
    expect(utc.summary.totalBugs).toBe(2);
    expect(utc.period).toMatchObject({ fromInstant: '2026-10-01T00:00:00.000Z', toInstant: '2026-11-01T00:00:00.000Z' });
    // In Kolkata (UTC+05:30) the same October covers 30 Sep 18:30 → 31 Oct 18:30 UTC.
    const ist = await report(p, '2026-10-01', '2026-10-31', { tz: 'Asia/Kolkata' });
    expect(ist.period).toMatchObject({ fromInstant: '2026-09-30T18:30:00.000Z', toInstant: '2026-10-31T18:30:00.000Z' });
    expect(ist.summary.totalBugs).toBe(2); // 30 Sep 23:59:59Z and 1 Oct 00:00Z are inside; 31 Oct 23:59:59Z is not
  });

  test('TC08b: previous period of the same length is compared', async () => {
    const p = newProject('tc08b');
    await bug(p, { createdAt: '2026-10-12T10:00:00Z' }); // in the previous period (12–21 Oct)
    await bug(p, { createdAt: '2026-10-25T10:00:00Z' });
    await bug(p, { createdAt: '2026-10-28T10:00:00Z' });
    // Period 22–31 Oct (10 days); previous period 12–21 Oct.
    const r = await report(p, '2026-10-22', '2026-10-31');
    expect(r.period).toMatchObject({ previousFrom: '2026-10-12', previousTo: '2026-10-21' });
    expect(r.summary).toMatchObject({ totalBugs: 2, previousPeriodTotal: 1, changePercent: 100 });
    expect(r.insights.find((i) => i.id === 'period-change').text).toContain('increased by 100%');
  });

  test('TC09: responses hold aggregates only, and a project filter never includes other projects', async () => {
    const p = newProject('tc09');
    const other = newProject('tc09other');
    const id = await bug(p, { createdAt: '2026-10-05T10:00:00Z', module: 'Payments', severity: 'critical' });
    await bug(other, { createdAt: '2026-10-05T10:00:00Z', module: 'Payments', severity: 'critical' });
    const r = await report(p, '2026-10-01', '2026-10-31');
    expect(r.summary.totalBugs).toBe(1);
    expect(r.summary.criticalBugs).toBe(1);
    const text = JSON.stringify(r);
    expect(text).not.toContain(id); // no bug IDs
    expect(text).not.toContain('Analytics fixture bug'); // no titles
    expect(text).not.toContain('Created by a Quality Analytics test'); // no descriptions
    expect(text).not.toContain(`https://${p}`); // no page URLs
  });

  test('TC10: empty dataset → zeros, no percentages, zero weeks shown, honest insight', async () => {
    const p = newProject('tc10');
    const r = await report(p, '2026-10-05', '2026-10-18');
    expect(r.summary).toMatchObject({ totalBugs: 0, openBugs: 0, criticalBugs: 0, approvedBugs: 0, reproductionSuccessRate: null, previousPeriodTotal: 0, changePercent: null });
    expect(r.byModule).toEqual([]);
    expect(r.bySeverity.every((s) => s.count === 0 && s.percent === null)).toBe(true);
    expect(r.weekly.map((w) => w.created)).toEqual([0, 0]);
    expect(r.insights[0]).toMatchObject({ id: 'no-bugs', kind: 'observation' });
  });

  test('TC11: bugs without a module are "Unassigned" and can be filtered with __none__', async () => {
    const p = newProject('tc11');
    await bug(p, { createdAt: '2026-10-05T10:00:00Z', module: null });
    await bug(p, { createdAt: '2026-10-05T10:00:00Z', module: null });
    await bug(p, { createdAt: '2026-10-05T10:00:00Z', module: 'Search' });
    const r = await report(p, '2026-10-01', '2026-10-31');
    expect(r.byModule.find((m) => m.module === null)).toMatchObject({ label: 'Unassigned', value: '__none__', count: 2 });
    expect(r.summary.unassignedModule).toBe(2);
    const onlyUnassigned = await report(p, '2026-10-01', '2026-10-31', { module: '__none__' });
    expect(onlyUnassigned.summary.totalBugs).toBe(2);
    const onlySearch = await report(p, '2026-10-01', '2026-10-31', { module: 'Search' });
    expect(onlySearch.summary.totalBugs).toBe(1);
  });

  test('TC12: report versions and reproduction attempts never make a bug count twice', async () => {
    const p = newProject('tc12');
    // 3 report versions (older ones "critical"), latest "low"; 3 attempts.
    const id = await bug(p, { createdAt: '2026-10-05T10:00:00Z', severity: 'low', versions: 3 });
    await insertAttempts(backend.query, id, [
      { outcome: 'success', attemptedAt: '2026-10-06T10:00:00Z' },
      { outcome: 'success', attemptedAt: '2026-10-07T10:00:00Z' },
      { outcome: 'failed', attemptedAt: '2026-10-08T10:00:00Z' },
    ]);
    const r = await report(p, '2026-10-01', '2026-10-31');
    expect(r.summary.totalBugs).toBe(1);
    expect(r.summary.criticalBugs).toBe(0); // only the LATEST report's severity counts
    expect(r.bySeverity.find((s) => s.severity === 'low').count).toBe(1);
    expect(sum(r.byModule)).toBe(1);
    expect(sum(r.byStatus)).toBe(1);
    expect(sum(r.weekly, 'created')).toBe(1);
    expect(r.reproduction).toMatchObject({ completed: 3, bugsWithCompletedAttempts: 1, bugsReproduced: 1 });
  });

  test('TC13: weeks across a year boundary (ISO 2020-W53) and timezones are grouped correctly', async () => {
    const p = newProject('tc13');
    await bug(p, { createdAt: '2020-12-31T12:00:00Z' }); // Thursday → 2020-W53
    await bug(p, { createdAt: '2021-01-02T12:00:00Z' }); // Saturday → 2020-W53
    await bug(p, { createdAt: '2021-01-04T12:00:00Z' }); // Monday → 2021-W01
    await bug(p, { createdAt: '2021-01-03T20:00:00Z' }); // Sunday in UTC, but Monday 01:30 in Kolkata
    const utc = await report(p, '2020-12-28', '2021-01-10');
    expect(utc.weekly.map((w) => [w.isoWeek, w.weekStart, w.created])).toEqual([
      ['2020-W53', '2020-12-28', 3],
      ['2021-W01', '2021-01-04', 1],
    ]);
    const ist = await report(p, '2020-12-28', '2021-01-10', { tz: 'Asia/Kolkata' });
    expect(ist.weekly.map((w) => [w.isoWeek, w.created])).toEqual([
      ['2020-W53', 2],
      ['2021-W01', 2],
    ]);
  });

  test('status filters: open = not approved; pending = AI draft or reviewed; status chart reconciles', async () => {
    const p = newProject('tcstatus');
    await bug(p, { createdAt: '2026-10-05T10:00:00Z' });
    await bug(p, { createdAt: '2026-10-05T10:00:00Z', severity: 'medium' });
    await bug(p, { createdAt: '2026-10-05T10:00:00Z', severity: 'medium', status: 'reviewed' });
    await bug(p, { createdAt: '2026-10-05T10:00:00Z', severity: 'high', status: 'approved', approvedAt: '2026-10-06T10:00:00Z' });
    const all = await report(p, '2026-10-01', '2026-10-31');
    expect(all.byStatus.map((s) => [s.status, s.count])).toEqual([
      ['new', 1],
      ['ai-draft', 1],
      ['reviewed', 1],
      ['approved', 1],
    ]);
    expect((await report(p, '2026-10-01', '2026-10-31', { status: 'open' })).summary.totalBugs).toBe(3);
    expect((await report(p, '2026-10-01', '2026-10-31', { status: 'pending' })).summary.totalBugs).toBe(2);
    expect((await report(p, '2026-10-01', '2026-10-31', { status: 'approved' })).summary.totalBugs).toBe(1);
    expect((await report(p, '2026-10-01', '2026-10-31', { severity: '__none__' })).summary.totalBugs).toBe(1);
  });

  test('bug list and analytics share one definition of "project" and "module"', async () => {
    const p = newProject('tclist');
    const id = await bug(p, { createdAt: '2026-10-05T10:00:00Z', module: 'Cart', path: '/cart?x=1#top' });
    const summaries = await backend.captureRepository.listSummaries();
    expect(summaries.find((s) => s.id === id)).toMatchObject({ project: p, module: 'Cart' });
  });
});
