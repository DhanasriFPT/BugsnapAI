// AI QA Agent — requirement analysis and test cases.
//
// Generate: feature → enough written requirements? → one run at a time per feature → redact →
// ask Gemini → validate every field, enforce traceability → drop near-duplicates → save the run
// and the draft test cases in one transaction. Test cases are drafts until a person approves them.
//
// Logging rule: never log feature text, AI output or the API key; only IDs, kinds, counts and timings.
import config from '../config/env.js';
import { pool, withTransaction } from '../db/pool.js';
import { toAppError } from '../db/errors.js';
import { qaAutomationRepository, qaFeatureRepository, qaTestCaseRepository } from '../repositories/index.js';
import { AppError, NotFoundError, ValidationError } from '../utils/errors.js';
import { generateJson, AiProviderError, rateLimitMessage } from '../ai/geminiClient.js';
import { AiOutputError } from '../ai/reportSchema.js';
import { redactDeep } from '../ai/redact.js';
import {
  SYSTEM_INSTRUCTION,
  PROMPT_VERSION,
  buildGeneratePrompt,
  buildRegeneratePrompt,
} from '../qa-agent/testGenerator/prompt.js';
import {
  GENERATE_SCHEMA,
  REGENERATE_SCHEMA,
  validateGeneration,
  validateRegeneration,
} from '../qa-agent/testGenerator/schema.js';
import {
  allowedRefsOf,
  assessFeatureForGeneration,
  buildFeatureContext,
  moduleCode,
  removeDuplicates,
} from '../qa-agent/testGenerator/context.js';
import {
  MAX_REGENERATE,
  validateIds,
  validateInstructions,
  validateListFilters,
  validateTestCaseUpdate,
} from '../validators/qaTestCaseValidator.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TRACE_REASON = 'Not traceable to a requirement, acceptance criterion or identified risk.';

function assertValidId(id, label) {
  if (!UUID_PATTERN.test(id)) throw new AppError(400, `Invalid ${label} ID.`, undefined, { code: 'VALIDATION_FAILED' });
}

async function loadFeature(featureId) {
  assertValidId(featureId, 'feature');
  const feature = await qaFeatureRepository.findById(featureId);
  if (!feature) throw new NotFoundError(`Feature ${featureId} was not found.`);
  return feature;
}

async function loadCase(id) {
  assertValidId(id, 'test case');
  const testCase = await qaTestCaseRepository.findById(id);
  if (!testCase) throw new NotFoundError(`Test case ${id} was not found.`);
  return testCase;
}

// ---------- AI errors → API errors ----------

const PROVIDER_ERRORS = {
  'not-configured': [503, 'AI_NOT_CONFIGURED', 'AI is not configured. Set GEMINI_API_KEY and GEMINI_MODEL in backend/.env, then restart the backend.'],
  timeout: [504, 'AI_TIMEOUT', 'The AI service did not respond in time. Nothing was saved. Please try again.'],
  'rate-limit': [429, 'AI_RATE_LIMITED', 'The AI service rate limit was reached. Please wait a minute and try again.'],
  unavailable: [502, 'AI_UNAVAILABLE', 'The AI service is unavailable right now. Please try again later.'],
  auth: [502, 'AI_AUTH_FAILED', 'The AI service rejected the API key. Check GEMINI_API_KEY in backend/.env.'],
  model: [502, 'AI_MODEL_NOT_FOUND', `The AI model "${config.gemini.model}" was not found. Check GEMINI_MODEL (list models with "npm run ai:models").`],
  'bad-request': [502, 'AI_REQUEST_REJECTED', 'The AI service rejected the request. The backend log has the provider’s reason.'],
  blocked: [502, 'AI_BLOCKED', 'The AI service declined this request (safety filter). Nothing was saved.'],
  empty: [502, 'AI_INVALID_RESPONSE', 'The AI returned an empty answer. Nothing was saved. Please try again.'],
};

export function toAiError(error, featureId, { task = 'QA test generation', invalid = 'The AI returned invalid test cases. Nothing was saved. Please try again.', subject = `feature ${featureId}` } = {}) {
  if (error instanceof AiProviderError) {
    const [status, code, fixed] = PROVIDER_ERRORS[error.kind] || PROVIDER_ERRORS.unavailable;
    const message = error.kind === 'rate-limit' ? rateLimitMessage(error.retryAfterSeconds) : fixed;
    return new AppError(status, message, undefined, {
      code,
      logMessage: `${task} for ${subject} failed: ${error.kind} (${error.message})`,
      retryAfterSeconds: error.kind === 'rate-limit' ? error.retryAfterSeconds || 60 : undefined,
    });
  }
  if (error instanceof AiOutputError) {
    return new AppError(502, invalid, undefined, {
      code: 'AI_INVALID_RESPONSE',
      logMessage: `${task} for ${subject}: ${error.message}`,
    });
  }
  return error;
}

// One AI run per feature at a time, across backend processes (PostgreSQL advisory lock).
export async function withFeatureLock(featureId, work, { name = 'qa-generate', busyMessage = 'The AI is already working on test cases for this feature. Please wait for it to finish.' } = {}) {
  let lockClient;
  try {
    lockClient = await pool.connect();
  } catch (error) {
    throw toAppError(error);
  }
  try {
    const { rows } = await lockClient.query("SELECT pg_try_advisory_lock(hashtextextended($2 || ':' || $1, 0)) AS locked", [featureId, name]);
    if (!rows[0].locked) {
      throw new AppError(409, busyMessage, undefined, {
        code: 'AI_GENERATION_IN_PROGRESS',
      });
    }
    try {
      return await work();
    } finally {
      await lockClient.query("SELECT pg_advisory_unlock(hashtextextended($2 || ':' || $1, 0))", [featureId, name]).catch(() => {});
    }
  } finally {
    lockClient.release();
  }
}

const sumCounts = (counts) => Object.values(counts).reduce((a, b) => a + b, 0);

/** Review reasons every case gets when the feature's requirements are incomplete. */
function featureReviewReasons(feature) {
  const noAcceptanceCriteria = feature.acceptanceCriteria.length === 0;
  return noAcceptanceCriteria
    ? ['The feature has no acceptance criteria: check this case against the intended behaviour.']
    : [];
}

// ---------- Generate ----------

/** POST /api/qa-agent/features/:id/generate */
export async function generateForFeature(featureId, body) {
  const instructions = validateInstructions(body);
  const feature = await loadFeature(featureId);

  const assessment = assessFeatureForGeneration(feature);
  if (!assessment.sufficient) {
    throw new AppError(
      422,
      'This feature has no written requirements yet. Nothing was sent to the AI.',
      assessment.missing.map((message) => ({ field: 'feature', message })),
      { code: 'AI_INSUFFICIENT_REQUIREMENTS' }
    );
  }

  return withFeatureLock(featureId, async () => {
    await qaTestCaseRepository.failStaleRuns(featureId);
    const existing = await qaTestCaseRepository.list({ featureId });
    const existingIds = existing.map((c) => c.id);
    const [latest, bugs] = existingIds.length
      ? await Promise.all([qaAutomationRepository.latestResults(existingIds), qaAutomationRepository.defectsForTestCases(existingIds)])
      : [new Map(), []];
    const { context, redactions } = buildFeatureContext(feature, existing, instructions, { results: [...latest.values()], bugs });
    const allowedRefs = allowedRefsOf(feature);
    const runRecord = await qaTestCaseRepository.createRun({ featureId, kind: 'generate', instructions });
    const startedAt = Date.now();

    let ai;
    let validated;
    try {
      ai = await generateJson({ systemInstruction: SYSTEM_INSTRUCTION, prompt: buildGeneratePrompt(context), responseSchema: GENERATE_SCHEMA, timeoutMs: config.qaAgent.aiTimeoutMs });
      validated = validateGeneration(ai.text, { allowedRefs });
    } catch (error) {
      const apiError = toAiError(error, featureId);
      await qaTestCaseRepository.finishRun(null, runRecord.id, { status: 'failed', errorCode: apiError.code || 'FAILED', redactions }).catch(() => {});
      throw apiError;
    }

    const extraReasons = featureReviewReasons(feature);
    const cases = validated.testCases.map((testCase) => ({ ...testCase, reviewReasons: [...testCase.reviewReasons, ...extraReasons] }));
    const { kept, duplicates } = removeDuplicates(cases, existing);
    const fallbackCode = `F${feature.featureKey.replace(/\D/g, '')}`;

    const result = await withTransaction(async (client) => {
      const ids = await qaTestCaseRepository.insertGenerated(client, {
        featureId,
        runId: runRecord.id,
        cases: kept,
        fallbackCode,
        codeOf: (module) => moduleCode(module, fallbackCode),
      });
      const savedRun = await qaTestCaseRepository.finishRun(client, runRecord.id, {
        status: 'succeeded',
        analysis: validated.analysis,
        scenarios: validated.scenarios,
        testCaseCount: ids.length,
        skippedDuplicates: duplicates.length,
        model: config.gemini.model,
        promptVersion: PROMPT_VERSION,
        usage: ai.usage,
        redactions,
      });
      return { ids, run: savedRun };
    });

    console.log(
      `[BugSnap AI] QA Agent generated ${result.ids.length} test case(s) for feature ${featureId} ` +
        `(${duplicates.length} duplicate(s) skipped, ${Date.now() - startedAt} ms, ${sumCounts(redactions)} value(s) redacted).`
    );
    const testCases = result.ids.length ? await qaTestCaseRepository.list({ ids: result.ids }) : [];
    return { run: result.run, testCases, duplicates };
  });
}

// ---------- Regenerate selected ----------

const CASE_FIELDS_FOR_AI = ['caseKey', 'module', 'title', 'description', 'preconditions', 'testData', 'steps', 'expectedResult',
  'priority', 'severity', 'testType', 'tags', 'automationFeasibility', 'manualReason', 'requirementRefs', 'destructive'];

/** POST /api/qa-agent/test-cases/regenerate { ids, instructions? } */
export async function regenerateTestCases(body) {
  const ids = validateIds(body, { max: MAX_REGENERATE });
  const instructions = validateInstructions({ instructions: body.instructions });
  const selected = await qaTestCaseRepository.list({ ids });
  if (selected.length !== ids.length) throw new NotFoundError('Some selected test cases were not found.');
  const featureIds = [...new Set(selected.map((c) => c.feature.id))];
  if (featureIds.length > 1) {
    throw new ValidationError([{ field: 'ids', message: 'Select test cases of one feature at a time.' }]);
  }
  const approved = selected.filter((c) => c.status === 'approved');
  if (approved.length) {
    throw new AppError(409, `Approved test cases can't be regenerated: ${approved.map((c) => c.caseKey).join(', ')}. Reopen them first.`, undefined, {
      code: 'TEST_CASE_APPROVED',
    });
  }

  const feature = await loadFeature(featureIds[0]);
  return withFeatureLock(feature.id, async () => {
    const others = (await qaTestCaseRepository.list({ featureId: feature.id })).filter((c) => !ids.includes(c.id));
    const { context, redactions } = buildFeatureContext(feature, others, instructions);
    const { value: casesForAi, counts } = redactDeep(selected.map((c) => Object.fromEntries(CASE_FIELDS_FOR_AI.map((k) => [k, c[k]]))));
    for (const [type, count] of Object.entries(counts)) redactions[type] = (redactions[type] || 0) + count;
    const allowedRefs = allowedRefsOf(feature);
    const runRecord = await qaTestCaseRepository.createRun({ featureId: feature.id, kind: 'regenerate', instructions });

    let ai;
    let rewritten;
    try {
      ai = await generateJson({
        systemInstruction: SYSTEM_INSTRUCTION,
        prompt: buildRegeneratePrompt(context, casesForAi),
        responseSchema: REGENERATE_SCHEMA,
        timeoutMs: config.qaAgent.aiTimeoutMs,
      });
      rewritten = validateRegeneration(ai.text, { allowedRefs, caseKeys: selected.map((c) => c.caseKey) });
    } catch (error) {
      const apiError = toAiError(error, feature.id);
      await qaTestCaseRepository.finishRun(null, runRecord.id, { status: 'failed', errorCode: apiError.code || 'FAILED', redactions }).catch(() => {});
      throw apiError;
    }

    const extraReasons = featureReviewReasons(feature);
    await withTransaction(async (client) => {
      for (const current of selected) {
        const locked = await qaTestCaseRepository.findByIdForUpdate(client, current.id);
        if (!locked || locked.status !== 'draft') {
          throw new AppError(409, `${current.caseKey} changed while the AI was working. Nothing was saved.`, undefined, { code: 'TEST_CASE_CHANGED' });
        }
        const next = rewritten.get(current.caseKey);
        const reviewReasons = [...next.reviewReasons, ...extraReasons];
        await qaTestCaseRepository.update(client, current.id, {
          ...next,
          reviewReasons,
          requiresReview: reviewReasons.length > 0,
          automationStatus: next.automationFeasibility === 'manual_required' ? 'manual_required' : 'not_generated',
          originalAi: { ...next, scenario: current.scenario, scenarioType: current.scenarioType },
          runId: runRecord.id,
        });
      }
      await qaTestCaseRepository.finishRun(client, runRecord.id, {
        status: 'succeeded',
        testCaseCount: selected.length,
        model: config.gemini.model,
        promptVersion: PROMPT_VERSION,
        usage: ai.usage,
        redactions,
      });
    });
    console.log(`[BugSnap AI] QA Agent regenerated ${selected.length} test case(s) for feature ${feature.id}.`);
    return { testCases: await qaTestCaseRepository.list({ ids }) };
  });
}

// ---------- Read ----------

export async function listTestCases(query) {
  return qaTestCaseRepository.list(validateListFilters(query));
}

export async function getTestCase(id) {
  return loadCase(id);
}

/** Latest requirement analysis of a feature (null when none yet), with its run history. */
export async function getFeatureAnalysis(featureId) {
  await loadFeature(featureId);
  const [latest, runs] = await Promise.all([
    qaTestCaseRepository.latestAnalysis(featureId),
    qaTestCaseRepository.listRuns(featureId),
  ]);
  return {
    latest,
    runs: runs.map(({ analysis, scenarios, ...summary }) => ({ ...summary, scenarioCount: scenarios.length })),
  };
}

// ---------- Edit / approve / reopen / delete ----------

const CONTENT_FIELDS = ['title', 'description', 'preconditions', 'testData', 'steps', 'expectedResult', 'testType'];

/** PUT /api/qa-agent/test-cases/:id */
export async function updateTestCase(id, body) {
  assertValidId(id, 'test case');
  const { version, changes } = validateTestCaseUpdate(body);

  return withTransaction(async (client) => {
    const current = await qaTestCaseRepository.findByIdForUpdate(client, id);
    if (!current) throw new NotFoundError(`Test case ${id} was not found.`);
    if (current.version !== version) {
      throw new AppError(409, 'Someone else changed this test case. Reload it to see their changes, then edit again.', undefined, {
        code: 'TEST_CASE_VERSION_CONFLICT',
      });
    }
    const values = { ...changes };

    if (changes.requirementRefs) {
      const feature = await qaFeatureRepository.findById(current.feature.id);
      const allowed = allowedRefsOf(feature);
      const unknown = changes.requirementRefs.filter((ref) => !allowed.has(ref));
      if (unknown.length) {
        throw new ValidationError([{ field: 'requirementRefs', message: `Unknown requirement reference: ${unknown.join(', ')}. Use: ${[...allowed].join(', ')}.` }]);
      }
      values.requirementRefs = [...new Set(changes.requirementRefs)];
      const reasons = current.reviewReasons.filter((reason) => reason !== TRACE_REASON && !reason.startsWith('The AI referenced'));
      if (values.requirementRefs.length === 0) reasons.push(TRACE_REASON);
      values.reviewReasons = reasons;
      values.requiresReview = reasons.length > 0;
    }

    const feasibility = changes.automationFeasibility ?? current.automationFeasibility;
    const manualReason = changes.manualReason ?? current.manualReason;
    if (feasibility === 'manual_required' && !manualReason) {
      throw new ValidationError([{ field: 'manualReason', message: 'Say why this test case cannot be automated.' }]);
    }
    if (changes.automationFeasibility === 'automatable') values.manualReason = '';
    if (changes.automationFeasibility && changes.automationFeasibility !== current.automationFeasibility) {
      values.automationStatus = feasibility === 'manual_required' ? 'manual_required' : 'not_generated';
    } else if (CONTENT_FIELDS.some((field) => field in changes) && ['generated', 'validated'].includes(current.automationStatus)) {
      // The script no longer matches the test case.
      values.automationStatus = 'not_generated';
    }
    return qaTestCaseRepository.update(client, id, values);
  });
}

/** POST /api/qa-agent/test-cases/approve { ids } — approves drafts; already approved ones are reported. */
export async function approveTestCases(body) {
  const ids = validateIds(body);
  const found = await qaTestCaseRepository.list({ ids });
  const missing = ids.filter((id) => !found.some((c) => c.id === id));
  if (missing.length) throw new NotFoundError('Some selected test cases were not found.');
  const approved = await withTransaction((client) => qaTestCaseRepository.approve(client, ids));
  return {
    approved,
    alreadyApproved: found.filter((c) => c.status === 'approved').map((c) => c.id),
    testCases: await qaTestCaseRepository.list({ ids }),
  };
}

/** POST /api/qa-agent/test-cases/:id/reopen — approved → draft. */
export async function reopenTestCase(id) {
  const current = await loadCase(id);
  if (current.status !== 'approved') {
    throw new AppError(409, `${current.caseKey} is not approved.`, undefined, { code: 'TEST_CASE_NOT_APPROVED' });
  }
  await qaTestCaseRepository.reopen(id);
  return loadCase(id);
}

/** POST /api/qa-agent/test-cases/delete { ids } — deletes drafts; approved cases are kept and reported. */
export async function deleteDraftTestCases(body) {
  const ids = validateIds(body);
  const found = await qaTestCaseRepository.list({ ids });
  const deleted = await qaTestCaseRepository.removeDrafts(ids);
  return {
    deleted,
    keptApproved: found.filter((c) => c.status === 'approved').map((c) => c.caseKey),
    notFound: ids.filter((id) => !found.some((c) => c.id === id)),
  };
}

/** DELETE /api/qa-agent/test-cases/:id — drafts only. */
export async function deleteTestCase(id) {
  const current = await loadCase(id);
  if (current.status !== 'draft') {
    throw new AppError(409, `${current.caseKey} is approved. Reopen it before deleting.`, undefined, { code: 'TEST_CASE_APPROVED' });
  }
  await qaTestCaseRepository.removeDrafts([id]);
}
