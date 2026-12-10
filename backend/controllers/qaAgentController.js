import * as qaFeatureService from '../services/qaFeatureService.js';
import * as qaTestCaseService from '../services/qaTestCaseService.js';
import * as qaAutomationService from '../services/qaAutomationService.js';
import * as qaExecutionService from '../services/qaExecutionService.js';
import * as qaFailureService from '../services/qaFailureService.js';
import * as qaReportService from '../services/qaReportService.js';
import * as qaAgentService from '../services/qaAgentService.js';
import * as qaSettingsService from '../services/qaSettingsService.js';
import * as qaCommitTriggerService from '../services/qaCommitTriggerService.js';
import { toCsv, toXlsx } from '../qa-agent/export/testCaseExport.js';

const noStore = (res) => res.set('Cache-Control', 'no-store');

// GET /api/qa-agent/overview — numbers for the AI QA Agent overview page.
export async function getOverview(req, res) {
  noStore(res);
  res.json(await qaFeatureService.getOverview());
}

// GET /api/qa-agent/repository — branches, recent commits and uncommitted changes (read-only).
export async function getRepository(req, res) {
  noStore(res);
  res.json(await qaFeatureService.getRepository());
}

// POST /api/qa-agent/features/detect — what a commit / branch / set of files affects (nothing is saved).
export async function detectChanges(req, res) {
  noStore(res);
  res.json(await qaFeatureService.detectChanges(req.body));
}

// GET /api/qa-agent/features
export async function listFeatures(req, res) {
  noStore(res);
  res.json({ features: await qaFeatureService.listFeatures() });
}

// POST /api/qa-agent/features
export async function createFeature(req, res) {
  const feature = await qaFeatureService.createFeature(req.body);
  res.status(201).location(`/api/qa-agent/features/${feature.id}`).json(feature);
}

// GET /api/qa-agent/features/:id
export async function getFeature(req, res) {
  noStore(res);
  res.json(await qaFeatureService.getFeature(req.params.id));
}

// PUT /api/qa-agent/features/:id
export async function updateFeature(req, res) {
  res.json(await qaFeatureService.updateFeature(req.params.id, req.body));
}

// POST /api/qa-agent/features/:id/redetect
export async function redetectFeature(req, res) {
  res.json(await qaFeatureService.redetectFeature(req.params.id));
}

// DELETE /api/qa-agent/features/:id
export async function deleteFeature(req, res) {
  await qaFeatureService.deleteFeature(req.params.id);
  res.status(204).end();
}

// ---------- Phase 2: requirement analysis and test cases ----------

// POST /api/qa-agent/features/:id/generate — AI requirement analysis + draft test cases.
export async function generateTestCases(req, res) {
  noStore(res);
  res.status(201).json(await qaTestCaseService.generateForFeature(req.params.id, req.body));
}

// GET /api/qa-agent/features/:id/analysis — latest requirement analysis and the run history.
export async function getFeatureAnalysis(req, res) {
  noStore(res);
  res.json(await qaTestCaseService.getFeatureAnalysis(req.params.id));
}

// GET /api/qa-agent/test-cases?featureId=&status=&testType=&priority=&scenarioType=&review=true
export async function listTestCases(req, res) {
  noStore(res);
  res.json({ testCases: await qaTestCaseService.listTestCases(req.query) });
}

// GET /api/qa-agent/test-cases/:id
export async function getTestCase(req, res) {
  noStore(res);
  res.json(await qaTestCaseService.getTestCase(req.params.id));
}

// PUT /api/qa-agent/test-cases/:id — body must include the "version" that was edited.
export async function updateTestCase(req, res) {
  res.json(await qaTestCaseService.updateTestCase(req.params.id, req.body));
}

// POST /api/qa-agent/test-cases/approve { ids }
export async function approveTestCases(req, res) {
  res.json(await qaTestCaseService.approveTestCases(req.body));
}

// POST /api/qa-agent/test-cases/:id/reopen
export async function reopenTestCase(req, res) {
  res.json(await qaTestCaseService.reopenTestCase(req.params.id));
}

// POST /api/qa-agent/test-cases/regenerate { ids, instructions? }
export async function regenerateTestCases(req, res) {
  noStore(res);
  res.json(await qaTestCaseService.regenerateTestCases(req.body));
}

// POST /api/qa-agent/test-cases/delete { ids } — drafts only.
export async function deleteTestCases(req, res) {
  res.json(await qaTestCaseService.deleteDraftTestCases(req.body));
}

// DELETE /api/qa-agent/test-cases/:id — drafts only.
export async function deleteTestCase(req, res) {
  await qaTestCaseService.deleteTestCase(req.params.id);
  res.status(204).end();
}

const exportName = (extension) => `bugsnap-test-cases-${new Date().toISOString().slice(0, 10)}.${extension}`;
const describeFilters = (query) =>
  Object.entries(query)
    .filter(([key, value]) => ['featureId', 'status', 'testType', 'priority', 'scenarioType', 'review'].includes(key) && value)
    .map(([key, value]) => `${key}=${value}`)
    .join(', ');

// GET /api/qa-agent/test-cases/export.csv?<same filters as the list>
export async function exportTestCasesCsv(req, res) {
  const testCases = await qaTestCaseService.listTestCases(req.query);
  res.set({
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="${exportName('csv')}"`,
    'Cache-Control': 'no-store',
  });
  res.send(toCsv(testCases));
}

// GET /api/qa-agent/test-cases/export.xlsx?<same filters as the list>
export async function exportTestCasesXlsx(req, res) {
  const testCases = await qaTestCaseService.listTestCases(req.query);
  const buffer = await toXlsx(testCases, { filters: describeFilters(req.query) });
  res.set({
    'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'Content-Disposition': `attachment; filename="${exportName('xlsx')}"`,
    'Cache-Control': 'no-store',
  });
  res.send(buffer);
}

// ---------- Phase 3: automation and test runs ----------

// GET /api/qa-agent/environment — the isolated QA instance's state.
export async function getQaEnvironment(req, res) {
  noStore(res);
  res.json(qaAutomationService.getEnvironment());
}

// POST /api/qa-agent/environment/start
export async function startQaEnvironment(req, res) {
  noStore(res);
  res.json(await qaAutomationService.startEnvironment());
}

// POST /api/qa-agent/environment/stop
export async function stopQaEnvironment(req, res) {
  noStore(res);
  res.json(await qaAutomationService.stopEnvironment());
}

// GET /api/qa-agent/automation?featureId= — approved test cases with their automation state.
export async function listAutomation(req, res) {
  noStore(res);
  res.json({ testCases: await qaAutomationService.listAutomation(req.query) });
}

// POST /api/qa-agent/automation/generate { ids }
export async function generateAutomation(req, res) {
  noStore(res);
  res.json(await qaAutomationService.generateAutomation(req.body));
}

// GET /api/qa-agent/test-cases/:id/automation
export async function getTestCaseAutomation(req, res) {
  noStore(res);
  res.json(await qaAutomationService.getAutomation(req.params.id));
}

// GET /api/qa-agent/test-cases/:id/automation/script.ts — the compiled Playwright test.
export async function downloadTestCaseScript(req, res) {
  const { script } = await qaAutomationService.getAutomation(req.params.id);
  if (!script?.code) {
    res.status(404).json({ error: { message: 'This test case has no validated automation script.', code: 'NOT_FOUND' } });
    return;
  }
  const testCase = await qaTestCaseService.getTestCase(req.params.id);
  res.set({
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Disposition': `attachment; filename="${testCase.caseKey}.spec.ts"`,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.send(script.code);
}

// GET /api/qa-agent/runs · POST /api/qa-agent/runs (202)
export async function listRuns(req, res) {
  noStore(res);
  res.json({ runs: await qaExecutionService.listRuns() });
}

export async function startRun(req, res) {
  noStore(res);
  const run = await qaExecutionService.startRun(req.body);
  res.status(202).location(`/api/qa-agent/runs/${run.id}`).json(run);
}

// GET /api/qa-agent/runs/:id · POST /api/qa-agent/runs/:id/cancel · GET /api/qa-agent/runs/:id/log
export async function getRun(req, res) {
  noStore(res);
  res.json(await qaExecutionService.getRun(req.params.id));
}

export async function cancelRun(req, res) {
  noStore(res);
  res.json(await qaExecutionService.cancelRun(req.params.id));
}

export async function getRunLog(req, res) {
  noStore(res);
  res.type('text/plain; charset=utf-8').send(await qaExecutionService.getRunLog(req.params.id));
}

// GET /api/qa-agent/runs/:id/results/:resultId/artifacts/:index — a masked failure screenshot.
export async function getRunArtifact(req, res) {
  const { file, contentType, downloadName } = await qaExecutionService.getArtifact(req.params.id, req.params.resultId, req.params.index);
  res.set({ 'Content-Type': contentType, 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff' });
  // Traces are downloaded (open with "npx playwright show-trace"), never shown in the browser.
  if (downloadName) res.set('Content-Disposition', `attachment; filename="${downloadName}"`);
  // The work folder is a dot-folder (.qa-agent); the service already confined the path to the run folder.
  res.sendFile(file, { dotfiles: 'allow' });
}

// Phase 4. POST /api/qa-agent/runs/:id/results/:resultId/analysis · POST …/defect { override? }
export async function analyzeRunFailure(req, res) {
  noStore(res);
  res.json(await qaFailureService.analyzeFailure(req.params.id, req.params.resultId));
}

export async function createRunDefect(req, res) {
  noStore(res);
  const outcome = await qaFailureService.createDefect(req.params.id, req.params.resultId, req.body);
  res.status(outcome.created ? 201 : 200).json(outcome);
}

// Phase 5. GET /api/qa-agent/runs/:id/report · …/report.:format · …/compare · /history · /dashboard
export async function getRunReport(req, res) {
  noStore(res);
  res.json(await qaReportService.getReport(req.params.id));
}

export async function exportRunReport(req, res) {
  const { body, type, fileName } = await qaReportService.exportReport(req.params.id, req.params.format);
  res.set({
    'Content-Type': type,
    'Content-Disposition': `attachment; filename="${fileName}"`,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    // An HTML report opened from the API must not run anything.
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  });
  res.send(body);
}

export async function compareRuns(req, res) {
  noStore(res);
  res.json(await qaReportService.compare(req.params.id, typeof req.query.with === 'string' ? req.query.with : ''));
}

export async function getHistory(req, res) {
  noStore(res);
  res.json({ runs: await qaReportService.listHistory(req.query) });
}

export async function getDashboard(req, res) {
  noStore(res);
  res.json(await qaReportService.getDashboard());
}

// Phase 6: the orchestrated agent, failures overview and settings.
export async function startAgentJob(req, res) {
  noStore(res);
  const job = await qaAgentService.startJob(req.body);
  res.status(202).location(`/api/qa-agent/agent/jobs/${job.id}`).json(job);
}

export async function listAgentJobs(req, res) {
  noStore(res);
  res.json({ jobs: await qaAgentService.listJobs() });
}

export async function getAgentJob(req, res) {
  noStore(res);
  res.json(await qaAgentService.getJob(req.params.id));
}

export async function continueAgentJob(req, res) {
  noStore(res);
  res.json(await qaAgentService.continueJob(req.params.id, req.body));
}

export async function retryAgentJob(req, res) {
  noStore(res);
  res.json(await qaAgentService.retryJob(req.params.id));
}

export async function cancelAgentJob(req, res) {
  noStore(res);
  res.json(await qaAgentService.cancelJob(req.params.id));
}

export async function listFailures(req, res) {
  noStore(res);
  res.json(await qaFailureService.listFailures(req.query));
}

export async function getAgentSettings(req, res) {
  noStore(res);
  res.json(qaSettingsService.getSettings());
}

// After a local git commit (post-commit hook): run the related, already approved tests.
export async function triggerCommit(req, res) {
  noStore(res);
  const { trigger, created } = await qaCommitTriggerService.triggerCommit(req.body);
  res.status(created ? 202 : 200).location(`/api/qa-agent/commit-triggers/${trigger.id}`).json({ ...trigger, duplicate: !created });
}

export async function listCommitTriggers(req, res) {
  noStore(res);
  res.json(await qaCommitTriggerService.listTriggers());
}

export async function getCommitTrigger(req, res) {
  noStore(res);
  res.json(await qaCommitTriggerService.getTrigger(req.params.id));
}
