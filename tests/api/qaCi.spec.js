// AI QA Agent CI/CD endpoints on a normal (non-runner) backend: settings, dashboard, catalog export,
// refusals, validation, and the five report formats of a real (test-only, so no test run) pipeline.
// The full GitHub Actions simulation with real runs is in tests/ci.
import { execFileSync } from 'node:child_process';
import { test, expect } from '@playwright/test';

const TEST_ONLY = 'e2012fc51c7e96a4945ba3b07d5ab8e167939459'; // changes only tests/e2e/instantReplay.spec.js
const PARENT = '9882ff5ce3ecaed9592d8117abf6b95589b19526';
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';

const inHistory = (sha) => {
  try {
    execFileSync('git', ['cat-file', '-e', `${sha}^{commit}`], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};

test.describe('QA Agent CI/CD API', () => {
  test('CI-A01: settings and dashboard describe the setup without secrets', async ({ request }) => {
    const settings = await (await request.get('/api/qa-agent/ci/settings')).json();
    expect(settings).toMatchObject({ enabled: true, runner: false, gatesFile: 'qa/quality-gates.json', catalogFile: 'qa/catalog.json', workflowFile: '.github/workflows/qa-agent.yml' });
    expect(settings.github).toMatchObject({ syncConfigured: false, workflow: 'qa-agent.yml' });
    expect(settings.gates.errors).toEqual([]);
    expect(settings.gates.config.rules.minExecutionCoverage).toBe(90);
    expect(JSON.stringify(settings)).not.toMatch(/token|fake-test-key/i);

    const dashboard = await (await request.get('/api/qa-agent/ci/dashboard')).json();
    expect(dashboard.metrics).toHaveProperty('pipelines');
    expect(dashboard.metrics).toHaveProperty('automationCoverage');
    expect(Array.isArray(dashboard.trend)).toBe(true);
  });

  test('CI-A02: the catalog is exported as a file; importing one is refused outside a CI runner', async ({ request }) => {
    const file = await request.get('/api/qa-agent/ci/catalog');
    expect(file.status()).toBe(200);
    expect(file.headers()['content-disposition']).toContain('catalog.json');
    const catalog = JSON.parse(await file.text());
    expect(catalog).toMatchObject({ format: 'bugsnap-qa-catalog', version: 1 });
    expect(catalog.testCases.every((c) => !('code' in (c.automation || {})))).toBe(true);
    expect(catalog.testCases.every((c) => catalog.features.some((f) => f.id === c.featureId))).toBe(true);
    // Other API tests approve test cases in parallel: the preview's numbers are checked for shape only.
    const preview = await (await request.get('/api/qa-agent/ci/catalog/preview')).json();
    expect(preview).toMatchObject({ testCases: expect.any(Number), features: expect.any(Number), automated: expect.any(Number), excluded: expect.any(Array) });
    expect(preview.automated).toBeLessThanOrEqual(preview.testCases);

    const refused = await request.post('/api/qa-agent/ci/catalog/import', { data: catalog });
    expect(refused.status()).toBe(409);
    expect((await refused.json()).error.code).toBe('CATALOG_IMPORT_REFUSED');
    const sync = await request.post('/api/qa-agent/ci/sync');
    expect(sync.status()).toBe(409);
    expect((await sync.json()).error.code).toBe('CI_SYNC_NOT_CONFIGURED');
  });

  test('CI-A03: invalid requests, IDs and bundles are rejected; large bundles reach validation', async ({ request }) => {
    for (const data of [{}, { headSha: 'HEAD', trigger: 'push', mode: 'impacted' }, { headSha: TEST_ONLY, trigger: 'deploy', mode: 'impacted' }, { headSha: TEST_ONLY, trigger: 'push', mode: 'impacted', branch: '../../etc' }, { headSha: TEST_ONLY, trigger: 'push', mode: 'impacted', gates: 'off' }]) {
      const response = await request.post('/api/qa-agent/ci/pipelines', { data });
      expect(response.status(), JSON.stringify(data)).toBe(400);
    }
    expect((await request.get('/api/qa-agent/ci/pipelines/not-an-id')).status()).toBe(400);
    expect((await request.get(`/api/qa-agent/ci/pipelines/${UNKNOWN_ID}`)).status()).toBe(404);
    expect((await request.post(`/api/qa-agent/ci/pipelines/${UNKNOWN_ID}/cancel`)).status()).toBe(404);
    // 2 MB: above the API's usual 1 MB limit, accepted by the import route, then refused as not a bundle.
    const big = await request.post('/api/qa-agent/ci/import', { data: { format: 'nope', padding: 'x'.repeat(2 * 1024 * 1024) } });
    expect(big.status()).toBe(400);
  });

  test('CI-A04: a pipeline for a test-only change runs no test, passes, and exports every report format', async ({ request }) => {
    test.skip(!inHistory(TEST_ONLY) || !inHistory(PARENT), 'Needs the full git history (fetch-depth: 0).');
    test.setTimeout(120_000);
    const started = await request.post('/api/qa-agent/ci/pipelines', {
      data: { headSha: TEST_ONLY, baseSha: PARENT, trigger: 'push', mode: 'impacted', branch: 'feature/api-test', ai: false, commit: { message: 'test(instant-replay): measure', author: 'API test' } },
    });
    expect(started.status()).toBe(202);
    const { id, pipelineKey } = await started.json();
    let pipeline;
    await expect
      .poll(async () => {
        pipeline = await (await request.get(`/api/qa-agent/ci/pipelines/${id}`)).json();
        return pipeline.status;
      }, { timeout: 90_000 })
      .toBe('completed');
    expect(pipeline).toMatchObject({ pipelineKey, gateStatus: 'PASSED', runIds: [] });
    expect(pipeline.change.classification.primary).toBe('test_only');
    expect(pipeline.stages.find((s) => s.id === 'execute').status).toBe('skipped');
    expect(pipeline.audit.map((a) => a.action)).toContain('received');

    const html = await request.get(`/api/qa-agent/ci/pipelines/${id}/report.html`);
    expect(html.headers()['content-type']).toContain('text/html');
    expect(html.headers()['content-security-policy']).toContain('sandbox');
    expect(await html.text()).toContain(pipelineKey);
    const pdf = await request.get(`/api/qa-agent/ci/pipelines/${id}/report.pdf`);
    expect((await pdf.body()).subarray(0, 5).toString()).toBe('%PDF-');
    const xlsx = await request.get(`/api/qa-agent/ci/pipelines/${id}/report.xlsx`);
    expect((await xlsx.body()).subarray(0, 2).toString()).toBe('PK');
    const junit = await request.get(`/api/qa-agent/ci/pipelines/${id}/report.junit`);
    expect(await junit.text()).toContain('<testsuites');
    const json = await (await request.get(`/api/qa-agent/ci/pipelines/${id}/report`)).json();
    expect(Object.keys(json.sections)).toEqual(expect.arrayContaining(['build', 'changeImpact', 'testCases', 'execution', 'results', 'failures', 'defects', 'regression', 'gate', 'recommendations', 'assessment']));
    expect((await request.get(`/api/qa-agent/ci/pipelines/${id}/report.docx`)).status()).toBe(400);

    // Finished: cannot be cancelled; listed with its summary.
    expect((await request.post(`/api/qa-agent/ci/pipelines/${id}/cancel`)).status()).toBe(409);
    const list = await (await request.get('/api/qa-agent/ci/pipelines?branch=feature/api-test')).json();
    expect(list.map((p) => p.id)).toContain(id);
  });
});
