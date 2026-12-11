// AI QA Agent: CI/CD pipelines.
//
// A CI job (scripts/qa-ci.js, run by .github/workflows/qa-agent.yml) or a person starts a pipeline for
// a commit. This service takes it through 11 stages, reusing the existing agent services; it does not
// add a second agent:
//    1 detect     git diff of the right revisions (merge base for pull requests, previous push, first
//                 parent, initial commit), with safe fallbacks for force pushes and shallow clones
//    2 impact     rule-based change classification, impact analysis (impactAnalyzer) and mapping onto
//                 the features that have approved tests (high / medium / low = uncertain)
//    3 agent      the pipeline is accepted by the agent: its execution ID is the pipeline key
//    4 generate   optional AI test design (existing requirement inference + test generation); the
//                 result is DRAFTS waiting for a person; they never run in CI. With the gate policy
//                 "autonomous" (fully automatic, like the local commit mode) the agent approves them,
//                 generates and validates their automation, and they run with the approved tests
//    5 validate   approved tests in scope: step plans compiled again and loaded by Playwright
//    6 execute    real Playwright runs on the isolated QA instance (qaExecutionService)
//    7 analyze    AI failure analysis when available (qaFailureService), else rule-based signals
//    8 defects    defect drafts with duplicate detection; created only when the policy says so and the
//                 database is persistent (never on a CI runner)
//    9 report     the 11-section report (built on request from stored data)
//   10 gate       quality gate (qualityGate.js) on the real results
//   11 publish    the CI command uploads artifacts, comments and records it here
// Nothing is reported as passed unless Playwright ran it and it passed. Any stage that cannot finish
// ends the pipeline as failed with the gate BLOCKED and the reason recorded; no result is invented.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import config from '../config/env.js';
import { withTransaction } from '../db/pool.js';
import { qaAutomationRepository, qaCiRepository, qaFeatureRepository, qaTestCaseRepository } from '../repositories/index.js';
import { AppError, NotFoundError, ValidationError } from '../utils/errors.js';
import { diffBranches, diffCommit, listRepositoryFiles, readRepositoryFile, resolveCommit, runGit } from '../qa-agent/git/gitClient.js';
import { analyzeImpact } from '../qa-agent/featureAnalyzer/impactAnalyzer.js';
import { compilePlan } from '../qa-agent/automation/stepPlan.js';
import { computeSignals, failureSignature } from '../qa-agent/failureAnalysis/signals.js';
import { parseCommitMessage } from '../qa-agent/commitTrigger/commitMessage.js';
import { MODES, TRIGGERS } from '../qa-agent/ci/githubEvent.js';
import { classifyChange } from '../qa-agent/ci/changeClassifier.js';
import { isSmoke, mapFeatures, selectScope } from '../qa-agent/ci/scopeSelector.js';
import { evaluateGate, parseGateConfig } from '../qa-agent/ci/qualityGate.js';
import { buildCatalog, parseCatalog } from '../qa-agent/ci/catalog.js';
import { buildPipelineReport, pipelineTotals } from '../qa-agent/ci/pipelineReport.js';
import { renderPipelineHtml, renderPipelineJunit, renderPipelinePdf, renderPipelineXlsx } from '../qa-agent/ci/pipelineRenderers.js';
import { createGithubClient } from '../qa-agent/ci/githubApi.js';
import { MAX_AUTOMATE, checkCompiled, generateAutomation, readiness } from './qaAutomationService.js';
import { cancelRun, startRun } from './qaExecutionService.js';
import { analyzeFailure, createDefect } from './qaFailureService.js';
import { createFeature } from './qaFeatureService.js';
import { generateForFeature } from './qaTestCaseService.js';
import { inferRequirements } from './qaRequirementInferenceService.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA = /^[0-9a-f]{40}$/;
const BRANCH = /^[A-Za-z0-9._/-]{1,200}$/;
const KEY = /^[A-Za-z0-9:._/@-]{8,200}$/;
const FINISHED_RUN = new Set(['passed', 'failed', 'error', 'cancelled']);
const FINISHED = new Set(['completed', 'failed', 'cancelled']);
export const STAGES = [
  ['detect', 'Detect code changes'],
  ['impact', 'Analyze feature impact'],
  ['agent', 'Trigger AI QA Agent'],
  ['generate', 'Generate test cases'],
  ['validate', 'Validate automation scripts'],
  ['execute', 'Execute Playwright tests'],
  ['analyze', 'Analyze failures'],
  ['defects', 'Prepare defect reports'],
  ['report', 'Generate detailed reports'],
  ['gate', 'Evaluate quality gates'],
  ['publish', 'Publish reports and notify'],
];
export const REPORT_FORMATS = {
  json: { type: 'application/json; charset=utf-8', extension: 'json' },
  html: { type: 'text/html; charset=utf-8', extension: 'html' },
  xlsx: { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', extension: 'xlsx' },
  pdf: { type: 'application/pdf', extension: 'pdf' },
  junit: { type: 'application/xml; charset=utf-8', extension: 'junit.xml' },
};
export const BUNDLE_FORMAT = 'bugsnap-qa-ci-bundle';

// Overridable in tests only.
export const timing = { busyRetryMs: 10_000, busyGiveUpMs: 30 * 60_000, pollMs: 2_000, environmentRetries: 1 };

const log = (message) => console.log(`[BugSnap AI] QA CI: ${message}`);
const warn = (message) => console.warn(`[BugSnap AI] QA CI: ${message}`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const links = () => ({ api: `http://localhost:${config.port}`, app: config.frontendUrl });
const ci = () => config.qaAgent.ci;

/** One pipeline at a time, in the order received. */
let queue = Promise.resolve();
/** Pipelines this process works on: id → { cancelled, runId } */
const active = new Map();

class PipelineStop extends Error {}

// ---------- Request validation ----------

const text = (value, max) => (typeof value === 'string' ? value.replace(/\0/g, '').slice(0, max) : '');
const isObject = (value) => value && typeof value === 'object' && !Array.isArray(value);

function validateRequest(body) {
  if (!isObject(body)) throw new ValidationError([{ field: 'body', message: 'Request body must be a JSON object.' }]);
  const errors = [];
  const need = (ok, field, message) => !ok && errors.push({ field, message });
  need(SHA.test(body.headSha || ''), 'headSha', 'headSha: a full 40-character commit SHA.');
  need(body.baseSha === undefined || body.baseSha === null || SHA.test(body.baseSha), 'baseSha', 'baseSha: a full commit SHA or null.');
  need(TRIGGERS.includes(body.trigger), 'trigger', `trigger: one of ${TRIGGERS.join(', ')}.`);
  need(MODES.includes(body.mode), 'mode', `mode: one of ${MODES.join(', ')}.`);
  for (const field of ['branch', 'targetBranch', 'defaultBranch']) {
    need(body[field] === undefined || body[field] === null || (BRANCH.test(body[field]) && !body[field].includes('..')), field, `${field}: a branch name.`);
  }
  need(body.idempotencyKey === undefined || KEY.test(body.idempotencyKey), 'idempotencyKey', 'idempotencyKey: 8-200 letters, digits or :._/@-.');
  need(body.compare === undefined || ['merge_base', 'previous_push', 'default_branch'].includes(body.compare), 'compare', 'compare: merge_base, previous_push or default_branch.');
  need(body.gates === undefined || isObject(body.gates), 'gates', 'gates: a quality gate configuration object.');
  need(body.previous === undefined || body.previous === null || (isObject(body.previous) && Array.isArray(body.previous.results) && body.previous.results.length <= 5000), 'previous', 'previous: { label, results: [{ caseKey, status }] }.');
  if (errors.length) throw new ValidationError(errors);

  const ciInfo = isObject(body.ci) ? body.ci : {};
  const pr = isObject(body.pullRequest) ? body.pullRequest : null;
  const runId = Number.isInteger(ciInfo.workflowRunId) && ciInfo.workflowRunId > 0 ? ciInfo.workflowRunId : null;
  const attempt = Number.isInteger(ciInfo.runAttempt) && ciInfo.runAttempt > 0 ? ciInfo.runAttempt : 1;
  const repository = /^[A-Za-z0-9._-]{1,100}\/[A-Za-z0-9._-]{1,100}$/.test(ciInfo.repository || '') ? ciInfo.repository : '';
  return {
    idempotencyKey: body.idempotencyKey || (runId ? `github:${repository || 'repo'}:${runId}:${attempt}` : `local:${body.headSha}:${body.mode}:${crypto.randomUUID()}`),
    eventName: text(body.eventName, 40) || 'local',
    trigger: body.trigger,
    mode: body.mode,
    branch: body.branch || '',
    targetBranch: body.targetBranch || '',
    defaultBranch: body.defaultBranch || 'main',
    headSha: body.headSha,
    baseSha: body.baseSha || null,
    compare: body.compare || (body.baseSha ? 'previous_push' : 'default_branch'),
    forced: body.forced === true,
    repository,
    commit: { message: text(body.commit?.message, 4000), author: text(body.commit?.author, 100) },
    pullRequest: pr && Number.isInteger(pr.number) ? { number: pr.number, title: text(pr.title, 300), url: /^https:\/\//.test(pr.url || '') ? text(pr.url, 300) : '', fork: pr.fork === true } : null,
    ci: {
      provider: 'github', repository, workflowRunId: runId, runAttempt: attempt,
      runNumber: Number.isInteger(ciInfo.runNumber) ? ciInfo.runNumber : null,
      runUrl: /^https:\/\//.test(ciInfo.runUrl || '') ? text(ciInfo.runUrl, 300) : null,
      actor: text(ciInfo.actor, 100),
    },
    buildVersion: text(body.buildVersion, 100),
    gates: body.gates,
    gatesSource: text(body.gatesSource, 200) || null,
    previous: body.previous
      ? { label: text(body.previous.label, 100) || 'previous pipeline', executionCoverage: typeof body.previous.executionCoverage === 'number' ? body.previous.executionCoverage : null,
          results: body.previous.results.filter((r) => isObject(r) && typeof r.caseKey === 'string').map((r) => ({ caseKey: r.caseKey.slice(0, 40), status: text(r.status, 12) })) }
      : null,
    // A fork's pull request never gets AI (GitHub gives it no secrets anyway).
    ai: body.ai !== false && !(pr && pr.fork === true),
  };
}

function assertEnabled() {
  if (!ci().enabled) throw new AppError(409, 'CI/CD pipelines are turned off (QA_CI_ENABLED=false in backend/.env).', undefined, { code: 'CI_DISABLED' });
  if (config.qaAgent.executionDisabled) {
    throw new AppError(409, 'Test execution is disabled on this server (QA_AGENT_EXECUTION_DISABLED): it does not run pipelines. It can still import their results.', undefined, { code: 'CI_DISABLED' });
  }
}

const assertId = (id) => {
  if (typeof id !== 'string' || !UUID.test(id)) throw new AppError(400, 'Invalid pipeline ID.', undefined, { code: 'VALIDATION_FAILED' });
};

// ---------- Starting ----------

/**
 * POST /api/qa-agent/ci/pipelines — 202 with the pipeline (its key is the execution ID).
 * The same idempotency key twice returns the existing pipeline (duplicate: true): a retried request
 * or a re-delivered event never starts a second pipeline.
 */
export async function startPipeline(body) {
  assertEnabled();
  const request = validateRequest(body);
  const existing = await qaCiRepository.findByIdempotencyKey(request.idempotencyKey);
  if (existing) return { pipeline: existing, duplicate: true };
  try {
    await resolveCommit(request.headSha, 'headSha');
  } catch {
    throw new ValidationError([{ field: 'headSha', message: `Commit ${request.headSha.slice(0, 12)} is not in the repository this backend analyses (QA_AGENT_REPO_DIR).` }]);
  }
  const { config: gates, errors: gateErrors } = await loadGates(request);
  const pipeline = await qaCiRepository.create({
    idempotencyKey: request.idempotencyKey,
    origin: 'local',
    provider: 'github',
    repository: request.repository,
    eventName: request.eventName,
    trigger: request.trigger,
    mode: request.mode,
    branch: request.branch,
    targetBranch: request.targetBranch,
    headSha: request.headSha,
    baseSha: request.baseSha,
    commit: { ...request.commit, shortSha: request.headSha.slice(0, 7) },
    pullRequest: request.pullRequest,
    buildVersion: request.buildVersion,
    ci: request.ci,
    status: 'received',
    stages: STAGES.map(([id, name]) => ({ id, name, status: 'pending', message: '', startedAt: null, finishedAt: null, attempts: 0 })),
    defectPolicy: gates.policy.defects,
    previous: request.previous,
  });
  if (!pipeline) return { pipeline: await qaCiRepository.findByIdempotencyKey(request.idempotencyKey), duplicate: true };
  await qaCiRepository.audit(pipeline.id, { actor: request.ci.actor || 'local', action: 'received', detail: `${request.trigger} on ${request.branch || 'detached'} @ ${request.headSha.slice(0, 7)} (${request.mode})` });
  log(`${pipeline.pipelineKey} received: ${request.trigger} ${request.branch || ''} @ ${request.headSha.slice(0, 7)}, scope ${request.mode}.`);

  const state = { cancelled: false, runId: null };
  active.set(pipeline.id, state);
  queue = queue
    .then(() => processPipeline(pipeline, request, gates, gateErrors, state))
    .catch((error) => warn(`${pipeline.pipelineKey} stopped unexpectedly: ${error.message}`))
    .finally(() => active.delete(pipeline.id));
  return { pipeline, duplicate: false };
}

/** The gate configuration: sent by the CI command (read from the target branch) or the repository's file. */
async function loadGates(request) {
  let raw = request.gates;
  if (raw === undefined) {
    const file = readRepositoryFile(ci().gatesFile);
    if (file !== null) {
      try {
        raw = JSON.parse(file);
      } catch {
        return { config: parseGateConfig(undefined).config, errors: [`${ci().gatesFile} is not valid JSON.`] };
      }
    }
  }
  return parseGateConfig(raw);
}

// ---------- Processing ----------

async function processPipeline(pipeline, request, gates, gateErrors, state) {
  const deadline = Date.now() + ci().pipelineTimeoutMs;
  let stages = pipeline.stages;
  const data = { change: {}, impact: {}, selection: {}, runIds: [], failures: [], defects: [] };
  const save = (values) => qaCiRepository.update(pipeline.id, values);
  const setStage = async (id, status, message = '') => {
    const now = new Date().toISOString();
    stages = stages.map((s) => (s.id !== id ? s : {
      ...s, status, message: message.slice(0, 1000),
      startedAt: s.startedAt || now,
      finishedAt: ['completed', 'failed', 'skipped'].includes(status) ? now : null,
      attempts: status === 'running' ? s.attempts + 1 : s.attempts,
    }));
    await save({ stages });
    if (status !== 'running') await qaCiRepository.audit(pipeline.id, { actor: 'agent', action: `stage ${id} ${status}`, detail: message.slice(0, 300) });
  };
  const check = () => {
    if (state.cancelled) throw new PipelineStop('Cancelled by a person.');
    if (Date.now() > deadline) throw new PipelineStop(`The pipeline exceeded its time limit (${Math.round(ci().pipelineTimeoutMs / 60_000)} min, QA_CI_PIPELINE_TIMEOUT_MS).`);
  };
  let current = 'detect';
  const stage = async (id, work) => {
    check();
    current = id;
    await setStage(id, 'running');
    const outcome = await work();
    const [status, message] = Array.isArray(outcome) ? outcome : ['completed', outcome || ''];
    await setStage(id, status, message);
  };

  try {
    await save({ status: 'running' });
    if (gateErrors.length) throw new Error(`The quality gate configuration is invalid: ${gateErrors.join(' ')}`);

    // 1. Detect
    await stage('detect', async () => {
      const diff = await resolveDiff(request);
      data.change = { files: diff.files, totalFiles: diff.totalFiles, commits: diff.commits.slice(0, 50) };
      data.compared = diff.compared;
      if (diff.compared.escalate && request.mode !== 'full') {
        data.mode = 'full';
        data.compared.description += ' The test scope was widened to the full regression.';
      }
      await save({ compared: data.compared, change: data.change, baseSha: diff.compared.baseSha || request.baseSha, ...(data.mode ? { mode: data.mode } : {}) });
      return `${diff.totalFiles} changed file(s). ${diff.compared.description}`;
    });

    // 2. Impact
    let catalogFeatures = [];
    let candidates = [];
    await stage('impact', async () => {
      const messages = [request.commit.message, ...data.change.commits.map((c) => c.subject)].filter(Boolean);
      const classification = classifyChange(data.change.files, messages);
      const repoFiles = await listRepositoryFiles();
      const impact = data.change.files.length ? analyzeImpact(data.change.files, { files: repoFiles, readFile: readRepositoryFile }) : { modules: [], relatedApis: [], uiPages: [], relatedTests: [], risk: { level: 'low', reasons: ['No changed files.'] } };
      const counts = await qaTestCaseRepository.countsByFeature();
      const withCases = (await qaFeatureRepository.list()).filter((f) => counts.get(f.id)?.total > 0);
      catalogFeatures = (await Promise.all(withCases.map((f) => qaFeatureRepository.findById(f.id)))).filter(Boolean);
      const changeFeature = { id: 'change', changedFiles: data.change.files, impactedModules: impact.modules, relatedApis: impact.relatedApis, uiPages: impact.uiPages };
      const mapped = mapFeatures(changeFeature, catalogFeatures);
      data.change.classification = classification;
      data.impact = {
        mapped: mapped.map((m) => ({ featureId: m.feature.id, featureKey: m.feature.featureKey, name: m.feature.name, confidence: m.confidence, reasons: m.reasons, uncertain: m.uncertain })),
        modules: impact.modules.slice(0, 200),
        apis: impact.relatedApis.slice(0, 200),
        pages: impact.uiPages.slice(0, 100),
        risk: impact.risk,
      };
      data.mapped = mapped;
      candidates = await qaTestCaseRepository.list({});
      await save({ change: data.change, impact: data.impact });
      const uncertain = mapped.filter((m) => m.uncertain).length;
      return `${classification.categories.map((c) => c.label).join(', ')} (${classification.confidence} confidence). ${mapped.length - uncertain} feature(s) mapped, ${uncertain} uncertain.`;
    });

    // 3. The agent accepted the pipeline.
    await stage('agent', async () => `Accepted by the BugSnap QA Agent: execution ID ${pipeline.pipelineKey}.`);

    // Scope (needed by generate/validate).
    const mode = data.mode || request.mode;
    const scripts = await qaAutomationRepository.scriptsFor(candidates.map((c) => c.id));
    const manual = candidates.filter((c) => c.status === 'approved' && c.automationFeasibility === 'manual_required');
    const automatable = candidates.filter((c) => c.automationFeasibility !== 'manual_required');
    const skipFor = gates.policy.skipExecutionFor.includes(data.change.classification.primary) ? data.change.classification.primary : null;
    // Fully automatic: only with AI (never for forks); data-changing tests run on the throw-away QA instance.
    // Only on a CI runner: its database is thrown away after the job, so data-changing tests are harmless there.
    const autonomous = gates.policy.autonomous && ci().runner && aiAvailable(request);
    const scope = selectScope({
      mode,
      mapped: data.mapped,
      cases: automatable,
      readinessOf: (c) => readiness(c, scripts.get(c.id)),
      policy: { ...gates.policy, runDataChangingTests: gates.policy.runDataChangingTests || autonomous },
      maxPerRun: config.qaAgent.execution.maxCasesPerRun,
    });
    const inScopeManual = manual.filter((c) => mode === 'full' || mode === 'release' || data.mapped.some((m) => m.feature.id === c.feature.id && !m.uncertain));
    data.selection = {
      selected: scope.selected,
      leftOut: [
        ...scope.leftOut.map((c) => ({ ...c, automated: false })),
        ...inScopeManual.map((c) => ({ id: c.id, caseKey: c.caseKey, title: c.title, featureKey: c.feature.featureKey, reason: 'Manual test case.', status: 'MANUAL' })),
      ],
      pendingApproval: scope.pendingApproval,
      blocked: [],
      reasons: scope.reasons,
      catalog: { features: catalogFeatures.length, approvedTestCases: candidates.filter((c) => c.status === 'approved').length },
      executionSkipped: skipFor ? `${data.change.classification.categories[0]?.label || skipFor}: the policy skips test execution for this kind of change.` : null,
      autonomous: {
        enabled: autonomous,
        reason: autonomous
          ? 'Fully automatic (policy "autonomous"): the agent approves and runs the test cases it generates, and runs data-changing tests. They were not reviewed by a person.'
          : gates.policy.autonomous ? `Policy "autonomous" is on, but ${!ci().runner ? 'this backend is not a CI runner (QA_CI_RUNNER=false)' : request.pullRequest?.fork ? 'this pull request comes from a fork' : 'AI is not available'}: approved tests only.` : null,
      },
    };
    if (skipFor) data.selection.skippedSelected = data.selection.selected.splice(0);

    // 4. Generate (optional AI). Drafts only, unless the pipeline is fully automatic. An AI failure (quota,
    // timeout, invalid answer) is reported on this stage; the approved tests still run.
    await stage('generate', async () => {
      try {
        const outcome = await generateDrafts(request, data, mode, autonomous);
        if (!autonomous || data.selection.generated?.status !== 'generated') return outcome;
        check();
        const adopted = await adoptGenerated(data, candidates, scripts);
        return `${data.selection.generated.message} ${adopted}`;
      } catch (error) {
        if (error instanceof PipelineStop) throw error;
        const message = `AI test design failed: ${(error.message || 'unknown error').slice(0, 300)}. The approved tests still run.`;
        data.selection.generated = { ...(data.selection.generated || {}), status: 'failed', message, testCases: data.selection.generated?.testCases || [] };
        return ['failed', message];
      }
    });
    await save({ selection: data.selection });

    // 5. Validate
    await stage('validate', async () => {
      if (!data.selection.selected.length) return ['skipped', data.selection.executionSkipped || 'No approved, automated test case is in scope.'];
      const byId = new Map(candidates.map((c) => [c.id, c]));
      const files = data.selection.selected.map((s) => ({ caseKey: s.caseKey, code: compilePlan(byId.get(s.id), scripts.get(s.id).plan.steps) }));
      const errors = await checkCompiled(files);
      if (errors.size) {
        data.selection.blocked = data.selection.selected.filter((s) => errors.has(s.caseKey)).map((s) => ({ ...s, status: 'BLOCKED', reason: `Automation failed validation: ${errors.get(s.caseKey).slice(0, 300)}` }));
        data.selection.selected = data.selection.selected.filter((s) => !errors.has(s.caseKey));
      }
      await save({ selection: data.selection });
      return `${data.selection.selected.length} test(s) compiled and loaded by Playwright; ${data.selection.blocked.length} blocked.`;
    });

    // 6. Execute
    await stage('execute', async () => {
      if (!data.selection.selected.length) return ['skipped', data.selection.executionSkipped || 'Nothing to run.'];
      const ids = data.selection.selected.map((s) => s.id);
      const batches = [];
      for (let i = 0; i < ids.length; i += config.qaAgent.execution.maxCasesPerRun) batches.push(ids.slice(i, i + config.qaAgent.execution.maxCasesPerRun));
      const approve = new Set(data.selection.selected.filter((s) => s.needsApproval).map((s) => s.id));
      const outcomes = [];
      for (const [index, batch] of batches.entries()) {
        const run = await runBatch(pipeline, request, batch.filter((id) => approve.has(id)), batch, index, batches.length, state, check);
        data.runIds.push(run.id);
        await save({ runIds: data.runIds });
        outcomes.push(`${run.runKey} ${run.status}`);
      }
      return outcomes.join(', ');
    });

    const runs = await loadRuns(data.runIds);
    const results = runs.flatMap(({ run, results: rs }) => rs.map((r) => ({ ...r, runId: run.id, runKey: run.runKey })));

    // 7. Analyze failures
    await stage('analyze', async () => {
      const failed = results.filter((r) => ['failed', 'timed_out', 'error'].includes(r.status));
      if (!failed.length) return ['skipped', 'No failed test.'];
      const useAi = aiAvailable(request);
      let aiCount = 0;
      for (const [index, r] of failed.entries()) {
        check();
        if (useAi && index < 10 && r.status !== 'error') {
          try {
            const analysis = await analyzeFailure(r.runId, r.id);
            data.failures.push({ runId: r.runId, resultId: r.id, caseKey: r.caseKey, classification: analysis.classification, confidence: analysis.confidence, summary: analysis.summary, recommendation: analysis.recommendation, signals: analysis.signals || [], source: 'ai' });
            aiCount += 1;
            continue;
          } catch (error) {
            warn(`${pipeline.pipelineKey}: AI analysis of ${r.caseKey} failed (${error.message}); using rules.`);
          }
        }
        data.failures.push(ruleAnalysis(r));
      }
      await save({ failures: data.failures });
      return `${failed.length} failure(s) analysed: ${aiCount} by AI, ${failed.length - aiCount} by rules.`;
    });

    // 8. Defects
    await stage('defects', async () => prepareDefects(pipeline, request, gates, results, data, candidates));

    // 9. Report (built from stored data on request; here: its summary)
    const summary = pipelineTotals(results, {
      blocked: data.selection.blocked.length,
      notRun: data.selection.leftOut.filter((c) => c.status !== 'MANUAL').length + data.selection.selected.filter((s) => !results.some((r) => r.caseKey === s.caseKey)).length,
      approvedInScope: data.selection.selected.length + data.selection.blocked.length + data.selection.leftOut.length,
      automatedInScope: data.selection.selected.length + data.selection.blocked.length,
    });
    await stage('report', async () => {
      await save({ summary });
      return `Report available as HTML, PDF, Excel, JSON and JUnit XML (GET /api/qa-agent/ci/pipelines/${pipeline.id}/report.{format}).`;
    });

    // 10. Gate
    await stage('gate', async () => {
      const gate = evaluateGate(gates, gateMetrics({ data, results, runs, summary, candidates }));
      await save({ gate, gateStatus: gate.status });
      return `${gate.status}${gate.reasons.length ? `: ${gate.reasons.join('; ')}` : ''}`;
    });

    // 11. Publish: done by the CI command (artifacts, comment); recorded with recordPublication().
    await setStage('publish', 'pending', 'Waiting for the CI command to upload the reports and notify.');
    await save({ status: 'completed', finishedAt: new Date().toISOString() });
    log(`${pipeline.pipelineKey} completed: gate ${(await qaCiRepository.findById(pipeline.id)).gateStatus}.`);
  } catch (error) {
    const cancelled = state.cancelled;
    const message = (error.message || 'The pipeline failed.').slice(0, 1000);
    warn(`${pipeline.pipelineKey} ${cancelled ? 'cancelled' : 'failed'} at ${current}: ${message}`);
    await setStage(current, 'failed', message).catch(() => {});
    const gate = evaluateGate(gates, { ...gateMetrics({ data, results: [], runs: [], summary: pipelineTotals([]), candidates: [] }), agentError: `${STAGES.find(([id]) => id === current)?.[1] || current}: ${message}` });
    await save({ status: cancelled ? 'cancelled' : 'failed', errorMessage: message, gate, gateStatus: 'BLOCKED', selection: data.selection, failures: data.failures, finishedAt: new Date().toISOString() }).catch((e) => warn(`could not save the failure: ${e.message}`));
  }
}

/** Which revisions to compare, with safe fallbacks. Every SHA is resolved before git sees it. */
async function resolveDiff(request) {
  const head = await resolveCommit(request.headSha, 'headSha');
  const shallow = (await runGit(['rev-parse', '--is-shallow-repository']).catch(() => 'false')).trim() === 'true';
  const tryBase = async (ref) => {
    try {
      const base = await resolveCommit(ref, 'base');
      if (base === head) return null;
      return await diffBranches(base, head);
    } catch {
      return null;
    }
  };
  const notes = [];
  if (request.compare === 'merge_base' && request.baseSha) {
    const diff = await tryBase(request.baseSha);
    if (diff) return { ...diff, compared: { method: 'merge_base', baseSha: request.baseSha, mergeBase: diff.gitRef.mergeBase, description: `Pull request: ${short(diff.gitRef.mergeBase)}...${short(head)} (merge base with ${request.targetBranch || 'the target branch'}).` } };
    notes.push(`The target revision ${short(request.baseSha)} is not in this checkout${shallow ? ' (shallow clone)' : ''}.`);
  }
  if (request.compare === 'previous_push' && request.baseSha) {
    const diff = await tryBase(request.baseSha);
    if (diff) {
      const rewritten = diff.gitRef.mergeBase !== request.baseSha;
      return { ...diff, compared: { method: rewritten || request.forced ? 'force_push' : 'previous_push', baseSha: request.baseSha, mergeBase: diff.gitRef.mergeBase,
        description: rewritten || request.forced
          ? `Force push: history was rewritten; compared ${short(diff.gitRef.mergeBase)} (last common commit with ${short(request.baseSha)}) with ${short(head)}.`
          : `Push: ${short(request.baseSha)}..${short(head)}.` } };
    }
    notes.push(`The previous revision ${short(request.baseSha)} is not in this checkout${request.forced ? ' (force push)' : ''}${shallow ? ' (shallow clone)' : ''}.`);
  }
  for (const ref of [`origin/${request.defaultBranch}`, request.defaultBranch]) {
    const diff = await tryBase(ref);
    if (diff && diff.gitRef.mergeBase !== head) {
      return { ...diff, compared: { method: 'default_branch', baseSha: diff.gitRef.baseSha, mergeBase: diff.gitRef.mergeBase, description: `${notes.join(' ')} Compared with ${ref} (merge base ${short(diff.gitRef.mergeBase)}).`.trim() } };
    }
  }
  const parents = (await runGit(['rev-list', '--parents', '-n', '1', head])).trim().split(/\s+/).slice(1).filter((p) => SHA.test(p));
  if (parents.length) {
    const diff = await tryBase(parents[0]);
    if (diff) {
      return { ...diff, compared: { method: parents.length > 1 ? 'merge_commit' : 'first_parent', baseSha: parents[0], mergeBase: parents[0],
        description: `${notes.join(' ')} ${parents.length > 1 ? 'Merge commit' : 'Single commit'}: compared with its first parent ${short(parents[0])}.`.trim() } };
    }
  }
  if (!parents.length && !shallow) {
    const diff = await diffCommit(head);
    return { ...diff, compared: { method: 'initial_commit', baseSha: null, mergeBase: null, description: `${notes.join(' ')} Initial commit: every file is new.`.trim() } };
  }
  // Shallow clone without the history to compare: test everything instead of guessing.
  return {
    files: [], totalFiles: 0, commits: [],
    compared: { method: 'unavailable', baseSha: null, mergeBase: null, escalate: true, description: `${notes.join(' ')} The changes could not be determined${shallow ? ' (shallow clone: use fetch-depth: 0)' : ''}.`.trim() },
  };
}

const short = (sha) => (sha ? sha.slice(0, 7) : '?');

function aiAvailable(request) {
  return Boolean(ci().ai && request.ai && config.gemini.apiKey && config.gemini.model);
}

async function generateDrafts(request, data, mode, autonomous = false) {
  const classification = data.change.classification;
  const why = !ci().ai ? 'AI is switched off for pipelines (QA_CI_AI=false).'
    : !request.ai ? (request.pullRequest?.fork ? 'Pull request from a fork: AI is never used for it.' : 'AI was not allowed for this pipeline.')
      : !config.gemini.apiKey || !config.gemini.model ? 'AI is not configured (no GEMINI_API_KEY secret): approved catalog tests only.'
        : !classification.testable || !['new_feature', 'feature_modification', 'bug_fix'].includes(classification.primary) ? 'The change has no new behaviour to design tests for.'
          : !autonomous && data.mapped.some((m) => m.confidence === 'high') && classification.primary !== 'new_feature' ? 'The changed feature already has approved test cases: they are reused.'
            : null;
  if (why) {
    data.selection.generated = { status: 'skipped', message: why, testCases: [] };
    return ['skipped', why];
  }
  // A feature for the change: description and criteria from the commit message, else inferred by the AI.
  const written = parseCommitMessage(request.commit.message.split('\n').slice(1).join('\n'));
  const subject = request.commit.message.split('\n')[0] || request.pullRequest?.title || `Change ${short(request.headSha)}`;
  const compared = data.compared;
  const detection = compared.mergeBase && compared.mergeBase !== request.headSha
    ? { source: 'git_branch', base: compared.mergeBase, head: request.headSha }
    : { source: 'git_commit', commit: request.headSha };
  let feature = await createFeature(
    { name: `CI ${short(request.headSha)}: ${subject}`.slice(0, 150), description: written.description, acceptanceCriteria: written.criteria, detection },
    { requirementsSource: written.criteria.length ? 'commit_message' : 'person' }
  );
  let note = written.criteria.length ? `${written.criteria.length} acceptance criteria from the commit message.` : '';
  if (!written.criteria.length) {
    const inferred = await inferRequirements(feature, { commit: request.headSha, shortSha: short(request.headSha), subject, body: request.commit.message });
    feature = inferred.feature;
    if (!inferred.criteria) {
      data.selection.generated = { status: 'skipped', featureKey: feature.featureKey, message: `The AI found no observable behaviour to test. ${inferred.noBehaviourReason}`.trim(), testCases: [] };
      return ['skipped', data.selection.generated.message];
    }
    note = `${inferred.criteria} acceptance criteria inferred by the AI (${inferred.confidence} confidence, not verified).`;
  }
  const generated = await generateForFeature(feature.id, {});
  data.selection.generated = {
    status: 'generated',
    featureKey: feature.featureKey,
    featureId: feature.id,
    message: `${note} ${generated.testCases.length} draft test case(s) for ${feature.featureKey} wait for a person's approval; they did not run (${mode} scope).`,
    testCases: generated.testCases.map((c) => ({ caseKey: c.caseKey, title: c.title, scenarioType: c.scenarioType, testType: c.testType, priority: c.priority, steps: c.steps, expectedResult: c.expectedResult, requirementRefs: c.requirementRefs, status: c.status })),
  };
  return data.selection.generated.message;
}

/**
 * Fully automatic pipelines: the agent approves the drafts it generated (recorded as approved by "agent",
 * exactly like the local commit mode), generates and validates their automation from real page snapshots,
 * and adds the runnable ones to the tests this pipeline executes.
 */
async function adoptGenerated(data, candidates, scripts) {
  const generated = data.selection.generated;
  const featureId = generated.featureId;
  if (!featureId) return 'No generated test case to adopt.';
  const drafts = (await qaTestCaseRepository.list({ featureId })).filter((c) => c.status === 'draft');
  if (drafts.length) await withTransaction((client) => qaTestCaseRepository.approve(client, drafts.map((c) => c.id), 'agent'));
  const approved = (await qaTestCaseRepository.list({ featureId })).filter((c) => c.status === 'approved');
  const automatable = approved.filter((c) => c.automationFeasibility === 'automatable').slice(0, MAX_AUTOMATE);
  let automation = '';
  if (automatable.length) {
    const result = await generateAutomation({ ids: automatable.map((c) => c.id) });
    const count = (status) => result.scripts.filter((x) => x.status === status).length;
    automation = ` Automation: ${count('validated')} validated, ${count('failed_validation')} failed validation, ${count('not_automatable')} not automatable.`;
  }
  const cases = await qaTestCaseRepository.list({ featureId });
  const fresh = await qaAutomationRepository.scriptsFor(cases.map((c) => c.id));
  let added = 0;
  for (const c of cases) {
    if (!candidates.some((x) => x.id === c.id)) candidates.push(c);
    scripts.set(c.id, fresh.get(c.id));
    const entry = { id: c.id, caseKey: c.caseKey, title: c.title, featureKey: c.feature.featureKey, priority: c.priority, agentApproved: true };
    if (c.automationFeasibility === 'manual_required') {
      data.selection.leftOut.push({ ...entry, reason: 'Manual test case (generated by the agent).', status: 'MANUAL' });
      continue;
    }
    const state = readiness(c, fresh.get(c.id));
    if (state.runnable) {
      data.selection.selected.push({ ...entry, reason: 'generated and approved by the agent (not reviewed by a person)', needsApproval: state.needsApproval, smoke: isSmoke(c) });
      added += 1;
    } else {
      data.selection.leftOut.push({ ...entry, status: 'NOT_RUN', reason: `Generated by the agent: ${state.blocker}` });
    }
  }
  const byId = new Map(cases.map((c) => [c.id, c]));
  generated.testCases = generated.testCases.map((t) => {
    const c = cases.find((x) => x.caseKey === t.caseKey);
    return c ? { ...t, status: c.status, approvedBy: c.approvedBy || 'agent', automationStatus: byId.get(c.id)?.automationStatus } : t;
  });
  generated.status = 'generated';
  generated.adopted = added;
  generated.message = generated.message.replace(/ wait for a person's approval; they did not run \([^)]*\)\./, ': approved automatically by the agent.');
  return `${drafts.length} draft(s) approved by the agent (not reviewed by a person).${automation} ${added} added to this run.`;
}

/** Starts one run (waiting while another uses the QA instance), retries a failed start once, waits for it. */
async function runBatch(pipeline, request, approveDestructive, ids, index, count, state, check) {
  for (let attempt = 0; ; attempt += 1) {
    const giveUpAt = Date.now() + timing.busyGiveUpMs;
    let run;
    for (;;) {
      check();
      try {
        run = await startRun({
          testCaseIds: ids,
          approveDestructive,
          executedBy: `CI pipeline ${pipeline.pipelineKey}`,
          testSuite: `${pipeline.pipelineKey} ${request.trigger} ${request.branch || ''} @ ${short(request.headSha)}${count > 1 ? ` (part ${index + 1} of ${count})` : ''}`.slice(0, 200),
        });
        break;
      } catch (error) {
        if (error.code !== 'RUN_IN_PROGRESS' || Date.now() > giveUpAt) throw error;
        await sleep(timing.busyRetryMs);
      }
    }
    state.runId = run.id;
    await qaCiRepository.linkRun(run.id, pipeline.id);
    const finished = await waitForRun(run.id, state);
    state.runId = null;
    const results = await qaAutomationRepository.resultsOf(run.id);
    // The QA instance did not start (no test reported anything): a transient environment problem, retried once.
    if (finished.status === 'error' && results.length === 0 && attempt < timing.environmentRetries && !state.cancelled) {
      warn(`${pipeline.pipelineKey}: ${finished.runKey} could not run (${finished.errorMessage}); retrying once.`);
      await sleep(Math.min(timing.busyRetryMs, 5000));
      continue;
    }
    return finished;
  }
}

async function waitForRun(runId, state) {
  const limit = Date.now() + config.qaAgent.execution.runTimeoutMs + config.qaAgent.environment.startTimeoutMs + 5 * 60_000;
  for (;;) {
    const run = await qaAutomationRepository.findRun(runId);
    if (!run) throw new Error('The test run was deleted before it finished.');
    if (FINISHED_RUN.has(run.status)) return run;
    if (state.cancelled) await cancelRun(runId).catch(() => {});
    if (Date.now() > limit) throw new Error(`${run.runKey} did not finish in time.`);
    await sleep(timing.pollMs);
  }
}

async function loadRuns(ids) {
  const runs = [];
  for (const id of ids) {
    const run = await qaAutomationRepository.findRun(id);
    if (run) runs.push({ run, results: await qaAutomationRepository.resultsOf(id) });
  }
  return runs;
}

/** Classification from BugSnap's own signals when no AI analysis is available (low confidence). */
function ruleAnalysis(r) {
  const signals = computeSignals(r, [], null);
  const votes = signals.map((s) => s.suggests).filter((s) => s !== 'unknown' && s !== 'flaky');
  let classification = 'unknown';
  if (votes.includes('environment')) classification = 'environment';
  else if (votes.length) {
    const counts = {};
    for (const v of votes) counts[v] = (counts[v] || 0) + 1;
    classification = Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
  }
  return {
    runId: r.runId, resultId: r.id, caseKey: r.caseKey, classification, confidence: 'low',
    summary: signals.filter((s) => s.code !== 'first-run').map((s) => s.text).join(' ') || 'No rule matched this failure.',
    recommendation: { environment: 'Re-run; check the QA instance and runner logs.', test_issue: 'Fix the step plan (selector) and export the catalog again.', test_data: 'Check the test data setup steps.', product_defect: 'Investigate the application change; reproduce with the screenshot and trace.' }[classification] || 'Review the evidence manually.',
    signals, source: 'rules',
  };
}

const SEVERITY_OF_PRIORITY = { critical: 'critical', high: 'high', medium: 'medium', low: 'low' };

async function prepareDefects(pipeline, request, gates, results, data, cases) {
  const candidates = data.failures.filter((f) => f.classification === 'product_defect');
  if (!candidates.length) return ['skipped', data.failures.length ? 'No failure was classified as a product defect.' : 'No failed test.'];
  const byResult = new Map(results.map((r) => [r.id, r]));
  const caseById = new Map(cases.map((c) => [c.id, c]));
  let policy = gates.policy.defects;
  let note = '';
  if (policy === 'create' && ci().runner) {
    policy = 'approval';
    note = ' (policy "create" is not used on a CI runner: its database is discarded after the job)';
  }
  for (const f of candidates) {
    const r = byResult.get(f.resultId);
    const testCase = r.testCaseId ? caseById.get(r.testCaseId) : null;
    const severity = testCase?.severity || SEVERITY_OF_PRIORITY[testCase?.priority] || 'medium';
    const draft = {
      runId: r.runId, resultId: r.id, caseKey: r.caseKey,
      title: `${r.caseKey} fails: ${r.title}`.slice(0, 200),
      description: `Found by CI pipeline ${pipeline.pipelineKey} (${request.trigger}) on ${request.branch || 'detached HEAD'} @ ${short(request.headSha)}.`,
      feature: r.testCase?.featureKey ? `${r.testCase.featureKey} ${r.testCase.featureName || ''}`.trim() : null,
      commit: request.headSha,
      stepsToReproduce: testCase?.steps || [],
      expected: r.testCase?.expectedResult || testCase?.expectedResult || '',
      actual: r.failedStepTitle ? `Step ${r.failedStep} "${r.failedStepTitle}" failed: ${(r.errorMessage || '').split('\n')[0]}` : (r.errorMessage || '').split('\n')[0],
      severity, priority: testCase?.priority || 'medium',
      environment: 'Isolated QA instance', browser: 'Chromium (headless)', buildVersion: request.buildVersion || short(request.headSha),
      error: (r.errorMessage || '').slice(0, 2000), suspectedCause: f.summary, analysisSource: f.source,
      evidence: (r.artifacts || []).map((a) => a.name),
      state: 'draft', relatedBug: null,
    };
    if (r.testCaseId) {
      const earlier = await qaAutomationRepository.findDefectBySignature(r.testCaseId, failureSignature(r));
      if (earlier) {
        draft.state = 'duplicate';
        draft.relatedBug = earlier.captureId;
      }
    }
    // Fully automatic pipelines: the dashboard that imports this pipeline creates the bug (a CI runner's
    // database is discarded, so a bug created here would be lost).
    if (data.selection?.autonomous?.enabled && ci().runner && draft.state === 'draft') draft.autoCreate = true;
    if (policy === 'create' && draft.state === 'draft') {
      try {
        const created = await createDefect(r.runId, r.id, {}, { createdBy: 'agent' });
        draft.state = created.created ? 'created' : 'duplicate';
        draft.relatedBug = created.defect.captureId;
      } catch (error) {
        draft.note = `Not created: ${error.message}`;
      }
    }
    data.defects.push(draft);
  }
  await qaCiRepository.update(pipeline.id, { defects: data.defects, defectPolicy: policy });
  const drafts = data.defects.filter((d) => d.state === 'draft').length;
  const auto = data.defects.filter((d) => d.autoCreate).length;
  return `${data.defects.length} potential defect(s): ${drafts} draft(s) ${auto ? `(${auto} to be created as BugSnap bugs automatically when the dashboard imports this pipeline)` : `awaiting ${policy === 'draft' ? 'review' : 'a person\'s approval'}`}, ${data.defects.filter((d) => d.state === 'duplicate').length} duplicate(s), ${data.defects.filter((d) => d.state === 'created').length} created${note}.`;
}

function gateMetrics({ data, results, runs, summary, candidates }) {
  const selected = data.selection?.selected || [];
  const smokeIds = new Set(selected.filter((s) => s.smoke).map((s) => s.id));
  return {
    agentError: null,
    executionSkipped: data.selection?.executionSkipped || null,
    codeChange: Boolean(data.change?.classification?.testable),
    selected: selected.length,
    pendingApproval: (data.selection?.pendingApproval || []).length + (data.selection?.generated?.testCases || []).length,
    runs: runs.map(({ run }) => ({ runKey: run.runKey, status: run.status, errorMessage: run.errorMessage })),
    summary,
    smokeFailures: results.filter((r) => smokeIds.has(r.testCaseId) && ['failed', 'timed_out'].includes(r.status)).map((r) => ({ caseKey: r.caseKey, title: r.title })),
    confirmedCriticalDefects: (data.defects || []).filter((d) => ['created', 'duplicate'].includes(d.state) && d.severity === 'critical').map((d) => ({ caseKey: d.caseKey, title: d.title })),
    suspectedDefects: (data.defects || []).filter((d) => d.state === 'draft').map((d) => ({ caseKey: d.caseKey, severity: d.severity, priority: d.priority })),
  };
}

// ---------- Reading ----------

export async function listPipelines(query = {}) {
  const branch = typeof query.branch === 'string' && BRANCH.test(query.branch) ? query.branch : null;
  const pipelines = await qaCiRepository.list({ limit: 200, branch });
  return pipelines.map(({ change, impact, selection, failures, defects, audit, previous, stages, ...rest }) => ({
    ...rest,
    classification: change?.classification ? { primary: change.classification.primary, confidence: change.classification.confidence } : null,
    changedFiles: change?.totalFiles ?? null,
    features: (impact?.mapped || []).filter((m) => !m.uncertain).map((m) => m.featureKey),
    currentStage: (stages || []).find((s) => s.status === 'running')?.name || null,
  }));
}

export async function getPipeline(id) {
  assertId(id);
  const pipeline = await qaCiRepository.findById(id);
  if (!pipeline) throw new NotFoundError(`Pipeline ${id} was not found.`);
  const runs = await loadRuns(pipeline.runIds || []);
  return { ...pipeline, runs: runs.map(({ run, results }) => ({ ...run, results: results.map(({ steps, consoleErrors, failedRequests, ...r }) => r) })) };
}

async function reportOf(pipeline) {
  const runs = await loadRuns(pipeline.runIds || []);
  let previous = pipeline.previous;
  if (!previous && pipeline.status === 'completed') {
    const before = await qaCiRepository.previousFinished(pipeline, [pipeline.targetBranch, pipeline.branch].filter(Boolean));
    if (before) {
      const old = await loadRuns(before.runIds || []);
      previous = { label: before.pipelineKey, executionCoverage: before.summary?.executionCoverage ?? null, results: old.flatMap(({ results }) => results.map((r) => ({ caseKey: r.caseKey, status: r.status }))) };
    }
  }
  return { report: buildPipelineReport({ pipeline: { ...pipeline, previous }, runs, links: links() }), runs };
}

/** GET /api/qa-agent/ci/pipelines/:id/report(.format) */
export async function exportPipelineReport(id, format = 'json') {
  const target = REPORT_FORMATS[format];
  if (!target) throw new AppError(400, 'Choose a report format: html, pdf, xlsx, json or junit.', undefined, { code: 'VALIDATION_FAILED' });
  assertId(id);
  const pipeline = await qaCiRepository.findById(id);
  if (!pipeline) throw new NotFoundError(`Pipeline ${id} was not found.`);
  if (!FINISHED.has(pipeline.status)) throw new AppError(409, `${pipeline.pipelineKey} is still running.`, undefined, { code: 'PIPELINE_NOT_FINISHED' });
  const { report, runs } = await reportOf(pipeline);
  let body;
  if (format === 'json') body = Buffer.from(JSON.stringify(report, null, 2));
  else if (format === 'html') body = Buffer.from(renderPipelineHtml(report));
  else if (format === 'xlsx') body = await renderPipelineXlsx(report);
  else if (format === 'pdf') body = await renderPipelinePdf(report);
  else body = Buffer.from(renderPipelineJunit(report, runs));
  return { body, type: target.type, fileName: `${pipeline.pipelineKey}-qa-report.${target.extension}`, report };
}

export async function cancelPipeline(id) {
  assertId(id);
  const pipeline = await qaCiRepository.findById(id);
  if (!pipeline) throw new NotFoundError(`Pipeline ${id} was not found.`);
  if (FINISHED.has(pipeline.status)) throw new AppError(409, `${pipeline.pipelineKey} has already finished.`, undefined, { code: 'PIPELINE_FINISHED' });
  const state = active.get(id);
  if (state) {
    state.cancelled = true;
    if (state.runId) await cancelRun(state.runId).catch(() => {});
  }
  await qaCiRepository.audit(id, { actor: 'person', action: 'cancel requested' });
  return qaCiRepository.findById(id);
}

/** POST /api/qa-agent/ci/pipelines/:id/publication — the CI command reports what it published. */
export async function recordPublication(id, body) {
  assertId(id);
  const pipeline = await qaCiRepository.findById(id);
  if (!pipeline) throw new NotFoundError(`Pipeline ${id} was not found.`);
  if (!isObject(body)) throw new ValidationError([{ field: 'body', message: 'Request body must be a JSON object.' }]);
  const publication = {
    artifacts: Array.isArray(body.artifacts) ? body.artifacts.filter((a) => typeof a === 'string').slice(0, 50).map((a) => a.slice(0, 200)) : [],
    artifactName: text(body.artifactName, 100),
    commentUrl: /^https:\/\//.test(body.commentUrl || '') ? text(body.commentUrl, 300) : null,
    notifications: Array.isArray(body.notifications) ? body.notifications.filter((n) => typeof n === 'string').slice(0, 10).map((n) => n.slice(0, 300)) : [],
    publishedAt: new Date().toISOString(),
  };
  const now = publication.publishedAt;
  const stages = (pipeline.stages || []).map((s) => (s.id === 'publish' ? { ...s, status: body.ok === false ? 'failed' : 'completed', message: text(body.message, 500) || `${publication.artifacts.length} report file(s) published.`, startedAt: s.startedAt || now, finishedAt: now } : s));
  await qaCiRepository.audit(id, { actor: 'ci', action: 'published', detail: publication.notifications.join('; ').slice(0, 300) });
  return qaCiRepository.update(id, { publication, stages });
}

/** GET /api/qa-agent/ci/dashboard */
export async function getCiDashboard() {
  const pipelines = await qaCiRepository.list({ limit: 500 });
  const finished = pipelines.filter((p) => FINISHED.has(p.status));
  const sum = (field) => finished.reduce((total, p) => total + (Number(p.summary?.[field]) || 0), 0);
  const automated = finished.reduce((t, p) => t + (p.selection?.selected?.length || 0) + (p.selection?.blocked?.length || 0), 0);
  const inScope = finished.reduce((t, p) => t + (p.selection?.selected?.length || 0) + (p.selection?.blocked?.length || 0) + (p.selection?.leftOut?.length || 0), 0);
  const byCommit = new Map();
  for (const p of pipelines) if (!byCommit.has(p.headSha)) byCommit.set(p.headSha, { headSha: p.headSha, branch: p.branch, subject: (p.commit?.message || '').split('\n')[0], author: p.commit?.author, pipelineKey: p.pipelineKey, id: p.id, gateStatus: p.gateStatus, status: p.status, createdAt: p.createdAt, summary: p.summary });
  const byFeature = new Map();
  for (const p of finished) {
    for (const m of (p.impact?.mapped || []).filter((x) => !x.uncertain)) {
      const entry = byFeature.get(m.featureKey) || { featureKey: m.featureKey, name: m.name, pipelines: 0, lastGate: null, lastPipeline: null };
      entry.pipelines += 1;
      if (!entry.lastPipeline) Object.assign(entry, { lastGate: p.gateStatus, lastPipeline: p.pipelineKey, lastPipelineId: p.id });
      byFeature.set(m.featureKey, entry);
    }
  }
  return {
    settings: describeSettings(),
    metrics: {
      pipelines: pipelines.length,
      running: pipelines.filter((p) => !FINISHED.has(p.status)).length,
      successful: finished.filter((p) => p.gateStatus === 'PASSED').length,
      failed: finished.filter((p) => p.gateStatus === 'FAILED').length,
      blocked: finished.filter((p) => p.gateStatus === 'BLOCKED').length,
      featuresDetected: new Set(finished.flatMap((p) => (p.impact?.mapped || []).filter((m) => !m.uncertain).map((m) => m.featureKey))).size,
      testCasesGenerated: finished.reduce((t, p) => t + (p.selection?.generated?.testCases?.length || 0), 0),
      testsExecuted: sum('executed'),
      passed: sum('passed'),
      failedTests: sum('failed'),
      defectsDetected: finished.reduce((t, p) => t + (p.defects?.length || 0), 0),
      automationCoverage: inScope ? Math.round((automated / inScope) * 1000) / 10 : null,
    },
    trend: finished.slice(0, 20).reverse().map((p) => ({ id: p.id, pipelineKey: p.pipelineKey, createdAt: p.createdAt, gateStatus: p.gateStatus, passed: p.summary?.passed ?? 0, failed: p.summary?.failed ?? 0, notRun: (p.summary?.notRun ?? 0) + (p.summary?.blocked ?? 0) + (p.summary?.skipped ?? 0) })),
    commits: [...byCommit.values()].slice(0, 30),
    features: [...byFeature.values()].sort((a, b) => b.pipelines - a.pipelines).slice(0, 50),
  };
}

export function describeSettings() {
  const c = ci();
  return {
    enabled: c.enabled,
    runner: c.runner,
    ai: c.ai && Boolean(config.gemini.apiKey && config.gemini.model),
    aiSwitch: c.ai,
    gatesFile: c.gatesFile,
    catalogFile: c.catalogFile,
    pipelineTimeoutMinutes: Math.round(c.pipelineTimeoutMs / 60_000),
    workflowFile: '.github/workflows/qa-agent.yml',
    github: { repository: c.github.repository || null, workflow: c.github.workflow, syncConfigured: Boolean(c.github.token && c.github.repository), apiUrl: c.github.apiUrl },
    gates: (() => {
      const file = readRepositoryFile(c.gatesFile);
      if (file === null) return { source: 'defaults', ...parseGateConfig(undefined) };
      try {
        return { source: c.gatesFile, ...parseGateConfig(JSON.parse(file)) };
      } catch {
        return { source: c.gatesFile, config: null, errors: ['Not valid JSON.'] };
      }
    })(),
  };
}

// ---------- Catalog ----------

/** GET /api/qa-agent/ci/catalog — the approved tests as the file to commit at qa/catalog.json. */
export async function exportCatalog() {
  const cases = await qaTestCaseRepository.list({ status: 'approved' });
  const featureIds = [...new Set(cases.map((c) => c.feature.id))];
  const features = (await Promise.all(featureIds.map((id) => qaFeatureRepository.findById(id)))).filter(Boolean);
  const scripts = await qaAutomationRepository.scriptsFor(cases.map((c) => c.id));
  const head = await runGit(['rev-parse', 'HEAD']).catch(() => '');
  return buildCatalog({ features, cases, scripts, source: { commit: head.trim() || null, exportedBy: 'BugSnap AI dashboard' } });
}

/**
 * POST /api/qa-agent/ci/catalog/import — only on a CI runner (QA_CI_RUNNER=true), into an empty QA
 * database: approved tests are imported exactly as people approved them, with their IDs and keys,
 * so results can be matched back to the dashboard. Step plans are validated again and compiled here.
 */
export async function importCatalog(body) {
  if (!ci().runner) {
    throw new AppError(409, 'Importing a test catalog is only allowed on a CI runner (QA_CI_RUNNER=true): it would bypass approval in your dashboard.', undefined, { code: 'CATALOG_IMPORT_REFUSED' });
  }
  const { catalog, errors, warnings } = parseCatalog(body);
  if (!catalog) throw new ValidationError(errors.slice(0, 20).map((message) => ({ field: 'catalog', message })));
  if (await qaCiRepository.hasQaData()) throw new AppError(409, 'The QA database already has features: a catalog is imported only once, into an empty database.', undefined, { code: 'CATALOG_ALREADY_IMPORTED' });

  const counts = await withTransaction(async (client) => {
    for (const f of catalog.features) {
      await client.query(
        `INSERT INTO qa_features (id, seq, name, description, acceptance_criteria, source, changed_files, impacted_modules, related_apis, ui_pages,
                                  risk_level, risk_estimate, risk_set_by, requirements_source)
         OVERRIDING SYSTEM VALUE VALUES ($1, $2, $3, $4, $5, 'manual', $6, $7, $8, $9, $10, $10, 'estimate', $11)`,
        [f.id, Number(f.featureKey.slice(5)), f.name, f.description, JSON.stringify(f.acceptanceCriteria), JSON.stringify(f.changedFiles),
          JSON.stringify(f.impactedModules), JSON.stringify(f.relatedApis), JSON.stringify(f.uiPages), f.riskLevel, f.requirementsSource]
      );
    }
    await client.query("SELECT setval(pg_get_serial_sequence('qa_features', 'seq'), GREATEST((SELECT max(seq) FROM qa_features), 1))");
    let automated = 0;
    for (const c of catalog.testCases) {
      await client.query(
        `INSERT INTO qa_test_cases (id, seq, case_key, feature_id, scenario, scenario_type, module, title, description, preconditions, test_data, steps,
                                    expected_result, priority, severity, test_type, tags, automation_feasibility, manual_reason, automation_status,
                                    requirement_refs, destructive, status, source, version, approved_at, approved_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, 'approved', 'manual', $23, $24, $25)`,
        [c.id, Number(c.caseKey.split('_').pop()), c.caseKey, c.featureId, JSON.stringify(isObject(c.scenario) ? c.scenario : {}), c.scenarioType, c.module, c.title,
          c.description || '', JSON.stringify(c.preconditions || []), JSON.stringify(c.testData || []), JSON.stringify(c.steps), c.expectedResult, c.priority,
          c.severity || null, c.testType, JSON.stringify(c.tags || []), c.automationFeasibility, c.manualReason || '',
          c.automationFeasibility === 'manual_required' ? 'manual_required' : c.automation ? c.automation.status : 'not_generated',
          JSON.stringify(c.requirementRefs || []), Boolean(c.destructive), c.version, c.approvedAt || new Date().toISOString(), c.approvedBy === 'agent' ? 'agent' : 'person']
      );
      if (c.automation) {
        const testCase = { caseKey: c.caseKey, title: c.title, version: c.version, feature: { featureKey: catalog.features.find((f) => f.id === c.featureId).featureKey }, requirementRefs: c.requirementRefs || [] };
        await qaAutomationRepository.saveScript(client, {
          testCaseId: c.id, testCaseVersion: c.version, status: c.automation.status, plan: c.automation.plan,
          code: c.automation.status === 'validated' ? compilePlan(testCase, c.automation.plan.steps) : null,
          mutating: c.automation.mutating, reason: '', validationErrors: c.automation.problems || [], pagesInspected: [],
          model: null, promptVersion: 'catalog-import', usage: null,
        });
        if (c.automation.status === 'validated') automated += 1;
      }
    }
    await client.query("SELECT setval('qa_test_case_seq', GREATEST((SELECT max(seq) FROM qa_test_cases), 1))");
    return { features: catalog.features.length, testCases: catalog.testCases.length, automated };
  });
  log(`catalog imported: ${counts.features} feature(s), ${counts.testCases} approved test case(s), ${counts.automated} with validated automation.`);
  return { ...counts, warnings };
}

// ---------- Bundles (CI runner → dashboard) ----------

/** GET /api/qa-agent/ci/pipelines/:id/bundle — everything the dashboard needs to show this pipeline. */
export async function exportBundle(id) {
  assertId(id);
  const pipeline = await qaCiRepository.findById(id);
  if (!pipeline) throw new NotFoundError(`Pipeline ${id} was not found.`);
  if (!FINISHED.has(pipeline.status)) throw new AppError(409, `${pipeline.pipelineKey} is still running.`, undefined, { code: 'PIPELINE_NOT_FINISHED' });
  const runs = await loadRuns(pipeline.runIds || []);
  const artifacts = [];
  for (const { run, results } of runs) {
    for (const r of results) {
      r.artifacts.forEach((a, index) => {
        if (['image/png', 'application/zip'].includes(a.contentType)) {
          artifacts.push({ runId: run.id, resultId: r.id, index, name: a.name, contentType: a.contentType, file: `artifacts/${run.id}/${r.id}/${index}-${a.name === 'trace' ? 'trace.zip' : `${a.name}.png`}` });
        }
      });
    }
  }
  const { audit, ...rest } = pipeline;
  return {
    format: BUNDLE_FORMAT,
    version: 1,
    exportedAt: new Date().toISOString(),
    pipeline: { ...rest, audit: audit.slice(-100) },
    runs: runs.map(({ run, results }) => ({ run, results })),
    artifacts,
    // Fully automatic pipelines: the feature and test cases the agent generated and approved, so the
    // dashboard keeps them (catalog format: validated step plans only, never code; secrets left out).
    generated: await generatedCatalog(pipeline),
  };
}

async function generatedCatalog(pipeline) {
  const generated = pipeline.selection?.generated;
  if (!pipeline.selection?.autonomous?.enabled || !generated?.featureId || !UUID.test(generated.featureId)) return null;
  const feature = await qaFeatureRepository.findById(generated.featureId);
  if (!feature) return null;
  const cases = (await qaTestCaseRepository.list({ featureId: feature.id })).filter((c) => c.approvedBy === 'agent');
  const scripts = await qaAutomationRepository.scriptsFor(cases.map((c) => c.id));
  return buildCatalog({ features: [feature], cases, scripts, source: { commit: pipeline.headSha, exportedBy: `CI pipeline ${pipeline.pipelineKey} (agent)` } }).catalog;
}

const RUN_STATUSES = ['passed', 'failed', 'error', 'cancelled'];
const httpsUrl = (value) => (typeof value === 'string' && /^https:\/\/[^\s"'<>]+$/.test(value) ? value.slice(0, 300) : '');
/** A date from an untrusted bundle: ISO text within a sane range, else null. */
const isoDate = (value) => {
  if (typeof value !== 'string' || value.length > 40) return null;
  const time = Date.parse(value);
  return Number.isNaN(time) || time < Date.UTC(2000, 0, 1) || time > Date.now() + 86_400_000 ? null : new Date(time).toISOString();
};
const RESULT_STATUSES = ['passed', 'failed', 'timed_out', 'skipped', 'error'];

/**
 * The feature and test cases a fully automatic pipeline generated, approved by the agent on the runner.
 * Checked like a catalog (plans validated again, compiled here); given new keys in this database (the
 * runner's keys may already be taken) and marked for review. Never fatal: a problem is noted.
 * @returns {Promise<{ keys: Map<string,string>, featureKeys: Map<string,string>, note: string }>} runner key → local key
 */
async function importGeneratedCases(raw, p) {
  const keys = new Map();
  const featureKeys = new Map();
  const { catalog, errors } = parseCatalog(raw);
  if (!catalog || !catalog.features.length) return { keys, featureKeys, note: errors.length ? `; agent test cases not imported (${errors[0]})` : '' };
  const existing = await qaCiRepository.existingTestCaseIds(catalog.testCases.map((c) => c.id));
  const review = [`Generated and approved by the agent in CI pipeline ${text(p.pipelineKey, 20) || 'CI'} @ ${p.headSha.slice(0, 7)}; not reviewed by a person.`];
  await withTransaction(async (client) => {
    const featureIds = new Map();
    for (const f of catalog.features) {
      const found = await client.query('SELECT id, feature_key FROM qa_features WHERE id = $1', [f.id]);
      if (found.rowCount) {
        featureIds.set(f.id, found.rows[0].feature_key);
        featureKeys.set(f.featureKey, found.rows[0].feature_key);
        continue;
      }
      const { rows } = await client.query(
        `INSERT INTO qa_features (id, name, description, acceptance_criteria, source, changed_files, impacted_modules, related_apis, ui_pages,
                                  risk_level, risk_estimate, risk_set_by, requirements_source)
         VALUES ($1, $2, $3, $4, 'manual', $5, $6, $7, $8, $9, $9, 'estimate', $10) RETURNING feature_key`,
        [f.id, f.name, f.description, JSON.stringify(f.acceptanceCriteria), JSON.stringify(f.changedFiles), JSON.stringify(f.impactedModules),
          JSON.stringify(f.relatedApis), JSON.stringify(f.uiPages), f.riskLevel, f.requirementsSource]
      );
      featureIds.set(f.id, rows[0].feature_key);
      featureKeys.set(f.featureKey, rows[0].feature_key);
    }
    for (const c of catalog.testCases) {
      if (existing.has(c.id)) continue;
      const code = c.caseKey.split('_').slice(1, -1).join('_') || 'CI';
      const { rows } = await client.query(
        `INSERT INTO qa_test_cases (id, seq, case_key, feature_id, scenario, scenario_type, module, title, description, preconditions, test_data, steps,
                                    expected_result, priority, severity, test_type, tags, automation_feasibility, manual_reason, automation_status,
                                    requirement_refs, requires_review, review_reasons, destructive, status, source, version, approved_at, approved_by)
         SELECT $1, n.s, 'TC_' || $2 || '_' || lpad(n.s::text, greatest(3, length(n.s::text)), '0'), $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14,
                $15, $16, $17, $18, $19, $20, true, $21, $22, 'approved', 'ai', $23, $24, 'agent'
           FROM (SELECT nextval('qa_test_case_seq')::int AS s) n
         RETURNING case_key`,
        [c.id, code, c.featureId, JSON.stringify(isObject(c.scenario) ? c.scenario : {}), c.scenarioType, c.module, c.title, c.description || '',
          JSON.stringify(c.preconditions || []), JSON.stringify(c.testData || []), JSON.stringify(c.steps), c.expectedResult, c.priority, c.severity || null,
          c.testType, JSON.stringify(c.tags || []), c.automationFeasibility, c.manualReason || '',
          c.automationFeasibility === 'manual_required' ? 'manual_required' : c.automation ? c.automation.status : 'not_generated',
          JSON.stringify(c.requirementRefs || []), JSON.stringify(review), Boolean(c.destructive), c.version, isoDate(c.approvedAt) || new Date().toISOString()]
      );
      const caseKey = rows[0].case_key;
      keys.set(c.caseKey, caseKey);
      if (c.automation) {
        const testCase = { caseKey, title: c.title, version: c.version, feature: { featureKey: featureIds.get(c.featureId) }, requirementRefs: c.requirementRefs || [] };
        await qaAutomationRepository.saveScript(client, {
          testCaseId: c.id, testCaseVersion: c.version, status: c.automation.status, plan: c.automation.plan,
          code: c.automation.status === 'validated' ? compilePlan(testCase, c.automation.plan.steps) : null,
          mutating: c.automation.mutating, reason: '', validationErrors: c.automation.problems || [], pagesInspected: [],
          model: null, promptVersion: 'ci-agent-import', usage: null,
        });
      }
    }
  });
  return { keys, featureKeys, note: keys.size ? `; ${keys.size} agent test case(s) added to ${[...featureKeys.values()].join(', ')}` : '' };
}

/**
 * Imports a bundle produced by a CI runner (untrusted: checked field by field). Returns the local
 * pipeline; a bundle already imported (same idempotency key) is not imported again.
 * @param {object} bundle
 * @param {Map<string, Buffer>} files - artifact files of the bundle (by their "file" name)
 */
export async function importBundle(bundle, files = new Map()) {
  if (!isObject(bundle) || bundle.format !== BUNDLE_FORMAT || bundle.version !== 1 || !isObject(bundle.pipeline) || !Array.isArray(bundle.runs)) {
    throw new ValidationError([{ field: 'bundle', message: `Not a ${BUNDLE_FORMAT} file.` }]);
  }
  const p = bundle.pipeline;
  if (!KEY.test(p.idempotencyKey || '') || !SHA.test(p.headSha || '') || !TRIGGERS.includes(p.trigger) || !MODES.includes(p.mode)) {
    throw new ValidationError([{ field: 'pipeline', message: 'The bundle\'s pipeline is missing its key, commit, trigger or mode.' }]);
  }
  const existing = await qaCiRepository.findByIdempotencyKey(p.idempotencyKey);
  if (existing) return { pipeline: existing, imported: false };
  const pipeline = await qaCiRepository.create({
    idempotencyKey: p.idempotencyKey,
    origin: 'imported',
    provider: 'github',
    repository: text(p.repository, 200),
    eventName: text(p.eventName, 40),
    trigger: p.trigger,
    mode: p.mode,
    branch: BRANCH.test(p.branch || '') ? p.branch : '',
    targetBranch: BRANCH.test(p.targetBranch || '') ? p.targetBranch : '',
    headSha: p.headSha,
    baseSha: SHA.test(p.baseSha || '') ? p.baseSha : null,
    compared: isObject(p.compared) ? p.compared : {},
    commit: isObject(p.commit) ? { message: text(p.commit.message, 4000), author: text(p.commit.author, 100), shortSha: p.headSha.slice(0, 7) } : {},
    // Links are shown in the dashboard and reports: https only.
    pullRequest: isObject(p.pullRequest) && Number.isInteger(p.pullRequest.number)
      ? { number: p.pullRequest.number, title: text(p.pullRequest.title, 300), url: httpsUrl(p.pullRequest.url), fork: p.pullRequest.fork === true }
      : null,
    buildVersion: text(p.buildVersion, 100),
    ci: isObject(p.ci)
      ? { provider: 'github', repository: text(p.ci.repository, 200), workflowRunId: Number.isInteger(p.ci.workflowRunId) ? p.ci.workflowRunId : null,
          runAttempt: Number.isInteger(p.ci.runAttempt) ? p.ci.runAttempt : 1, runNumber: Number.isInteger(p.ci.runNumber) ? p.ci.runNumber : null,
          runUrl: httpsUrl(p.ci.runUrl) || null, actor: text(p.ci.actor, 100) }
      : {},
    status: FINISHED.has(p.status) ? p.status : 'failed',
    stages: Array.isArray(p.stages) ? p.stages.slice(0, 20) : [],
    change: isObject(p.change) ? p.change : {},
    impact: isObject(p.impact) ? p.impact : {},
    selection: isObject(p.selection) ? p.selection : {},
    defectPolicy: ['draft', 'approval', 'create'].includes(p.defectPolicy) ? p.defectPolicy : 'approval',
    previous: isObject(p.previous) ? p.previous : null,
    gateStatus: ['PASSED', 'FAILED', 'BLOCKED'].includes(p.gateStatus) ? p.gateStatus : 'BLOCKED',
    gate: isObject(p.gate) ? p.gate : null,
    summary: isObject(p.summary) ? p.summary : {},
    publication: isObject(p.publication) ? { ...p.publication, commentUrl: httpsUrl(p.publication.commentUrl) || null } : null,
    errorMessage: text(p.errorMessage, 1000),
    createdAt: isoDate(p.createdAt) || new Date().toISOString(),
    finishedAt: isoDate(p.finishedAt) || new Date().toISOString(),
  });
  if (!pipeline) return { pipeline: await qaCiRepository.findByIdempotencyKey(p.idempotencyKey), imported: false };

  const runMap = new Map();
  const resultMap = new Map();
  // Fully automatic pipelines: keep the test cases the agent generated (new keys here; marked for review).
  const adopted = isObject(bundle.generated) ? await importGeneratedCases(bundle.generated, p) : { keys: new Map(), featureKeys: new Map(), note: '' };
  const caseIds = bundle.runs.flatMap((x) => (Array.isArray(x.results) ? x.results.map((r) => r.testCaseId) : [])).filter((id) => UUID.test(id || ''));
  const known = await qaCiRepository.existingTestCaseIds([...new Set(caseIds)]);
  const runsDir = path.join(config.qaAgent.workDir, 'runs');
  for (const { run, results } of bundle.runs.slice(0, 20)) {
    if (!isObject(run) || !Array.isArray(results)) continue;
    const totals = isObject(run.totals) ? run.totals : {};
    const n = (v) => (Number.isInteger(v) && v >= 0 ? v : 0);
    const local = await qaCiRepository.insertImportedRun(pipeline.id, {
      status: RUN_STATUSES.includes(run.status) ? run.status : 'error',
      executedBy: `${text(run.executedBy, 60) || 'CI pipeline'} (GitHub Actions)`,
      environment: { ...(isObject(run.environment) ? run.environment : {}), name: `CI runner: ${text(run.environment?.name, 80) || 'Isolated QA instance'}` },
      testCaseIds: (Array.isArray(run.testCaseIds) ? run.testCaseIds : []).filter((id) => known.has(id)),
      totals: { total: n(totals.total), passed: n(totals.passed), failed: n(totals.failed), skipped: n(totals.skipped), errors: n(totals.errors) },
      errorMessage: text(run.errorMessage, 2000),
      createdAt: isoDate(run.createdAt) || isoDate(p.createdAt) || new Date().toISOString(), startedAt: isoDate(run.startedAt), finishedAt: isoDate(run.finishedAt),
      build: isObject(run.build) ? run.build : {}, scope: isObject(run.scope) ? run.scope : {}, testSuite: text(run.testSuite, 200),
    });
    runMap.set(run.id, local.id);
    const rows = [];
    for (const r of results.slice(0, 500)) {
      if (!isObject(r) || typeof r.caseKey !== 'string') continue;
      const artifacts = [];
      for (const [index, a] of (Array.isArray(r.artifacts) ? r.artifacts : []).entries()) {
        const entry = (bundle.artifacts || []).find((x) => x.runId === run.id && x.resultId === r.id && x.index === index);
        const content = entry && files.get(entry.file);
        if (!content || !['image/png', 'application/zip'].includes(entry.contentType)) continue;
        const relative = path.join('ci-import', `${index}-${entry.contentType === 'image/png' ? 'screenshot.png' : 'trace.zip'}`);
        const target = path.join(runsDir, local.id, String(rows.length), relative);
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, content);
        artifacts.push({ name: entry.contentType === 'image/png' ? 'screenshot' : 'trace', contentType: entry.contentType, path: path.join(String(rows.length), relative) });
      }
      rows.push({
        testCaseId: known.has(r.testCaseId) ? r.testCaseId : null,
        caseKey: (adopted.keys.get(r.caseKey) || r.caseKey).slice(0, 40), title: text(r.title, 300) || r.caseKey, testCaseVersion: Number.isInteger(r.testCaseVersion) ? r.testCaseVersion : 1,
        status: RESULT_STATUSES.includes(r.status) ? r.status : 'error', durationMs: Number.isInteger(r.durationMs) ? r.durationMs : 0,
        errorMessage: text(r.errorMessage, 8000), failedStep: Number.isInteger(r.failedStep) ? r.failedStep : null, failedStepTitle: text(r.failedStepTitle, 300),
        steps: Array.isArray(r.steps) ? r.steps.slice(0, 60) : [], artifacts, pageUrl: text(r.pageUrl, 500), pageTitle: text(r.pageTitle, 300),
        consoleErrors: Array.isArray(r.consoleErrors) ? r.consoleErrors.slice(0, 50) : [], failedRequests: Array.isArray(r.failedRequests) ? r.failedRequests.slice(0, 50) : [],
        testCase: isObject(r.testCase) ? { ...r.testCase, ...(adopted.featureKeys.has(r.testCase.featureKey) ? { featureKey: adopted.featureKeys.get(r.testCase.featureKey) } : {}) } : null,
        originalId: r.id,
      });
    }
    await qaAutomationRepository.insertResults(local.id, rows);
    const saved = await qaAutomationRepository.resultsOf(local.id);
    for (const row of rows) resultMap.set(row.originalId, saved.find((s) => s.caseKey === row.caseKey)?.id);
  }
  const remap = (items) => (Array.isArray(items) ? items : []).filter(isObject).map((x) => ({ ...x, runId: runMap.get(x.runId) || null, resultId: resultMap.get(x.resultId) || null }));
  const rekey = (x) => (adopted.keys.has(x.caseKey) ? { ...x, caseKey: adopted.keys.get(x.caseKey) } : x);
  const defects = remap(p.defects).map(rekey);
  // Bugs for product defects of a fully automatic pipeline: only when this backend is in fully automatic
  // mode too (QA_AGENT_AUTONOMOUS). A bundle's own claim is not enough to create bugs here.
  const autoCreate = p.selection?.autonomous?.enabled === true && config.qaAgent.autonomous;
  let createdBugs = 0;
  const localCaseOf = new Map();
  for (const d of defects) {
    if (!d.autoCreate) continue;
    if (!autoCreate) {
      d.note = 'Not created automatically: fully automatic mode is off on this backend (QA_AGENT_AUTONOMOUS=false).';
      continue;
    }
    if (!d.runId || !d.resultId) {
      d.note = 'Not created automatically: its test result was not imported.';
      continue;
    }
    if (!localCaseOf.has(d.resultId)) localCaseOf.set(d.resultId, (await qaAutomationRepository.resultsOf(d.runId)).find((r) => r.id === d.resultId)?.testCaseId || null);
    if (!localCaseOf.get(d.resultId)) {
      d.note = `Not created automatically: test case ${d.caseKey} is not in this dashboard's database (only on the CI runner). Create the bug from the test run.`;
      continue;
    }
    try {
      const { defect, created } = await createDefect(d.runId, d.resultId, {}, { createdBy: 'agent' });
      d.state = created ? 'created' : 'duplicate';
      d.relatedBug = defect.captureId;
      if (created) createdBugs += 1;
    } catch (error) {
      d.note = `Not created automatically: ${error.message}`.slice(0, 300);
    }
  }
  // The selection names the agent's test cases by their runner keys: show the keys of this database.
  let selection;
  if (adopted.keys.size && isObject(pipeline.selection)) {
    const list = (v) => (Array.isArray(v) ? v.map((x) => (isObject(x) ? rekey(x) : x)) : v);
    const g = pipeline.selection.generated;
    selection = {
      ...pipeline.selection,
      selected: list(pipeline.selection.selected),
      leftOut: list(pipeline.selection.leftOut),
      ...(isObject(g) ? { generated: { ...g, featureKey: adopted.featureKeys.get(g.featureKey) || g.featureKey, testCases: list(g.testCases) } } : {}),
    };
  }
  const updated = await qaCiRepository.update(pipeline.id, { runIds: [...runMap.values()], failures: remap(p.failures).map(rekey), defects, selection });
  await qaCiRepository.audit(pipeline.id, { actor: 'sync', action: 'imported', detail: `from ${text(p.ci?.runUrl, 200) || 'a CI bundle'}${adopted.note}${createdBugs ? `; ${createdBugs} bug(s) created by the agent` : ''}` });
  log(`imported ${updated.pipelineKey} (${p.idempotencyKey}) with ${runMap.size} run(s)${adopted.keys.size ? `, ${adopted.keys.size} agent test case(s)` : ''}${createdBugs ? `, ${createdBugs} bug(s) created` : ''}.`);
  return { pipeline: updated, imported: true };
}

/** POST /api/qa-agent/ci/sync — imports finished CI pipelines from GitHub Actions artifacts. */
export async function syncFromGithub() {
  const settings = ci().github;
  if (!settings.token || !settings.repository) {
    throw new AppError(409, 'GitHub sync is not configured: set QA_CI_GITHUB_REPOSITORY and QA_CI_GITHUB_TOKEN (read-only: Actions read) in backend/.env.', undefined, { code: 'CI_SYNC_NOT_CONFIGURED' });
  }
  const github = createGithubClient({ token: settings.token, repository: settings.repository, apiUrl: settings.apiUrl });
  const runs = (await github.listWorkflowRuns(settings.workflow, '&status=completed')).workflow_runs || [];
  const outcome = { checked: runs.length, imported: [], skipped: 0, errors: [] };
  for (const wf of runs.slice(0, 30)) {
    if (await qaCiRepository.findByIdempotencyKey(`github:${settings.repository}:${wf.id}:${wf.run_attempt || 1}`)) {
      outcome.skipped += 1;
      continue;
    }
    try {
      const artifact = ((await github.listRunArtifacts(wf.id)).artifacts || []).find((a) => a.name === ci().artifactName && !a.expired);
      if (!artifact) {
        outcome.skipped += 1;
        continue;
      }
      const files = await github.downloadArtifact(artifact.id);
      const bundleFile = files.get('bundle.json');
      if (!bundleFile) throw new Error('bundle.json is missing from the artifact.');
      const result = await importBundle(JSON.parse(bundleFile.toString('utf8')), files);
      if (result.imported) outcome.imported.push(result.pipeline.pipelineKey);
      else outcome.skipped += 1;
    } catch (error) {
      outcome.errors.push(`Workflow run ${wf.id}: ${error.message}`.slice(0, 300));
    }
  }
  log(`GitHub sync: ${outcome.imported.length} imported, ${outcome.skipped} skipped, ${outcome.errors.length} error(s).`);
  return outcome;
}

/** At backend start: pipelines a stopped backend left unfinished cannot continue. */
export async function recoverPipelines() {
  const count = await qaCiRepository.failUnfinished('The backend stopped before this pipeline finished. No result was recorded for unfinished stages; re-run the pipeline.');
  if (count) warn(`${count} unfinished pipeline(s) from before the restart were marked failed.`);
}

/** For tests: resolves when every received pipeline has been processed. */
export async function idle() {
  await queue;
}
