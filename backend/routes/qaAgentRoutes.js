import { Router } from 'express';
import * as ci from '../controllers/qaCiController.js';
import {
  triggerCommit,
  listCommitTriggers,
  getCommitTrigger,
  startAgentJob,
  listAgentJobs,
  getAgentJob,
  continueAgentJob,
  retryAgentJob,
  cancelAgentJob,
  listFailures,
  getAgentSettings,
  compareRuns,
  exportRunReport,
  getDashboard,
  getHistory,
  getRunReport,
  analyzeRunFailure,
  createRunDefect,
  getOverview,
  getRepository,
  detectChanges,
  listFeatures,
  createFeature,
  getFeature,
  updateFeature,
  redetectFeature,
  deleteFeature,
  generateTestCases,
  getFeatureAnalysis,
  listTestCases,
  getTestCase,
  updateTestCase,
  approveTestCases,
  reopenTestCase,
  regenerateTestCases,
  deleteTestCases,
  deleteTestCase,
  exportTestCasesCsv,
  exportTestCasesXlsx,
  getQaEnvironment,
  startQaEnvironment,
  stopQaEnvironment,
  listAutomation,
  generateAutomation,
  getTestCaseAutomation,
  downloadTestCaseScript,
  listRuns,
  startRun,
  getRun,
  cancelRun,
  getRunLog,
  getRunArtifact,
} from '../controllers/qaAgentController.js';

const router = Router();

router.get('/overview', getOverview);
router.get('/repository', getRepository);
router.post('/features/detect', detectChanges);
router.get('/features', listFeatures);
router.post('/features', createFeature);
router.get('/features/:id', getFeature);
router.put('/features/:id', updateFeature);
router.post('/features/:id/redetect', redetectFeature);
router.delete('/features/:id', deleteFeature);
router.post('/features/:id/generate', generateTestCases);
router.get('/features/:id/analysis', getFeatureAnalysis);

// Test cases. Fixed paths (export, approve, …) come before "/:id".
router.get('/test-cases', listTestCases);
router.get('/test-cases/export.csv', exportTestCasesCsv);
router.get('/test-cases/export.xlsx', exportTestCasesXlsx);
router.post('/test-cases/approve', approveTestCases);
router.post('/test-cases/regenerate', regenerateTestCases);
router.post('/test-cases/delete', deleteTestCases);
router.get('/test-cases/:id', getTestCase);
router.put('/test-cases/:id', updateTestCase);
router.post('/test-cases/:id/reopen', reopenTestCase);
router.delete('/test-cases/:id', deleteTestCase);
router.get('/test-cases/:id/automation', getTestCaseAutomation);
router.get('/test-cases/:id/automation/script.ts', downloadTestCaseScript);

// Phase 3: the isolated QA instance, automation scripts and test runs.
router.get('/environment', getQaEnvironment);
router.post('/environment/start', startQaEnvironment);
router.post('/environment/stop', stopQaEnvironment);
router.get('/automation', listAutomation);
router.post('/automation/generate', generateAutomation);
router.get('/runs', listRuns);
router.post('/runs', startRun);
router.get('/runs/:id', getRun);
router.post('/runs/:id/cancel', cancelRun);
router.get('/runs/:id/log', getRunLog);
router.get('/runs/:id/results/:resultId/artifacts/:index', getRunArtifact);

// Phase 4: failure analysis and defects (each started by a person).
router.post('/runs/:id/results/:resultId/analysis', analyzeRunFailure);
router.post('/runs/:id/results/:resultId/defect', createRunDefect);

// Phase 5: execution reports, history and the QA dashboard (read-only).
router.get('/runs/:id/report', getRunReport);
router.get('/runs/:id/report.:format', exportRunReport);
router.get('/runs/:id/compare', compareRuns);
router.get('/history', getHistory);
router.get('/dashboard', getDashboard);

// Phase 6: the orchestrated agent (one coordinated workflow per feature), failures overview, settings.
router.get('/agent/jobs', listAgentJobs);
router.post('/agent/jobs', startAgentJob);
router.get('/agent/jobs/:id', getAgentJob);
router.post('/agent/jobs/:id/continue', continueAgentJob);
router.post('/agent/jobs/:id/retry', retryAgentJob);
router.post('/agent/jobs/:id/cancel', cancelAgentJob);
router.get('/failures', listFailures);
router.get('/settings', getAgentSettings);

// After a local git commit: the post-commit hook sends the commit; related approved tests run.
router.post('/commit-trigger', triggerCommit);
router.get('/commit-triggers', listCommitTriggers);
router.get('/commit-triggers/:id', getCommitTrigger);

// CI/CD pipelines: started by the CI command (scripts/qa-ci.js) or a person; results, reports, catalog.
router.get('/ci/dashboard', ci.getDashboard);
router.get('/ci/settings', ci.getSettings);
router.get('/ci/pipelines', ci.listPipelines);
router.post('/ci/pipelines', ci.startPipeline);
router.get('/ci/pipelines/:id', ci.getPipeline);
router.post('/ci/pipelines/:id/cancel', ci.cancelPipeline);
router.post('/ci/pipelines/:id/publication', ci.recordPublication);
router.get('/ci/pipelines/:id/report', ci.getPipelineReport);
router.get('/ci/pipelines/:id/report.:format', ci.exportPipelineReport);
router.get('/ci/pipelines/:id/bundle', ci.getBundle);
router.post('/ci/import', ci.importBundle);
router.post('/ci/sync', ci.syncFromGithub);
router.get('/ci/catalog', ci.exportCatalog);
router.get('/ci/catalog/preview', ci.previewCatalog);
router.post('/ci/catalog/import', ci.importCatalog);

export default router;
