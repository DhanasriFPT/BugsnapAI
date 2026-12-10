// AI QA Agent, phase 6: one coordinated agent that takes a feature through the whole workflow.
//
// The agent has no powers of its own: each stage calls the same service a person would use from the
// dashboard (feature analysis, test generation, automation, execution, failure analysis, reports),
// with the same checks. People stay in control where the specification asks for it:
//   - generated test cases must be approved by a person before they are automated (the job waits);
//   - destructive / data-changing tests run only if a person approves them for this job (it waits);
//   - bugs are prepared, never created automatically: a person creates them from the run page.
// Progress is stored after every change, so the job can be followed live, cancelled, retried from the
// stage that failed, and resumed after the backend restarted.
import config from '../config/env.js';
import { qaAgentJobRepository, qaAutomationRepository, qaFeatureRepository, qaTestCaseRepository } from '../repositories/index.js';
import { AppError, NotFoundError, ValidationError } from '../utils/errors.js';
import { assessFeatureForGeneration } from '../qa-agent/testGenerator/context.js';
import { environmentProblem } from '../qa-agent/environment/qaEnvironment.js';
import { failureSignature } from '../qa-agent/failureAnalysis/signals.js';
import { generateForFeature } from './qaTestCaseService.js';
import { MAX_AUTOMATE, generateAutomation, readiness } from './qaAutomationService.js';
import { cancelRun, startRun } from './qaExecutionService.js';
import { analyzeFailure } from './qaFailureService.js';
import { getReport } from './qaReportService.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ACTIVE_RUN = ['queued', 'starting', 'running'];
const FAILED = ['failed', 'timed_out', 'error'];
const MAX_ANALYSES = 10;
const POLL_MS = 1000;

export const STAGES = [
  ['analyze', 'Analyse the feature'],
  ['generate', 'Generate test scenarios and test cases'],
  ['approve', 'Approve test cases (a person)'],
  ['automate', 'Generate automation scripts'],
  ['validate', 'Validate automation'],
  ['approveDestructive', 'Approve destructive tests (a person)'],
  ['execute', 'Execute the tests'],
  ['evidence', 'Collect execution evidence'],
  ['analyzeFailures', 'Analyse failures'],
  ['defects', 'Prepare defect reports'],
  ['report', 'Generate the execution summary'],
  ['history', 'Store history and update the dashboard'],
];

/** Jobs working in this backend process: id → { cancelled } */
const active = new Map();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const brief = (c) => ({ id: c.id, caseKey: c.caseKey, title: c.title });

function assertId(id, label) {
  if (typeof id !== 'string' || !UUID_PATTERN.test(id)) throw new AppError(400, `Invalid ${label} ID.`, undefined, { code: 'VALIDATION_FAILED' });
}

class CancelledError extends Error {}

// ---------- Stages ----------
// Each returns { status: 'done' | 'skipped' | 'waiting', message, details?, waitingFor? } or throws.

async function loadFeature(job) {
  const feature = job.featureId ? await qaFeatureRepository.findById(job.featureId) : null;
  if (!feature) throw new AppError(409, 'The feature of this agent run was deleted.', undefined, { code: 'FEATURE_NOT_FOUND' });
  return feature;
}

const stageImpl = {
  async analyze(job) {
    const feature = await loadFeature(job);
    const assessment = assessFeatureForGeneration(feature);
    if (!assessment.sufficient) throw new AppError(422, assessment.missing[0], undefined, { code: 'AI_INSUFFICIENT_REQUIREMENTS' });
    return {
      status: 'done',
      message:
        `${feature.featureKey} ${feature.name}: risk ${feature.risk.level}, ${feature.acceptanceCriteria.length} acceptance ${feature.acceptanceCriteria.length === 1 ? 'criterion' : 'criteria'},` +
        `${plural(feature.changedFiles.length, 'changed file')}, ${plural(feature.uiPages.length, 'page')} and ${plural(feature.relatedApis.length, 'API')} affected.`,
      details: { riskLevel: feature.risk.level, missingRequirements: feature.missingRequirements },
    };
  },

  async generate(job) {
    const existing = await qaTestCaseRepository.list({ featureId: job.featureId });
    if (existing.length > 0 && job.options.generate !== 'always') {
      return { status: 'skipped', message: `The feature already has ${plural(existing.length, 'test case')}; they are used as they are.` };
    }
    const result = await generateForFeature(job.featureId, {});
    return {
      status: 'done',
      message: `The AI designed ${plural(result.run.scenarios?.length || 0, 'scenario')} and ${plural(result.testCases.length, 'new test case')}` +
        `${result.duplicates.length ? ` (${result.duplicates.length} duplicate(s) of existing cases skipped)` : ''}.`,
      details: { generationRunId: result.run.id },
    };
  },

  async approve(job, stage) {
    const cases = await qaTestCaseRepository.list({ featureId: job.featureId });
    const drafts = cases.filter((c) => c.status === 'draft');
    if (drafts.length > 0 && !stage.continued) {
      return {
        status: 'waiting',
        message: `${plural(drafts.length, 'draft test case')} need review. Approve the ones to test, then continue.`,
        waitingFor: { stage: 'approve', drafts: drafts.map(brief) },
      };
    }
    const approved = cases.filter((c) => c.status === 'approved' && c.automationFeasibility === 'automatable');
    if (approved.length === 0) {
      throw new AppError(409, 'No approved test case can be automated: approve test cases first (manual-only cases are not automated).', undefined, { code: 'NOTHING_APPROVED' });
    }
    const selected = approved.slice(0, Math.min(MAX_AUTOMATE, config.qaAgent.execution.maxCasesPerRun));
    job.testCaseIds = selected.map((c) => c.id);
    const manual = cases.filter((c) => c.status === 'approved' && c.automationFeasibility === 'manual_required').length;
    const notes = [
      drafts.length ? `${plural(drafts.length, 'draft')} not approved, left out` : '',
      manual ? `${manual} manual-only` : '',
      approved.length > selected.length ? `${approved.length - selected.length} over the limit of ${selected.length}` : '',
    ].filter(Boolean);
    return { status: 'done', message: `${plural(selected.length, 'approved test case')} selected${notes.length ? ` (${notes.join('; ')})` : ''}.` };
  },

  async automate(job) {
    const problem = environmentProblem();
    if (problem) throw new AppError(503, problem, undefined, { code: 'QA_ENVIRONMENT_UNAVAILABLE' });
    const cases = await qaTestCaseRepository.list({ ids: job.testCaseIds });
    const scripts = await qaAutomationRepository.scriptsFor(job.testCaseIds);
    const missing = cases.filter((c) => {
      const script = scripts.get(c.id);
      return !(script?.status === 'validated' && script.testCaseVersion === c.version);
    });
    if (missing.length === 0) return { status: 'skipped', message: 'Every selected test case already has a current, validated script.' };
    const result = await generateAutomation({ ids: missing.map((c) => c.id) });
    const count = (status) => result.scripts.filter((s) => s.status === status).length;
    return {
      status: 'done',
      message: `Generated automation for ${plural(result.scripts.length, 'test case')}: ${count('validated')} validated, ${count('failed_validation')} failed validation, ${count('not_automatable')} not automatable.`,
    };
  },

  async validate(job) {
    const cases = await qaTestCaseRepository.list({ ids: job.testCaseIds });
    const scripts = await qaAutomationRepository.scriptsFor(job.testCaseIds);
    const runnable = [];
    const blocked = [];
    for (const c of cases) {
      const state = readiness(c, scripts.get(c.id));
      if (state.runnable) runnable.push(c);
      else blocked.push({ ...brief(c), reason: state.blocker });
    }
    if (runnable.length === 0) throw new AppError(409, 'No selected test case has a validated script that can run.', blocked.map((b) => ({ field: b.caseKey, message: b.reason })), { code: 'NOTHING_RUNNABLE' });
    job.testCaseIds = runnable.map((c) => c.id);
    return {
      status: 'done',
      message: `${plural(runnable.length, 'test')} ready to run${blocked.length ? `; ${blocked.length} left out (${blocked.map((b) => b.caseKey).join(', ')})` : ''}.`,
      details: { blocked },
    };
  },

  async approveDestructive(job, stage) {
    const cases = await qaTestCaseRepository.list({ ids: job.testCaseIds });
    const scripts = await qaAutomationRepository.scriptsFor(job.testCaseIds);
    const needApproval = cases.filter((c) => readiness(c, scripts.get(c.id)).needsApproval);
    if (needApproval.length === 0) return { status: 'skipped', message: 'No destructive or data-changing tests.' };
    if (!stage.continued) {
      return {
        status: 'waiting',
        message: `${plural(needApproval.length, 'test')} change data. They run only against the isolated QA database, and only if you approve them.`,
        waitingFor: { stage: 'approveDestructive', cases: needApproval.map(brief) },
      };
    }
    const approved = new Set(job.options.approvedDestructive || []);
    const left = needApproval.filter((c) => !approved.has(c.id));
    job.testCaseIds = job.testCaseIds.filter((id) => !left.some((c) => c.id === id));
    if (job.testCaseIds.length === 0) throw new AppError(409, 'Every remaining test needed an approval that was not given.', undefined, { code: 'NOTHING_RUNNABLE' });
    return {
      status: 'done',
      message: `${needApproval.length - left.length} approved${left.length ? `; ${plural(left.length, 'test')} not approved and left out (${left.map((c) => c.caseKey).join(', ')})` : ''}.`,
    };
  },

  async execute(job, stage, state) {
    let run = job.runId ? await qaAutomationRepository.findRun(job.runId) : null;
    if (!run || (!ACTIVE_RUN.includes(run.status) && stage.attempts > 1 && run.totals.passed + run.totals.failed === 0)) {
      const feature = await loadFeature(job);
      run = await startRun({
        testCaseIds: job.testCaseIds,
        approveDestructive: (job.options.approvedDestructive || []).filter((id) => job.testCaseIds.includes(id)),
        executedBy: job.options.executedBy || '',
        testSuite: `${job.jobKey}: ${feature.featureKey} ${feature.name}`.slice(0, 200),
      });
      job.runId = run.id;
      await qaAgentJobRepository.save(job);
    }
    while (ACTIVE_RUN.includes(run.status)) {
      if (state.cancelled && !state.runCancelled) {
        state.runCancelled = true;
        await cancelRun(run.id).catch(() => {});
      }
      await sleep(POLL_MS);
      run = await qaAutomationRepository.findRun(run.id);
    }
    if (run.status === 'cancelled') throw new CancelledError(`${run.runKey} was cancelled.`);
    const t = run.totals;
    if (t.passed + t.failed === 0) {
      throw new AppError(502, `${run.runKey} could not run the tests: ${run.errorMessage || 'no test reported a result'}`, undefined, { code: 'RUN_FAILED' });
    }
    return {
      status: 'done',
      message: `${run.runKey} ${run.status}: ${t.passed} passed, ${t.failed} failed, ${t.errors} could not run, ${t.skipped} skipped.`,
      details: { runId: run.id, runKey: run.runKey },
    };
  },

  async evidence(job) {
    const results = await qaAutomationRepository.resultsOf(job.runId);
    const count = (pick) => results.reduce((sum, r) => sum + pick(r), 0);
    const screenshots = count((r) => r.artifacts.filter((a) => a.name === 'screenshot').length);
    const traces = count((r) => r.artifacts.filter((a) => a.name === 'trace').length);
    return {
      status: 'done',
      message:
        `${plural(results.length, 'result')} stored: ${plural(screenshots, 'masked screenshot')}, ${plural(traces, 'trace')}, ` +
        `${plural(count((r) => r.consoleErrors.length), 'browser error')} and ${plural(count((r) => r.failedRequests.length), 'failed request')} recorded.`,
    };
  },

  async analyzeFailures(job, stage, state) {
    const results = (await qaAutomationRepository.resultsOf(job.runId)).filter((r) => FAILED.includes(r.status));
    if (results.length === 0) return { status: 'skipped', message: 'Nothing failed.' };
    if (!job.options.analyseFailures) return { status: 'skipped', message: `${plural(results.length, 'failure')}; automatic AI analysis was turned off for this agent run.` };
    const analyses = await qaAutomationRepository.analysesFor(results.map((r) => r.id));
    const todo = results.filter((r) => !analyses.has(r.id)).slice(0, MAX_ANALYSES);
    const errors = [];
    let done = 0;
    for (const result of todo) {
      if (state.cancelled) throw new CancelledError('Cancelled during failure analysis.');
      try {
        await analyzeFailure(job.runId, result.id);
        done += 1;
      } catch (error) {
        errors.push({ caseKey: result.caseKey, message: error.message });
      }
    }
    const already = results.length - todo.length;
    return {
      status: 'done',
      message:
        `Analysed ${done} of ${plural(results.length, 'failure')}${already ? ` (${already} analysed before or over the limit of ${MAX_ANALYSES})` : ''}` +
        `${errors.length ? `; ${errors.length} could not be analysed: ${errors[0].message}` : ''}.`,
      details: { errors },
    };
  },

  async defects(job) {
    const results = (await qaAutomationRepository.resultsOf(job.runId)).filter((r) => FAILED.includes(r.status));
    if (results.length === 0) return { status: 'skipped', message: 'No failures, so no bugs to report.' };
    const ids = results.map((r) => r.id);
    const [analyses, defects] = await Promise.all([qaAutomationRepository.analysesFor(ids), qaAutomationRepository.defectsFor(ids)]);
    const proposed = [];
    const reported = [];
    const notDefects = [];
    for (const result of results) {
      const analysis = analyses.get(result.id);
      const entry = { resultId: result.id, caseKey: result.caseKey, title: result.title, classification: analysis?.classification || null };
      if (defects.has(result.id)) {
        reported.push({ ...entry, captureId: defects.get(result.id).captureId });
        continue;
      }
      const earlier = result.testCaseId ? await qaAutomationRepository.findDefectBySignature(result.testCaseId, failureSignature(result)) : null;
      if (earlier) reported.push({ ...entry, captureId: earlier.captureId, sameFailure: true });
      else if (analysis && !['product_defect', 'unknown'].includes(analysis.classification)) notDefects.push(entry);
      else proposed.push(entry);
    }
    return {
      status: 'done',
      message:
        `${plural(proposed.length, 'bug')} ready to create (review and create them on the run page), ` +
        `${reported.length} already reported, ${plural(notDefects.length, 'failure')} not classified as a product defect. No bug was created automatically.`,
      details: { proposed, reported, notDefects },
    };
  },

  async report(job) {
    const { report } = await getReport(job.runId);
    return { status: 'done', message: `${report.assessment.verdict}: ${report.executiveSummary}`, details: { verdict: report.assessment.verdict } };
  },

  async history(job) {
    const run = await qaAutomationRepository.findRun(job.runId);
    if (!run) throw new NotFoundError('The run of this agent job no longer exists.');
    return { status: 'done', message: `${run.runKey} is in the execution history; the dashboard and reports include it.` };
  },
};

// ---------- Driving a job ----------

function newStages() {
  return STAGES.map(([key, label]) => ({ key, label, status: 'pending', startedAt: null, finishedAt: null, message: '', attempts: 0 }));
}

async function drive(job, state) {
  try {
    for (const stage of job.stages) {
      if (['done', 'skipped'].includes(stage.status)) continue;
      if (state.cancelled) throw new CancelledError('Cancelled by a person.');
      Object.assign(stage, { status: 'running', startedAt: new Date().toISOString(), finishedAt: null, message: '', attempts: stage.attempts + 1 });
      job.status = 'running';
      job.currentStage = stage.key;
      job.waitingFor = null;
      await qaAgentJobRepository.save(job);

      const outcome = await stageImpl[stage.key](job, stage, state);
      stage.message = outcome.message;
      if (outcome.details) stage.details = outcome.details;
      if (outcome.status === 'waiting') {
        stage.status = 'waiting';
        job.status = 'waiting';
        job.waitingFor = outcome.waitingFor;
        await qaAgentJobRepository.save(job);
        return;
      }
      stage.status = outcome.status;
      stage.finishedAt = new Date().toISOString();
      await qaAgentJobRepository.save(job);
    }
    job.status = 'completed';
    job.currentStage = '';
    await qaAgentJobRepository.save(job);
    console.log(`[BugSnap AI] QA Agent ${job.jobKey} completed.`);
  } catch (error) {
    const stage = job.stages.find((s) => s.status === 'running');
    const cancelled = error instanceof CancelledError || state.cancelled;
    if (stage) Object.assign(stage, { status: cancelled ? 'cancelled' : 'failed', finishedAt: new Date().toISOString(), message: error.message });
    job.status = cancelled ? 'cancelled' : 'failed';
    job.errorMessage = cancelled ? 'Cancelled by a person.' : error.message;
    if (!cancelled && error.details?.length) stage.details = { ...(stage.details || {}), problems: error.details };
    await qaAgentJobRepository.save(job);
    if (!cancelled) console.error(`[BugSnap AI] QA Agent ${job.jobKey} failed at "${stage?.key}": ${error.logMessage || error.message}`);
  }
}

/** Marks the job as working (saved before the request returns, so the next read never sees the old state), then drives it. */
async function launch(job) {
  const state = { cancelled: false };
  active.set(job.id, state);
  job.status = 'running';
  job.errorMessage = '';
  try {
    await qaAgentJobRepository.save(job);
  } catch (error) {
    active.delete(job.id);
    throw error;
  }
  drive(job, state)
    .catch((error) => console.error(`[BugSnap AI] QA Agent ${job.jobKey}: ${error.message}`))
    .finally(() => active.delete(job.id));
}

async function assertCanWork(job) {
  await qaAgentJobRepository.interruptStale([...active.keys()]);
  const running = await qaAgentJobRepository.runningJob();
  if (running && running.id !== job?.id) {
    throw new AppError(409, `${running.jobKey} is working. Wait for it to finish, pause for approval, or cancel it.`, undefined, { code: 'AGENT_BUSY' });
  }
  if (config.qaAgent.executionDisabled) {
    throw new AppError(503, 'Test execution is disabled on this server (QA_AGENT_EXECUTION_DISABLED).', undefined, { code: 'QA_ENVIRONMENT_UNAVAILABLE' });
  }
}

// ---------- API ----------

function validateStart(body) {
  const isObject = body && typeof body === 'object' && !Array.isArray(body);
  if (!isObject) throw new ValidationError([{ field: 'body', message: 'Request body must be a JSON object.' }]);
  const errors = [];
  if (typeof body.featureId !== 'string' || !UUID_PATTERN.test(body.featureId)) errors.push({ field: 'featureId', message: 'Choose a feature.' });
  const executedBy = body.executedBy ?? '';
  if (typeof executedBy !== 'string' || executedBy.trim().length > 100) errors.push({ field: 'executedBy', message: 'Executed by: at most 100 characters.' });
  const generate = body.generate ?? 'if-none';
  if (!['if-none', 'always'].includes(generate)) errors.push({ field: 'generate', message: 'Generate must be "if-none" or "always".' });
  if (body.analyseFailures !== undefined && typeof body.analyseFailures !== 'boolean') errors.push({ field: 'analyseFailures', message: 'Must be true or false.' });
  if (errors.length) throw new ValidationError(errors);
  return { featureId: body.featureId, options: { executedBy: executedBy.trim(), generate, analyseFailures: body.analyseFailures !== false, approvedDestructive: [] } };
}

/** POST /api/qa-agent/agent/jobs → 202 */
export async function startJob(body) {
  const { featureId, options } = validateStart(body);
  if (!(await qaFeatureRepository.findById(featureId))) throw new NotFoundError(`Feature ${featureId} was not found.`);
  await assertCanWork(null);
  const open = await qaAgentJobRepository.openForFeature(featureId);
  if (open) throw new AppError(409, `${open.jobKey} is already open for this feature. Continue or cancel it first.`, undefined, { code: 'AGENT_JOB_OPEN' });
  const job = await qaAgentJobRepository.create({ featureId, stages: newStages(), options });
  await launch(job);
  return job;
}

/** GET /api/qa-agent/agent/jobs */
export async function listJobs() {
  await qaAgentJobRepository.interruptStale([...active.keys()]);
  return qaAgentJobRepository.list();
}

/** GET /api/qa-agent/agent/jobs/:id */
export async function getJob(id) {
  assertId(id, 'agent run');
  await qaAgentJobRepository.interruptStale([...active.keys()]);
  const job = await qaAgentJobRepository.find(id);
  if (!job) throw new NotFoundError(`Agent run ${id} was not found.`);
  return job;
}

/** POST /api/qa-agent/agent/jobs/:id/continue { approveDestructive? } — after a person did what the job waits for. */
export async function continueJob(id, body = {}) {
  const job = await getJob(id);
  if (job.status !== 'waiting') throw new AppError(409, `${job.jobKey} is not waiting for you.`, undefined, { code: 'AGENT_NOT_WAITING' });
  const stage = job.stages.find((s) => s.status === 'waiting');
  if (stage.key === 'approveDestructive') {
    const ids = body?.approveDestructive ?? [];
    const allowed = new Set((job.waitingFor?.cases || []).map((c) => c.id));
    if (!Array.isArray(ids) || ids.some((x) => !allowed.has(x))) {
      throw new ValidationError([{ field: 'approveDestructive', message: 'Approvals must be IDs of the destructive tests this agent run is waiting for.' }]);
    }
    job.options = { ...job.options, approvedDestructive: [...new Set(ids)] };
  }
  await assertCanWork(job);
  stage.continued = true;
  stage.status = 'pending';
  await launch(job);
  return job;
}

/** POST /api/qa-agent/agent/jobs/:id/retry — resumes a failed or interrupted job from the stage that stopped. */
export async function retryJob(id) {
  const job = await getJob(id);
  if (!['failed', 'interrupted'].includes(job.status)) throw new AppError(409, `${job.jobKey} has not failed.`, undefined, { code: 'AGENT_NOT_FAILED' });
  await assertCanWork(job);
  for (const stage of job.stages) if (stage.status === 'failed') stage.status = 'pending';
  await launch(job);
  return job;
}

/** POST /api/qa-agent/agent/jobs/:id/cancel */
export async function cancelJob(id) {
  const job = await getJob(id);
  if (['completed', 'cancelled'].includes(job.status)) throw new AppError(409, `${job.jobKey} has already finished.`, undefined, { code: 'AGENT_FINISHED' });
  const state = active.get(job.id);
  if (state) {
    state.cancelled = true;
    if (job.currentStage === 'execute' && job.runId) await cancelRun(job.runId).catch(() => {});
    return { ...job, cancelling: true };
  }
  // Waiting, failed or interrupted: nothing is working, so it stops now.
  for (const stage of job.stages) if (['waiting', 'failed', 'running'].includes(stage.status)) stage.status = 'cancelled';
  job.status = 'cancelled';
  job.waitingFor = null;
  job.errorMessage = 'Cancelled by a person.';
  await qaAgentJobRepository.save(job);
  return getJob(id);
}
