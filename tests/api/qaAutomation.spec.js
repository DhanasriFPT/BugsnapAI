// AI QA Agent, phase 3: automation and REAL test runs against the isolated QA instance that the
// 5100 test backend starts itself (ports 5140/5141, database bugsnap_ai_qa_run_test). The AI is the
// fake Gemini; Playwright, Chromium, the QA backend and its database are real.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { FAKE_GEMINI_URL } from '../../playwright.config.js';

const QA_BACKEND = 'http://localhost:5140';

// One QA instance and one run at a time: these tests run one after another.
test.describe.configure({ mode: 'serial', timeout: 240_000 });

async function approvedCases(request, name, criteria) {
  const feature = await (
    await request.post('/api/qa-agent/features', {
      data: { name, description: 'The dashboard.', acceptanceCriteria: criteria.map((text) => ({ text })) },
    })
  ).json();
  const { testCases } = await (await request.post(`/api/qa-agent/features/${feature.id}/generate`, { data: {} })).json();
  await request.post('/api/qa-agent/test-cases/approve', { data: { ids: testCases.map((c) => c.id) } });
  // The fake AI adds one manual negative case per feature; automation is for the others.
  return { feature, cases: testCases.filter((c) => c.automationFeasibility === 'automatable') };
}

async function waitForRun(request, id) {
  const deadline = Date.now() + 200_000;
  for (;;) {
    const run = await (await request.get(`/api/qa-agent/runs/${id}`)).json();
    if (!['queued', 'starting', 'running'].includes(run.status) || Date.now() > deadline) return run;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

const byKey = (items, caseKey) => items.find((item) => item.caseKey === caseKey);

test.describe('QA Agent automation and runs API', () => {
  let cases;
  let failedRun;
  let secondRun;

  test('QA-A01: automation is generated only for approved cases, from real page snapshots, and validated', async ({ request }) => {
    const draft = await (
      await request.post('/api/qa-agent/features', { data: { name: 'Draft only', acceptanceCriteria: [{ text: 'Something' }] } })
    ).json();
    const drafts = (await (await request.post(`/api/qa-agent/features/${draft.id}/generate`, { data: {} })).json()).testCases;
    const refused = await request.post('/api/qa-agent/automation/generate', { data: { ids: [drafts[0].id] } });
    expect(refused.status()).toBe(409);
    expect((await refused.json()).error.code).toBe('TEST_CASE_NOT_APPROVED');

    ({ cases } = await approvedCases(request, 'Dashboard automation', [
      'Dashboard loads',
      'Broken check [mock:fail-run]',
      'Escapes the app [mock:bad-plan]',
      'Needs an inbox [mock:no-plan]',
      'Creates data [mock:mutating]',
      'Wrong step [mock:fail-run] [mock:analysis-test-issue]',
      'Unreadable analysis [mock:fail-run] [mock:invalid-analysis]',
    ]));
    const response = await request.post('/api/qa-agent/automation/generate', { data: { ids: cases.map((c) => c.id) } });
    expect(response.status()).toBe(200);
    const result = await response.json();
    const state = (i) => byKey(result.testCases, cases[i].caseKey).automation;

    expect(state(0)).toMatchObject({ runnable: true, needsApproval: false, script: { status: 'validated', pagesInspected: ['/'] } });
    expect(state(1)).toMatchObject({ runnable: true, script: { status: 'validated' } });
    expect(state(2)).toMatchObject({ runnable: false, script: { status: 'failed_validation', code: null } });
    expect(state(2).script.validationErrors).toContain('step 1.path must be a path on the application, such as "/qa-agent"');
    expect(state(3)).toMatchObject({ runnable: false, script: { status: 'not_automatable', reason: 'Needs a real email inbox.' } });
    expect(state(4)).toMatchObject({ runnable: true, needsApproval: true, script: { status: 'validated', mutating: true } });

    // The plan was built from the real accessibility tree of the QA instance's dashboard.
    const plan = state(0).script.plan.steps;
    expect(plan.map((s) => s.action)).toEqual(['goto', 'expectVisible', 'apiRequest', 'expectResponseText']);
    expect(state(0).script.code).toContain('page.getByRole("heading", { name: "Dashboard", exact: true })');

    // Test case automation status follows, without changing the test case's version.
    const tc = await (await request.get(`/api/qa-agent/test-cases/${cases[0].id}`)).json();
    expect(tc).toMatchObject({ automationStatus: 'validated', version: cases[0].version, status: 'approved' });
    const failed = await (await request.get(`/api/qa-agent/test-cases/${cases[2].id}`)).json();
    expect(failed.automationStatus).toBe('failed_validation');

    const script = await request.get(`/api/qa-agent/test-cases/${cases[0].id}/automation/script.ts`);
    expect(script.status()).toBe(200);
    expect(script.headers()['content-disposition']).toBe(`attachment; filename="${cases[0].caseKey}.spec.ts"`);
    expect(await script.text()).toContain(`test("${cases[0].caseKey}: ${cases[0].title}"`);
    expect((await request.get(`/api/qa-agent/test-cases/${cases[2].id}/automation/script.ts`)).status()).toBe(404);
  });

  test('QA-A02: a run executes the tests for real and records exactly what Playwright reported', async ({ request }) => {
    const ids = [cases[0].id, cases[1].id, cases[4].id];

    // Data-changing tests need approval for the run.
    const unapproved = await request.post('/api/qa-agent/runs', { data: { testCaseIds: ids } });
    expect(unapproved.status()).toBe(409);
    const body = await unapproved.json();
    expect(body.error.code).toBe('DESTRUCTIVE_NOT_APPROVED');
    expect(body.error.details).toEqual([{ field: cases[4].caseKey, message: 'Destructive or changes data: approve it for this run.' }]);

    // Test cases that cannot run are refused.
    const notReady = await request.post('/api/qa-agent/runs', { data: { testCaseIds: [cases[2].id] } });
    expect(notReady.status()).toBe(409);
    expect((await notReady.json()).error.code).toBe('TEST_CASE_NOT_READY');

    const started = await request.post('/api/qa-agent/runs', { data: { testCaseIds: ids, approveDestructive: [cases[4].id], executedBy: 'API test' } });
    expect(started.status()).toBe(202);
    const queued = await started.json();
    expect(queued).toMatchObject({ runKey: expect.stringMatching(/^RUN-\d{3,}$/), executedBy: 'API test', totals: { total: 3 } });
    expect(queued.environment).toMatchObject({ frontendUrl: 'http://localhost:5141', database: 'bugsnap_ai_qa_run_test' });

    // One run at a time.
    const second = await request.post('/api/qa-agent/runs', { data: { testCaseIds: [cases[0].id] } });
    expect(second.status()).toBe(409);
    expect((await second.json()).error.code).toBe('RUN_IN_PROGRESS');

    const run = await waitForRun(request, queued.id);
    failedRun = run;
    expect(run.status).toBe('failed');
    expect(run.totals).toEqual({ total: 3, passed: 2, failed: 1, skipped: 0, errors: 0 });
    expect(run.finishedAt).toEqual(expect.any(String));

    const passed = byKey(run.results, cases[0].caseKey);
    expect(passed).toMatchObject({ status: 'passed', errorMessage: '', failedStep: null, artifacts: [] });
    expect(passed.steps.map((s) => s.title)).toEqual(['1. Open the dashboard', '2. The dashboard heading is shown', '3. Call the health API', '4. The API reports ok']);
    expect(passed.durationMs).toBeGreaterThan(0);

    const failed = byKey(run.results, cases[1].caseKey);
    expect(failed).toMatchObject({ status: 'failed', failedStep: 5, failedStepTitle: 'A heading that does not exist' });
    expect(failed.errorMessage).toContain("getByRole('heading', { name: 'This heading does not exist', exact: true })");
    // A masked screenshot and (QA_AGENT_TRACES=on-failure, the default) a Playwright trace; passed tests keep neither.
    expect(failed.artifacts.map((a) => a.name)).toEqual(['screenshot', 'trace']);
    const screenshot = await request.get(failed.artifacts[0].url);
    expect(screenshot.status()).toBe(200);
    expect(screenshot.headers()['content-type']).toBe('image/png');
    expect((await screenshot.body()).subarray(1, 4).toString()).toBe('PNG');

    // The data-changing test changed the QA instance's database, never the backend's own.
    expect(byKey(run.results, cases[4].caseKey).status).toBe('passed');
    const own = await (await request.get('/api/qa-agent/features')).json();
    expect(own.features.some((f) => f.name === 'Created by automation')).toBe(false);
    const qa = await (await request.get(`${QA_BACKEND}/api/qa-agent/features`)).json();
    expect(qa.features.map((f) => f.name)).toEqual(['Created by automation']);

    // Each run starts from an empty QA database.
    const again = await (await request.post('/api/qa-agent/runs', { data: { testCaseIds: [cases[4].id], approveDestructive: [cases[4].id] } })).json();
    expect((await waitForRun(request, again.id)).status).toBe('passed');
    const after = await (await request.get(`${QA_BACKEND}/api/qa-agent/features`)).json();
    expect(after.features).toHaveLength(1);

    const list = await (await request.get('/api/qa-agent/runs')).json();
    expect(list.runs[0].id).toBe(again.id);
    const automation = await (await request.get(`/api/qa-agent/automation?featureId=${cases[0].feature.id}`)).json();
    expect(byKey(automation.testCases, cases[1].caseKey).lastResult).toMatchObject({ status: 'failed', runKey: run.runKey });
  });

  test('QA-A07: a failure records browser evidence and is analysed on request, grounded in that evidence', async ({ request }) => {
    const failed = byKey(failedRun.results, cases[1].caseKey);
    expect(failed.pageUrl).toMatch(/^http:\/\/localhost:5141\//);
    expect(failed.analysis).toBeNull();
    expect(failed.defect).toBeNull();

    const response = await request.post(`/api/qa-agent/runs/${failedRun.id}/results/${failed.id}/analysis`);
    expect(response.status()).toBe(200);
    const analysis = await response.json();
    expect(analysis).toMatchObject({ resultId: failed.id, classification: 'product_defect', confidence: 'medium', promptVersion: 'qa-failure-analysis-v1' });
    expect(analysis.summary).toContain(cases[1].caseKey);
    expect(analysis.signals.map((s) => s.code)).toEqual(expect.arrayContaining(['element-not-found', 'first-run']));
    expect(analysis.evidence.map((e) => e.source)).toEqual(['failed_step', 'error', 'test_case']);

    // The AI received the evidence as data, between markers.
    const sent = (await (await request.get('http://localhost:5199/__requests')).json()).find((r) => r.scenario === 'failure-analysis');
    expect(JSON.stringify(sent.body)).toContain('<<<FAILURE_JSON');

    // Saved with the run; only failed results can be analysed.
    const run = await (await request.get(`/api/qa-agent/runs/${failedRun.id}`)).json();
    expect(byKey(run.results, cases[1].caseKey).analysis).toMatchObject({ id: analysis.id, classification: 'product_defect' });
    const passed = byKey(run.results, cases[0].caseKey);
    const refused = await request.post(`/api/qa-agent/runs/${failedRun.id}/results/${passed.id}/analysis`);
    expect(refused.status()).toBe(409);
    expect((await refused.json()).error.code).toBe('RESULT_NOT_FAILED');
    expect((await request.post(`/api/qa-agent/runs/${failedRun.id}/results/not-a-uuid/analysis`)).status()).toBe(400);
  });

  test('QA-A08: a bug is created from a failure as a normal BugSnap capture, once', async ({ request }) => {
    const failed = byKey(failedRun.results, cases[1].caseKey);
    const response = await request.post(`/api/qa-agent/runs/${failedRun.id}/results/${failed.id}/defect`, { data: {} });
    expect(response.status()).toBe(201);
    const { defect, created } = await response.json();
    expect(created).toBe(true);
    expect(defect).toMatchObject({ resultId: failed.id, testCaseId: cases[1].id, linkedExisting: false, captureStatus: 'draft' });

    const capture = await (await request.get(`/api/captures/${defect.captureId}`)).json();
    expect(capture.title).toBe(`${cases[1].caseKey} fails: ${cases[1].title}`);
    expect(capture.description).toContain(`Found by the BugSnap QA Agent in test run ${failedRun.runKey}`);
    expect(capture.description).toContain('Failed at: Step 5: A heading that does not exist');
    expect(capture.description).toContain('AI failure analysis (product defect, medium confidence)');
    expect(capture.description).toContain('Preconditions:' + String.fromCharCode(10) + '- The application is running' + String.fromCharCode(10) + '- The tester is on the home page');
    expect(capture.expectedResult).toBe(cases[1].expectedResult);
    expect(capture.page.url).toMatch(/^http:\/\/localhost:5141\//);
    const image = await request.get(capture.screenshot.url);
    expect(image.status()).toBe(200);

    // Asking again returns the same bug.
    const again = await request.post(`/api/qa-agent/runs/${failedRun.id}/results/${failed.id}/defect`, { data: {} });
    expect(again.status()).toBe(200);
    expect((await again.json()).defect.captureId).toBe(defect.captureId);
    expect((await request.post(`/api/qa-agent/runs/${failedRun.id}/results/${failed.id}/defect`, { data: { override: 'yes' } })).status()).toBe(400);
  });

  test('QA-A09: the same failure in a later run links to the existing bug; non-defects need an override', async ({ request }) => {
    const ids = [cases[1].id, cases[5].id, cases[6].id];
    const started = await (await request.post('/api/qa-agent/runs', { data: { testCaseIds: ids } })).json();
    const run = await waitForRun(request, started.id);
    secondRun = run;
    expect(run.totals).toMatchObject({ failed: 3 });
    const first = byKey(failedRun.results, cases[1].caseKey);
    const original = (await (await request.get(`/api/qa-agent/runs/${failedRun.id}`)).json()).results.find((r) => r.id === first.id).defect;

    // Same test case, step and error: linked, not duplicated.
    const repeat = byKey(run.results, cases[1].caseKey);
    const linked = await (await request.post(`/api/qa-agent/runs/${run.id}/results/${repeat.id}/defect`, { data: {} })).json();
    expect(linked).toMatchObject({ created: false, defect: { linkedExisting: true, captureId: original.captureId } });
    const analysis = await (await request.post(`/api/qa-agent/runs/${run.id}/results/${repeat.id}/analysis`)).json();
    expect(analysis.signals.map((s) => s.code)).toContain('repeated-failure');

    // Classified as a test issue: a bug needs explicit confirmation.
    const testIssue = byKey(run.results, cases[5].caseKey);
    const classified = await (await request.post(`/api/qa-agent/runs/${run.id}/results/${testIssue.id}/analysis`)).json();
    expect(classified.classification).toBe('test_issue');
    expect(classified.confidence).toBe('low'); // contradicts every signal
    const refused = await request.post(`/api/qa-agent/runs/${run.id}/results/${testIssue.id}/defect`, { data: {} });
    expect(refused.status()).toBe(409);
    expect((await refused.json()).error.code).toBe('NOT_A_PRODUCT_DEFECT');
    const overridden = await request.post(`/api/qa-agent/runs/${run.id}/results/${testIssue.id}/defect`, { data: { override: true } });
    expect(overridden.status()).toBe(201);

    // An invalid AI answer saves nothing.
    const unreadable = byKey(run.results, cases[6].caseKey);
    const invalid = await request.post(`/api/qa-agent/runs/${run.id}/results/${unreadable.id}/analysis`);
    expect(invalid.status()).toBe(502);
    expect((await invalid.json()).error.code).toBe('AI_INVALID_RESPONSE');
    const after = await (await request.get(`/api/qa-agent/runs/${run.id}`)).json();
    expect(byKey(after.results, cases[6].caseKey).analysis).toBeNull();

    const overview = await (await request.get('/api/qa-agent/overview')).json();
    expect(overview.defects).toMatchObject({ defects: 2, analyses: 3, productDefects: 2 });
  });

  test('QA-A10: a run report is built from its real results, build and scope', async ({ request }) => {
    const response = await request.get(`/api/qa-agent/runs/${failedRun.id}/report`);
    expect(response.status()).toBe(200);
    const { report, comparison } = await response.json();
    expect(comparison).toBeNull(); // the first run of these test cases
    expect(report.header).toMatchObject({ executionId: failedRun.runKey, executedBy: 'API test', browser: 'Chromium (headless)', buildVersion: '1.0.0' });
    expect(report.header.build.commitSha).toMatch(/^[0-9a-f]{40}$/);
    expect(report.header.testSuite).toBe(`${cases[0].feature.featureKey} Dashboard automation: 3 test cases`);
    expect(report.summary).toMatchObject({ total: 3, passed: 2, failed: 1, skipped: 0, blocked: 0, notRun: 0, executed: 3, passPercentage: 66.7, failPercentage: 33.3, executionCoverage: 100 });
    // Coverage as recorded when the run started: 5 automatable + 2 more = 7 automatable, 1 manual; 6 automated (one failed validation, one not automatable).
    expect(report.coverage.automation).toMatchObject({ manual: 1 });
    expect(report.coverage.automation.automated).toBeGreaterThan(0);
    expect(report.coverage.requirements.criteria).toBe(7);
    const failed = report.testCases.find((r) => r.caseKey === cases[1].caseKey);
    expect(failed).toMatchObject({ status: 'Failed', featureKey: cases[1].feature.featureKey, expectedResult: cases[1].expectedResult, failedStep: '5. A heading that does not exist' });
    expect(failed.bug.url).toMatch(new RegExp('/captures/[0-9a-f-]{36}$'));
    expect(failed.analysis.classification).toBe('product_defect');
    expect(report.defects.count).toBe(1);
    expect(report.assessment.verdict).toBe('Not ready');
    // Traces are recorded for failed tests only (QA_AGENT_TRACES=on-failure, the default) and say they are not masked.
    expect(report.automation.traces).toContain('Recorded for failed tests only');
    expect(report.automation.traces).toContain('NOT masked');
    expect(report.automation.traceFiles).toBe(1);
    expect(failed.traceUrl).toMatch(new RegExp('/artifacts/[0-9]+$'));
    expect(report.testCases.filter((r) => r.status === 'Passed').every((r) => !r.traceUrl)).toBe(true);
    const traceResponse = await request.get(new URL(failed.traceUrl).pathname);
    expect(traceResponse.status()).toBe(200);
    expect(traceResponse.headers()['content-type']).toBe('application/zip');
    expect(traceResponse.headers()['content-disposition']).toBe(`attachment; filename="${cases[1].caseKey}-trace.zip"`);
    expect((await traceResponse.body()).subarray(0, 2).toString()).toBe('PK');

    // Downloads: real files in each format.
    const pdf = await request.get(`/api/qa-agent/runs/${failedRun.id}/report.pdf`);
    expect(pdf.headers()['content-type']).toBe('application/pdf');
    expect(pdf.headers()['content-disposition']).toBe(`attachment; filename="${failedRun.runKey}-execution-report.pdf"`);
    expect((await pdf.body()).subarray(0, 5).toString()).toBe('%PDF-');
    const xlsx = await request.get(`/api/qa-agent/runs/${failedRun.id}/report.xlsx`);
    expect((await xlsx.body()).subarray(0, 2).toString()).toBe('PK');
    const html = await request.get(`/api/qa-agent/runs/${failedRun.id}/report.html`);
    expect(html.headers()['content-security-policy']).toContain('sandbox');
    expect(await html.text()).toContain(`${failedRun.runKey}: `);
    const json = await (await request.get(`/api/qa-agent/runs/${failedRun.id}/report.json`)).json();
    expect(json).toMatchObject({ format: 'bugsnap-qa-execution-report', summary: { failed: 1 } });
    expect((await request.get(`/api/qa-agent/runs/${failedRun.id}/report.docx`)).status()).toBe(400);
    expect((await request.get('/api/qa-agent/runs/not-a-uuid/report')).status()).toBe(400);
  });

  test('QA-A11: history keeps every run with its build; builds can be compared', async ({ request }) => {
    const { report, comparison } = await (await request.get(`/api/qa-agent/runs/${secondRun.id}/report`)).json();
    expect(report.header.testSuite).toContain('3 test cases');
    expect(comparison.previous.executionId).toBe(failedRun.runKey);
    const keys = (items) => items.map((i) => i.caseKey).sort();
    expect(keys(comparison.persistent)).toEqual([cases[1].caseKey]);
    expect(keys(comparison.added)).toEqual([cases[5].caseKey, cases[6].caseKey].sort());
    expect(keys(comparison.removed)).toEqual([cases[0].caseKey, cases[4].caseKey].sort());
    expect(comparison.newlyFailing).toEqual([]);
    expect(comparison.newDefects).toHaveLength(1); // the overridden test-issue bug; the repeat links to the old one
    expect(comparison.sameBuild).toBe(true);

    const explicit = await (await request.get(`/api/qa-agent/runs/${failedRun.id}/compare?with=${secondRun.id}`)).json();
    expect(explicit.current.executionId).toBe(secondRun.runKey); // always newer vs older
    expect((await request.get(`/api/qa-agent/runs/${failedRun.id}/compare`)).status()).toBe(404);

    const history = await (await request.get(`/api/qa-agent/history?featureId=${cases[0].feature.id}`)).json();
    const entry = history.runs.find((r) => r.id === failedRun.id);
    expect(entry).toMatchObject({ runKey: failedRun.runKey, summary: { passed: 2, failed: 1, passPercentage: 66.7 } });
    expect(entry.build.commitSha).toMatch(/^[0-9a-f]{40}$/);
    expect(history.runs.map((r) => r.id)).toContain(secondRun.id);
    expect((await request.get('/api/qa-agent/history?featureId=bad')).status()).toBe(400);

    const dashboard = await (await request.get('/api/qa-agent/dashboard')).json();
    expect(dashboard.widgets).toMatchObject({ activeDefects: 2, criticalDefects: 0, blocked: 0 });
    expect(dashboard.widgets.failed).toBeGreaterThanOrEqual(3);
    expect(dashboard.charts.trend.map((t) => t.runKey)).toEqual(expect.arrayContaining([failedRun.runKey, secondRun.runKey]));
    expect(dashboard.charts.defectSeverity.notAssessed).toBe(2);
    expect(dashboard.charts.builds[0].commitSha).toBe(entry.build.commitSha);
  });

  test('QA-A03: an edited test case cannot run its old script', async ({ request }) => {
    const current = await (await request.get(`/api/qa-agent/test-cases/${cases[0].id}`)).json();
    await request.put(`/api/qa-agent/test-cases/${cases[0].id}`, { data: { version: current.version, steps: ['Open the dashboard', 'Look', 'Done'] } });
    await request.post('/api/qa-agent/test-cases/approve', { data: { ids: [cases[0].id] } });
    const automation = await (await request.get(`/api/qa-agent/test-cases/${cases[0].id}/automation`)).json();
    expect(automation).toMatchObject({ runnable: false, blocker: 'The test case changed after its automation was generated. Generate it again.' });
    const refused = await request.post('/api/qa-agent/runs', { data: { testCaseIds: [cases[0].id] } });
    expect((await refused.json()).error.details).toEqual([
      { field: cases[0].caseKey, message: 'The test case changed after its automation was generated. Generate it again.' },
    ]);
  });

  test('QA-A04: a run can be cancelled; nothing is recorded as passed', async ({ request }) => {
    const started = await (await request.post('/api/qa-agent/runs', { data: { testCaseIds: [cases[1].id] } })).json();
    const cancelled = await request.post(`/api/qa-agent/runs/${started.id}/cancel`);
    expect(cancelled.status()).toBe(200);
    const run = await waitForRun(request, started.id);
    expect(run.status).toBe('cancelled');
    expect(run.totals.passed).toBe(0);
    expect((await request.post(`/api/qa-agent/runs/${started.id}/cancel`)).status()).toBe(409);
  });

  test('QA-A05: invalid AI answers save nothing; bad requests and IDs are rejected', async ({ request }) => {
    const { cases: bad } = await approvedCases(request, 'Bad answer', ['Plan [mock:invalid-plan-json]']);
    const response = await request.post('/api/qa-agent/automation/generate', { data: { ids: [bad[0].id] } });
    expect(response.status()).toBe(502);
    expect((await response.json()).error.code).toBe('AI_INVALID_RESPONSE');
    expect((await (await request.get(`/api/qa-agent/test-cases/${bad[0].id}/automation`)).json()).script).toBeNull();

    const manual = await (await request.get(`/api/qa-agent/test-cases?status=approved`)).json();
    const manualCase = manual.testCases.find((c) => c.automationFeasibility === 'manual_required');
    const refused = await request.post('/api/qa-agent/automation/generate', { data: { ids: [manualCase.id] } });
    expect((await refused.json()).error.code).toBe('TEST_CASE_MANUAL');

    expect((await request.post('/api/qa-agent/runs', { data: { testCaseIds: [] } })).status()).toBe(400);
    expect((await request.post('/api/qa-agent/runs', { data: { testCaseIds: [bad[0].id], approveDestructive: ['00000000-0000-4000-8000-000000000000'] } })).status()).toBe(400);
    expect((await request.get('/api/qa-agent/runs/not-a-uuid')).status()).toBe(400);
    expect((await request.get('/api/qa-agent/runs/00000000-0000-4000-8000-000000000000')).status()).toBe(404);
    const run = (await (await request.get('/api/qa-agent/runs')).json()).runs[0];
    expect((await request.get(`/api/qa-agent/runs/${run.id}/results/00000000-0000-4000-8000-000000000000/artifacts/0`)).status()).toBe(404);
  });

  test('QA-A12: agent runs, failures and settings validate their input and expose no secrets', async ({ request }) => {
    expect((await request.post('/api/qa-agent/agent/jobs', { data: {} })).status()).toBe(400);
    expect((await request.post('/api/qa-agent/agent/jobs', { data: { featureId: cases[0].feature.id, generate: 'sometimes' } })).status()).toBe(400);
    expect((await request.post('/api/qa-agent/agent/jobs', { data: { featureId: cases[0].feature.id, analyseFailures: 'yes' } })).status()).toBe(400);
    expect((await request.post('/api/qa-agent/agent/jobs', { data: { featureId: '00000000-0000-4000-8000-000000000000' } })).status()).toBe(404);
    expect((await request.get('/api/qa-agent/agent/jobs/not-a-uuid')).status()).toBe(400);
    expect((await request.get('/api/qa-agent/agent/jobs/00000000-0000-4000-8000-000000000000')).status()).toBe(404);

    // Settings are read-only, real, and never contain a key or password.
    const settingsResponse = await request.get('/api/qa-agent/settings');
    const settingsText = await settingsResponse.text();
    const settings = JSON.parse(settingsText);
    expect(settings).toMatchObject({ editable: false, environment: { database: 'bugsnap_ai_qa_run_test', backendUrl: QA_BACKEND }, execution: { traces: 'on-failure' } });
    expect(settings.ai.configured).toBe(true);
    expect(settingsText).not.toContain('fake-test-key');
    expect(settingsText.toLowerCase()).not.toContain('password=');

    // Every failure of the earlier runs is listed with its classification and bug.
    const { failures, summary } = await (await request.get('/api/qa-agent/failures')).json();
    expect(summary.failures).toBe(failures.length);
    expect(summary.analysed).toBeGreaterThanOrEqual(3);
    expect(summary.withBug).toBeGreaterThanOrEqual(2);
    const broken = failures.find((f) => f.caseKey === cases[1].caseKey && f.runId === failedRun.id);
    expect(broken).toMatchObject({ runKey: failedRun.runKey, status: 'failed', analysis: { classification: 'product_defect' } });
    expect(broken.defect.captureId).toMatch(new RegExp('^[0-9a-f-]{36}$'));
    const productOnly = await (await request.get('/api/qa-agent/failures?classification=product_defect')).json();
    expect(productOnly.failures.length).toBeGreaterThan(0);
    expect(productOnly.failures.every((f) => f.analysis?.classification === 'product_defect')).toBe(true);
    const notAnalysed = await (await request.get('/api/qa-agent/failures?classification=not_analysed')).json();
    expect(notAnalysed.failures.every((f) => f.analysis === null)).toBe(true);
  });

  test('QA-A13: the agent runs a feature end to end, pausing for every human approval', async ({ request }) => {
    const waitForJob = async (id) => {
      const deadline = Date.now() + 200_000;
      for (;;) {
        const job = await (await request.get(`/api/qa-agent/agent/jobs/${id}`)).json();
        if (job.status !== 'running' || Date.now() > deadline) return job;
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    };
    const stage = (job, key) => job.stages.find((s) => s.key === key);
    const feature = await (
      await request.post('/api/qa-agent/features', {
        data: { name: 'Agent end to end', description: 'The dashboard.', acceptanceCriteria: [{ text: 'Dashboard loads' }, { text: 'Creates data [mock:mutating]' }, { text: 'Broken check [mock:fail-run]' }] },
      })
    ).json();

    const started = await request.post('/api/qa-agent/agent/jobs', { data: { featureId: feature.id, executedBy: 'Agent test' } });
    expect(started.status()).toBe(202);
    const job = await started.json();
    expect(job).toMatchObject({ status: 'running', featureId: feature.id });
    expect(job.jobKey).toMatch(new RegExp('^AGENT-[0-9]+$'));

    // 1. It analyses the feature, generates test cases, then waits: nothing is approved for a person.
    let state = await waitForJob(job.id);
    expect(state).toMatchObject({ status: 'waiting', currentStage: 'approve', waitingFor: { stage: 'approve' } });
    expect(stage(state, 'analyze').status).toBe('done');
    expect(stage(state, 'analyze').message).toContain('3 acceptance criteria,');
    expect(stage(state, 'generate').status).toBe('done');
    const drafts = state.waitingFor.drafts;
    expect(drafts.length).toBeGreaterThanOrEqual(3);
    const again = await request.post('/api/qa-agent/agent/jobs', { data: { featureId: feature.id } });
    expect(again.status()).toBe(409);
    expect((await again.json()).error.code).toBe('AGENT_JOB_OPEN');

    // 2. A person approves the drafts and continues; it automates, validates, then waits for the data-changing test.
    await request.post('/api/qa-agent/test-cases/approve', { data: { ids: drafts.map((d) => d.id) } });
    const continued = await request.post(`/api/qa-agent/agent/jobs/${job.id}/continue`, { data: {} });
    expect(continued.status()).toBe(200);
    expect((await continued.json()).status).toBe('running'); // saved before the answer: no stale "waiting"
    state = await waitForJob(job.id);
    expect(state).toMatchObject({ status: 'waiting', currentStage: 'approveDestructive' });
    expect(stage(state, 'automate').status).toBe('done');
    expect(stage(state, 'validate').message).toContain('3 tests ready to run');
    const mutating = state.waitingFor.cases;
    expect(mutating.map((c) => c.title)).toEqual([expect.stringContaining('Creates data')]);
    const wrong = await request.post(`/api/qa-agent/agent/jobs/${job.id}/continue`, { data: { approveDestructive: [drafts[0].id === mutating[0].id ? drafts[1].id : drafts[0].id] } });
    expect(wrong.status()).toBe(400);

    // 3. Not approved: the data-changing test is left out; the others run for real, and the failure is analysed.
    expect((await request.post(`/api/qa-agent/agent/jobs/${job.id}/continue`, { data: { approveDestructive: [] } })).status()).toBe(200);
    state = await waitForJob(job.id);
    expect(state.status).toBe('completed');
    expect(state.errorMessage).toBe('');
    expect(stage(state, 'approveDestructive').message).toContain('not approved and left out');
    expect(state.stages.map((s) => s.status)).toEqual(['done', 'done', 'done', 'done', 'done', 'done', 'done', 'done', 'done', 'done', 'done', 'done']);
    expect(stage(state, 'evidence').message).toContain('1 trace');

    const run = await (await request.get(`/api/qa-agent/runs/${state.runId}`)).json();
    expect(run.testSuite).toContain(job.jobKey);
    expect(run.executedBy).toBe('Agent test');
    expect(run.totals).toMatchObject({ total: 2, passed: 1, failed: 1 });
    expect(run.results.some((r) => r.title.includes('Creates data'))).toBe(false);
    expect(stage(state, 'execute').message).toContain('1 passed, 1 failed');
    const failedResult = run.results.find((r) => r.status === 'failed');
    expect(failedResult.analysis.classification).toBe('product_defect');
    // A bug is proposed, never created by the agent.
    expect(stage(state, 'defects').details.proposed.map((p) => p.resultId)).toEqual([failedResult.id]);
    expect(failedResult.defect).toBeNull();
    expect(stage(state, 'report').details.verdict).toBe('Not ready');
    const { report } = await (await request.get(`/api/qa-agent/runs/${state.runId}/report`)).json();
    expect(report.summary).toMatchObject({ total: 2, passed: 1, failed: 1 });
    const listed = (await (await request.get('/api/qa-agent/agent/jobs')).json()).jobs;
    expect(listed.find((j) => j.id === job.id)).toMatchObject({ status: 'completed', runId: state.runId });
    expect((await request.post(`/api/qa-agent/agent/jobs/${job.id}/continue`, { data: {} })).status()).toBe(409);
    expect((await request.post(`/api/qa-agent/agent/jobs/${job.id}/cancel`)).status()).toBe(409);
    expect((await request.post(`/api/qa-agent/agent/jobs/${job.id}/retry`)).status()).toBe(409);

    // 4. New test cases learn from that history, marked as unverified; a waiting agent run can be cancelled.
    const second = await (await request.post('/api/qa-agent/agent/jobs', { data: { featureId: feature.id, generate: 'always' } })).json();
    state = await waitForJob(second.id);
    expect(state).toMatchObject({ status: 'waiting', currentStage: 'approve' });
    const sent = await (await request.get(`${FAKE_GEMINI_URL}/__requests`)).json();
    // The request log is newest first: this is the second test design request.
    const prompt = JSON.stringify(sent.find((r) => r.title === 'Agent end to end' && r.body.contents?.[0]?.parts?.[0]?.text?.includes('<<<FEATURE_JSON')).body);
    expect(prompt).toContain('existingTestCases');
    expect(prompt).toContain(failedResult.caseKey);
    expect(prompt).toContain('they are not verified facts');
    const cancelled = await request.post(`/api/qa-agent/agent/jobs/${second.id}/cancel`);
    expect(cancelled.status()).toBe(200);
    expect(await cancelled.json()).toMatchObject({ status: 'cancelled', waitingFor: null });
    expect(stage(await (await request.get(`/api/qa-agent/agent/jobs/${second.id}`)).json(), 'approve').status).toBe('cancelled');
  });

  test('QA-A14: a commit runs the approved, automated tests of features it shares a file with, then the whole pipeline for itself without a person', async ({ request }) => {
    test.setTimeout(480_000);
    // A feature about a file that commit 6db45bf changed, with approved and automated test cases.
    const feature = await (
      await request.post('/api/qa-agent/features', {
        data: {
          name: 'Bug details page',
          description: 'The dashboard.',
          acceptanceCriteria: [{ text: 'Dashboard loads' }, { text: 'Creates data [mock:mutating]' }],
          detection: { source: 'changed_files', files: ['frontend/src/pages/BugDetailsPage.jsx'] },
        },
      })
    ).json();
    const { testCases } = await (await request.post(`/api/qa-agent/features/${feature.id}/generate`, { data: {} })).json();
    await request.post('/api/qa-agent/test-cases/approve', { data: { ids: testCases.map((c) => c.id) } });
    const automatable = testCases.filter((c) => c.automationFeasibility === 'automatable');
    expect((await request.post('/api/qa-agent/automation/generate', { data: { ids: automatable.map((c) => c.id) } })).status()).toBe(200);
    const [loads, mutating] = automatable;
    const manual = testCases.find((c) => c.automationFeasibility !== 'automatable');

    const sent = await request.post('/api/qa-agent/commit-trigger', { data: { commit: '6db45bf', branch: 'feature/instant-replay' } });
    expect(sent.status()).toBe(202);
    const trigger = await sent.json();
    expect(trigger).toMatchObject({ triggerKey: expect.stringMatching(/^COMMIT-\d{3,}$/), shortSha: '6db45bf', status: 'received', duplicate: false });
    expect(trigger.commit).toMatch(/^6db45bf[0-9a-f]{33}$/);

    let done;
    await expect
      .poll(
        async () => {
          done = await (await request.get(`/api/qa-agent/commit-triggers/${trigger.id}`)).json();
          return done.status;
        },
        { timeout: 200_000, intervals: [1000] }
      )
      .toMatch(/^(completed|no_related_tests|skipped|failed)$/);

    expect(done.status, done.message).toBe('completed');
    expect(done.matchedFeatures).toEqual([
      expect.objectContaining({ id: feature.id, reasons: expect.arrayContaining(['same changed file: frontend/src/pages/BugDetailsPage.jsx']) }),
    ]);
    // Only the approved, validated case that changes no data ran; the others are listed with why.
    expect(done.testCases).toEqual([{ id: loads.id, caseKey: loads.caseKey }]);
    expect(done.leftOut).toEqual(
      expect.arrayContaining([
        { id: mutating.id, caseKey: mutating.caseKey, reason: 'Changes data: runs only when a person approves it for a run.' },
        { id: manual.id, caseKey: manual.caseKey, reason: 'This test case is manual only.' },
      ])
    );
    expect(done.run).toMatchObject({ status: 'passed', totals: { passed: 1, failed: 0 } });
    expect(done.message).toContain('passed');

    // The run is a normal run, recorded with who started it; the commit became a feature of its own.
    const run = await (await request.get(`/api/qa-agent/runs/${done.run.id}`)).json();
    expect(run).toMatchObject({ executedBy: 'Commit hook', testSuite: expect.stringMatching(/^Commit 6db45bf/) });
    expect(run.results.map((r) => r.caseKey)).toEqual([loads.caseKey]);
    // Fully automatic mode (QA_AGENT_AUTONOMOUS=true on this backend). The message has no "Acceptance:"
    // section, so the agent run's first stage infers the requirements from the diff with the AI.
    expect(done.agentJob).toMatchObject({ jobKey: expect.stringMatching(/^AGENT-/) });
    expect(done.agentNote).toContain('the agent infers the requirements from the code change with the AI first');
    expect(done.agentNote).toContain('infers the requirements, generates, approves, automates and runs the test cases');

    let job;
    await expect
      .poll(
        async () => {
          job = await (await request.get(`/api/qa-agent/agent/jobs/${done.agentJob.id}`)).json();
          return job.status;
        },
        { timeout: 300_000, intervals: [2000] }
      )
      .toMatch(/^(completed|failed|cancelled|interrupted|waiting)$/);
    const stage = (key) => job.stages.find((s) => s.key === key);
    expect(job.status, JSON.stringify(job.stages.map((s) => [s.key, s.status, s.message]))).toBe('completed');
    expect(job.options).toMatchObject({ autonomous: true, executedBy: 'Commit hook', inferFromCommit: { commit: trigger.commit, shortSha: '6db45bf' } });
    expect(job.stages[0]).toMatchObject({ key: 'infer', status: 'done' });
    expect(stage('infer').message).toContain('2 acceptance criteria inferred by the AI from the code change (medium confidence, not verified by a person)');

    // The inferred requirements are labelled as unverified.
    const commitFeature = await (await request.get(`/api/qa-agent/features/${done.feature.id}`)).json();
    expect(commitFeature).toMatchObject({ source: 'git_commit', gitRef: { commit: trigger.commit }, requirementsSource: 'ai_inferred' });
    expect(commitFeature.acceptanceCriteria.map((c) => c.id)).toEqual(['AC-1', 'AC-2']);
    expect(commitFeature.requirements).toMatch(/^AI-inferred from commit 6db45bf, not verified by a person/);
    expect(commitFeature.missingRequirements.join(' ')).toContain('inferred by the AI');
    // No stage waited for a person.
    expect(job.stages.filter((s) => s.status === 'waiting')).toEqual([]);
    expect(stage('approve').message).toContain('approved automatically by the agent, not reviewed by a person');

    const ownCases = (await (await request.get(`/api/qa-agent/test-cases?featureId=${commitFeature.id}`)).json()).testCases;
    const ownAutomatable = ownCases.filter((c) => c.automationFeasibility === 'automatable');
    expect(ownAutomatable.length).toBe(2);
    for (const c of ownCases) expect(c).toMatchObject({ status: 'approved', approvedBy: 'agent' });

    // One check passes, one fails; the failure is analysed as a product defect and a bug is created.
    expect(stage('execute').message).toMatch(/1 passed, 1 failed/);
    expect(stage('defects').message).toContain('1 bug created automatically for product defects');
    const bugId = stage('defects').details.created[0].captureId;
    expect((await request.get(`/api/captures/${bugId}`)).status()).toBe(200);

    // The report says what no person checked.
    const { report } = await (await request.get(`/api/qa-agent/runs/${job.runId}/report`)).json();
    expect(report.risks.join(' ')).toContain(`The requirements of ${commitFeature.featureKey} were inferred by the AI`);
    expect(report.risks.join(' ')).toContain('approved by the agent, not reviewed by a person');
    expect(report.recommendations.join(' ')).toContain('the agent created automatically');
    expect(report.defects.items).toEqual([expect.objectContaining({ captureId: bugId, createdBy: 'agent' })]);
    expect(report.features).toEqual(expect.arrayContaining([expect.objectContaining({ featureKey: commitFeature.featureKey, requirementsSource: 'ai_inferred' })]));
    const pdf = await request.get(`/api/qa-agent/runs/${job.runId}/report.pdf`);
    expect(pdf.headers()['content-type']).toBe('application/pdf');
    const trigger2 = await (await request.get(`/api/qa-agent/commit-triggers/${trigger.id}`)).json();
    expect(trigger2.agentJob).toMatchObject({ id: job.id, status: 'completed' });

    // The same commit again (an amend-free re-run of the hook) does nothing new.
    const again = await request.post('/api/qa-agent/commit-trigger', { data: { commit: trigger.commit } });
    expect(again.status()).toBe(200);
    expect(await again.json()).toMatchObject({ id: trigger.id, duplicate: true, status: 'completed' });
    const list = await (await request.get('/api/qa-agent/commit-triggers')).json();
    expect(list.enabled).toBe(true);
    expect(list.triggers.filter((t) => t.commit === trigger.commit)).toHaveLength(1);
  });

  test('QA-A15: commit triggers reject bad input and commits that are not in the repository', async ({ request }) => {
    test.setTimeout(420_000);
    for (const data of [{}, { commit: 'not-a-sha' }, { commit: 'abc' }, { commit: '6db45bf', branch: 'bad branch;rm' }]) {
      const response = await request.post('/api/qa-agent/commit-trigger', { data });
      expect(response.status(), JSON.stringify(data)).toBe(400);
      expect((await response.json()).error.code).toBe('VALIDATION_FAILED');
    }
    const unknown = await request.post('/api/qa-agent/commit-trigger', { data: { commit: 'abcdef1234567' } });
    expect(unknown.status()).toBe(400);
    expect((await unknown.json()).error.details[0].message).toContain('is not a branch or commit');
    expect((await request.get('/api/qa-agent/commit-triggers/nope')).status()).toBe(400);

    // When the AI quota is used up, a fully automatic run waits and resumes instead of failing. Gemini
    // refuses this commit's requirement inference twice: for 2 s (the run resumes by itself), then for
    // 10 minutes (the run waits, visibly, until "Try now").
    const limits = await request.post(`${FAKE_GEMINI_URL}/__rate-limits`, {
      data: [
        { match: 'measure the IR-18 popup', retryDelay: '2s' },
        { match: 'measure the IR-18 popup', retryDelay: '600s' },
      ],
    });
    expect(limits.ok()).toBe(true);

    // A detached HEAD sends no branch: the commit is still stored and processed.
    const detached = await request.post('/api/qa-agent/commit-trigger', { data: { commit: 'e2012fc', branch: null } });
    expect(detached.status()).toBe(202);
    const stored = await detached.json();
    expect(stored).toMatchObject({ shortSha: 'e2012fc', branch: '' });
    await expect
      .poll(async () => (await (await request.get(`/api/qa-agent/commit-triggers/${stored.id}`)).json()).status, { timeout: 60_000 })
      .toMatch(/^(completed|no_related_tests|skipped|failed)$/);
    let agentJob;
    await expect
      .poll(async () => (agentJob = (await (await request.get(`/api/qa-agent/commit-triggers/${stored.id}`)).json()).agentJob)?.aiQuotaResumeAt ?? null, {
        timeout: 60_000,
      })
      .not.toBeNull();
    expect(agentJob.status).toBe('waiting');
    const waiting = await (await request.get(`/api/qa-agent/agent/jobs/${agentJob.id}`)).json();
    expect(waiting.waitingFor).toMatchObject({ stage: 'infer', reason: 'ai_quota', resumeAt: agentJob.aiQuotaResumeAt });
    expect(Date.parse(waiting.waitingFor.resumeAt) - Date.now()).toBeGreaterThan(8 * 60_000); // Gemini asked for 600 s
    expect(waiting.stages[0]).toMatchObject({ key: 'infer', status: 'waiting', attempts: 2, aiQuotaWaits: 2 });
    expect(waiting.stages[0].message).toContain('resumes this stage by itself');
    expect(waiting.options.aiQuotaSince).toEqual(expect.any(String));
    // The list shows it as waiting too (the dashboard labels it "Waiting for AI quota").
    expect((await (await request.get('/api/qa-agent/agent/jobs')).json()).jobs.find((j) => j.id === waiting.id).status).toBe('waiting');

    // "Try now" resumes it at once; this time Gemini answers.
    const tried = await request.post(`/api/qa-agent/agent/jobs/${waiting.id}/continue`, { data: {} });
    expect(tried.status()).toBe(200);
    expect(await tried.json()).toMatchObject({ status: 'running', waitingFor: null });

    // Its fully automatic agent run finishes before the QA instance is stopped (QA-A06).
    await expect
      .poll(async () => (await (await request.get(`/api/qa-agent/commit-triggers/${stored.id}`)).json()).agentJob?.status, { timeout: 330_000, intervals: [2000] })
      .toBe('completed');
    const finished = await (await request.get(`/api/qa-agent/agent/jobs/${waiting.id}`)).json();
    expect(finished.stages[0]).toMatchObject({ key: 'infer', status: 'done', attempts: 3, aiQuotaWaits: 2 });
    expect(finished.options.aiQuotaSince).toBeUndefined(); // progress resets the wait limit
    expect((await request.get('/api/qa-agent/commit-triggers/00000000-0000-4000-8000-000000000000')).status()).toBe(404);
  });

  test('QA-A16: nothing waits for a person: a busy agent queues the next commit, and commits made while the backend was down are received', async ({ request }) => {
    test.setTimeout(480_000);
    const triggerIds = [];
    const trigger = async (commit) => {
      const response = await request.post('/api/qa-agent/commit-trigger', { data: { commit, branch: 'main' } });
      expect(response.status(), await response.text()).toBe(202);
      const body = await response.json();
      triggerIds.push(body.id);
      return body;
    };
    const agentJobOf = async (id) => {
      let job = null;
      await expect
        .poll(async () => (job = (await (await request.get(`/api/qa-agent/commit-triggers/${id}`)).json()).agentJob), { timeout: 60_000 })
        .not.toBeNull();
      return job;
    };
    const job = async (id) => (await request.get(`/api/qa-agent/agent/jobs/${id}`)).json();

    const pendingFile = path.resolve(execFileSync('git', ['rev-parse', '--git-path', 'bugsnap-qa-pending.jsonl'], { encoding: 'utf8' }).trim());
    const queuedSha = execFileSync('git', ['rev-parse', '3c58295'], { encoding: 'utf8' }).trim();
    const ids = [];
    let stillQueued = null;
    try {
      // The first commit's agent run works...
      const first = await trigger('9882ff5');
      const firstJob = await agentJobOf(first.id);
      ids.push(firstJob.id);
      expect(firstJob.status).toBe('running');

      // A commit the hook could not send (backend down) waits in the queue file inside .git.
      fs.appendFileSync(pendingFile, `${JSON.stringify({ commit: queuedSha, branch: 'main', at: new Date().toISOString() })}\n`);

      // ...so the next one is queued instead of failing or waiting for a person, and starts by itself later.
      const second = await trigger('f2a94e2');
      const secondJob = await agentJobOf(second.id);
      ids.push(secondJob.id);
      const queued = await job(secondJob.id);
      expect(queued).toMatchObject({ status: 'waiting', waitingFor: { stage: 'infer', reason: 'queued' } });
      expect(queued.stages[0]).toMatchObject({ key: 'infer', status: 'waiting', attempts: 0 });
      expect(queued.stages[0].message).toContain('starts by itself when it is its turn');
      const secondTrigger = await (await request.get(`/api/qa-agent/commit-triggers/${second.id}`)).json();
      expect(secondTrigger.agentJob.waitingReason).toBe('queued');
      expect(secondTrigger.agentNote).toContain('is queued behind another agent run');

      // Receiving a commit also received the one the hook had queued; the file is gone.
      let fromQueue;
      await expect
        .poll(async () => (fromQueue = (await (await request.get('/api/qa-agent/commit-triggers')).json()).triggers.find((t) => t.commit === queuedSha)) ?? null, {
          timeout: 30_000,
        })
        .not.toBeNull();
      expect(fs.existsSync(pendingFile)).toBe(false);
      triggerIds.push(fromQueue.id);
      const thirdJob = await agentJobOf(fromQueue.id);
      ids.push(thirdJob.id);
      expect((await job(thirdJob.id)).waitingFor).toMatchObject({ reason: 'queued' });

      // When the working run ends, the oldest queued run starts by itself; the newer one keeps waiting.
      const [older, newer] = [await job(secondJob.id), await job(thirdJob.id)].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
      expect((await request.post(`/api/qa-agent/agent/jobs/${firstJob.id}/cancel`)).status()).toBe(200);
      await expect.poll(async () => (await job(older.id)).status, { timeout: 60_000, intervals: [1000] }).toMatch(/^(running|completed|failed)$/);
      expect((await job(older.id)).stages[0].attempts).toBeGreaterThanOrEqual(1);
      const later = await job(newer.id);
      expect(later.status === 'waiting' ? later.waitingFor.reason : later.status).toBe('queued');
      stillQueued = newer.id;
    } finally {
      fs.rmSync(pendingFile, { force: true });
      // Stop what is left, so the QA instance is free for the next tests: the agent runs, and the
      // related tests the commits may have started.
      for (const id of ids) await request.post(`/api/qa-agent/agent/jobs/${id}/cancel`).catch(() => {});
      await expect
        .poll(async () => (await (await request.get('/api/qa-agent/agent/jobs')).json()).jobs.filter((j) => ids.includes(j.id) && ['running'].includes(j.status)).length, {
          timeout: 120_000,
          intervals: [1000],
        })
        .toBe(0);
      for (const id of triggerIds) {
        await expect
          .poll(async () => (await (await request.get(`/api/qa-agent/commit-triggers/${id}`)).json()).status, { timeout: 240_000, intervals: [2000] })
          .toMatch(/^(completed|no_related_tests|skipped|failed)$/);
      }
      // A queued run cancelled before it started says so (not "starts by itself").
      if (stillQueued) {
        const cancelled = await job(stillQueued);
        expect(cancelled.status).toBe('cancelled');
        expect(cancelled.stages[0]).toMatchObject({ status: 'cancelled', message: 'Cancelled by a person.' });
      }
    }
  });

  test('QA-A06: the QA instance reports its state and can be stopped; the overview counts runs', async ({ request }) => {
    const env = await (await request.get('/api/qa-agent/environment')).json();
    expect(env).toMatchObject({ status: 'running', problem: null, database: 'bugsnap_ai_qa_run_test', backendUrl: QA_BACKEND });
    // The QA instance has no AI key: tests can never cost money or reach the AI.
    const health = await (await request.get(`${QA_BACKEND}/api/health`)).json();
    expect(health.ai.configured).toBe(false);

    const overview = await (await request.get('/api/qa-agent/overview')).json();
    expect(overview.automation.runs).toBeGreaterThanOrEqual(3);
    expect(overview.automation.scripts).toBeGreaterThanOrEqual(3);

    const stopped = await (await request.post('/api/qa-agent/environment/stop')).json();
    expect(stopped.status).toBe('stopped');
    await expect.poll(() => request.get(`${QA_BACKEND}/api/health`).then(() => 'up', () => 'down')).toBe('down');
  });
});
