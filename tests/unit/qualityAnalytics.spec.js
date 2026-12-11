// Quality Analytics: pure logic (no database). Periods and ISO weeks, query validation, report
// building, insights, reproduction outcome normalization (TC14) and CSV safety.
import { test, expect } from '@playwright/test';
import {
  MAX_RANGE_DAYS,
  addDays,
  isoWeekLabel,
  mondayOf,
  parseQualityQuery,
  presetPeriod,
  previousPeriod,
} from '../../backend/analytics/qualityFilters.js';
import { buildQualityReport, percent } from '../../backend/analytics/qualityReport.js';
import { normalizeReproductionOutcome, validateReproductionAttempt } from '../../backend/validators/reproductionValidator.js';
import { buildQualityCsv, csvCell } from '../../backend/export/qualityAnalyticsCsv.js';
import { validateCaptureUpdate } from '../../backend/validators/captureValidator.js';

const NOW = new Date('2026-12-11T10:00:00Z'); // a Friday

/** Aggregates as the repository returns them, with overridable parts. */
function agg(overrides = {}) {
  return {
    summary: { total: 0, open: 0, pendingReview: 0, approved: 0, critical: 0, criticalOpen: 0, notAssessed: 0, unassignedModule: 0, notAttempted: 0 },
    newThisWeek: 0,
    currentWeekStart: '2026-12-07',
    currentWeekStartInstant: '2026-12-07T00:00:00.000Z',
    previousTotal: null,
    period: { fromInstant: null, toInstant: null },
    byModule: [],
    bySeverity: [],
    byStatus: [],
    weekly: [],
    reproduction: { success: 0, failed: 0, inProgress: 0, inconclusive: 0, bugsWithCompletedAttempts: 0, bugsReproduced: 0 },
    reproductionByMethod: [],
    options: { projects: [], modules: [], methods: [] },
    ...overrides,
  };
}

function validationFields(fn) {
  try {
    fn();
  } catch (error) {
    return error.details.map((d) => d.field);
  }
  return [];
}

test.describe('Quality Analytics: calendar and ISO weeks', () => {
  test('mondayOf and ISO week labels, including 53-week years and the year boundary (TC13)', () => {
    expect(mondayOf('2026-12-11')).toBe('2026-12-07'); // Friday → Monday
    expect(mondayOf('2026-12-07')).toBe('2026-12-07'); // Monday stays
    expect(mondayOf('2026-12-13')).toBe('2026-12-07'); // Sunday belongs to the week before
    expect(isoWeekLabel('2020-12-31')).toBe('2020-W53');
    expect(isoWeekLabel('2021-01-03')).toBe('2020-W53'); // Sunday 3 Jan 2021 is still 2020's week 53
    expect(isoWeekLabel('2021-01-04')).toBe('2021-W01');
    expect(isoWeekLabel('2026-12-31')).toBe('2026-W53'); // 2026 also has 53 ISO weeks
    expect(isoWeekLabel('2027-01-01')).toBe('2026-W53');
    expect(isoWeekLabel('2024-12-30')).toBe('2025-W01'); // Monday 30 Dec 2024 starts 2025-W01
  });

  test('presets: rolling days, full ISO weeks, this month', () => {
    expect(presetPeriod('7d', '2026-12-11')).toEqual({ from: '2026-12-05', to: '2026-12-11' });
    expect(presetPeriod('30d', '2026-12-11')).toEqual({ from: '2026-11-12', to: '2026-12-11' });
    expect(presetPeriod('90d', '2026-12-11')).toEqual({ from: '2026-09-13', to: '2026-12-11' });
    expect(presetPeriod('4w', '2026-12-11')).toEqual({ from: '2026-11-16', to: '2026-12-11' }); // 4 Mondays: 16, 23, 30 Nov, 7 Dec
    expect(presetPeriod('12w', '2026-12-11').from).toBe('2026-09-21');
    expect(presetPeriod('month', '2026-12-11')).toEqual({ from: '2026-12-01', to: '2026-12-11' });
    expect(presetPeriod('all', '2026-12-11')).toBeNull();
  });

  test('previous period has the same length and ends the day before', () => {
    expect(previousPeriod('2026-12-05', '2026-12-11')).toEqual({ from: '2026-11-28', to: '2026-12-04' });
    expect(previousPeriod('2024-03-01', '2024-03-01')).toEqual({ from: '2024-02-29', to: '2024-02-29' }); // leap day
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });
});

test.describe('Quality Analytics: query validation', () => {
  test('defaults: last 90 days in UTC, no dimension filters', () => {
    expect(parseQualityQuery({}, NOW)).toMatchObject({
      range: '90d',
      timezone: 'UTC',
      from: '2026-09-13',
      to: '2026-12-11',
      previousFrom: '2026-06-15',
      previousTo: '2026-09-12',
      project: null,
      module: null,
      severity: null,
      status: null,
      method: null,
    });
  });

  test('"all" is a range (no dates, no previous period); "all" as a dimension means no filter', () => {
    expect(parseQualityQuery({ range: 'all', module: 'all', severity: 'all' }, NOW)).toMatchObject({
      range: 'all',
      from: null,
      to: null,
      previousFrom: null,
      module: null,
      severity: null,
    });
  });

  test('"today" follows the reporting timezone', () => {
    const late = new Date('2026-12-11T20:00:00Z'); // already 12 Dec in Tokyo
    expect(parseQualityQuery({ range: '7d', tz: 'Asia/Tokyo' }, late)).toMatchObject({ to: '2026-12-12', from: '2026-12-06' });
    expect(parseQualityQuery({ range: '7d', tz: 'America/Los_Angeles' }, late)).toMatchObject({ to: '2026-12-11' });
  });

  test('custom range: valid dates, start ≤ end, not in the future, bounded length', () => {
    expect(parseQualityQuery({ range: 'custom', from: '2026-01-01', to: '2026-01-31' }, NOW)).toMatchObject({ from: '2026-01-01', to: '2026-01-31' });
    expect(validationFields(() => parseQualityQuery({ range: 'custom', from: '2026-02-30', to: '2026-03-01' }, NOW))).toEqual(['from']);
    expect(validationFields(() => parseQualityQuery({ range: 'custom', from: '2026-03-02', to: '2026-03-01' }, NOW))).toEqual(['to']);
    expect(validationFields(() => parseQualityQuery({ range: 'custom', from: '2027-01-01', to: '2027-01-02' }, NOW))).toEqual(['from']);
    expect(validationFields(() => parseQualityQuery({ range: 'custom', from: '2020-01-01', to: '2026-01-01' }, NOW))).toEqual(['to']);
    expect(validationFields(() => parseQualityQuery({ range: 'custom' }, NOW))).toEqual(['from', 'to']);
    expect(MAX_RANGE_DAYS).toBeGreaterThan(365 * 3);
  });

  test('invalid values are rejected with the field name', () => {
    expect(validationFields(() => parseQualityQuery({ range: '5y' }, NOW))).toEqual(['range']);
    expect(validationFields(() => parseQualityQuery({ tz: 'Mars/Olympus' }, NOW))).toEqual(['tz']);
    expect(validationFields(() => parseQualityQuery({ tz: "UTC'; DROP TABLE captures;--" }, NOW))).toEqual(['tz']);
    expect(validationFields(() => parseQualityQuery({ severity: 'urgent' }, NOW))).toEqual(['severity']);
    expect(validationFields(() => parseQualityQuery({ status: 'closed' }, NOW))).toEqual(['status']);
    expect(validationFields(() => parseQualityQuery({ method: 'telepathy' }, NOW))).toEqual(['method']);
    expect(validationFields(() => parseQualityQuery({ module: 'x'.repeat(101) }, NOW))).toEqual(['module']);
  });

  test('project is lower-cased (hosts are case-insensitive); repeated parameters use the first value', () => {
    expect(parseQualityQuery({ project: 'Shop.Example.COM' }, NOW).project).toBe('shop.example.com');
    expect(parseQualityQuery({ severity: ['high', 'low'] }, NOW).severity).toBe('high');
  });
});

test.describe('Quality Analytics: report building', () => {
  const filters = parseQualityQuery({ range: 'custom', from: '2026-10-01', to: '2026-10-31' }, NOW);

  test('percent: one decimal, null for a zero denominator', () => {
    expect(percent(1, 3)).toBe(33.3);
    expect(percent(2, 3)).toBe(66.7);
    expect(percent(0, 5)).toBe(0);
    expect(percent(0, 0)).toBeNull();
    expect(percent(3, 0)).toBeNull();
  });

  test('severity list: every configured severity, then "Not assessed", then any unknown value (never dropped)', () => {
    const r = buildQualityReport(
      filters,
      agg({
        summary: { ...agg().summary, total: 4 },
        bySeverity: [
          { severity: 'high', count: 1 },
          { severity: null, count: 2 },
          { severity: 'blocker', count: 1 },
        ],
      }),
      NOW
    );
    expect(r.bySeverity.map((s) => [s.label, s.count, s.percent])).toEqual([
      ['Critical', 0, 0],
      ['High', 1, 25],
      ['Medium', 0, 0],
      ['Low', 0, 0],
      ['Not assessed', 2, 50],
      ['blocker', 1, 25],
    ]);
  });

  test('reproduction: attempt-level and bug-level rates are separate; no rate without completed attempts', () => {
    const r = buildQualityReport(
      filters,
      agg({ reproduction: { success: 84, failed: 16, inProgress: 3, inconclusive: 2, bugsWithCompletedAttempts: 40, bugsReproduced: 30 } }),
      NOW
    );
    expect(r.reproduction).toMatchObject({ successful: 84, failed: 16, completed: 100, totalAttempts: 105, successRate: 84, bugReproductionRate: 75 });
    expect(r.summary.reproductionSuccessRate).toBe(84);
    expect(r.insights.find((i) => i.id === 'reproduction-rate').text).toBe(
      'Reproduction success rate is 84% across 100 completed attempts (84 successful, 16 failed).'
    );
    const none = buildQualityReport(filters, agg({ reproduction: { success: 0, failed: 0, inProgress: 4, inconclusive: 1, bugsWithCompletedAttempts: 0, bugsReproduced: 0 } }), NOW);
    expect(none.reproduction.successRate).toBeNull();
    expect(none.reproduction.bugReproductionRate).toBeNull();
  });

  test('insights are deterministic facts; recommendations are labelled; no quality claim from fewer bugs', () => {
    const r = buildQualityReport(
      filters,
      agg({
        summary: { total: 50, open: 30, pendingReview: 12, approved: 20, critical: 7, criticalOpen: 3, notAssessed: 5, unassignedModule: 10, notAttempted: 8 },
        previousTotal: 61,
        byModule: [
          { module: 'Authentication', count: 18 },
          { module: null, count: 10 },
          { module: 'Reports', count: 9 },
        ],
        weekly: [
          { weekStart: '2026-09-28', isoWeek: '2026-W40', startInstant: '2026-09-28T00:00:00Z', endInstant: '2026-10-05T00:00:00Z', created: 10, approved: 0, reproSuccess: 0, reproFailed: 0 },
          { weekStart: '2026-10-05', isoWeek: '2026-W41', startInstant: '2026-10-05T00:00:00Z', endInstant: '2026-10-12T00:00:00Z', created: 22, approved: 3, reproSuccess: 0, reproFailed: 0 },
        ],
      }),
      NOW
    );
    const byId = Object.fromEntries(r.insights.map((i) => [i.id, i]));
    expect(byId['top-module'].text).toBe('Authentication has the highest reported bug count in the selected period: 18 of 50 bugs (36%).');
    expect(byId['critical-share'].text).toBe('Critical bugs represent 14% of reported bugs (7 of 50).');
    expect(byId['period-change'].text).toBe(
      'Reported bugs decreased by 18% compared with the previous period (50 vs 61). This reflects reporting activity, not necessarily product quality.'
    );
    expect(byId['busiest-week'].text).toContain('2026-W41');
    expect(byId['critical-open']).toMatchObject({ kind: 'recommendation' });
    expect(byId['pending-review']).toMatchObject({ kind: 'recommendation' });
    expect(byId['unassigned']).toMatchObject({ kind: 'observation' });
    expect(byId['assign-modules']).toBeUndefined(); // only 20% unassigned
    expect(r.summary.changePercent).toBe(-18);
    for (const i of r.insights) expect(i.text).not.toMatch(/improv|better quality|worse quality/i);
  });

  test('no "0% critical" insight when no bug has a severity yet', () => {
    const r = buildQualityReport(filters, agg({ summary: { ...agg().summary, total: 4, open: 4, notAssessed: 4, unassignedModule: 4, notAttempted: 4 } }), NOW);
    const ids = r.insights.map((i) => i.id);
    expect(ids).not.toContain('critical-share');
    expect(ids).toContain('not-assessed');
  });

  test('ties for the top module are named together; partial weeks are flagged', () => {
    const r = buildQualityReport(
      parseQualityQuery({ range: 'custom', from: '2026-10-07', to: '2026-10-14' }, NOW),
      agg({
        summary: { ...agg().summary, total: 4 },
        byModule: [
          { module: 'Cart', count: 2 },
          { module: 'Login', count: 2 },
        ],
        weekly: [
          { weekStart: '2026-10-05', isoWeek: '2026-W41', startInstant: '2026-10-05T00:00:00Z', endInstant: '2026-10-12T00:00:00Z', created: 3, approved: 0, reproSuccess: 0, reproFailed: 0 },
          { weekStart: '2026-10-12', isoWeek: '2026-W42', startInstant: '2026-10-12T00:00:00Z', endInstant: '2026-10-19T00:00:00Z', created: 1, approved: 0, reproSuccess: 0, reproFailed: 0 },
        ],
      }),
      NOW
    );
    expect(r.insights.find((i) => i.id === 'top-module').text).toBe('Cart, Login share the highest reported bug count: 2 bugs each (50% of 4).');
    expect(r.weekly.map((w) => w.partial)).toEqual([true, true]);
  });
});

test.describe('Reproduction attempts: outcome normalization and validation (TC14)', () => {
  test('TC14: outcomes and their synonyms map onto the four stored outcomes', () => {
    expect(normalizeReproductionOutcome('SUCCESS')).toBe('success');
    expect(normalizeReproductionOutcome('Reproduced')).toBe('success');
    expect(normalizeReproductionOutcome('failed')).toBe('failed');
    expect(normalizeReproductionOutcome('Not reproduced')).toBe('failed');
    expect(normalizeReproductionOutcome('cannot-reproduce')).toBe('failed');
    expect(normalizeReproductionOutcome('IN_PROGRESS')).toBe('in_progress');
    expect(normalizeReproductionOutcome('in progress')).toBe('in_progress');
    expect(normalizeReproductionOutcome('Inconclusive')).toBe('inconclusive');
    expect(normalizeReproductionOutcome('unknown')).toBe('inconclusive');
    // "Not attempted" is not an attempt: it is a bug with no attempts, never stored.
    expect(normalizeReproductionOutcome('NOT_ATTEMPTED')).toBeNull();
    expect(normalizeReproductionOutcome('')).toBeNull();
    expect(normalizeReproductionOutcome(1)).toBeNull();
  });

  test('a new attempt: defaults, trimming, future time and unknown fields rejected', () => {
    expect(validateReproductionAttempt({ outcome: 'Reproduced' })).toEqual({ outcome: 'success', method: 'manual', attemptedBy: '', notes: '' });
    expect(validateReproductionAttempt({ outcome: 'failed', method: 'automated', attemptedBy: '  Priya ', notes: ' x ', attemptedAt: '2026-12-01T10:00:00Z' })).toEqual({
      outcome: 'failed',
      method: 'automated',
      attemptedBy: 'Priya',
      notes: 'x',
      attemptedAt: '2026-12-01T10:00:00.000Z',
    });
    expect(validationFields(() => validateReproductionAttempt({ outcome: 'not_attempted' }))).toEqual(['outcome']);
    expect(validationFields(() => validateReproductionAttempt({ outcome: 'success', method: 'psychic' }))).toEqual(['method']);
    expect(validationFields(() => validateReproductionAttempt({ outcome: 'success', attemptedAt: '2999-01-01T00:00:00Z' }))).toEqual(['attemptedAt']);
    expect(validationFields(() => validateReproductionAttempt({ outcome: 'success', captureId: 'x' }))).toEqual(['body']);
    expect(validationFields(() => validateReproductionAttempt({ outcome: 'success', notes: 'x'.repeat(2001) }))).toEqual(['notes']);
  });

  test('an update changes only the fields sent', () => {
    expect(validateReproductionAttempt({ outcome: 'success' }, { partial: true })).toEqual({ outcome: 'success' });
    expect(validationFields(() => validateReproductionAttempt({}, { partial: true }))).toEqual(['body']);
  });

  test('module on a bug: trimmed, whitespace collapsed, empty or null = unassigned', () => {
    expect(validateCaptureUpdate({ module: '  Check   out ' })).toEqual({ module: 'Check out' });
    expect(validateCaptureUpdate({ module: '' })).toEqual({ module: null });
    expect(validateCaptureUpdate({ module: null })).toEqual({ module: null });
    expect(validationFields(() => validateCaptureUpdate({ module: 'x'.repeat(101) }))).toEqual(['module']);
    expect(validationFields(() => validateCaptureUpdate({ module: 42 }))).toEqual(['module']);
  });
});

test.describe('Quality Analytics: CSV export', () => {
  test('cells are quoted when needed and spreadsheet formulas are neutralized', () => {
    expect(csvCell('Checkout')).toBe('Checkout');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('=HYPERLINK("http://evil")')).toBe(`"'=HYPERLINK(""http://evil"")"`);
    expect(csvCell('+1')).toBe("'+1");
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvCell(-18.5)).toBe('-18.5'); // numbers are numbers
    expect(csvCell(null)).toBe('');
  });

  test('the CSV carries the same numbers as the report, with its filters and period', () => {
    const report = buildQualityReport(
      parseQualityQuery({ range: 'custom', from: '2026-10-01', to: '2026-10-31', module: '=cmd' }, NOW),
      agg({ summary: { ...agg().summary, total: 3, open: 3 }, byModule: [{ module: '=cmd', count: 3 }], reproduction: { success: 0, failed: 0, inProgress: 0, inconclusive: 0, bugsWithCompletedAttempts: 0, bugsReproduced: 0 } }),
      NOW
    );
    const csv = buildQualityCsv(report);
    expect(csv.startsWith('﻿section,category,metric,value\r\n')).toBe(true);
    expect(csv).toContain('summary,,total_bugs,3\r\n');
    expect(csv).toContain("bugs_by_module,'=cmd,count,3\r\n");
    expect(csv).toContain("filter,,module,'=cmd\r\n");
    expect(csv).toContain('summary,,reproduction_success_rate_percent,N/A\r\n');
    expect(csv).toContain('report,,period_from,2026-10-01\r\n');
  });
});
