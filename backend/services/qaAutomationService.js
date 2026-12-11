// AI QA Agent, phase 3: automation scripts and the isolated QA instance.
//
// Generate automation for approved test cases (one feature at a time):
//   start the QA instance → read the accessibility tree of the relevant pages → ask Gemini for step
//   plans → validate every step → compile to Playwright TypeScript → check Playwright can load the
//   file → save. The AI never writes code, and nothing it returns is executed until a person starts
//   a run (qaExecutionService).
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import config from '../config/env.js';
import { withTransaction } from '../db/pool.js';
import { qaAutomationRepository, qaFeatureRepository, qaTestCaseRepository } from '../repositories/index.js';
import { AppError, NotFoundError } from '../utils/errors.js';
import { generateJson } from '../ai/geminiClient.js';
import { redactDeep } from '../ai/redact.js';
import { validateIds } from '../validators/qaTestCaseValidator.js';
import { toAiError, withFeatureLock } from './qaTestCaseService.js';
import { PLAN_SCHEMA, compilePlan, parsePlanAnswer, validatePlan } from '../qa-agent/automation/stepPlan.js';
import { PROMPT_VERSION, SYSTEM_INSTRUCTION, buildAutomationPrompt } from '../qa-agent/automation/prompt.js';
import {
  EnvironmentError,
  describeEnvironment,
  environmentBusy,
  environmentProblem,
  ensureEnvironment,
  stopEnvironment as stopQaEnvironment,
  useEnvironment,
} from '../qa-agent/environment/qaEnvironment.js';
import { minimalEnv, runToCompletion } from '../qa-agent/environment/processes.js';
import { runPlaywright, writeRunFolder } from '../qa-agent/runner/playwrightRunner.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const INSPECTOR = path.join(config.qaAgent.repoDir, 'backend', 'qa-agent', 'environment', 'inspectPages.mjs');
export const MAX_AUTOMATE = 20;
const MAX_PAGES = 6;

export function toEnvironmentError(error) {
  if (error instanceof EnvironmentError) {
    return new AppError(503, error.message, undefined, {
      code: 'QA_ENVIRONMENT_UNAVAILABLE',
      logMessage: `QA instance: ${error.message}${error.log ? `\n${error.log.slice(-2000)}` : ''}`,
    });
  }
  return error;
}

// ---------- QA instance ----------

export function getEnvironment() {
  return describeEnvironment();
}

export async function startEnvironment() {
  try {
    return await ensureEnvironment();
  } catch (error) {
    throw toEnvironmentError(error);
  }
}

export async function stopEnvironment() {
  if (environmentBusy() || (await qaAutomationRepository.activeRun())) {
    throw new AppError(409, 'The QA instance is in use by a run or an automation request. Try again when it has finished.', undefined, {
      code: 'QA_ENVIRONMENT_BUSY',
    });
  }
  return stopQaEnvironment();
}

// ---------- Scripts ----------

/** GET /api/qa-agent/test-cases/:id/automation */
export async function getAutomation(testCaseId) {
  if (!UUID_PATTERN.test(testCaseId)) throw new AppError(400, 'Invalid test case ID.', undefined, { code: 'VALIDATION_FAILED' });
  const testCase = await qaTestCaseRepository.findById(testCaseId);
  if (!testCase) throw new NotFoundError(`Test case ${testCaseId} was not found.`);
  const script = await qaAutomationRepository.findScript(testCaseId);
  return { script, ...readiness(testCase, script) };
}

/** Can this test case be run now? Returns { runnable, blocker, needsApproval }. */
export function readiness(testCase, script) {
  const needsApproval = Boolean(testCase.destructive || script?.mutating);
  let blocker = '';
  if (testCase.status !== 'approved') blocker = 'Approve the test case first.';
  else if (testCase.automationFeasibility === 'manual_required') blocker = 'This test case is manual only.';
  else if (!script) blocker = 'Generate its automation first.';
  else if (script.status !== 'validated') blocker = 'Its automation did not pass validation. Generate it again.';
  else if (script.testCaseVersion !== testCase.version) blocker = 'The test case changed after its automation was generated. Generate it again.';
  return { runnable: blocker === '', blocker, needsApproval };
}

async function inspectPages(paths) {
  return useEnvironment(async (environment) => {
    const result = await runToCompletion({
      script: INSPECTOR,
      args: [environment.frontendUrl, ...paths],
      cwd: path.dirname(INSPECTOR),
      env: minimalEnv(),
      timeoutMs: 90_000,
      // The answer is one line of up to MAX_PAGES snapshots of 8000 characters (more once JSON-escaped):
      // the default 20,000-character log kept only its end and lost the @@PAGES@@ marker.
      logMax: 400_000,
    });
    const marker = result.log.lastIndexOf('@@PAGES@@');
    if (result.code !== 0 || marker === -1) {
      throw new EnvironmentError('Could not read the pages of the QA instance.', result.log);
    }
    return JSON.parse(result.log.slice(marker + '@@PAGES@@'.length).split('\n')[0]);
  });
}

/** Checks that Playwright can load each compiled file. @returns {Map<caseKey, string>} errors */
export async function checkCompiled(files) {
  const errors = new Map();
  const dir = path.join(config.qaAgent.workDir, 'validate', crypto.randomUUID());
  const options = { baseUrl: 'http://localhost:9', workers: 1, testTimeoutMs: 1000 };
  try {
    await writeRunFolder(dir, files, options);
    const all = await runPlaywright(dir, { timeoutMs: 60_000, list: true });
    if (all.code === 0 && files.every((file) => all.log.includes(`${file.caseKey}.spec.ts`))) return errors;
    // Find which files fail to load.
    for (const file of files) {
      await writeRunFolder(dir, [file], options);
      const one = await runPlaywright(dir, { timeoutMs: 60_000, list: true });
      if (one.code !== 0) errors.set(file.caseKey, `Playwright could not load the compiled test: ${one.log.slice(-600)}`);
    }
    return errors;
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

function caseForAi(testCase) {
  return {
    caseKey: testCase.caseKey,
    title: testCase.title,
    testType: testCase.testType,
    preconditions: testCase.preconditions,
    testData: testCase.testData,
    steps: testCase.steps.map((step, i) => `${i + 1}. ${step}`),
    expectedResult: testCase.expectedResult,
    requirementRefs: testCase.requirementRefs,
  };
}

/** POST /api/qa-agent/test-cases/automation { ids } */
export async function generateAutomation(body) {
  if (environmentProblem()) throw new AppError(503, environmentProblem(), undefined, { code: 'QA_ENVIRONMENT_UNAVAILABLE' });
  const ids = validateIds(body, { max: MAX_AUTOMATE });
  const cases = await qaTestCaseRepository.list({ ids });
  if (cases.length !== ids.length) throw new NotFoundError('Some selected test cases were not found.');

  const notApproved = cases.filter((c) => c.status !== 'approved').map((c) => c.caseKey);
  if (notApproved.length) {
    throw new AppError(409, `Only approved test cases can be automated: ${notApproved.join(', ')}.`, undefined, { code: 'TEST_CASE_NOT_APPROVED' });
  }
  const manual = cases.filter((c) => c.automationFeasibility === 'manual_required').map((c) => c.caseKey);
  if (manual.length) {
    throw new AppError(409, `These test cases are manual only: ${manual.join(', ')}.`, undefined, { code: 'TEST_CASE_MANUAL' });
  }
  const featureIds = new Set(cases.map((c) => c.feature.id));
  if (featureIds.size > 1) {
    throw new AppError(400, 'Select test cases of one feature at a time.', [{ field: 'ids', message: 'Test cases of several features.' }], {
      code: 'VALIDATION_FAILED',
    });
  }
  const feature = await qaFeatureRepository.findById([...featureIds][0]);

  return withFeatureLock(
    feature.id,
    async () => {
      const startedAt = Date.now();
      const needsPages = cases.some((c) => c.testType !== 'api');
      const paths = [...new Set(['/', ...feature.uiPages.map((page) => page.path).filter((p) => p.startsWith('/') && !p.includes(':'))])].slice(0, MAX_PAGES);
      let pages = [];
      if (needsPages) {
        try {
          pages = await inspectPages(paths);
        } catch (error) {
          throw toEnvironmentError(error);
        }
      }

      const { value: context } = redactDeep({
        feature: {
          featureKey: feature.featureKey,
          name: feature.name,
          acceptanceCriteria: feature.acceptanceCriteria,
          relatedApis: feature.relatedApis.slice(0, 60),
        },
        pageSnapshots: pages,
        testCases: cases.map(caseForAi),
      });

      let ai;
      let plans;
      try {
        ai = await generateJson({ systemInstruction: SYSTEM_INSTRUCTION, prompt: buildAutomationPrompt(context), responseSchema: PLAN_SCHEMA, timeoutMs: config.qaAgent.aiTimeoutMs });
        plans = parsePlanAnswer(ai.text, cases.map((c) => c.caseKey));
      } catch (error) {
        throw toAiError(error, feature.id, {
          task: 'QA automation',
          invalid: 'The AI returned invalid automation plans. Nothing was saved. Please try again.',
        });
      }

      // Validate and compile every plan.
      const drafts = cases.map((testCase) => {
        const answer = plans.get(testCase.caseKey);
        const base = { testCase, plan: null, code: null, mutating: false, reason: '', validationErrors: [] };
        if (!answer.automatable) return { ...base, status: 'not_automatable', reason: answer.reason || 'The AI gave no reason.' };
        const { steps, problems, mutating } = validatePlan(answer.raw, testCase.steps.length);
        if (problems.length) return { ...base, status: 'failed_validation', plan: { steps }, validationErrors: problems.slice(0, 20) };
        return { ...base, status: 'validated', plan: { steps }, mutating, code: compilePlan(testCase, steps) };
      });
      const compiled = drafts.filter((d) => d.status === 'validated');
      if (compiled.length) {
        const loadErrors = await checkCompiled(compiled.map((d) => ({ caseKey: d.testCase.caseKey, code: d.code })));
        for (const draft of compiled) {
          if (loadErrors.has(draft.testCase.caseKey)) {
            draft.status = 'failed_validation';
            draft.validationErrors = [loadErrors.get(draft.testCase.caseKey)];
          }
        }
      }

      const saved = await withTransaction(async (client) => {
        const scripts = [];
        for (const draft of drafts) {
          const current = await qaTestCaseRepository.findByIdForUpdate(client, draft.testCase.id);
          // Edited while the AI was working: its plan may no longer match. Save nothing for it.
          if (!current || current.version !== draft.testCase.version || current.status !== 'approved') continue;
          scripts.push(
            await qaAutomationRepository.saveScript(client, {
              testCaseId: current.id,
              testCaseVersion: current.version,
              status: draft.status,
              plan: draft.plan,
              code: draft.status === 'validated' ? draft.code : null,
              mutating: draft.mutating,
              reason: draft.reason,
              validationErrors: draft.validationErrors,
              pagesInspected: pages.map((page) => page.path),
              model: config.gemini.model,
              promptVersion: PROMPT_VERSION,
              usage: ai.usage,
            })
          );
        }
        return scripts;
      });

      console.log(
        `[BugSnap AI] QA Agent automation for feature ${feature.id}: ${saved.filter((s) => s.status === 'validated').length} validated, ` +
          `${saved.filter((s) => s.status !== 'validated').length} not, ${Date.now() - startedAt} ms.`
      );
      const updated = await qaTestCaseRepository.list({ ids });
      return {
        scripts: saved,
        testCases: updated.map((testCase) => {
          const script = saved.find((s) => s.testCaseId === testCase.id) || null;
          return { ...testCase, automation: { script, ...readiness(testCase, script) } };
        }),
        skipped: drafts.filter((d) => !saved.some((s) => s.testCaseId === d.testCase.id)).map((d) => d.testCase.caseKey),
      };
    },
    { name: 'qa-automation', busyMessage: 'The AI is already writing automation for this feature. Please wait for it to finish.' }
  );
}

/** Approved test cases with their automation state and latest result (for the Automation page). */
export async function listAutomation(query = {}) {
  const filters = { status: 'approved' };
  if (query.featureId) {
    if (!UUID_PATTERN.test(query.featureId)) throw new AppError(400, 'Invalid feature ID.', undefined, { code: 'VALIDATION_FAILED' });
    filters.featureId = query.featureId;
  }
  const cases = await qaTestCaseRepository.list(filters);
  const ids = cases.map((c) => c.id);
  const [scripts, latest] = await Promise.all([qaAutomationRepository.scriptsFor(ids), qaAutomationRepository.latestResults(ids)]);
  return cases.map((testCase) => {
    const script = scripts.get(testCase.id) || null;
    const { plan, code, ...scriptSummary } = script || {};
    return {
      ...testCase,
      automation: { script: script ? { ...scriptSummary, stepCount: plan?.steps?.length ?? 0 } : null, ...readiness(testCase, script) },
      lastResult: latest.get(testCase.id) || null,
    };
  });
}
