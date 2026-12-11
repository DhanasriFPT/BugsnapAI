// AI QA Agent CI/CD pipeline, end to end: the REAL CI command (scripts/qa-ci.js) with simulated
// GitHub Actions events against a runner-mode backend (5130: empty database, catalog import, its own
// isolated QA instance with real Playwright runs), the fake GitHub (5195: pull request comments,
// workflow runs, artifacts on a separate storage host), and a dashboard backend (5131) that imports
// the runner's results with "Sync from GitHub". The AI is the fake Gemini.
//
// Revisions are real commits of this repository:
//   9882ff5 → 68bdc9d   a pull request: 68bdc9d is a "feat" commit that changes QaMonitorPage.jsx
//   9882ff5 → e2012fc   a push that changes only tests/e2e/instantReplay.spec.js (test-only)
import { test, expect } from '@playwright/test';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CI_RUNNER_URL, CI_DASHBOARD_URL, FAKE_GITHUB_URL, FAKE_GITHUB_REPOSITORY } from '../../playwright.config.js';
import { makeZip } from '../helpers/zip.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLI = path.join(ROOT, 'scripts', 'qa-ci.js');
const GITHUB_TOKEN = 'fake-github-token-for-tests';

const SHA = {
  prBase: '9882ff5ce3ecaed9592d8117abf6b95589b19526',
  prHead: '68bdc9d499c57a876a256bf07230565c8405dc7b',
  testOnly: 'e2012fc51c7e96a4945ba3b07d5ab8e167939459',
};

test.describe.configure({ mode: 'serial', timeout: 600_000 });

// ---------- The approved-test catalog (as exported from a dashboard and committed) ----------

const step = (o) => ({ caseStep: 1, description: 'Step', action: '', targetBy: '', targetRole: '', targetName: '', value: '', key: '', path: '', method: '', body: '', expectedStatus: 0, ...o });
const dashboardPlan = [
  step({ description: 'Open the dashboard', action: 'goto', path: '/' }),
  step({ caseStep: 2, description: 'The dashboard heading is shown', action: 'expectVisible', targetBy: 'role', targetRole: 'heading', targetName: 'Dashboard' }),
];
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const FEATURE = { monitor: id(1), health: id(2), reports: id(3) };

const feature = (fid, key, name, changedFile) => ({
  id: fid, featureKey: key, name, description: `${name}.`, acceptanceCriteria: [{ id: 'AC-1', text: `${name} works.` }],
  requirementsSource: 'person', changedFiles: [{ path: changedFile, status: 'modified' }], impactedModules: [], relatedApis: [], uiPages: [], riskLevel: 'medium',
});
const testCase = (n, featureId, caseKey, title, extra = {}) => ({
  id: id(100 + n), caseKey, featureId, version: 1, scenario: { ref: 'S-1', type: 'functional', title }, scenarioType: 'functional', module: 'Dashboard', title,
  description: title, preconditions: [], testData: [], steps: ['Open the dashboard', 'Check the page'], expectedResult: 'The dashboard is shown.',
  priority: 'high', severity: 'high', testType: 'ui', tags: [], automationFeasibility: 'automatable', manualReason: '', requirementRefs: ['AC-1'],
  destructive: false, approvedBy: 'person', approvedAt: '2026-12-01T10:00:00.000Z',
  automation: { status: 'validated', mutating: false, plan: { steps: dashboardPlan } },
  ...extra,
});

const CATALOG = {
  format: 'bugsnap-qa-catalog',
  version: 1,
  exportedAt: '2026-12-01T10:00:00.000Z',
  source: { commit: SHA.prBase, exportedBy: 'BugSnap AI dashboard' },
  features: [
    feature(FEATURE.monitor, 'FEAT-901', 'QA monitor page', 'frontend/src/pages/qa/QaMonitorPage.jsx'),
    feature(FEATURE.health, 'FEAT-902', 'Health API', 'backend/services/healthService.js'),
    feature(FEATURE.reports, 'FEAT-903', 'Report export', 'backend/services/reportExportService.js'),
  ],
  testCases: [
    testCase(1, FEATURE.monitor, 'TC_QAMON_901', 'The dashboard heading is shown'),
    // The controlled defect: a critical check of a heading that does not exist.
    testCase(2, FEATURE.monitor, 'TC_QAMON_902', 'The monitor heading is shown [mock:analysis-product-defect]', {
      priority: 'critical', severity: 'critical',
      automation: { status: 'validated', mutating: false, plan: { steps: [...dashboardPlan, step({ caseStep: 2, description: 'The monitor heading', action: 'expectVisible', targetBy: 'role', targetRole: 'heading', targetName: 'This heading does not exist' })] } },
    }),
    // Changes data: never run in CI unless the policy allows it.
    testCase(3, FEATURE.monitor, 'TC_QAMON_903', 'A feature can be created', {
      testType: 'api',
      // "mutating: false" is wrong on purpose: the plan's own analysis decides.
      automation: { status: 'validated', mutating: false, plan: { steps: [step({ description: 'Create', action: 'apiRequest', method: 'POST', path: '/api/qa-agent/features', body: '{"name":"CI"}', expectedStatus: 201 })] } },
    }),
    testCase(4, FEATURE.monitor, 'TC_QAMON_904', 'The monitor looks right on a projector', { automationFeasibility: 'manual_required', manualReason: 'Needs a person to judge the projector.', automation: null }),
    // An edited catalog with a plan that leaves the application: validated again on import, never runs.
    testCase(5, FEATURE.monitor, 'TC_QAMON_905', 'Opens an outside page', {
      automation: { status: 'validated', mutating: false, plan: { steps: [step({ description: 'Leave', action: 'goto', path: 'https://attacker.example/steal' }), step({ description: 'Check', action: 'expectUrl', path: '/' })] } },
    }),
    testCase(6, FEATURE.health, 'TC_HEALTH_906', 'The API reports that it is healthy', {
      testType: 'api', tags: ['smoke'], steps: ['Request the health endpoint'],
      automation: { status: 'validated', mutating: false, plan: { steps: [
        step({ description: 'Ask for the health', action: 'apiRequest', method: 'GET', path: '/api/health', expectedStatus: 200 }),
        step({ description: 'It is ok', action: 'expectResponseText', value: '"status":"ok"' }),
      ] } },
    }),
    testCase(7, FEATURE.reports, 'TC_REPORT_907', 'The report page opens', { priority: 'medium', tags: ['regression'] }),
  ],
};

// ---------- Helpers ----------

/** Runs the CI command like a GitHub Actions step: only the variables given (no GITHUB_* of this machine). */
function runCli(args, env = {}) {
  const base = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GITHUB_') && !key.startsWith('BUGSNAP_QA')));
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], { cwd: ROOT, env: { ...base, QA_CI_COMMENT: 'true', ...env }, windowsHide: true });
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    child.on('close', (code) => resolve({ code, output }));
  });
}

async function githubEnv(testInfo, name, eventName, event, runId) {
  const dir = testInfo.outputPath(name);
  await fs.mkdir(dir, { recursive: true });
  const eventPath = path.join(dir, 'event.json');
  await fs.writeFile(eventPath, JSON.stringify(event));
  const summary = path.join(dir, 'step-summary.md');
  return {
    dir,
    summary,
    env: {
      GITHUB_ACTIONS: 'true',
      GITHUB_EVENT_NAME: eventName,
      GITHUB_EVENT_PATH: eventPath,
      GITHUB_REPOSITORY: FAKE_GITHUB_REPOSITORY,
      GITHUB_RUN_ID: String(runId),
      GITHUB_RUN_ATTEMPT: '1',
      GITHUB_RUN_NUMBER: String(runId - 1000),
      GITHUB_ACTOR: 'ci-test-bot',
      GITHUB_SERVER_URL: 'https://github.example',
      GITHUB_API_URL: FAKE_GITHUB_URL,
      GITHUB_TOKEN,
      GITHUB_STEP_SUMMARY: summary,
      GITHUB_WORKFLOW_REF: `${FAKE_GITHUB_REPOSITORY}/.github/workflows/qa-agent.yml@refs/heads/main`,
      BUGSNAP_QA_URL: CI_RUNNER_URL,
    },
  };
}

const exists = (file) => fs.access(file).then(() => true, () => false);

async function listFiles(dir, prefix = '') {
  const out = [];
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...(await listFiles(path.join(dir, entry.name), relative)));
    else out.push(relative);
  }
  return out;
}

/** The workflow's "upload-artifact" step, as GitHub would serve the artifact: a zip of the folder. */
async function zipFolder(dir) {
  const files = {};
  for (const name of await listFiles(dir)) if (!['event.json', 'step-summary.md'].includes(name)) files[name] = await fs.readFile(path.join(dir, name));
  return makeZip(files);
}

const github = async (request, pathname, data) =>
  (await (data === undefined ? request.get(`${FAKE_GITHUB_URL}${pathname}`) : request.post(`${FAKE_GITHUB_URL}${pathname}`, { data }))).json();

async function waitForPipeline(request, pipelineId) {
  let pipeline;
  await expect
    .poll(async () => {
      pipeline = await (await request.get(`${CI_RUNNER_URL}/api/qa-agent/ci/pipelines/${pipelineId}`)).json();
      return pipeline.status;
    }, { timeout: 300_000, intervals: [1000] })
    .toMatch(/^(completed|failed|cancelled)$/);
  return pipeline;
}

// ---------- Tests ----------

test.describe('QA Agent CI/CD pipeline (GitHub Actions simulation)', () => {
  let prRun;
  let testOnlyRun;

  test.beforeAll(async ({ request }) => {
    // The revisions are real commits of this repository: a shallow clone (CI default) lacks them.
    const missing = Object.values(SHA).filter((sha) => {
      try {
        execFileSync('git', ['cat-file', '-e', `${sha}^{commit}`], { cwd: ROOT, stdio: 'ignore' });
        return false;
      } catch {
        return true;
      }
    });
    test.skip(missing.length > 0, `Needs the full git history (fetch-depth: 0); missing ${missing.map((s) => s.slice(0, 7)).join(', ')}.`);
    await github(request, '/__reset', {});
  });

  test('CI-E01: the approved-test catalog is imported once, only on a CI runner, and re-validated', async ({ request }, testInfo) => {
    // A dashboard (not a runner) never imports a catalog: it would bypass approval.
    const refused = await request.post(`${CI_DASHBOARD_URL}/api/qa-agent/ci/catalog/import`, { data: CATALOG });
    expect(refused.status()).toBe(409);
    expect((await refused.json()).error.code).toBe('CATALOG_IMPORT_REFUSED');

    // Not a catalog, or a broken one: nothing is imported.
    const bad = await request.post(`${CI_RUNNER_URL}/api/qa-agent/ci/catalog/import`, { data: { format: 'something-else' } });
    expect(bad.status()).toBe(400);
    const orphan = await request.post(`${CI_RUNNER_URL}/api/qa-agent/ci/catalog/import`, { data: { ...CATALOG, testCases: [{ ...CATALOG.testCases[0], featureId: id(99) }] } });
    expect(orphan.status()).toBe(400);

    // A missing file is not an error (a repository without approved tests yet).
    const missing = await runCli(['import-catalog', '--file', testInfo.outputPath('none.json'), '--api', CI_RUNNER_URL]);
    expect(missing.code, missing.output).toBe(0);
    expect(missing.output).toContain('does not exist');

    const file = testInfo.outputPath('catalog.json');
    await fs.writeFile(file, JSON.stringify(CATALOG));
    const imported = await runCli(['import-catalog', '--file', file, '--api', CI_RUNNER_URL]);
    expect(imported.code, imported.output).toBe(0);
    expect(imported.output).toContain('3 feature(s), 7 approved test case(s), 5 automated');
    expect(imported.output).toContain('TC_QAMON_905: its step plan failed validation');
    expect(imported.output).toContain('TC_QAMON_903: "mutating" in the file was corrected to true');

    const again = await request.post(`${CI_RUNNER_URL}/api/qa-agent/ci/catalog/import`, { data: CATALOG });
    expect(again.status()).toBe(409);
    expect((await again.json()).error.code).toBe('CATALOG_ALREADY_IMPORTED');

    // Imported with their own IDs and keys, approved, with BugSnap-compiled automation.
    const cases = (await (await request.get(`${CI_RUNNER_URL}/api/qa-agent/test-cases`)).json()).testCases;
    const byKey = Object.fromEntries(cases.map((c) => [c.caseKey, c]));
    expect(Object.keys(byKey).sort()).toEqual(CATALOG.testCases.map((c) => c.caseKey).sort());
    expect(byKey.TC_QAMON_901).toMatchObject({ id: id(101), status: 'approved', automationStatus: 'validated' });
    expect(byKey.TC_QAMON_905.automationStatus).toBe('failed_validation');
    expect(byKey.TC_QAMON_904.automationStatus).toBe('manual_required');
  });

  test('CI-E02: bad pipeline requests are rejected; the same event twice starts one pipeline', async ({ request }) => {
    const bad = await request.post(`${CI_RUNNER_URL}/api/qa-agent/ci/pipelines`, { data: { headSha: 'main; rm -rf /', trigger: 'push', mode: 'impacted' } });
    expect(bad.status()).toBe(400);
    const unknownCommit = await request.post(`${CI_RUNNER_URL}/api/qa-agent/ci/pipelines`, { data: { headSha: 'f'.repeat(40), trigger: 'push', mode: 'impacted' } });
    expect(unknownCommit.status()).toBe(400);
    expect(JSON.stringify(await unknownCommit.json())).toContain('is not in the repository');

    // An invalid quality gate configuration blocks the pipeline (BLOCKED, no results), it is never ignored.
    const body = { headSha: SHA.testOnly, baseSha: SHA.prBase, trigger: 'push', mode: 'impacted', branch: 'feature/idempotency', idempotencyKey: 'test:ci-e02:once', ai: false, gates: { rules: { minExecutionCoverage: 'lots' } } };
    const first = await request.post(`${CI_RUNNER_URL}/api/qa-agent/ci/pipelines`, { data: body });
    expect(first.status()).toBe(202);
    const started = await first.json();
    expect(started.pipelineKey).toMatch(/^CI-\d{3,}$/);
    const second = await request.post(`${CI_RUNNER_URL}/api/qa-agent/ci/pipelines`, { data: body });
    expect(second.status()).toBe(200);
    expect(await second.json()).toMatchObject({ id: started.id, duplicate: true });

    const pipeline = await waitForPipeline(request, started.id);
    expect(pipeline).toMatchObject({ status: 'failed', gateStatus: 'BLOCKED', runIds: [] });
    expect(pipeline.errorMessage).toContain('quality gate configuration is invalid');
    const all = (await (await request.get(`${CI_RUNNER_URL}/api/qa-agent/ci/pipelines`)).json()).filter((p) => p.idempotencyKey === 'test:ci-e02:once');
    expect(all).toHaveLength(1);
  });

  test('CI-E03: a pull request runs the impacted and smoke tests for real, finds the defect, fails the gate and comments', async ({ request }, testInfo) => {
    // The previous pipeline on the target branch (its artifact), for the regression comparison.
    const previousBundle = {
      format: 'bugsnap-qa-ci-bundle', version: 1,
      pipeline: { pipelineKey: 'CI-PREV', headSha: SHA.prBase, summary: { executionCoverage: 100 } },
      runs: [{ run: {}, results: [{ caseKey: 'TC_QAMON_901', status: 'failed' }, { caseKey: 'TC_QAMON_902', status: 'passed' }, { caseKey: 'TC_HEALTH_906', status: 'passed' }] }],
      artifacts: [],
    };
    await github(request, '/__runs', { id: 900, branch: 'main', artifact: { id: 9900, name: 'qa-agent-results', zipBase64: makeZip({ 'bundle.json': JSON.stringify(previousBundle) }).toString('base64') } });

    const event = {
      action: 'opened',
      repository: { default_branch: 'main' },
      pull_request: {
        number: 42, title: 'Test each commit automatically', html_url: 'https://github.example/bugsnap-tests/bugsnap-ai/pull/42', draft: false,
        head: { sha: SHA.prHead, ref: 'feature/commit-agent', repo: { full_name: FAKE_GITHUB_REPOSITORY } },
        base: { sha: SHA.prBase, ref: 'main', repo: { full_name: FAKE_GITHUB_REPOSITORY } },
        user: { login: 'developer' },
      },
    };
    const gh = await githubEnv(testInfo, 'pr', 'pull_request', event, 1001);
    const result = await runCli(['run', '--out', gh.dir], gh.env);
    // The enforced gate FAILED: the step fails.
    expect(result.code, result.output).toBe(1);
    expect(result.output).toMatch(/CI-\d+ started — execution ID CI-\d+/);
    expect(result.output).toContain('Quality gate FAILED');

    const report = JSON.parse(await fs.readFile(path.join(gh.dir, 'report.json'), 'utf8'));
    const s = report.sections;
    prRun = { dir: gh.dir, report };
    // Change detection: the pull request's merge base, every changed file.
    expect(s.changeImpact.compared.method).toBe('merge_base');
    expect(s.changeImpact.changedFiles.total).toBeGreaterThan(5);
    expect(s.changeImpact.classification.primary).toBe('new_feature');
    expect(s.changeImpact.modifiedFeatures.map((f) => f.featureKey)).toEqual(['FEAT-901']);

    // Real results: what Playwright reported, nothing invented.
    const status = Object.fromEntries(s.results.map((r) => [r.caseKey, r.status]));
    expect(status).toMatchObject({ TC_QAMON_901: 'PASSED', TC_QAMON_902: 'FAILED', TC_HEALTH_906: 'PASSED', TC_QAMON_903: 'NOT_RUN', TC_QAMON_905: 'NOT_RUN' });
    expect(status.TC_REPORT_907).toBeUndefined(); // not impacted, not smoke: out of a pull request's scope
    expect(s.execution).toMatchObject({ passed: 2, failed: 1 });
    expect(s.results.find((r) => r.caseKey === 'TC_QAMON_903').actual).toContain('Changes data');

    // Failure analysis and the defect draft (approval policy: nothing created automatically).
    expect(s.failures[0]).toMatchObject({ caseKey: 'TC_QAMON_902', classification: 'product_defect' });
    expect(s.defects.items[0]).toMatchObject({ caseKey: 'TC_QAMON_902', state: 'draft', severity: 'critical' });
    expect(s.defects.policy).toBe('approval');

    // Regression comparison with the target branch's previous pipeline.
    expect(s.regression.newlyFailing).toEqual(['TC_QAMON_902']);
    expect(s.regression.fixed).toEqual(['TC_QAMON_901']);

    // AI drafts for the new feature wait for approval; they did not run.
    expect(s.testCases.generation.status).toBe('generated');
    expect(s.testCases.newlyGenerated).toBeGreaterThan(0);
    const pending = JSON.parse(await fs.readFile(path.join(gh.dir, 'pending-test-cases.json'), 'utf8'));
    expect(pending.testCases.length).toBe(s.testCases.newlyGenerated);
    expect(pending.testCases.every((c) => c.status === 'draft')).toBe(true);

    // The gate, from the target branch's configuration (defaults: the file is not on 9882ff5).
    expect(s.gate.status).toBe('FAILED');
    expect(s.gate.reasons.join(' ')).toContain('Critical and smoke tests pass');

    // Artifacts: every report format, the bundle and the evidence of the failure.
    const files = await listFiles(gh.dir);
    for (const name of ['report.html', 'report.pdf', 'report.xlsx', 'report.json', 'junit.xml', 'bundle.json', 'summary.md']) expect(files).toContain(name);
    expect(files.some((f) => f.startsWith('artifacts/') && f.endsWith('.png'))).toBe(true);
    expect((await fs.readFile(path.join(gh.dir, 'report.pdf'))).subarray(0, 5).toString()).toBe('%PDF-');
    expect((await fs.readFile(path.join(gh.dir, 'report.xlsx'))).subarray(0, 2).toString()).toBe('PK');
    const junit = await fs.readFile(path.join(gh.dir, 'junit.xml'), 'utf8');
    expect(junit).toMatch(/<testsuites [^>]*tests="\d+"/);
    expect(junit).toContain('<failure');
    expect(junit).toContain('Not run: Changes data');

    // Job summary and ONE pull request comment (found again by its marker on the next push).
    const summary = await fs.readFile(gh.summary, 'utf8');
    expect(summary).toContain('quality gate **FAILED**');
    expect(summary).toContain('TC_QAMON_902');
    const state = await github(request, '/__state');
    expect(state.comments).toHaveLength(1);
    expect(state.comments[0]).toMatchObject({ number: 42 });
    expect(state.comments[0].body).toContain('<!-- bugsnap-qa-agent-report -->');
    expect(state.comments[0].body).toContain('quality gate **FAILED**');

    // The publication is recorded on the pipeline.
    const pipelines = await (await request.get(`${CI_RUNNER_URL}/api/qa-agent/ci/pipelines`)).json();
    const pipeline = await (await request.get(`${CI_RUNNER_URL}/api/qa-agent/ci/pipelines/${pipelines.find((p) => p.idempotencyKey === `github:${FAKE_GITHUB_REPOSITORY}:1001:1`).id}`)).json();
    expect(pipeline.publication).toMatchObject({ artifactName: 'qa-agent-results', commentUrl: expect.stringContaining('https://github.example/pull/42') });
    expect(pipeline.publication.artifacts).toContain('report.html');
    expect(pipeline.stages.find((stage) => stage.id === 'publish').status).toBe('completed');
    expect(pipeline.publication.notifications.join(' ')).toContain('pull request #42 comment created');
    expect(pipeline.stages.every((stage) => stage.status !== 'pending' && stage.status !== 'running')).toBe(true);
  });

  test('CI-E04: the same pull request updated again updates its comment; a push it covers is not tested twice', async ({ request }, testInfo) => {
    // A push of the pull request's head commit: the pull_request run tests it.
    await github(request, '/__pulls', { branch: 'feature/commit-agent', number: 42, sha: SHA.prHead });
    const before = (await (await request.get(`${CI_RUNNER_URL}/api/qa-agent/ci/pipelines`)).json()).length;
    const push = { ref: 'refs/heads/feature/commit-agent', before: SHA.prBase, after: SHA.prHead, repository: { default_branch: 'main' }, head_commit: { message: 'feat(qa-agent): test each commit', author: { name: 'developer' } } };
    const gh = await githubEnv(testInfo, 'push-covered', 'push', push, 1002);
    const result = await runCli(['run', '--out', gh.dir], gh.env);
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain('pull request #42 covers 68bdc9d');
    expect((await (await request.get(`${CI_RUNNER_URL}/api/qa-agent/ci/pipelines`)).json()).length).toBe(before);

    // A re-delivered event (same workflow run and attempt) follows the existing pipeline: no second run.
    const event = JSON.parse(await fs.readFile(path.join(prRun.dir, '..', 'pr', 'event.json'), 'utf8'));
    const again = await githubEnv(testInfo, 'pr-again', 'pull_request', event, 1001);
    const repeated = await runCli(['run', '--out', again.dir], again.env);
    expect(repeated.code, repeated.output).toBe(1);
    expect(repeated.output).toContain('already received (same event)');
    expect((await (await request.get(`${CI_RUNNER_URL}/api/qa-agent/ci/pipelines`)).json()).length).toBe(before);
    const state = await github(request, '/__state');
    expect(state.comments).toHaveLength(1);
    expect(state.comments[0].updates).toBe(1);
  });

  test('CI-E05: a test-only push runs no product test and passes the gate', async ({ request }, testInfo) => {
    const push = { ref: 'refs/heads/feature/tests-only', before: SHA.prBase, after: SHA.testOnly, repository: { default_branch: 'main' }, head_commit: { message: 'test(instant-replay): measure the IR-18 popup after the page has loaded', author: { name: 'developer' } } };
    const gh = await githubEnv(testInfo, 'push-tests', 'push', push, 1003);
    const result = await runCli(['run', '--out', gh.dir], gh.env);
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain('Quality gate PASSED');
    const report = JSON.parse(await fs.readFile(path.join(gh.dir, 'report.json'), 'utf8'));
    expect(report.sections.changeImpact.compared.method).toBe('previous_push');
    expect(report.sections.changeImpact.classification.primary).toBe('test_only');
    expect(report.sections.execution.executed).toBe(0);
    expect(report.sections.gate.status).toBe('PASSED');
    testOnlyRun = { dir: gh.dir, report };
    // No pull request: no comment.
    expect((await github(request, '/__state')).comments).toHaveLength(1);
  });

  test('CI-E06: an unreachable QA Agent blocks the step with the reason; nothing is invented', async ({}, testInfo) => {
    const push = { ref: 'refs/heads/feature/offline', before: SHA.prBase, after: SHA.testOnly, repository: { default_branch: 'main' }, head_commit: { message: 'test: offline' } };
    const gh = await githubEnv(testInfo, 'offline', 'push', push, 1004);
    const result = await runCli(['run', '--out', gh.dir], { ...gh.env, BUGSNAP_QA_URL: 'http://localhost:5999' });
    expect(result.code, result.output).toBe(1);
    expect(result.output).toContain('could not be reached after 4 attempts');
    const error = JSON.parse(await fs.readFile(path.join(gh.dir, 'pipeline-error.json'), 'utf8'));
    expect(error).toMatchObject({ status: 'BLOCKED', stage: 'Trigger AI QA Agent' });
    expect(await exists(path.join(gh.dir, 'report.json'))).toBe(false);
    expect(await fs.readFile(gh.summary, 'utf8')).toContain('quality gate **BLOCKED**');
  });

  test('CI-E07: a running pipeline can be cancelled safely: BLOCKED, never passed', async ({ request }) => {
    const started = await (
      await request.post(`${CI_RUNNER_URL}/api/qa-agent/ci/pipelines`, { data: { headSha: SHA.prHead, trigger: 'manual', mode: 'full', branch: 'main', ai: false, idempotencyKey: 'test:ci-e07:cancel' } })
    ).json();
    const cancel = await request.post(`${CI_RUNNER_URL}/api/qa-agent/ci/pipelines/${started.id}/cancel`);
    expect(cancel.status()).toBe(200);
    const pipeline = await waitForPipeline(request, started.id);
    expect(pipeline.status).toBe('cancelled');
    expect(pipeline.gateStatus).toBe('BLOCKED');
    expect(pipeline.summary?.passed || 0).toBe(0);
    // A finished pipeline cannot be cancelled again.
    expect((await request.post(`${CI_RUNNER_URL}/api/qa-agent/ci/pipelines/${started.id}/cancel`)).status()).toBe(409);
  });

  test('CI-E08: the dashboard imports results from GitHub (token never sent to storage) and from a bundle, once', async ({ request }) => {
    test.skip(!prRun || !testOnlyRun, 'Needs the pipelines of CI-E03 and CI-E05.');
    // The pull request's workflow run and its artifact, as GitHub keeps them.
    await github(request, '/__runs', { id: 1001, branch: 'feature/commit-agent', artifact: { id: 11001, name: 'qa-agent-results', zipBase64: (await zipFolder(prRun.dir)).toString('base64') } });
    const sync = await request.post(`${CI_DASHBOARD_URL}/api/qa-agent/ci/sync`);
    expect(sync.status()).toBe(200);
    const outcome = await sync.json();
    // Run 900 carries only a partial bundle (CI-E03's "previous results"): reported, and the sync goes on.
    expect(outcome.errors).toEqual([expect.stringMatching(/^Workflow run 900: /)]);
    expect(outcome.imported).toHaveLength(1);

    const state = await github(request, '/__state');
    const storage = state.requests.filter((r) => r.path.startsWith('/storage/'));
    expect(storage.length).toBeGreaterThan(0);
    expect(storage.every((r) => r.host.startsWith('127.0.0.1') && r.auth === false)).toBe(true);
    expect(state.requests.filter((r) => r.path.startsWith('/repos/')).every((r) => r.auth)).toBe(true);

    // Imported as real runs with their results and evidence.
    const list = await (await request.get(`${CI_DASHBOARD_URL}/api/qa-agent/ci/pipelines`)).json();
    const imported = list.find((p) => p.idempotencyKey === `github:${FAKE_GITHUB_REPOSITORY}:1001:1`);
    expect(imported).toMatchObject({ origin: 'imported', gateStatus: 'FAILED', headSha: SHA.prHead });
    const pipeline = await (await request.get(`${CI_DASHBOARD_URL}/api/qa-agent/ci/pipelines/${imported.id}`)).json();
    expect(pipeline.runIds).toHaveLength(1);
    const run = await (await request.get(`${CI_DASHBOARD_URL}/api/qa-agent/runs/${pipeline.runIds[0]}`)).json();
    const failed = run.results.find((r) => r.caseKey === 'TC_QAMON_902');
    expect(failed.status).toBe('failed');
    const shot = failed.artifacts.findIndex((a) => a.name === 'screenshot');
    expect(shot).toBeGreaterThanOrEqual(0);
    const png = await request.get(`${CI_DASHBOARD_URL}/api/qa-agent/runs/${run.id}/results/${failed.id}/artifacts/${shot}`);
    expect(png.status()).toBe(200);
    expect((await png.body()).subarray(1, 4).toString()).toBe('PNG');
    expect(pipeline.defects[0]).toMatchObject({ caseKey: 'TC_QAMON_902', runId: run.id, resultId: failed.id });
    // Its report is rebuilt from the imported data.
    const report = await (await request.get(`${CI_DASHBOARD_URL}/api/qa-agent/ci/pipelines/${imported.id}/report`)).json();
    expect(report.sections.execution).toMatchObject({ passed: 2, failed: 1 });

    // Syncing again imports nothing twice.
    const again = await (await request.post(`${CI_DASHBOARD_URL}/api/qa-agent/ci/sync`)).json();
    expect(again.imported).toEqual([]);

    // A bundle posted directly (e.g. downloaded by hand) is imported once too.
    const bundle = JSON.parse(await fs.readFile(path.join(testOnlyRun.dir, 'bundle.json'), 'utf8'));
    const first = await request.post(`${CI_DASHBOARD_URL}/api/qa-agent/ci/import`, { data: bundle });
    expect(first.status()).toBe(201);
    const second = await request.post(`${CI_DASHBOARD_URL}/api/qa-agent/ci/import`, { data: bundle });
    expect(second.status()).toBe(200);
    expect((await second.json()).imported).toBe(false);
    const broken = await request.post(`${CI_DASHBOARD_URL}/api/qa-agent/ci/import`, { data: { ...bundle, format: 'x' } });
    expect(broken.status()).toBe(400);

    const dashboard = await (await request.get(`${CI_DASHBOARD_URL}/api/qa-agent/ci/dashboard`)).json();
    expect(dashboard.metrics).toMatchObject({ pipelines: 2, successful: 1, failed: 1, failedTests: 1 });
  });

  test('CI-E09: the dashboard CI/CD Automation pages show the imported pipelines, their results and downloads', async ({ page }) => {
    test.skip(!prRun || !testOnlyRun, 'Needs the pipelines of CI-E03 to CI-E08.');
    await page.goto('/qa-agent/ci');
    await expect(page.getByRole('heading', { level: 1, name: 'CI/CD Automation' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'CI/CD Automation' })).toHaveAttribute('aria-current', 'page');
    await expect(page.getByTestId('ci-stat-pipelines')).toHaveText('2');
    await expect(page.getByTestId('ci-stat-passed')).toHaveText('1');
    await expect(page.getByTestId('ci-stat-failed')).toHaveText('1');
    await expect(page.getByTestId('ci-commits-table')).toContainText('68bdc9d');
    await expect(page.getByTestId('ci-features-table')).toContainText('FEAT-901');
    await expect(page.getByTestId('ci-chart-trend')).toBeVisible();

    await page.getByRole('link', { name: 'Quality Gates' }).click();
    await expect(page.getByTestId('ci-gate-rules')).toContainText('Minimum execution coverage');
    await expect(page.getByTestId('ci-gate-results')).toContainText('Critical and smoke tests pass');

    await page.getByRole('link', { name: 'CI/CD Settings' }).click();
    await expect(page.getByTestId('ci-settings')).toContainText(FAKE_GITHUB_REPOSITORY);
    await expect(page.getByTestId('ci-settings')).not.toContainText('fake-github-token');
    await page.getByRole('button', { name: 'Sync from GitHub' }).click();
    await expect(page.getByTestId('ci-sync-result')).toContainText('0 imported');

    await page.getByRole('link', { name: 'Pipeline History' }).click();
    const history = page.getByTestId('ci-history-table');
    await expect(history.locator('tbody tr')).toHaveCount(2);
    await history.locator('tbody tr', { hasText: 'Pull request #42' }).getByRole('link').first().click();

    await expect(page.getByRole('heading', { level: 1, name: /^Pipeline CI-\d+/ })).toContainText('FAILED');
    await expect(page.getByTestId('ci-stages').locator('li')).toHaveCount(11);
    const results = page.getByTestId('ci-results-table');
    await expect(results.locator('tr', { hasText: 'TC_QAMON_902' })).toContainText('Failed');
    await expect(results.locator('tr', { hasText: 'TC_QAMON_901' })).toContainText('Passed');
    await expect(results.locator('tr', { hasText: 'TC_QAMON_903' })).toContainText('Not run');
    await expect(page.getByTestId('ci-failures')).toContainText('Product defect');
    await expect(page.getByTestId('ci-defects')).toContainText('Draft: waits for approval');
    await expect(page.getByTestId('ci-gate-table')).toContainText('Critical and smoke tests pass');
    await expect(page.getByTestId('ci-recommendation')).toContainText('NOT READY');

    const download = page.waitForEvent('download');
    await page.getByTestId('ci-downloads').getByRole('button', { name: 'PDF' }).click();
    expect((await download).suggestedFilename()).toMatch(/\.pdf$/);

    // The evidence: the imported run, with its screenshot.
    await results.locator('tr', { hasText: 'TC_QAMON_902' }).getByRole('link').click();
    await expect(page).toHaveURL(/\/qa-agent\/runs\//);
    await expect(page.getByRole('img').first()).toBeVisible();
  });

  test('CI-E10: a fully automatic push runs the tests the agent wrote, and the dashboard keeps them and files the bugs', async ({ request }, testInfo) => {
    test.skip(!prRun, 'Needs the catalog and the pull request pipeline of CI-E03.');
    // qa/quality-gates.json switches "autonomous" on; the runner has AI (the fake Gemini) and is a CI runner.
    const push = { ref: 'refs/heads/feature/fully-automatic', before: SHA.prBase, after: SHA.prHead, repository: { default_branch: 'main' }, head_commit: { message: 'feat(qa-agent): test each commit', author: { name: 'developer' } } };
    const gh = await githubEnv(testInfo, 'push-auto', 'push', push, 1010);
    const result = await runCli(['run', '--out', gh.dir], gh.env);
    await testInfo.attach('cli-output', { body: result.output });
    const report = JSON.parse(await fs.readFile(path.join(gh.dir, 'report.json'), 'utf8'));
    const bundle = JSON.parse(await fs.readFile(path.join(gh.dir, 'bundle.json'), 'utf8'));
    const s = report.sections;
    const sel = bundle.pipeline.selection;
    expect(sel.autonomous, JSON.stringify(sel.generated)).toMatchObject({ enabled: true });
    expect(s.testCases.autonomous.enabled).toBe(true);

    // The agent generated test cases, approved them itself and ran the automatable ones: labelled as unreviewed.
    expect(sel.generated.status, sel.generated.message).toBe('generated');
    expect(s.testCases.agentApproved).toBeGreaterThan(0);
    expect(sel.generated.testCases.every((c) => c.status === 'approved' && c.approvedBy === 'agent')).toBe(true);
    const agentRun = sel.selected.filter((c) => c.agentApproved);
    expect(agentRun.length).toBe(s.testCases.agentApprovedRun);
    expect(agentRun.length).toBeGreaterThan(0);
    const results = Object.fromEntries(s.results.map((r) => [r.caseKey, r.status]));
    for (const c of agentRun) expect(['PASSED', 'FAILED', 'SKIPPED', 'BLOCKED']).toContain(results[c.caseKey]);
    expect(s.assessment.risks.join(' ')).toMatch(/generated and approved by the agent, not reviewed by a person/);
    expect(await fs.readFile(gh.summary, 'utf8')).toContain('Fully automatic mode');
    expect(await exists(path.join(gh.dir, 'pending-test-cases.json'))).toBe(false);

    // Data-changing tests run too (the runner's database is thrown away): TC_QAMON_903 is no longer "Not run".
    expect(results.TC_QAMON_903).not.toBe('NOT_RUN');
    // The product defect found in TC_QAMON_902 is left for the dashboard to file (the runner's data is discarded).
    const defect = bundle.pipeline.defects.find((d) => d.caseKey === 'TC_QAMON_902');
    expect(defect).toMatchObject({ state: 'draft', autoCreate: true });
    // The agent's own test cases travel with the results, as a catalog.
    expect(bundle.generated.testCases.map((c) => c.caseKey).sort()).toEqual(sel.generated.testCases.map((c) => c.caseKey).sort());

    // The dashboard imports it from GitHub: the agent's tests get keys of its own, marked for review, and the bug is created.
    await github(request, '/__runs', { id: 1010, branch: 'feature/fully-automatic', artifact: { id: 11010, name: 'qa-agent-results', zipBase64: (await zipFolder(gh.dir)).toString('base64') } });
    const sync = await (await request.post(`${CI_DASHBOARD_URL}/api/qa-agent/ci/sync`)).json();
    expect(sync.imported, JSON.stringify(sync)).toHaveLength(1);
    const list = await (await request.get(`${CI_DASHBOARD_URL}/api/qa-agent/ci/pipelines`)).json();
    const imported = list.find((p) => p.idempotencyKey === `github:${FAKE_GITHUB_REPOSITORY}:1010:1`);
    const pipeline = await (await request.get(`${CI_DASHBOARD_URL}/api/qa-agent/ci/pipelines/${imported.id}`)).json();
    // TC_QAMON_902 comes from this spec's hand-made catalog, which only the runner has: no bug, and the reason.
    expect(pipeline.defects.find((d) => d.caseKey === 'TC_QAMON_902')).toMatchObject({ state: 'draft', note: expect.stringContaining("not in this dashboard's database") });
    // A defect found by one of the agent's own tests: the dashboard now has that test case, and files the bug.
    const localKeysAll = pipeline.selection.generated.testCases.map((c) => c.caseKey);
    const created = pipeline.defects.find((d) => localKeysAll.includes(d.caseKey));
    expect(created, JSON.stringify(pipeline.defects)).toMatchObject({ state: 'created', autoCreate: true });
    expect(created.relatedBug).toBeTruthy();
    const bug = await request.get(`${CI_DASHBOARD_URL}/api/captures/${created.relatedBug}`);
    expect(bug.status()).toBe(200);

    const localKeys = pipeline.selection.generated.testCases.map((c) => c.caseKey);
    expect(localKeys.length).toBe(sel.generated.testCases.length);
    const cases = await (await request.get(`${CI_DASHBOARD_URL}/api/qa-agent/test-cases?status=approved`)).json();
    const items = Array.isArray(cases) ? cases : cases.items || cases.testCases;
    for (const key of localKeys) {
      const c = items.find((x) => x.caseKey === key);
      expect(c, key).toMatchObject({ approvedBy: 'agent', requiresReview: true, source: 'ai' });
    }
    const run = await (await request.get(`${CI_DASHBOARD_URL}/api/qa-agent/runs/${pipeline.runIds[0]}`)).json();
    for (const c of agentRun.filter((x) => results[x.caseKey] !== 'NOT_RUN')) {
      const local = run.results.find((r) => localKeys.includes(r.caseKey) && r.title === c.title);
      expect(local, c.title).toBeTruthy();
      expect(local.testCaseId).toBeTruthy();
    }
  });
});
