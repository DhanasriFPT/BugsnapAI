// AI QA Agent, phase 5: execution report formulas, rule-based assessment, build comparison and the
// four export formats — on fixed input, so every number can be checked by hand.
import { test, expect } from '@playwright/test';
import ExcelJS from '../../backend/node_modules/exceljs/excel.js';
import { buildExecutionReport, formatPercentage, percentage, summarize } from '../../backend/qa-agent/reports/executionReport.js';
import { compareRuns } from '../../backend/qa-agent/history/compareRuns.js';
import { escapeHtml, renderReportHtml } from '../../backend/qa-agent/reports/renderHtml.js';
import { renderReportXlsx } from '../../backend/qa-agent/reports/renderXlsx.js';
import { renderReportPdf } from '../../backend/qa-agent/reports/renderPdf.js';
import { readProgress, writeRunFolder } from '../../backend/qa-agent/runner/playwrightRunner.js';
import config from '../../backend/config/env.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const LINKS = { api: 'http://localhost:5000', app: 'http://localhost:5180' };
const scope = {
  features: [
    {
      id: 'f1',
      featureKey: 'FEAT-001',
      name: 'Checkout',
      acceptanceCriteria: [{ id: 'AC-1', text: 'Pay' }, { id: 'AC-2', text: 'Refund' }, { id: 'AC-3', text: 'Receipt' }],
      testCases: { total: 6, approved: 5, manual: 1, automated: 4 },
    },
  ],
};
const snapshot = (refs) => ({ featureId: 'f1', featureKey: 'FEAT-001', featureName: 'Checkout', testType: 'ui', priority: 'high', expectedResult: 'It works', requirementRefs: refs });
const result = (id, status, o = {}) => ({
  id: `r${id}`,
  testCaseId: `c${id}`,
  caseKey: `TC_${id}`,
  title: `Case ${id}`,
  testCaseVersion: 1,
  status,
  durationMs: 1200,
  errorMessage: status === 'passed' ? '' : `Error: boom ${id}\nmore`,
  failedStep: status === 'failed' ? 2 : null,
  failedStepTitle: status === 'failed' ? 'Click pay' : '',
  steps: [{ title: '1. Open' }, { title: '2. Click pay' }],
  artifacts: status === 'failed' ? [{ name: 'screenshot', contentType: 'image/png', path: 'x.png' }] : [],
  testCase: snapshot(o.refs || ['AC-1']),
  ...o,
});
const run = (o = {}) => ({
  id: 'run-1',
  runKey: 'RUN-007',
  status: 'failed',
  executedBy: 'Ana',
  testSuite: 'FEAT-001 Checkout: 4 test cases',
  testCaseIds: ['c1', 'c2', 'c3', 'c4'],
  approvedDestructive: [],
  totals: { total: 4, passed: 2, failed: 1, skipped: 0, errors: 1 },
  environment: { name: 'Isolated QA instance', browser: 'Chromium (headless)', frontendUrl: 'http://localhost:5121', backendUrl: 'http://localhost:5120', database: 'bugsnap_ai_qa_run', workers: 2, testTimeoutMs: 30000, runTimeoutMs: 600000 },
  build: { version: '1.0.0', commitSha: 'a'.repeat(40), branch: 'main', uncommittedChanges: 0 },
  scope,
  errorMessage: '',
  createdAt: '2026-12-01T10:00:00.000Z',
  startedAt: '2026-12-01T10:00:01.000Z',
  finishedAt: '2026-12-01T10:01:00.000Z',
  durationMs: 59000,
  ...o,
});
const RESULTS = [result(1, 'passed', { refs: ['AC-1'] }), result(2, 'passed', { refs: ['AC-2'] }), result(3, 'failed', { refs: ['AC-2'] }), result(4, 'error', { refs: ['AC-3'] })];
const report = (o = {}) =>
  buildExecutionReport({
    run: run(o.run),
    results: o.results || RESULTS,
    analyses: o.analyses || new Map([['r3', { classification: 'product_defect', confidence: 'high', summary: 'Pay button missing.', recommendation: 'Report it.' }]]),
    defects: o.defects || new Map([['r3', { captureId: 'cap-1', captureTitle: 'TC_3 fails: Case 3', captureStatus: 'draft', severity: 'high', priority: null, linkedExisting: false }]]),
    links: LINKS,
    generatedAt: '2026-12-01T11:00:00.000Z',
  });

test.describe('QA Agent execution reports', () => {
  test('QR-U01: the summary follows the formulas; undefined percentages are N/A', () => {
    expect(summarize({ passed: 3, failed: 1, skipped: 1, notRun: 1, inProgress: 0 })).toEqual({
      total: 6, passed: 3, failed: 1, skipped: 1, blocked: 0, notRun: 1, inProgress: 0, executed: 4, infrastructureErrors: 0,
      passPercentage: 75, failPercentage: 25, executionCoverage: 66.7,
    });
    const empty = summarize({ skipped: 2 });
    expect(empty).toMatchObject({ total: 2, executed: 0, passPercentage: null, failPercentage: null, executionCoverage: 0 });
    expect(summarize({})).toMatchObject({ total: 0, executionCoverage: null });
    expect(formatPercentage(null)).toBe('N/A');
    expect(percentage(1, 3)).toBe(33.3);
  });

  test('QR-U02: a report counts real results, coverage, bugs and analyses, and assesses by rules', () => {
    const r = report();
    expect(r.summary).toMatchObject({ total: 4, passed: 2, failed: 1, notRun: 1, executed: 3, infrastructureErrors: 1, passPercentage: 66.7, failPercentage: 33.3, executionCoverage: 75 });
    expect(r.coverage.automation).toEqual({ approved: 5, automated: 4, manual: 1, percentage: 80 });
    expect(r.coverage.requirements).toMatchObject({ criteria: 3, tested: 2, verified: 2, percentage: 66.7, untested: ['FEAT-001 AC-3: Receipt'] });
    const failed = r.testCases.find((t) => t.caseKey === 'TC_3');
    expect(failed).toMatchObject({
      status: 'Failed',
      actualResult: 'Failed at step 2: Click pay. Error: boom 3',
      failureReason: 'Error: boom 3',
      screenshotUrl: 'http://localhost:5000/api/qa-agent/runs/run-1/results/r3/artifacts/0',
      traceUrl: '',
      bug: { url: 'http://localhost:5180/captures/cap-1', severity: 'high' },
    });
    expect(r.testCases.find((t) => t.caseKey === 'TC_4')).toMatchObject({ status: 'Not run', actualResult: 'Not run: Error: boom 4' });
    expect(r.defects.severityDistribution).toEqual({ critical: 0, high: 1, medium: 0, low: 0, notAssessed: 0 });
    expect(r.failureAnalysis).toMatchObject({ failures: 2, analysed: 1, classifications: { product_defect: 1 } });
    expect(r.assessment.verdict).toBe('Not ready');
    expect(r.risks).toContain('1 test failed: TC_3.');
    expect(r.recommendations).toContain('Analyse the failures of TC_4.');
    expect(r.recommendations).toContain('Execute the manual-only test cases by hand.');
    expect(r.header).toMatchObject({ executionId: 'RUN-007', executedBy: 'Ana', buildVersion: '1.0.0' });
    expect(r.executiveSummary).toBe(
      'Run RUN-007 executed 3 of 4 test cases for FEAT-001 Checkout: 2 passed, 1 failed, 0 skipped, 1 not run. Pass rate 66.7%, execution coverage 75%. 1 bug linked. Assessment: Not ready.'
    );
  });

  test('QR-U03: verdicts — passed, passed with risks, inconclusive, in progress; old runs say "not recorded"', () => {
    const allPass = [result(1, 'passed', { refs: ['AC-1', 'AC-2', 'AC-3'] })];
    const passed = report({ results: allPass, run: { testCaseIds: ['c1'], status: 'passed' }, analyses: new Map(), defects: new Map() });
    expect(passed.assessment.verdict).toBe('Passed');
    expect(passed.recommendations).toEqual(['Execute the manual-only test cases by hand.']);

    const risky = report({ results: [result(1, 'passed')], run: { testCaseIds: ['c1'], status: 'passed' }, analyses: new Map(), defects: new Map() });
    expect(risky.assessment.verdict).toBe('Passed with risks');

    const nothing = report({ results: [], run: { status: 'cancelled', testCaseIds: ['c1', 'c2'] }, analyses: new Map(), defects: new Map() });
    expect(nothing.summary).toMatchObject({ total: 2, notRun: 2, executed: 0, passPercentage: null });
    expect(nothing.assessment.verdict).toBe('Inconclusive');

    const running = report({ results: [result(1, 'passed')], run: { status: 'running', testCaseIds: ['c1', 'c2'] }, analyses: new Map(), defects: new Map() });
    expect(running.summary).toMatchObject({ inProgress: 1, notRun: 0 });
    expect(running.assessment.verdict).toBe('In progress');

    const old = report({ run: { build: {}, scope: {} }, results: [result(1, 'passed', { testCase: null })], analyses: new Map(), defects: new Map() });
    expect(old.coverage.automation).toBeNull();
    expect(old.risks).toContain('The build (git commit) was not recorded for this run.');
  });

  test('QR-U04: comparing builds finds new failures, fixes, persistent failures, regressions and new bugs', () => {
    const older = report({
      run: { id: 'run-0', runKey: 'RUN-006', build: { commitSha: 'b'.repeat(40) } },
      results: [result(1, 'passed'), result(2, 'failed'), result(3, 'passed'), result(4, 'failed')],
      defects: new Map([['r4', { captureId: 'cap-0', captureTitle: 'old', captureStatus: 'draft' }]]),
      analyses: new Map(),
    });
    const newer = report({
      results: [result(1, 'passed'), result(2, 'passed'), result(3, 'failed'), result(4, 'failed', { testCaseVersion: 2 }), result(5, 'passed')],
      run: { testCaseIds: ['c1', 'c2', 'c3', 'c4', 'c5'] },
    });
    const diff = compareRuns(newer, older);
    const keys = (items) => items.map((i) => i.caseKey);
    expect(keys(diff.newlyFailing)).toEqual(['TC_3']);
    expect(keys(diff.regressions)).toEqual(['TC_3']);
    expect(keys(diff.fixed)).toEqual(['TC_2']);
    expect(keys(diff.persistent)).toEqual(['TC_4']);
    expect(keys(diff.added)).toEqual(['TC_5']);
    expect(diff.changedTests).toEqual([expect.objectContaining({ caseKey: 'TC_4', from: 1, to: 2 })]);
    expect(diff.newDefects.map((d) => d.captureId)).toEqual(['cap-1']);
    expect(diff.sameBuild).toBe(false);
    expect(diff.coverage.change.pass).toBe(10); // 3 of 5 passed (60%) vs 2 of 4 (50%)
  });

  test('QR-U05: HTML, Excel and PDF exports contain the real data and nothing executable', async () => {
    const hostile = report({ results: [result(1, 'failed', { title: '<script>alert(1)</script>', errorMessage: '=HYPERLINK("http://x")' })], run: { testCaseIds: ['c1'] } });
    const html = renderReportHtml(hostile);
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain("default-src 'none'");
    expect(escapeHtml(`"'&`)).toBe('&quot;&#39;&amp;');
    for (let n = 1; n <= 16; n += 1) expect(html).toContain(`<h2>${n}. `);

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(await renderReportXlsx(report()));
    expect(workbook.worksheets.map((s) => s.name)).toEqual(['Summary', 'Test Cases', 'Defects', 'Failure Analysis', 'Risks & Recommendations']);
    const cases = workbook.getWorksheet('Test Cases');
    expect(cases.rowCount).toBe(5);
    expect(cases.getRow(4).getCell(8).value).toBe('Failed');
    const hostileBook = new ExcelJS.Workbook();
    await hostileBook.xlsx.load(await renderReportXlsx(hostile));
    expect(hostileBook.getWorksheet('Test Cases').getRow(2).getCell(10).value).toBe('=HYPERLINK("http://x")'); // a string, not a formula

    const pdf = await renderReportPdf(report());
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.length).toBeGreaterThan(3000);
  });

  test('QR-U06: run folders keep traces for failures only when switched on; the fixed reporter feeds live progress', async () => {
    const runDir = path.join(path.resolve(config.qaAgent.workDir), 'runs', `unit-${Date.now()}`);
    const options = { baseUrl: 'http://localhost:5121', workers: 2, testTimeoutMs: 30_000 };
    try {
      await writeRunFolder(runDir, [{ caseKey: 'TC_UNIT_001', code: '// test' }], { ...options, traces: 'on-failure' });
      const on = await fs.readFile(path.join(runDir, 'playwright.config.mjs'), 'utf8');
      expect(on).toContain('"trace": "retain-on-failure"');
      expect(on).toContain('"video": "off"');
      expect(on).toContain('./progress-reporter.mjs');
      await writeRunFolder(runDir, [{ caseKey: 'TC_UNIT_001', code: '// test' }], { ...options, traces: 'off' });
      expect(await fs.readFile(path.join(runDir, 'playwright.config.mjs'), 'utf8')).toContain('"trace": "off"');
      await expect(writeRunFolder(path.resolve('outside-the-work-folder'), [], options)).rejects.toThrow('outside the QA Agent work folder');

      // No progress yet: nothing is invented.
      expect(await readProgress(runDir)).toEqual({ total: null, tests: {} });
      // Drive the real reporter file the way Playwright does.
      const { default: Reporter } = await import(pathToFileURL(path.join(runDir, 'progress-reporter.mjs')).href);
      const reporter = new Reporter();
      const testOf = (caseKey) => ({ location: { file: path.join(runDir, 'tests', `${caseKey}.spec.ts`) } });
      reporter.onBegin({}, { allTests: () => [1, 2, 3] });
      reporter.onTestBegin(testOf('TC_UNIT_001'));
      reporter.onTestEnd(testOf('TC_UNIT_001'), { status: 'failed', duration: 1234.4 });
      reporter.onTestBegin(testOf('TC_UNIT_002'));
      reporter.onTestBegin(testOf('not-a-case'));
      await fs.appendFile(path.join(runDir, 'progress.jsonl'), 'not json' + String.fromCharCode(10));
      expect(await readProgress(runDir)).toEqual({
        total: 3,
        tests: { TC_UNIT_001: { state: 'failed', durationMs: 1234 }, TC_UNIT_002: { state: 'running' } },
      });
    } finally {
      await fs.rm(runDir, { recursive: true, force: true });
    }
  });
});
