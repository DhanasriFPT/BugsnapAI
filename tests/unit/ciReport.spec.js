// Detailed reports for GitHub Actions workflow runs (scripts/ci-report.js): the job summary and the
// PDF for the project's Playwright test suite, and the full QA Agent pipeline report in the summary.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { classifyChange } from '../../backend/qa-agent/ci/changeClassifier.js';
import { buildPipelineReport } from '../../backend/qa-agent/ci/pipelineReport.js';
import { fitSummary, qaAgentMarkdown, readPlaywrightResults, testsHtml, testsMarkdown, writePdf } from '../../scripts/ci-report.js';

// The shape of Playwright's JSON reporter output (test-summary/results.json).
const playwrightJson = {
  stats: { startTime: '2026-12-11T06:34:25.000Z', duration: 168_000 },
  suites: [
    {
      title: 'unit/instantReplay.spec.js',
      file: 'unit/instantReplay.spec.js',
      suites: [
        {
          title: 'RollingBuffer',
          file: 'unit/instantReplay.spec.js',
          specs: [{ title: 'keeps the last N seconds', tests: [{ projectName: 'unit', status: 'expected', results: [{ status: 'passed', duration: 20 }] }] }],
        },
      ],
    },
    {
      title: 'e2e/instantReplay.spec.js',
      file: 'e2e/instantReplay.spec.js',
      specs: [
        {
          title: 'IR-05: capture | after <the> duration',
          tests: [{ projectName: 'e2e-chromium', status: 'unexpected', results: [{ status: 'failed', duration: 20_000, error: { message: '\u001b[31mError: expected uuid\u001b[39m\n```\nline 2' } }] }],
        },
        {
          title: 'IR-10: two captures',
          tests: [{ projectName: 'e2e-chromium', status: 'flaky', results: [{ status: 'failed', duration: 5000, error: { message: 'Timeout' } }, { status: 'passed', duration: 4000 }] }],
        },
        { title: 'IR-99: later', tests: [{ projectName: 'e2e-chromium', status: 'skipped', annotations: [{ type: 'skip', description: 'needs a display' }], results: [] }] },
      ],
    },
  ],
};

test.describe('CI run reports', () => {
  test('CR-01: the test suite summary lists every test, the failures with their error, and flaky tests', () => {
    const parsed = readPlaywrightResults(playwrightJson);
    expect(parsed.rows.map((r) => [r.file, r.area, r.status])).toEqual([
      ['tests/unit/instantReplay.spec.js', 'Unit tests', 'passed'],
      ['tests/e2e/instantReplay.spec.js', 'Browser end to end (extension and dashboard)', 'failed'],
      ['tests/e2e/instantReplay.spec.js', 'Browser end to end (extension and dashboard)', 'flaky'],
      ['tests/e2e/instantReplay.spec.js', 'Browser end to end (extension and dashboard)', 'skipped'],
    ]);
    expect(parsed.rows[0].suite).toBe('RollingBuffer');
    expect(parsed.rows[2]).toMatchObject({ attempts: 2, durationMs: 9000 });

    const md = testsMarkdown(parsed, { pdfName: 'Test-Report.pdf' });
    expect(md).toContain('## ❌ BugSnap AI test suite: **FAILED**');
    expect(md).toContain('| 4 | 1 | 1 | 1 | 1 | 0 |');
    expect(md).toContain('### ❌ Failed tests (1)');
    expect(md).toContain('Error: expected uuid'); // the error, without terminal colours
    expect(md).not.toContain('\u001b[');
    expect(md).not.toMatch(/```\n```/); // a fence inside the error cannot end the code block early
    expect(md).toContain('### ⚠️ Flaky tests: failed first, passed on retry (1)');
    // Every test, per file, with test names escaped for Markdown tables and HTML.
    expect(md).toContain('<summary>❌ tests/e2e/instantReplay.spec.js — 1/3 passed, 1 failed, 1 skipped</summary>');
    expect(md).toContain('IR-05: capture \\| after &lt;the&gt; duration');
    expect(md).toContain('_(needs a display)_');
    expect(md).toContain('artifact **Test-Report.pdf**');

    const html = testsHtml(parsed);
    expect(html).toContain('IR-05: capture | after &lt;the&gt; duration');
    expect(html).not.toContain('<the>');
  });

  test('CR-02: the QA Agent summary has every result, the failure analysis, the bugs and the gate rules', () => {
    const B = 'b'.repeat(40);
    const run = { id: 'r1', runKey: 'RUN-009', environment: { name: 'Isolated QA instance', browser: 'Chromium (headless)' } };
    const results = [
      { id: 'x1', caseKey: 'TC_A_001', title: 'Opens <b>', status: 'passed', durationMs: 900, artifacts: [], testCase: { featureKey: 'FEAT-001', featureName: 'Dash', expectedResult: 'Shown' } },
      { id: 'x2', caseKey: 'TC_A_002', title: 'Saves | twice', status: 'failed', durationMs: 1200, errorMessage: 'expect(locator).toBeVisible() failed', failedStep: 2, failedStepTitle: 'Save', artifacts: [{ name: 'screenshot' }], testCase: { featureKey: 'FEAT-001', featureName: 'Dash', expectedResult: 'Saved' } },
    ];
    const pipeline = {
      id: 'p1', pipelineKey: 'CI-005', status: 'completed', origin: 'github', trigger: 'pull_request', mode: 'pull_request', branch: 'feature/a', targetBranch: 'main', headSha: B,
      commit: { message: 'feat: a', author: 'dev' }, ci: { workflowRunId: 9, runNumber: 4, runAttempt: 1 }, createdAt: '2026-12-11T10:00:00Z', finishedAt: '2026-12-11T10:02:00Z',
      change: { totalFiles: 1, files: [{ path: 'frontend/src/A.jsx', status: 'added' }], classification: classifyChange([{ path: 'frontend/src/A.jsx', status: 'added' }], ['feat: a']) },
      impact: { mapped: [{ featureKey: 'FEAT-001', name: 'Dash', confidence: 'high', reasons: ['same file'], uncertain: false }], modules: [{ name: 'Frontend · dashboard' }], apis: ['GET /api/captures'], pages: [{ path: '/bugs' }], risk: { level: 'medium', reasons: ['UI change'] } },
      selection: { selected: [{ caseKey: 'TC_A_001' }, { caseKey: 'TC_A_002' }], blocked: [], leftOut: [], pendingApproval: [], reasons: {} },
      runIds: ['r1'],
      failures: [{ runId: 'r1', resultId: 'x2', classification: 'product_defect', confidence: 'medium', summary: 'The save button is missing.', recommendation: 'Check the form.', source: 'ai' }],
      defects: [{ runId: 'r1', resultId: 'x2', title: 'TC_A_002 fails: Saves', caseKey: 'TC_A_002', severity: 'high', state: 'draft', autoCreate: true, feature: 'FEAT-001 Dash', expected: 'Saved', actual: 'Step 2 "Save" failed' }],
      gate: { status: 'FAILED', rules: [{ name: 'Critical and smoke tests pass', expected: '0 failed', actual: '1 failed', status: 'failed', reason: 'TC_A_002' }], reasons: ['1 failed'], requiredActions: ['Investigate'] },
    };
    const md = qaAgentMarkdown(buildPipelineReport({ pipeline, runs: [{ run, results }] }));
    expect(md).toContain('QA Agent pipeline CI-005: detailed report');
    expect(md).toContain('`frontend/src/A.jsx`');
    expect(md).toContain('**Modules:** Frontend · dashboard');
    // Every result, passed ones too, with special characters escaped.
    expect(md).toContain('| ✅ PASSED | `TC_A_001` | Opens &lt;b&gt; |');
    expect(md).toContain('| ❌ FAILED | `TC_A_002` | Saves \\| twice |');
    expect(md).toContain('classified **product_defect** (medium confidence), by ai');
    expect(md).toContain('Likely cause: The save button is missing.');
    expect(md).toContain('### Bugs (defect reports): 1');
    expect(md).toContain('created by the agent when the dashboard imports this run');
    expect(md).toContain('| Critical and smoke tests pass | ❌ failed | 0 failed | 1 failed | TC_A_002 |');
    expect(md).toContain('- Investigate');
    expect(md).toContain('### Release readiness');
    expect(md).toContain('NOT READY');

    expect(qaAgentMarkdown(null)).toContain('No report was produced');
  });

  test('CR-03: a summary over GitHub\'s limit is cut at a line, keeps its <details> closed, and says so', () => {
    const big = `# Title\n<details>\n${'| row | x |\n'.repeat(20_000)}`;
    const cut = fitSummary(big, 50_000);
    expect(Buffer.byteLength(cut)).toBeLessThanOrEqual(50_000);
    expect(cut).toContain('</details>');
    expect(cut).toContain('did not fit in the job summary');
    expect(fitSummary('short', 50_000)).toBe('short');
  });

  test('CR-04: the PDF is a real PDF file', async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ci-report-')), 'Test-Report.pdf');
    try {
      await writePdf(testsHtml(readPlaywrightResults(playwrightJson)), file);
      expect(fs.readFileSync(file).subarray(0, 5).toString()).toBe('%PDF-');
    } finally {
      fs.rmSync(path.dirname(file), { recursive: true, force: true });
    }
  });
});
