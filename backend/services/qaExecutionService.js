// AI QA Agent, phase 3: running the generated tests against the isolated QA instance.
//
// A run is started by a person. Only approved test cases whose automation passed validation and was
// made from their current version can run. Destructive test cases, and plans that change data
// through the API, run only when the person approves them for that run. One run at a time; the QA
// database is emptied before each run. Results are exactly what Playwright reported: a test that did
// not report is recorded as an error, never as passed.
import path from 'node:path';
import fs from 'node:fs/promises';
import config from '../config/env.js';
import { qaAutomationRepository, qaFeatureRepository, qaTestCaseRepository } from '../repositories/index.js';
import { AppError, NotFoundError, ValidationError } from '../utils/errors.js';
import { compilePlan } from '../qa-agent/automation/stepPlan.js';
import { environmentProblem, resetEnvironmentData, useEnvironment } from '../qa-agent/environment/qaEnvironment.js';
import { killTree } from '../qa-agent/environment/processes.js';
import { readProgress, readResults, runPlaywright, writeRunFolder } from '../qa-agent/runner/playwrightRunner.js';
import { readiness, toEnvironmentError } from './qaAutomationService.js';
import { readBuildInfo } from '../qa-agent/history/buildInfo.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const execution = config.qaAgent.execution;
const runsDir = () => path.join(config.qaAgent.workDir, 'runs');

/** Runs executing in this backend process: id → { child, cancelled } */
const active = new Map();

function assertId(id, label = 'run') {
  if (typeof id !== 'string' || !UUID_PATTERN.test(id)) throw new AppError(400, `Invalid ${label} ID.`, undefined, { code: 'VALIDATION_FAILED' });
}

function validateRunRequest(body) {
  const isObject = body && typeof body === 'object' && !Array.isArray(body);
  if (!isObject) throw new ValidationError([{ field: 'body', message: 'Request body must be a JSON object.' }]);
  const errors = [];
  const ids = Array.isArray(body.testCaseIds) ? body.testCaseIds : null;
  if (!ids || ids.length === 0) errors.push({ field: 'testCaseIds', message: 'Select at least one test case to run.' });
  else if (ids.length > execution.maxCasesPerRun) errors.push({ field: 'testCaseIds', message: `Run at most ${execution.maxCasesPerRun} test cases at a time.` });
  else if (ids.some((id) => typeof id !== 'string' || !UUID_PATTERN.test(id))) errors.push({ field: 'testCaseIds', message: 'Some test case IDs are invalid.' });
  const approve = body.approveDestructive ?? [];
  if (!Array.isArray(approve) || approve.some((id) => typeof id !== 'string' || !ids?.includes(id))) {
    errors.push({ field: 'approveDestructive', message: 'Approvals must be IDs of test cases in this run.' });
  }
  const executedBy = body.executedBy ?? '';
  if (typeof executedBy !== 'string' || executedBy.trim().length > 100) errors.push({ field: 'executedBy', message: 'Executed by: at most 100 characters.' });
  const testSuite = body.testSuite ?? '';
  if (typeof testSuite !== 'string' || testSuite.trim().length > 200) errors.push({ field: 'testSuite', message: 'Test suite: at most 200 characters.' });
  if (errors.length) throw new ValidationError(errors);
  return { testCaseIds: [...new Set(ids)], approveDestructive: [...new Set(approve)], executedBy: executedBy.trim(), testSuite: testSuite.trim() };
}

/** POST /api/qa-agent/runs { testCaseIds, approveDestructive?, executedBy? } → 202 with the queued run */
export async function startRun(body) {
  const request = validateRunRequest(body);
  const problem = environmentProblem();
  if (problem) throw new AppError(503, problem, undefined, { code: 'QA_ENVIRONMENT_UNAVAILABLE' });

  await qaAutomationRepository.failStaleRuns([...active.keys()]);
  if (await qaAutomationRepository.activeRun()) {
    throw new AppError(409, 'A test run is already in progress. Wait for it to finish or cancel it.', undefined, { code: 'RUN_IN_PROGRESS' });
  }

  const cases = await qaTestCaseRepository.list({ ids: request.testCaseIds });
  if (cases.length !== request.testCaseIds.length) throw new NotFoundError('Some selected test cases were not found.');
  const scripts = await qaAutomationRepository.scriptsFor(request.testCaseIds);

  const notReady = [];
  const unapproved = [];
  for (const testCase of cases) {
    const state = readiness(testCase, scripts.get(testCase.id));
    if (!state.runnable) notReady.push({ field: testCase.caseKey, message: state.blocker });
    else if (state.needsApproval && !request.approveDestructive.includes(testCase.id)) {
      unapproved.push({ field: testCase.caseKey, message: 'Destructive or changes data: approve it for this run.' });
    }
  }
  if (notReady.length) throw new AppError(409, 'Some selected test cases cannot run yet.', notReady, { code: 'TEST_CASE_NOT_READY' });
  if (unapproved.length) {
    throw new AppError(409, 'Destructive test cases need your approval before they run.', unapproved, { code: 'DESTRUCTIVE_NOT_APPROVED' });
  }

  const settings = config.qaAgent.environment;
  const scope = await runScope(cases);
  const run = await qaAutomationRepository.createRun({
    build: await readBuildInfo(),
    scope,
    testSuite: request.testSuite || defaultSuiteName(scope, cases.length),
    executedBy: request.executedBy,
    testCaseIds: cases.map((c) => c.id),
    approvedDestructive: request.approveDestructive,
    environment: {
      name: 'Isolated QA instance',
      frontendUrl: `http://localhost:${settings.frontendPort}`,
      backendUrl: `http://localhost:${settings.backendPort}`,
      database: settings.database,
      browser: 'Chromium (headless)',
      workers: execution.maxWorkers,
      testTimeoutMs: execution.testTimeoutMs,
      runTimeoutMs: execution.runTimeoutMs,
      traces: execution.traces,
    },
  });
  const state = { child: null, cancelled: false };
  active.set(run.id, state);
  execute(run, cases, scripts, state)
    .catch((error) => console.error(`[BugSnap AI] QA run ${run.runKey} failed: ${error.message}`))
    .finally(() => active.delete(run.id));
  return run;
}

/** What a test case looked like when it ran: reports show this even if the case changes later. */
export function caseSnapshot(testCase) {
  return {
    featureId: testCase.feature.id,
    featureKey: testCase.feature.featureKey,
    featureName: testCase.feature.name,
    testType: testCase.testType,
    priority: testCase.priority,
    severity: testCase.severity,
    expectedResult: testCase.expectedResult,
    requirementRefs: testCase.requirementRefs,
  };
}

/** The features in a run, their acceptance criteria and test case counts at the time of the run (for coverage). */
async function runScope(cases) {
  const featureIds = [...new Set(cases.map((c) => c.feature.id))];
  const features = [];
  for (const featureId of featureIds) {
    const [feature, all] = await Promise.all([qaFeatureRepository.findById(featureId), qaTestCaseRepository.list({ featureId })]);
    if (!feature) continue;
    const scripts = await qaAutomationRepository.scriptsFor(all.map((c) => c.id));
    const approved = all.filter((c) => c.status === 'approved');
    features.push({
      id: feature.id,
      featureKey: feature.featureKey,
      name: feature.name,
      acceptanceCriteria: (feature.acceptanceCriteria || []).map((item) => ({ id: item.id, text: item.text })),
      // person | commit_message | ai_inferred: reports say when requirements were not written by a person.
      requirementsSource: feature.requirementsSource || 'person',
      testCases: {
        total: all.length,
        approved: approved.length,
        approvedByAgent: approved.filter((c) => c.approvedBy === 'agent').length,
        manual: approved.filter((c) => c.automationFeasibility === 'manual_required').length,
        automated: approved.filter((c) => {
          const script = scripts.get(c.id);
          return script?.status === 'validated' && script.testCaseVersion === c.version;
        }).length,
      },
    });
  }
  return { features };
}

function defaultSuiteName(scope, count) {
  const names = scope.features.map((f) => `${f.featureKey} ${f.name}`);
  const label = names.length === 1 ? names[0] : `${names.length} features`;
  return `${label}: ${count} test case${count === 1 ? '' : 's'}`.slice(0, 200);
}

function totalsOf(results) {
  const count = (...statuses) => results.filter((r) => statuses.includes(r.status)).length;
  return { passed: count('passed'), failed: count('failed', 'timed_out'), skipped: count('skipped'), errors: count('error') };
}

async function execute(run, cases, scripts, state) {
  const files = cases.map((testCase) => ({
    caseKey: testCase.caseKey,
    // Compiled again from the stored, validated plan: what runs is always exactly what the plan says.
    code: compilePlan(testCase, scripts.get(testCase.id).plan.steps),
  }));
  const noTotals = { passed: 0, failed: 0, skipped: 0, errors: 0 };
  try {
    await qaAutomationRepository.setRunStatus(run.id, 'starting');
    const outcome = await useEnvironment(async (environment) => {
      if (state.cancelled) return null;
      await resetEnvironmentData();
      await qaAutomationRepository.setRunStatus(run.id, 'running');
      const dir = await writeRunFolder(path.join(runsDir(), run.id), files, {
        baseUrl: environment.frontendUrl,
        workers: execution.maxWorkers,
        testTimeoutMs: execution.testTimeoutMs,
        traces: execution.traces,
      });
      const result = await runPlaywright(dir, {
        apiBaseUrl: environment.backendUrl,
        timeoutMs: execution.runTimeoutMs,
        onStart: (child) => {
          state.child = child;
          if (state.cancelled) killTree(child);
        },
      });
      let fallback = result.log.slice(-1500);
      if (state.cancelled) fallback = 'The run was cancelled before this test finished.';
      else if (result.timedOut) fallback = `The run exceeded its time limit (${Math.round(execution.runTimeoutMs / 1000)} s) and was stopped.`;
      return { result, results: await readResults(dir, files, fallback) };
    });

    if (!outcome) {
      await qaAutomationRepository.finishRun(run.id, { status: 'cancelled', totals: noTotals, errorMessage: 'Cancelled before it started.' });
      return;
    }
    const byKey = new Map(cases.map((c) => [c.caseKey, c]));
    const results = outcome.results.map((r) => {
      const testCase = byKey.get(r.caseKey);
      return { ...r, testCaseId: testCase.id, title: testCase.title, testCaseVersion: testCase.version, testCase: caseSnapshot(testCase) };
    });
    await qaAutomationRepository.insertResults(run.id, results);
    const totals = totalsOf(results);
    let status = 'passed';
    let errorMessage = '';
    if (state.cancelled) {
      status = 'cancelled';
      errorMessage = 'Cancelled by a person.';
    } else if (outcome.result.timedOut) {
      status = 'error';
      errorMessage = `The run exceeded its time limit (${Math.round(execution.runTimeoutMs / 1000)} s) and was stopped.`;
    } else if (totals.failed > 0) status = 'failed';
    else if (totals.errors > 0 || totals.passed === 0) {
      status = 'error';
      errorMessage = 'Playwright could not run some tests. See their error messages.';
    }
    await qaAutomationRepository.finishRun(run.id, { status, totals, errorMessage, log: outcome.result.log.slice(-8000) });
    console.log(`[BugSnap AI] QA run ${run.runKey}: ${status} (${totals.passed} passed, ${totals.failed} failed, ${totals.errors} errors).`);
  } catch (error) {
    const apiError = toEnvironmentError(error);
    await qaAutomationRepository.finishRun(run.id, {
      status: state.cancelled ? 'cancelled' : 'error',
      totals: noTotals,
      errorMessage: apiError.message,
      log: error.log ? error.log.slice(-8000) : '',
    });
    throw error;
  }
}

/** POST /api/qa-agent/runs/:id/cancel */
export async function cancelRun(id) {
  assertId(id);
  const run = await qaAutomationRepository.findRun(id);
  if (!run) throw new NotFoundError(`Run ${id} was not found.`);
  if (!['queued', 'starting', 'running'].includes(run.status)) {
    throw new AppError(409, `${run.runKey} has already finished.`, undefined, { code: 'RUN_FINISHED' });
  }
  const state = active.get(id);
  if (state) {
    state.cancelled = true;
    if (state.child) await killTree(state.child);
  } else {
    await qaAutomationRepository.failStaleRuns([...active.keys()]);
  }
  return getRun(id);
}

/** Marks runs a stopped backend left "running" as ended (e.g. before waiting on a run after a restart). */
export async function settleStaleRuns() {
  await qaAutomationRepository.failStaleRuns([...active.keys()]);
}

/** GET /api/qa-agent/runs */
export async function listRuns() {
  await qaAutomationRepository.failStaleRuns([...active.keys()]);
  return qaAutomationRepository.listRuns();
}

/** GET /api/qa-agent/runs/:id — the run, its results and (when finished) the runner's output. */
export async function getRun(id) {
  assertId(id);
  const run = await qaAutomationRepository.findRun(id);
  if (!run) throw new NotFoundError(`Run ${id} was not found.`);
  const results = await qaAutomationRepository.resultsOf(id);
  const ids = results.map((result) => result.id);
  const [analyses, defects] = await Promise.all([qaAutomationRepository.analysesFor(ids), qaAutomationRepository.defectsFor(ids)]);
  // While Playwright runs: each test's live state from the run's progress file.
  const progress = ['running'].includes(run.status) ? await readProgress(path.join(runsDir(), run.id)) : null;
  return {
    ...run,
    progress,
    results: results.map((result) => ({
      ...result,
      analysis: analyses.get(result.id) || null,
      defect: defects.get(result.id) || null,
      artifacts: result.artifacts.map((artifact, index) => ({
        name: artifact.name,
        contentType: artifact.contentType,
        url: `/api/qa-agent/runs/${id}/results/${result.id}/artifacts/${index}`,
      })),
    })),
  };
}

/** GET /api/qa-agent/runs/:id/log */
export async function getRunLog(id) {
  assertId(id);
  const run = await qaAutomationRepository.findRun(id);
  if (!run) throw new NotFoundError(`Run ${id} was not found.`);
  return qaAutomationRepository.runLog(id);
}

/** The file of one artifact, only from inside that run's folder. */
export async function getArtifact(runId, resultId, index) {
  assertId(runId);
  assertId(resultId, 'result');
  const result = await qaAutomationRepository.findResult(runId, resultId);
  const artifact = result?.artifacts[Number(index)];
  if (!artifact || !/^\d+$/.test(String(index))) throw new NotFoundError('Artifact not found.');
  const runDir = path.resolve(runsDir(), runId);
  const file = path.resolve(runDir, artifact.path);
  if (!file.startsWith(runDir + path.sep)) throw new NotFoundError('Artifact not found.');
  try {
    await fs.access(file);
  } catch {
    throw new NotFoundError('The artifact file no longer exists.');
  }
  const contentType = artifact.contentType === 'image/png' ? 'image/png' : artifact.contentType === 'application/zip' ? 'application/zip' : 'application/octet-stream';
  return { file, contentType, downloadName: artifact.name === 'trace' ? `${result.caseKey}-trace.zip` : null };
}
