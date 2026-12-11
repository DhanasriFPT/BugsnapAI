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
//
// Fully automatic jobs (options.autonomous, started only by the commit trigger when QA_AGENT_AUTONOMOUS
// is on, never from a request) take those decisions themselves and record that they did: test cases are
// approved by "agent", data-changing tests are approved for the isolated QA instance, and bugs are
// created for failures the analysis classifies as product defects. When the commit message has no
// acceptance criteria, their first stage infers the requirements from the code change with the AI.
// When the AI provider refuses a request (rate limit or used-up daily quota), they do not fail: they
// wait for the time the provider asks for (status "waiting", reason "ai_quota", stored in the database)
// and resume from the same stage by themselves, also after a backend restart.
// They never need a person to start or continue them either: while another agent run works they are
// queued (status "waiting", reason "queued") and start by themselves in order, oldest first; a run the
// backend stopped mid-stage resumes from that stage when the backend starts again.
import config from '../config/env.js';
import { withTransaction } from '../db/pool.js';
import { qaAgentJobRepository, qaAutomationRepository, qaFeatureRepository, qaTestCaseRepository } from '../repositories/index.js';
import { AppError, NotFoundError, ValidationError } from '../utils/errors.js';
import { assessFeatureForGeneration } from '../qa-agent/testGenerator/context.js';
import { environmentProblem } from '../qa-agent/environment/qaEnvironment.js';
import { failureSignature } from '../qa-agent/failureAnalysis/signals.js';
import { generateForFeature } from './qaTestCaseService.js';
import { MAX_AUTOMATE, generateAutomation, readiness } from './qaAutomationService.js';
import { cancelRun, startRun } from './qaExecutionService.js';
import { analyzeFailure, createDefect } from './qaFailureService.js';
import { getReport } from './qaReportService.js';
import { inferRequirements } from './qaRequirementInferenceService.js';
import { runGit } from '../qa-agent/git/gitClient.js';
import { AI_QUOTA, formatWait, isAiRateLimit, planAiQuotaWait } from '../qa-agent/agent/aiQuotaWait.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ACTIVE_RUN = ['queued', 'starting', 'running'];
const FAILED = ['failed', 'timed_out', 'error'];
const MAX_ANALYSES = 10;
const POLL_MS = 1000;
// Fully automatic jobs wait while another run uses the QA instance or the agent, instead of failing.
// They wait as long as it takes: each run they wait for has its own time limit.
export const busyWait = { retryMs: 5000 };
// waitingFor.reason of a fully automatic job queued behind another agent run.
export const QUEUED = 'queued';
const AUTO_RESUME = new Set([AI_QUOTA, QUEUED]);

// Only in fully automatic runs for a commit without written acceptance criteria.
export const INFER_STAGE = ['infer', 'Infer requirements from the commit (AI)'];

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
  async infer(job) {
    const feature = await loadFeature(job);
    if (feature.acceptanceCriteria.length > 0) {
      return { status: 'skipped', message: 'The feature already has acceptance criteria: nothing to infer.' };
    }
    const commit = job.options.inferFromCommit;
    const body = await runGit(['log', '-1', '--format=%b', commit.commit]);
    const inferred = await inferRequirements(feature, { ...commit, body });
    if (!inferred.criteria) {
      // Nothing observable to test (e.g. a refactoring): the run ends here, without test cases.
      return {
        status: 'done',
        stop: true,
        message: `No test cases generated: the AI found no behaviour a user or API client could observe. ${inferred.noBehaviourReason}`.trim(),
      };
    }
    return {
      status: 'done',
      message: `${inferred.criteria} acceptance criteria inferred by the AI from the code change (${inferred.confidence} confidence, not verified by a person).`,
    };
  },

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
    if (drafts.length > 0 && job.options.autonomous) {
      // No person in this mode: the agent approves its own drafts, recorded as approved by "agent".
      const ids = await withTransaction((client) => qaTestCaseRepository.approve(client, drafts.map((c) => c.id), 'agent'));
      return this.approveSelected(job, await qaTestCaseRepository.list({ featureId: job.featureId }), ids.length);
    }
    if (drafts.length > 0 && !stage.continued) {
      return {
        status: 'waiting',
        message: `${plural(drafts.length, 'draft test case')} need review. Approve the ones to test, then continue.`,
        waitingFor: { stage: 'approve', drafts: drafts.map(brief) },
      };
    }
    return this.approveSelected(job, cases, 0);
  },

  /** Selects the approved, automatable test cases of the feature for this job. */
  async approveSelected(job, cases, autoApproved) {
    const drafts = cases.filter((c) => c.status === 'draft');
    const approved = cases.filter((c) => c.status === 'approved' && c.automationFeasibility === 'automatable');
    if (approved.length === 0) {
      throw new AppError(409, 'No approved test case can be automated: approve test cases first (manual-only cases are not automated).', undefined, { code: 'NOTHING_APPROVED' });
    }
    const selected = approved.slice(0, Math.min(MAX_AUTOMATE, config.qaAgent.execution.maxCasesPerRun));
    job.testCaseIds = selected.map((c) => c.id);
    const manual = cases.filter((c) => c.status === 'approved' && c.automationFeasibility === 'manual_required').length;
    const notes = [
      autoApproved ? `${autoApproved} approved automatically by the agent, not reviewed by a person` : '',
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
    if (job.options.autonomous) {
      // They only ever run on the isolated QA instance, whose database is emptied before every run.
      job.options.approvedDestructive = [...new Set([...(job.options.approvedDestructive || []), ...needApproval.map((c) => c.id)])];
      return {
        status: 'done',
        message: `${plural(needApproval.length, 'data-changing test')} approved automatically by the agent for the isolated QA instance (${needApproval.map((c) => c.caseKey).join(', ')}).`,
      };
    }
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
      const request = {
        testCaseIds: job.testCaseIds,
        approveDestructive: (job.options.approvedDestructive || []).filter((id) => job.testCaseIds.includes(id)),
        executedBy: job.options.executedBy || '',
        testSuite: `${job.jobKey}: ${feature.featureKey} ${feature.name}`.slice(0, 200),
      };
      run = job.options.autonomous ? await startWhenFree(job, stage, state, request) : await startRun(request);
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
        // Fully automatic: wait for the AI quota (analyses done so far are kept) rather than leave
        // failures unanalysed, which would also keep their bugs from being created.
        if (job.options.autonomous && isAiRateLimit(error)) throw error;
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

  async defects(job, stage, state) {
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
    if (job.options.autonomous) return createDefectsAutomatically(job, state, { proposed, reported, notDefects });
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

/** Fully automatic jobs: start the run, waiting (without a limit) while another run uses the QA instance. */
async function startWhenFree(job, stage, state, request) {
  for (;;) {
    try {
      return await startRun(request);
    } catch (error) {
      if (error.code !== 'RUN_IN_PROGRESS') throw error;
      if (state.cancelled) throw new CancelledError('Cancelled by a person.');
      if (!stage.message) {
        stage.message = 'Another test run is using the QA instance: waiting for it to finish.';
        await qaAgentJobRepository.save(job);
      }
      await sleep(busyWait.retryMs);
    }
  }
}

/**
 * Fully automatic jobs: a BugSnap bug for each failure the analysis classified as a product defect
 * (an earlier bug for the same failure is linked instead). Failures without a clear classification
 * ("unknown" or not analysed) are left for a person; test issues and environment problems never
 * become bugs. Nothing is sent to Jira or FlowPilot.
 */
async function createDefectsAutomatically(job, state, { proposed, reported, notDefects }) {
  const created = [];
  const linked = [];
  const leftForPerson = [];
  const errors = [];
  for (const entry of proposed) {
    if (state.cancelled) throw new CancelledError('Cancelled during defect creation.');
    if (entry.classification !== 'product_defect') {
      leftForPerson.push(entry);
      continue;
    }
    try {
      const { defect, created: isNew } = await createDefect(job.runId, entry.resultId, {}, { createdBy: 'agent' });
      (isNew ? created : linked).push({ ...entry, captureId: defect.captureId });
    } catch (error) {
      errors.push({ ...entry, message: error.message });
    }
  }
  return {
    status: 'done',
    message:
      `${plural(created.length, 'bug')} created automatically for product defects` +
      `${linked.length ? `, ${linked.length} linked to an existing bug` : ''}, ${reported.length} already reported, ` +
      `${plural(notDefects.length, 'failure')} not classified as a product defect` +
      `${leftForPerson.length ? `, ${leftForPerson.length} unclear (left for a person on the run page)` : ''}` +
      `${errors.length ? `; ${errors.length} could not be created: ${errors[0].message}` : ''}.`,
    details: { created, linked, reported, notDefects, leftForPerson, errors },
  };
}

// ---------- Driving a job ----------

function newStages(options = {}) {
  const stages = options.inferFromCommit ? [INFER_STAGE, ...STAGES] : STAGES;
  return stages.map(([key, label]) => ({ key, label, status: 'pending', startedAt: null, finishedAt: null, message: '', attempts: 0 }));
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
      if (job.options.aiQuotaSince) delete job.options.aiQuotaSince; // progress: the wait limit starts again
      if (outcome.stop) {
        for (const later of job.stages) {
          if (later.status === 'pending') Object.assign(later, { status: 'skipped', message: 'Not needed: there is nothing to test.' });
        }
      }
      await qaAgentJobRepository.save(job);
    }
    job.status = 'completed';
    job.currentStage = '';
    await qaAgentJobRepository.save(job);
    console.log(`[BugSnap AI] QA Agent ${job.jobKey} completed.`);
  } catch (caught) {
    let error = caught;
    const stage = job.stages.find((s) => s.status === 'running');
    const cancelled = error instanceof CancelledError || state.cancelled;
    if (!cancelled && stage && job.options.autonomous && isAiRateLimit(error)) {
      const plan = planAiQuotaWait({
        retryAfterSeconds: error.retryAfterSeconds,
        now: Date.now(),
        since: job.options.aiQuotaSince,
        maxWaitMs: config.qaAgent.aiQuotaMaxWaitMs,
      });
      if (!plan.giveUp) {
        await waitForAiQuota(job, stage, plan, error);
        return;
      }
      error = new AppError(
        429,
        `The AI service kept refusing requests (rate limit or used-up quota) for ${formatWait(plan.waitedMs)} without progress, ` +
          `longer than QA_AGENT_AI_QUOTA_MAX_WAIT_MS allows. Retry this agent run when the quota is available again.`,
        undefined,
        { code: 'AI_RATE_LIMITED' }
      );
    }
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

// ---------- Waiting for the AI quota (fully automatic runs) ----------

/** jobId → timer that resumes a job waiting for the AI quota */
const resumeTimers = new Map();
const MAX_TIMER_MS = 2_147_000_000; // setTimeout's limit (~24.8 days)

/** Saves the job as waiting for the AI quota and arms the timer that resumes it. */
async function waitForAiQuota(job, stage, plan, error) {
  Object.assign(stage, {
    status: 'waiting',
    finishedAt: null,
    aiQuotaWaits: (stage.aiQuotaWaits || 0) + 1,
    message:
      `The AI service refused the request (rate limit or used-up quota). The agent resumes this stage by itself ` +
      `in about ${formatWait(plan.delayMs)}, when the provider allows requests again.`,
  });
  job.status = 'waiting';
  job.waitingFor = { stage: stage.key, reason: AI_QUOTA, resumeAt: plan.resumeAt, since: plan.since };
  job.options.aiQuotaSince = plan.since;
  await qaAgentJobRepository.save(job);
  console.warn(
    `[BugSnap AI] QA Agent ${job.jobKey}: the AI quota is used up at "${stage.key}" (${error.logMessage || error.message}); ` +
      `resuming at ${plan.resumeAt}.`
  );
  scheduleAiResume(job.id, plan.resumeAt);
}

function scheduleAiResume(jobId, resumeAt) {
  clearTimeout(resumeTimers.get(jobId));
  const delay = Math.min(Math.max(Date.parse(resumeAt) - Date.now(), 0), MAX_TIMER_MS);
  const timer = setTimeout(() => {
    resumeTimers.delete(jobId);
    resumeAfterAiQuota(jobId).catch((error) => {
      // e.g. the database was briefly unavailable: try again, so the run is never left waiting for a person.
      console.error(`[BugSnap AI] QA Agent: could not resume agent run ${jobId}, trying again in a minute: ${error.message}`);
      scheduleAiResume(jobId, soon(60_000));
    });
  }, delay);
  timer.unref?.();
  resumeTimers.set(jobId, timer);
}

const soon = (ms) => new Date(Date.now() + ms).toISOString();

/** A fully automatic job that is waiting and resumes by itself (AI quota or queued behind another run). */
const resumesByItself = (job) => job?.status === 'waiting' && AUTO_RESUME.has(job.waitingFor?.reason);

/** Timer callback: starts a job that waited for the AI quota or for its turn, if it is still its turn. */
async function resumeAfterAiQuota(jobId) {
  const job = await qaAgentJobRepository.find(jobId);
  // Cancelled, continued by a person, or deleted meanwhile: nothing to do.
  if (!resumesByItself(job)) return;
  // It waited again since this timer was set (e.g. after "Try now"): wait for the newer time.
  if (Date.parse(job.waitingFor.resumeAt) > Date.now() + 1000) return scheduleAiResume(jobId, job.waitingFor.resumeAt);
  if (active.has(job.id)) return scheduleAiResume(jobId, soon(1000));
  // Oldest first: an older job that may start now goes before this one.
  const due = (await qaAgentJobRepository.waitingToResume()).find((other) => (Date.parse(other.waitingFor.resumeAt) || 0) <= Date.now() + 1000);
  if (due && due.id !== job.id) return scheduleAiResume(jobId, soon(busyWait.retryMs));
  try {
    await assertCanWork(job);
  } catch (error) {
    if (error.code === 'AGENT_BUSY') return scheduleAiResume(jobId, soon(busyWait.retryMs)); // one agent run works at a time
    // Never left behind (it would also hold up the runs queued after it): try again in a minute.
    console.error(`[BugSnap AI] QA Agent ${job.jobKey} could not resume by itself, trying again in a minute: ${error.message}`);
    return scheduleAiResume(jobId, soon(60_000));
  }
  const stage = job.stages.find((s) => s.status === 'waiting');
  if (stage) stage.status = 'pending';
  const reason = job.waitingFor.reason;
  job.waitingFor = null;
  console.log(
    reason === QUEUED
      ? `[BugSnap AI] QA Agent ${job.jobKey}: its turn has come, starting "${stage?.key}".`
      : `[BugSnap AI] QA Agent ${job.jobKey}: resuming "${stage?.key}" after waiting for the AI quota.`
  );
  await launch(job);
}

/** Saves a fully automatic job as queued behind the agent run that is working, and arms its timer. */
async function queueJob(job, busyMessage) {
  const stage = job.stages.find((s) => !['done', 'skipped'].includes(s.status)) || job.stages[0];
  Object.assign(stage, { status: 'waiting', finishedAt: null, message: queuedMessage(busyMessage) });
  job.status = 'waiting';
  job.currentStage = stage.key;
  job.waitingFor = { stage: stage.key, reason: QUEUED, resumeAt: new Date().toISOString(), since: new Date().toISOString() };
  await qaAgentJobRepository.save(job);
  scheduleAiResume(job.id, job.waitingFor.resumeAt);
}

// "AGENT-016 is working. Wait for it to finish, …": the advice to a person is left out here.
const busyReason = (busyMessage) => (busyMessage || '').replace(/ Wait for it.*$/, '');
const queuedMessage = (busyMessage) =>
  `Queued: ${busyMessage ? `${busyReason(busyMessage)} ` : ''}This run starts by itself when it is its turn (one agent run works at a time, oldest first).`;

/**
 * At backend start, so fully automatic runs never need a person:
 *   - re-arms the timers of runs waiting for the AI quota or queued behind another run;
 *   - queues runs the backend stopped mid-stage (in the last QA_AGENT_AI_QUOTA_MAX_WAIT_MS); they
 *     continue from the interrupted stage.
 */
export async function resumeAutomaticAgentRuns() {
  if (config.qaAgent.executionDisabled) return 0;
  await qaAgentJobRepository.interruptStale([...active.keys()]);
  const interrupted = await qaAgentJobRepository.interruptedAutonomous(config.qaAgent.aiQuotaMaxWaitMs);
  for (const job of interrupted) {
    for (const stage of job.stages) if (stage.status === 'failed') stage.status = 'pending';
    job.errorMessage = '';
    await queueJob(job, 'The backend restarted during this run; it continues from the interrupted stage.');
  }
  const jobs = (await qaAgentJobRepository.waitingToResume()).filter((job) => !interrupted.some((i) => i.id === job.id));
  for (const job of jobs) scheduleAiResume(job.id, job.waitingFor.resumeAt || soon(0));
  const count = jobs.length + interrupted.length;
  if (count) {
    console.log(
      `[BugSnap AI] QA Agent: ${count} fully automatic agent run(s) continue by themselves` +
        `${interrupted.length ? ` (${interrupted.length} interrupted by the restart)` : ''}.`
    );
  }
  return count;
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

/**
 * Fully automatic agent run for a feature (commit trigger only; not reachable from a request).
 * @returns {Promise<object>} the job, already working
 */
export async function startAutonomousJob(featureId, executedBy = 'Commit hook', { inferFromCommit = null } = {}) {
  if (!(await qaFeatureRepository.findById(featureId))) throw new NotFoundError(`Feature ${featureId} was not found.`);
  const open = await qaAgentJobRepository.openForFeature(featureId);
  if (open) throw new AppError(409, `${open.jobKey} is already open for this feature.`, undefined, { code: 'AGENT_JOB_OPEN' });
  const options = { executedBy, generate: 'if-none', analyseFailures: true, approvedDestructive: [], autonomous: true };
  // { commit, shortSha, subject }: the requirements are inferred from this commit first.
  if (inferFromCommit) options.inferFromCommit = inferFromCommit;
  let busy = null;
  try {
    await assertCanWork(null);
    // Older queued runs go first.
    if ((await qaAgentJobRepository.waitingToResume()).some((job) => job.waitingFor.reason === QUEUED)) busy = 'Older agent runs are queued.';
  } catch (error) {
    if (error.code !== 'AGENT_BUSY') throw error;
    busy = error.message;
  }
  const stages = newStages(options);
  if (busy) {
    // Created already waiting, so it never counts as the working run; started by its timer.
    const now = new Date().toISOString();
    Object.assign(stages[0], { status: 'waiting', message: queuedMessage(busy) });
    const waitingFor = { stage: stages[0].key, reason: QUEUED, resumeAt: now, since: now };
    const job = await qaAgentJobRepository.create({ featureId, stages, options, status: 'waiting', waitingFor });
    console.log(`[BugSnap AI] QA Agent ${job.jobKey}: queued, starts by itself when it is its turn. ${busyReason(busy)}`);
    scheduleAiResume(job.id, now);
    return job;
  }
  const job = await qaAgentJobRepository.create({ featureId, stages, options });
  await launch(job);
  return job;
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

/**
 * POST /api/qa-agent/agent/jobs/:id/continue { approveDestructive? } — after a person did what the job
 * waits for. For a run waiting for the AI quota it means "try now" (it waits again if still refused).
 */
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
  const quota = job.waitingFor?.reason === AI_QUOTA;
  if (quota) {
    clearTimeout(resumeTimers.get(job.id));
    resumeTimers.delete(job.id);
    job.waitingFor = null;
  } else {
    stage.continued = true;
  }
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
  clearTimeout(resumeTimers.get(job.id));
  resumeTimers.delete(job.id);
  for (const stage of job.stages) {
    if (['waiting', 'failed', 'running'].includes(stage.status)) Object.assign(stage, { status: 'cancelled', message: 'Cancelled by a person.' });
  }
  job.status = 'cancelled';
  job.waitingFor = null;
  job.errorMessage = 'Cancelled by a person.';
  await qaAgentJobRepository.save(job);
  return getJob(id);
}
