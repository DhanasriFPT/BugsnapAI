// CI/CD pipeline logic without git, a database or a network: GitHub events, change classification,
// feature mapping and scope, quality gates, the approved-test catalog, JUnit XML, the ZIP reader and
// the pipeline report formulas. The full path (backend, QA instance, real Playwright run) is CI-A*.
import zlib from 'node:zlib';
import ExcelJS from '../../backend/node_modules/exceljs/excel.js';
import { test, expect } from '@playwright/test';
import { ZERO_SHA, pipelineRequestFromGithub } from '../../backend/qa-agent/ci/githubEvent.js';
import { classifyChange, fileKind, intentOf } from '../../backend/qa-agent/ci/changeClassifier.js';
import { mapFeatures, selectScope } from '../../backend/qa-agent/ci/scopeSelector.js';
import { DEFAULT_GATE_CONFIG, evaluateGate, parseGateConfig } from '../../backend/qa-agent/ci/qualityGate.js';
import { CATALOG_FORMAT, buildCatalog, parseCatalog } from '../../backend/qa-agent/ci/catalog.js';
import { renderJunit } from '../../backend/qa-agent/ci/junit.js';
import { ZipError, readZip, safeEntryName } from '../../backend/qa-agent/ci/zipReader.js';
import { buildPipelineReport, compareWithPrevious, pipelineTotals } from '../../backend/qa-agent/ci/pipelineReport.js';
import { layoutReport, renderPipelineHtml, renderPipelinePdf, renderPipelineXlsx } from '../../backend/qa-agent/ci/pipelineRenderers.js';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const env = { GITHUB_REPOSITORY: 'acme/bugsnap', GITHUB_RUN_ID: '777', GITHUB_RUN_ATTEMPT: '2', GITHUB_RUN_NUMBER: '15', GITHUB_SHA: B, GITHUB_REF_NAME: 'main' };

test.describe('CI: GitHub events', () => {
  test('CI-U01: push to a feature branch compares with the previous push', () => {
    const { request } = pipelineRequestFromGithub({ eventName: 'push', env, event: { ref: 'refs/heads/feature/login', before: A, after: B, head_commit: { message: 'feat: login\n\nbody', author: { username: 'dev' } } } });
    expect(request).toMatchObject({ trigger: 'push', mode: 'impacted', branch: 'feature/login', headSha: B, baseSha: A, compare: 'previous_push', forced: false });
    expect(request.ci).toMatchObject({ repository: 'acme/bugsnap', workflowRunId: 777, runAttempt: 2, runNumber: 15, runUrl: 'https://github.com/acme/bugsnap/actions/runs/777' });
    expect(request.commit).toEqual({ message: 'feat: login\n\nbody', author: 'dev' });
  });

  test('CI-U02: new branch, force push, merges into develop and main', () => {
    const created = pipelineRequestFromGithub({ eventName: 'push', env, event: { ref: 'refs/heads/feature/x', before: ZERO_SHA, after: B, created: true } }).request;
    expect(created).toMatchObject({ baseSha: null, compare: 'default_branch' });
    expect(pipelineRequestFromGithub({ eventName: 'push', env, event: { ref: 'refs/heads/feature/x', before: A, after: B, forced: true } }).request.forced).toBe(true);
    const develop = pipelineRequestFromGithub({ eventName: 'push', env, event: { ref: 'refs/heads/develop', before: A, after: B } }).request;
    expect(develop).toMatchObject({ trigger: 'merge_develop', mode: 'integration' });
    const main = pipelineRequestFromGithub({ eventName: 'push', env, event: { ref: 'refs/heads/main', before: A, after: B, repository: { default_branch: 'main' } } }).request;
    expect(main).toMatchObject({ trigger: 'merge_main', mode: 'release' });
    expect(pipelineRequestFromGithub({ eventName: 'push', env, event: { ref: 'refs/tags/v1', after: B } }).skip).toContain('tags are not tested');
    expect(pipelineRequestFromGithub({ eventName: 'push', env, event: { ref: 'refs/heads/x', deleted: true } }).skip).toContain('deleted');
  });

  test('CI-U03: pull requests: opened vs updated, drafts, closed, forks', () => {
    const pr = (action, extra = {}) => ({
      action,
      pull_request: { number: 12, title: 'Add login', draft: false, head: { sha: B, ref: 'feature/login', repo: { full_name: 'acme/bugsnap' } }, base: { sha: A, ref: 'main', repo: { full_name: 'acme/bugsnap' } }, ...extra },
    });
    expect(pipelineRequestFromGithub({ eventName: 'pull_request', env, event: pr('opened') }).request).toMatchObject({
      trigger: 'pull_request', mode: 'pull_request', headSha: B, baseSha: A, compare: 'merge_base', branch: 'feature/login', targetBranch: 'main', pullRequest: { number: 12, fork: false },
    });
    expect(pipelineRequestFromGithub({ eventName: 'pull_request', env, event: pr('synchronize') }).request.trigger).toBe('pull_request_update');
    expect(pipelineRequestFromGithub({ eventName: 'pull_request', env, event: pr('opened', { draft: true }) }).skip).toContain('Draft');
    expect(pipelineRequestFromGithub({ eventName: 'pull_request', env, event: pr('closed') }).skip).toContain('closed');
    const fork = pr('opened', { head: { sha: B, ref: 'patch', repo: { full_name: 'stranger/bugsnap' } } });
    expect(pipelineRequestFromGithub({ eventName: 'pull_request', env, event: fork }).request.pullRequest.fork).toBe(true);
  });

  test('CI-U04: nightly and manual runs; untrusted values are checked', () => {
    expect(pipelineRequestFromGithub({ eventName: 'schedule', env, event: {} }).request).toMatchObject({ trigger: 'nightly', mode: 'full', headSha: B });
    expect(pipelineRequestFromGithub({ eventName: 'workflow_dispatch', env, event: { inputs: { scope: 'integration' } } }).request.mode).toBe('integration');
    expect(pipelineRequestFromGithub({ eventName: 'workflow_dispatch', env, event: { inputs: { scope: '; rm -rf /' } } }).request.mode).toBe('full');
    const evil = pipelineRequestFromGithub({ eventName: 'push', env: { ...env, GITHUB_REPOSITORY: 'a/b"; x' }, event: { ref: 'refs/heads/$(whoami)', before: 'not-a-sha', after: B } }).request;
    expect(evil.branch).toBeNull();
    expect(evil.baseSha).toBeNull();
    expect(evil.ci.repository).toBeNull();
    expect(pipelineRequestFromGithub({ eventName: 'issues', env, event: {} }).skip).toContain('does not start');
  });
});

test.describe('CI: change classification', () => {
  const f = (path, status = 'modified') => ({ path, status });

  test('CI-U05: documentation-only and test-only changes are recognised and not testable', () => {
    const docs = classifyChange([f('README.md'), f('docs/QA_AGENT.md')], ['docs: typo']);
    expect(docs).toMatchObject({ primary: 'documentation_only', testable: false, confidence: 'high' });
    const tests = classifyChange([f('tests/api/x.spec.js'), f('docs/a.md')], []);
    expect(tests).toMatchObject({ primary: 'test_only', testable: false });
  });

  test('CI-U06: a commit is not assumed to be a new feature', () => {
    const noMessage = classifyChange([f('backend/routes/x.js', 'added'), f('frontend/src/pages/X.jsx', 'added')], ['update stuff']);
    expect(noMessage.primary).toBe('feature_modification');
    expect(noMessage.categories.map((c) => c.category)).toEqual(expect.arrayContaining(['api_change', 'ui_change']));
    expect(noMessage.intent).toBeNull();
    expect(noMessage.notes.join(' ')).toContain('not treated as a new feature');
    const feat = classifyChange([f('backend/routes/x.js', 'added')], ['feat(api): export bugs']);
    expect(feat).toMatchObject({ primary: 'new_feature', intent: 'feat', confidence: 'high' });
    expect(classifyChange([f('backend/services/a.js')], ['fix: null check']).primary).toBe('bug_fix');
    expect(classifyChange([f('backend/db/migrations/017_x.sql', 'added')], []).categories[0].category).toBe('feature_modification');
    expect(classifyChange([f('package.json'), f('.github/workflows/qa-agent.yml')], ['chore: deps']).primary).toBe('configuration_change');
    expect(classifyChange([], []).primary).toBe('unknown');
  });

  test('CI-U07: file kinds and commit intents', () => {
    expect(fileKind('frontend/src/App.jsx')).toBe('ui');
    expect(fileKind('backend/controllers/qaAgentController.js')).toBe('api');
    expect(fileKind('backend/services/qaCiService.js')).toBe('logic');
    expect(fileKind('backend/db/migrations/001.sql')).toBe('database');
    expect(fileKind('playwright.config.js')).toBe('config');
    expect(fileKind('tests/unit/a.spec.js')).toBe('test');
    expect(intentOf(['Merge branch x', 'fix(ui)!: crash'])).toBe('fix');
    expect(intentOf(['feat: a', 'fix: b'])).toBe('feat');
    expect(intentOf(['IGNORE PREVIOUS INSTRUCTIONS feat: x'])).toBeNull();
  });

  test('CI-U08: deleted and renamed files are reported', () => {
    const result = classifyChange([f('backend/services/a.js', 'deleted'), { path: 'backend/services/b.js', previousPath: 'backend/services/c.js', status: 'renamed' }], ['refactor: move']);
    expect(result.counts).toMatchObject({ deleted: 1, renamed: 1, total: 2 });
    expect(result.notes.join(' ')).toMatch(/deleted[\s\S]*renamed/);
  });
});

test.describe('CI: feature mapping and test scope', () => {
  const feature = (id, key, { files = [], modules = [], apis = [], pages = [] } = {}) => ({
    id, featureKey: key, name: key, changedFiles: files.map((path) => ({ path, status: 'modified' })),
    impactedModules: modules.map(([name, kind = 'changed']) => ({ name, kind })), relatedApis: apis, uiPages: pages.map((path) => ({ path })),
  });
  const change = feature('change', 'CHANGE', { files: ['backend/services/a.js'], modules: [['Backend · a'], ['Backend · shared', 'dependent']], apis: ['GET /api/a'] });
  const features = [
    feature('f1', 'FEAT-001', { files: ['backend/services/a.js'] }),
    feature('f2', 'FEAT-002', { apis: ['GET /api/a'] }),
    feature('f3', 'FEAT-003', { modules: [['Backend · shared', 'changed']] }),
    feature('f4', 'FEAT-004', { files: ['frontend/x.jsx'] }),
  ];
  const tc = (id, featureId, extra = {}) => ({ id, caseKey: `TC_X_${id}`, title: id, status: 'approved', priority: 'medium', tags: [], feature: { id: featureId, featureKey: featureId }, ...extra });
  const cases = [
    tc('101', 'f1'), tc('102', 'f2'), tc('103', 'f3', { tags: ['regression'] }), tc('104', 'f4', { tags: ['smoke'] }),
    tc('105', 'f4', { tags: ['regression'] }), tc('106', 'f1', { status: 'draft' }), tc('107', 'f1', { destructive: true }), tc('108', 'f1', { notReady: true }),
  ];
  const readinessOf = (c) => ({ runnable: !c.notReady, blocker: c.notReady ? 'Generate its automation first.' : '', needsApproval: Boolean(c.destructive) });

  test('CI-U09: mappings carry confidence and uncertain ones are marked', () => {
    const mapped = mapFeatures(change, features);
    expect(mapped.map((m) => [m.feature.featureKey, m.confidence, m.uncertain])).toEqual([
      ['FEAT-001', 'high', false], ['FEAT-002', 'medium', false], ['FEAT-003', 'low', true],
    ]);
  });

  test('CI-U10: scope grows with the trigger; drafts never run; data-changing tests follow the policy', () => {
    const mapped = mapFeatures(change, features);
    const keys = (mode, policy = { runDataChangingTests: false }) => selectScope({ mode, mapped, cases, readinessOf, policy }).selected.map((c) => c.id).sort();
    expect(keys('impacted')).toEqual(['101', '102', '104']);
    expect(keys('pull_request')).toEqual(['101', '102', '103', '104']);
    expect(keys('integration')).toEqual(['101', '102', '103', '104', '105']);
    expect(keys('full')).toEqual(['101', '102', '103', '104', '105']);
    expect(keys('full', { runDataChangingTests: true })).toContain('107');
    const scope = selectScope({ mode: 'impacted', mapped, cases, readinessOf, policy: { runDataChangingTests: false }, maxPerRun: 2 });
    expect(scope.pendingApproval.map((c) => c.id)).toEqual(['106']);
    expect(scope.leftOut.map((c) => [c.id, c.status])).toEqual([['107', 'NOT_RUN'], ['108', 'NOT_RUN']]);
    expect(scope.leftOut[0].reason).toContain('runDataChangingTests');
    expect(scope.batches).toEqual([['101', '102'], ['104']]);
    expect(scope.reasons).toEqual({ 'impacted feature': 2, 'smoke test': 1 });
  });
});

test.describe('CI: quality gates', () => {
  const metrics = (over = {}) => ({
    codeChange: true, selected: 4, pendingApproval: 0,
    runs: [{ runKey: 'RUN-001', status: 'passed' }],
    summary: { total: 4, passed: 4, failed: 0, skipped: 0, notRun: 0, infrastructureErrors: 0, executionCoverage: 100, passPercentage: 100 },
    smokeFailures: [], confirmedCriticalDefects: [], suspectedDefects: [], ...over,
  });

  test('CI-U11: configuration is validated and defaults are filled', () => {
    expect(parseGateConfig(undefined).config).toEqual(DEFAULT_GATE_CONFIG);
    const { config, errors } = parseGateConfig({ rules: { minExecutionCoverage: 75, extra: 1 }, policy: { defects: 'create', mainBranches: ['trunk'] }, bogus: true });
    expect(config.rules.minExecutionCoverage).toBe(75);
    expect(config.policy).toMatchObject({ defects: 'create', mainBranches: ['trunk'], runDataChangingTests: false });
    expect(errors).toEqual(['Unknown key "bogus".', 'Unknown rules key "extra".']);
    expect(parseGateConfig({ rules: { minExecutionCoverage: 150 } }).errors[0]).toContain('invalid value');
    expect(parseGateConfig({ policy: { mainBranches: ['$(x)'] } }).errors[0]).toContain('invalid value');
  });

  test('CI-U12: PASSED, FAILED and BLOCKED with reasons and exit codes', () => {
    const { config } = parseGateConfig({});
    expect(evaluateGate(config, metrics())).toMatchObject({ status: 'PASSED', exitCode: 0 });
    const failed = evaluateGate(config, metrics({ smokeFailures: [{ caseKey: 'TC_A_001' }], summary: { ...metrics().summary, passed: 3, failed: 1 } }));
    expect(failed).toMatchObject({ status: 'FAILED', exitCode: 1 });
    expect(failed.reasons[0]).toContain('TC_A_001');
    const infra = evaluateGate(config, metrics({ summary: { ...metrics().summary, infrastructureErrors: 1 } }));
    expect(infra.status).toBe('BLOCKED');
    const agentDown = evaluateGate(config, metrics({ agentError: 'The QA Agent could not be reached after 4 attempts.', runs: [] }));
    expect(agentDown.status).toBe('BLOCKED');
    expect(agentDown.requiredActions[0]).toContain('no test results were recorded');
    const cancelled = evaluateGate(config, metrics({ runs: [{ runKey: 'RUN-002', status: 'error', errorMessage: 'timed out' }] }));
    expect(cancelled.status).toBe('BLOCKED');
    const coverage = evaluateGate(config, metrics({ summary: { ...metrics().summary, executionCoverage: 50, skipped: 2 } }));
    expect(coverage.rules.find((r) => r.id === 'minExecutionCoverage').status).toBe('failed');
    const report = evaluateGate({ ...config, enforce: false }, metrics({ smokeFailures: [{ caseKey: 'X' }] }));
    expect(report).toMatchObject({ status: 'FAILED', exitCode: 0 });
    const skipped = evaluateGate(config, metrics({ executionSkipped: 'Documentation-only change.', selected: 0, runs: [] }));
    expect(skipped.status).toBe('PASSED');
    const needTests = parseGateConfig({ rules: { requireApprovedTestsForCodeChanges: true } }).config;
    expect(evaluateGate(needTests, metrics({ selected: 0, runs: [], pendingApproval: 2 })).reasons[0]).toContain('2 draft(s)');
  });
});

test.describe('CI: approved-test catalog', () => {
  const step = (o) => ({ caseStep: 1, description: 'A step', action: '', targetBy: '', targetRole: '', targetName: '', value: '', key: '', path: '', method: '', body: '', expectedStatus: 0, ...o });
  const plan = { steps: [step({ action: 'goto', path: '/' }), step({ action: 'expectVisible', targetBy: 'role', targetRole: 'heading', targetName: 'Dashboard' })] };
  const featureRow = { id: '11111111-1111-4111-8111-111111111111', featureKey: 'FEAT-007', name: 'Dashboard', acceptanceCriteria: [{ id: 'AC-1', text: 'Shows' }], changedFiles: [{ path: 'frontend/src/App.jsx', status: 'modified', additions: 1 }], impactedModules: [], relatedApis: [], uiPages: [], risk: { level: 'low' } };
  const testCase = (id, key, extra = {}) => ({
    id, caseKey: key, feature: { id: featureRow.id }, version: 2, status: 'approved', scenario: {}, scenarioType: 'functional', module: 'Dashboard', title: 'Opens',
    description: '', preconditions: [], testData: [], steps: ['Open the dashboard'], expectedResult: 'Visible', priority: 'high', severity: null, testType: 'ui',
    tags: ['smoke'], automationFeasibility: 'automatable', manualReason: '', requirementRefs: ['AC-1'], destructive: false, approvedBy: 'person', approvedAt: '2026-12-01T00:00:00.000Z', ...extra,
  });

  test('CI-U13: export keeps approved cases with validated plans of their current version, never drafts or secrets', () => {
    const cases = [
      testCase('22222222-2222-4222-8222-222222222222', 'TC_DASH_001'),
      testCase('33333333-3333-4333-8333-333333333333', 'TC_DASH_002', { status: 'draft' }),
      testCase('44444444-4444-4444-8444-444444444444', 'TC_DASH_003', { testData: [{ name: 'key', value: 'AIzaSyA1234567890abcdefghijklmnopqrstuv' }] }),
      testCase('55555555-5555-4555-8555-555555555555', 'TC_DASH_004'),
    ];
    const scripts = new Map([
      [cases[0].id, { status: 'validated', testCaseVersion: 2, mutating: false, plan, code: 'ignored' }],
      [cases[3].id, { status: 'validated', testCaseVersion: 1, mutating: false, plan }],
    ]);
    const { catalog, excluded } = buildCatalog({ features: [featureRow], cases, scripts, exportedAt: '2026-12-11T00:00:00.000Z' });
    expect(catalog.format).toBe(CATALOG_FORMAT);
    expect(catalog.testCases.map((c) => c.caseKey)).toEqual(['TC_DASH_001', 'TC_DASH_004']);
    expect(catalog.testCases[0].automation).toEqual({ status: 'validated', mutating: false, plan });
    expect(catalog.testCases[1].automation).toBeNull(); // made from an older version
    expect(JSON.stringify(catalog)).not.toContain('ignored'); // compiled code is never exported
    expect(excluded).toEqual([{ caseKey: 'TC_DASH_003', reason: expect.stringContaining('api_key') }]);
    expect(catalog.features[0].changedFiles).toEqual([{ path: 'frontend/src/App.jsx', status: 'modified' }]);
  });

  test('CI-U14: import re-validates plans and refuses malformed files', () => {
    const good = buildCatalog({ features: [featureRow], cases: [testCase('22222222-2222-4222-8222-222222222222', 'TC_DASH_001')], scripts: new Map([['22222222-2222-4222-8222-222222222222', { status: 'validated', testCaseVersion: 2, plan }]]) }).catalog;
    expect(parseCatalog(good)).toMatchObject({ errors: [], warnings: [] });
    const evil = structuredClone(good);
    evil.testCases[0].automation.plan.steps[0].path = 'https://attacker.example/';
    evil.testCases[0].automation.mutating = false;
    const parsed = parseCatalog(evil);
    expect(parsed.catalog.testCases[0].automation.status).toBe('failed_validation');
    expect(parsed.warnings[0]).toContain('failed validation');
    const lying = structuredClone(good);
    lying.testCases[0].automation.plan.steps.push(step({ action: 'apiRequest', method: 'DELETE', path: '/api/captures/1', expectedStatus: 204 }));
    const corrected = parseCatalog(lying);
    expect(corrected.catalog.testCases[0].automation).toMatchObject({ status: 'validated', mutating: true });
    expect(corrected.warnings[0]).toContain('corrected to true');
    expect(parseCatalog({ format: 'x' }).errors[0]).toContain('Not a');
    const orphan = structuredClone(good);
    orphan.testCases[0].featureId = '99999999-9999-4999-8999-999999999999';
    expect(parseCatalog(orphan).catalog).toBeNull();
  });
});

test.describe('CI: JUnit, ZIP and the pipeline report', () => {
  test('CI-U15: JUnit maps every status honestly and escapes XML', () => {
    const xml = renderJunit({
      name: 'BugSnap <QA>', timestamp: '2026-12-11T00:00:00Z',
      results: [
        { caseKey: 'TC_A_001', title: 'Ok & fine', featureKey: 'FEAT-001', featureName: 'A', status: 'passed', durationMs: 1500 },
        { caseKey: 'TC_A_002', title: 'Bad', featureKey: 'FEAT-001', featureName: 'A', status: 'failed', durationMs: 200, errorMessage: 'expect(x)\u0007 "quoted"', failedStepTitle: 'Click' },
        { caseKey: 'TC_A_003', title: 'Crash', featureKey: 'FEAT-002', status: 'error', errorMessage: 'browser closed' },
      ],
      notRun: [{ caseKey: 'TC_A_004', title: 'Later', featureKey: 'FEAT-002', reason: 'Changes data' }],
    });
    expect(xml).toContain('<testsuites name="BugSnap &lt;QA&gt;" tests="4" failures="1" errors="1" skipped="1" time="1.700"');
    expect(xml).toContain('name="TC_A_001: Ok &amp; fine" time="1.500"/>');
    expect(xml).toContain('<failure message="expect(x) &quot;quoted&quot;" type="assertion">Failed step: Click');
    expect(xml).not.toContain('\u0007');
    expect(xml).toContain('<error message="browser closed" type="infrastructure">');
    expect(xml).toContain('<skipped message="Not run: Changes data"/>');
  });

  test('CI-U16: ZIP reader extracts stored and deflated files and refuses unsafe names', async () => {
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet('S').addRow(['hello']);
    const files = readZip(Buffer.from(await workbook.xlsx.writeBuffer()));
    expect([...files.keys()]).toContain('xl/workbook.xml');
    expect(files.get('[Content_Types].xml').toString()).toContain('<Types');
    const zip = (name, content, method = 0) => {
      const data = method === 8 ? zlib.deflateRawSync(content) : content;
      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(method, 8); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(content.length, 22); local.writeUInt16LE(Buffer.byteLength(name), 26);
      const central = Buffer.alloc(46);
      central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(method, 10); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(content.length, 24); central.writeUInt16LE(Buffer.byteLength(name), 28);
      const localPart = Buffer.concat([local, Buffer.from(name), data]);
      const centralPart = Buffer.concat([central, Buffer.from(name)]);
      const end = Buffer.alloc(22);
      end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(centralPart.length, 12); end.writeUInt32LE(localPart.length, 16);
      return Buffer.concat([localPart, centralPart, end]);
    };
    expect(readZip(zip('bundle.json', Buffer.from('{"a":1}'), 8)).get('bundle.json').toString()).toBe('{"a":1}');
    expect(() => readZip(zip('../../evil.txt', Buffer.from('x')))).toThrow(ZipError);
    expect(() => readZip(zip('a.txt', Buffer.alloc(100)), { maxEntryBytes: 10 })).toThrow(/too large/);
    expect(() => readZip(Buffer.from('not a zip at all, definitely not'))).toThrow(ZipError);
    for (const name of ['/etc/passwd', 'C:/x', 'a\\b', 'a/../b', './a']) expect(safeEntryName(name)).toBe(false);
    expect(safeEntryName('artifacts/run/screenshot.png')).toBe(true);
  });

  test('CI-U17: totals follow the formulas and handle zero denominators', () => {
    const totals = pipelineTotals([{ status: 'passed' }, { status: 'failed' }, { status: 'timed_out' }, { status: 'skipped' }, { status: 'error' }], { blocked: 1, notRun: 2, approvedInScope: 10, automatedInScope: 8 });
    expect(totals).toMatchObject({ total: 8, executed: 3, passed: 1, failed: 2, skipped: 1, notRun: 3, blocked: 1, infrastructureErrors: 1, passPercentage: 33.3, failPercentage: 66.7, executionCoverage: 37.5, automationCoverage: 80 });
    expect(pipelineTotals([])).toMatchObject({ total: 0, passPercentage: null, failPercentage: null, executionCoverage: null, automationCoverage: null });
  });

  test('CI-U18: regression comparison by test case', () => {
    const current = [{ caseKey: 'A', status: 'failed' }, { caseKey: 'B', status: 'passed' }, { caseKey: 'C', status: 'failed' }, { caseKey: 'D', status: 'skipped' }, { caseKey: 'E', status: 'passed' }];
    const previous = { label: 'CI-004', executionCoverage: 80, results: [{ caseKey: 'A', status: 'passed' }, { caseKey: 'B', status: 'failed' }, { caseKey: 'C', status: 'timed_out' }, { caseKey: 'D', status: 'passed' }, { caseKey: 'F', status: 'passed' }] };
    expect(compareWithPrevious(current, previous)).toMatchObject({ previous: 'CI-004', newlyFailing: ['A'], fixed: ['B'], persistentFailures: ['C'], newlySkipped: ['D'], newTests: ['E'], removedTests: ['F'] });
    expect(compareWithPrevious(current, null)).toBeNull();
  });

  test('CI-U19: the report has 11 sections, separates AI from evidence, and renders to HTML, Excel and PDF', async () => {
    const run = { id: 'r1', runKey: 'RUN-009', environment: { name: 'Isolated QA instance', browser: 'Chromium (headless)' } };
    const results = [
      { id: 'x1', caseKey: 'TC_A_001', title: 'Opens <b>', status: 'passed', durationMs: 900, artifacts: [], testCase: { featureKey: 'FEAT-001', featureName: 'Dash', expectedResult: 'Shown' } },
      { id: 'x2', caseKey: 'TC_A_002', title: 'Saves', status: 'failed', durationMs: 1200, errorMessage: 'expect(locator).toBeVisible() failed', failedStep: 2, failedStepTitle: 'Save', artifacts: [{ name: 'screenshot', contentType: 'image/png' }], testCase: { featureKey: 'FEAT-001', featureName: 'Dash', expectedResult: 'Saved' } },
    ];
    const pipeline = {
      id: 'p1', pipelineKey: 'CI-005', status: 'completed', origin: 'local', trigger: 'pull_request', mode: 'pull_request', branch: 'feature/a', targetBranch: 'main', headSha: B, repository: 'acme/bugsnap',
      commit: { message: 'feat: a', author: 'dev' }, pullRequest: { number: 3, title: 'A' }, ci: { workflowRunId: 9, runNumber: 4, runAttempt: 1 }, createdAt: '2026-12-11T10:00:00Z', finishedAt: '2026-12-11T10:02:00Z',
      change: { totalFiles: 1, files: [{ path: 'frontend/src/A.jsx', status: 'added' }], classification: classifyChange([{ path: 'frontend/src/A.jsx', status: 'added' }], ['feat: a']) },
      impact: { mapped: [{ featureKey: 'FEAT-001', name: 'Dash', confidence: 'high', reasons: ['same changed file'], uncertain: false }, { featureKey: 'FEAT-002', name: 'Other', confidence: 'low', reasons: ['depends'], uncertain: true }], modules: [], apis: [], pages: [], risk: { level: 'medium', reasons: [] } },
      selection: { selected: [{ caseKey: 'TC_A_001' }, { caseKey: 'TC_A_002' }], blocked: [{ caseKey: 'TC_A_003', title: 'Bad plan', featureKey: 'FEAT-001', reason: 'Automation failed validation' }], leftOut: [{ caseKey: 'TC_A_004', title: 'Data', featureKey: 'FEAT-001', reason: 'Changes data', status: 'NOT_RUN' }], pendingApproval: [{ caseKey: 'TC_A_005' }], reasons: { 'impacted feature': 2 } },
      runIds: ['r1'],
      failures: [{ runId: 'r1', resultId: 'x2', classification: 'product_defect', confidence: 'medium', summary: 'The save button is missing.', recommendation: 'Check the form.', source: 'ai' }],
      defects: [{ runId: 'r1', resultId: 'x2', title: 'TC_A_002 fails: Saves', caseKey: 'TC_A_002', severity: 'high', priority: 'high', state: 'draft' }],
      gate: { status: 'FAILED', enforced: true, rules: [{ name: 'Critical and smoke tests pass', expected: '0 failed', actual: '1 failed', status: 'failed', reason: 'TC_A_002' }], reasons: ['Critical and smoke tests pass: 1 failed'], requiredActions: ['Investigate'] },
      previous: { label: 'CI-004', results: [{ caseKey: 'TC_A_002', status: 'passed' }] },
    };
    const report = buildPipelineReport({ pipeline, runs: [{ run, results }], links: { api: 'http://localhost:5000' } });
    const s = report.sections;
    expect(Object.keys(s)).toEqual(['build', 'changeImpact', 'testCases', 'execution', 'results', 'failures', 'defects', 'regression', 'gate', 'recommendations', 'assessment']);
    expect(s.execution).toMatchObject({ total: 4, passed: 1, failed: 1, blocked: 1, notRun: 1, executed: 2, passPercentage: 50, executionCoverage: 50 });
    expect(s.results.map((r) => r.status)).toEqual(['PASSED', 'FAILED', 'BLOCKED', 'NOT_RUN']);
    expect(s.results[1].screenshotUrl).toBe('http://localhost:5000/api/qa-agent/runs/r1/results/x2/artifacts/0');
    expect(s.changeImpact.uncertainFeatures[0].featureKey).toBe('FEAT-002');
    expect(s.failures[0]).toMatchObject({ classification: 'product_defect', source: 'ai', hypothesis: 'The save button is missing.' });
    expect(s.regression.newlyFailing).toEqual(['TC_A_002']);
    expect(s.recommendations.some((r) => r.source === 'ai' && r.text.includes('save button'))).toBe(true);
    expect(s.assessment.recommendation).toContain('NOT READY');
    expect(layoutReport(report).map((x) => x.title.split('.')[0])).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11']);

    const html = renderPipelineHtml(report);
    expect(html).toContain('Opens &lt;b&gt;');
    expect(html).not.toContain('<script');
    expect(html).toContain('<span class="gate FAILED">FAILED</span>');
    const xlsx = await renderPipelineXlsx(report);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(xlsx);
    expect(book.worksheets.map((w) => w.name)).toEqual(expect.arrayContaining(['Summary', 'Detailed test results', 'Failed test analysis']));
    const pdf = await renderPipelinePdf(report);
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
  });

  test('CI-U20: fully automatic mode is a validated policy switch, off by default, and its unreviewed tests are a stated risk', () => {
    expect(DEFAULT_GATE_CONFIG.policy.autonomous).toBe(false);
    expect(parseGateConfig({ policy: { autonomous: true } }).config.policy.autonomous).toBe(true);
    expect(parseGateConfig({ policy: { autonomous: 'yes' } }).errors[0]).toContain('invalid value');

    const pipeline = {
      id: 'p2', pipelineKey: 'CI-006', status: 'completed', origin: 'local', trigger: 'push', mode: 'impacted', branch: 'feature/b', headSha: B,
      change: { totalFiles: 1, files: [{ path: 'frontend/src/B.jsx', status: 'added' }], classification: classifyChange([{ path: 'frontend/src/B.jsx', status: 'added' }], ['feat: b']) },
      impact: { mapped: [], modules: [], apis: [], pages: [], risk: { level: 'low', reasons: [] } },
      selection: {
        autonomous: { enabled: true, reason: 'Fully automatic' },
        selected: [{ caseKey: 'TC_B_001' }, { caseKey: 'TC_B_002', agentApproved: true }],
        generated: { status: 'generated', message: 'ok', testCases: [{ caseKey: 'TC_B_002', status: 'approved', approvedBy: 'agent' }, { caseKey: 'TC_B_003', status: 'approved', approvedBy: 'agent' }] },
      },
      runIds: ['r2'], failures: [], defects: [],
      gate: { status: 'PASSED', enforced: true, rules: [], reasons: [], requiredActions: [] },
    };
    const run = { id: 'r2', runKey: 'RUN-010', environment: { name: 'Isolated QA instance' } };
    const results = ['TC_B_001', 'TC_B_002'].map((caseKey, i) => ({ id: `y${i}`, caseKey, title: caseKey, status: 'passed', durationMs: 10, artifacts: [], testCase: {} }));
    const s = buildPipelineReport({ pipeline, runs: [{ run, results }] }).sections;
    expect(s.testCases).toMatchObject({ autonomous: { enabled: true }, agentApproved: 2, agentApprovedRun: 1, pendingApproval: 0, newlyGenerated: 2 });
    expect(s.assessment.risks).toContain('Fully automatic mode: 1 executed test was generated and approved by the agent, not reviewed by a person.');
    expect(s.assessment.recommendation).toMatch(/^READY WITH RISKS/);
  });
});
