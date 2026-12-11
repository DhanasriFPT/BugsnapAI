// AI QA Agent, phase 4: failure analysis and defects.
//
// A person asks for each step: "Analyse failure" runs the AI on the recorded evidence of one failed
// result; "Create bug" turns the failure into a normal BugSnap capture (DRAFT) that then goes through
// the existing analyse / report / approve / export flow. Nothing is created automatically. A failure
// that already has a bug (same test case, failed step and error) is linked to it, not duplicated.
import fs from 'node:fs/promises';
import config from '../config/env.js';
import { qaAutomationRepository, qaTestCaseRepository } from '../repositories/index.js';
import { AppError, NotFoundError, ValidationError } from '../utils/errors.js';
import { generateJson } from '../ai/geminiClient.js';
import { addCounts, redactDeep, redactText } from '../ai/redact.js';
import { createCapture } from './captureService.js';
import { getArtifact } from './qaExecutionService.js';
import { toAiError, withFeatureLock } from './qaTestCaseService.js';
import { computeSignals, failureSignature } from '../qa-agent/failureAnalysis/signals.js';
import { ANALYSIS_SCHEMA, PROMPT_VERSION, SYSTEM_INSTRUCTION, buildAnalysisPrompt, validateAnalysis } from '../qa-agent/failureAnalysis/analysis.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const FAILED = ['failed', 'timed_out', 'error'];
/** Classifications for which a bug is the expected next step; others need an explicit override. */
const BUG_CLASSIFICATIONS = ['product_defect', 'unknown'];

const clip = (text, max) => (typeof text === 'string' && text.length > max ? `${text.slice(0, max - 1)}…` : text || '');
const firstLine = (text) => (text || '').split('\n').find((line) => line.trim())?.trim() || '';

function assertId(id, label) {
  if (typeof id !== 'string' || !UUID_PATTERN.test(id)) throw new AppError(400, `Invalid ${label} ID.`, undefined, { code: 'VALIDATION_FAILED' });
}

async function loadFailure(runId, resultId) {
  assertId(runId, 'run');
  assertId(resultId, 'result');
  const run = await qaAutomationRepository.findRun(runId);
  if (!run) throw new NotFoundError(`Run ${runId} was not found.`);
  const result = await qaAutomationRepository.findResult(runId, resultId);
  if (!result) throw new NotFoundError(`Result ${resultId} was not found in ${run.runKey}.`);
  if (!FAILED.includes(result.status)) {
    throw new AppError(409, `${result.caseKey} did not fail in ${run.runKey}: only failed tests can be analysed or reported.`, undefined, {
      code: 'RESULT_NOT_FAILED',
    });
  }
  const testCase = result.testCaseId ? await qaTestCaseRepository.findById(result.testCaseId) : null;
  return { run, result, testCase };
}

/** The plan step that failed, when the stored plan is still the one that ran (same test case version). */
async function failedPlanStep(result) {
  if (!result.testCaseId || !result.failedStep) return null;
  const script = await qaAutomationRepository.findScript(result.testCaseId);
  if (!script?.plan?.steps || script.testCaseVersion !== result.testCaseVersion) return null;
  return script.plan.steps[result.failedStep - 1] || null;
}

async function screenshotOf(run, result) {
  const index = result.artifacts.findIndex((artifact) => artifact.name === 'screenshot' && artifact.contentType === 'image/png');
  if (index === -1) return null;
  try {
    const { file } = await getArtifact(run.id, result.id, String(index));
    const buffer = await fs.readFile(file);
    return buffer.length > 0 && buffer.length <= config.maxScreenshotBytes ? buffer : null;
  } catch {
    return null;
  }
}

/** GET /api/qa-agent/failures?classification= — every recent failure with its analysis and bug. */
export async function listFailures(query = {}) {
  const failures = await qaAutomationRepository.recentFailures(200);
  const ids = failures.map((f) => f.id);
  const [analyses, defects] = await Promise.all([qaAutomationRepository.analysesFor(ids), qaAutomationRepository.defectsFor(ids)]);
  const items = failures.map((f) => ({
    resultId: f.id,
    runId: f.runId,
    runKey: f.runKey,
    testCaseId: f.testCaseId,
    caseKey: f.caseKey,
    title: f.title,
    status: f.status,
    failedStep: f.failedStep ? `${f.failedStep}. ${f.failedStepTitle}` : '',
    error: firstLine(f.errorMessage),
    createdAt: f.createdAt,
    analysis: analyses.get(f.id) ? (({ classification, confidence, summary }) => ({ classification, confidence, summary }))(analyses.get(f.id)) : null,
    defect: defects.get(f.id) || null,
  }));
  const wanted = typeof query.classification === 'string' ? query.classification : '';
  const filtered =
    wanted === 'not_analysed' ? items.filter((i) => !i.analysis) : wanted ? items.filter((i) => i.analysis?.classification === wanted) : items;
  const count = (pick) => items.filter(pick).length;
  return {
    failures: filtered,
    summary: {
      failures: items.length,
      analysed: count((i) => i.analysis),
      productDefects: count((i) => i.analysis?.classification === 'product_defect'),
      withBug: count((i) => i.defect),
      awaitingBug: count((i) => !i.defect && ['product_defect', 'unknown'].includes(i.analysis?.classification)),
    },
  };
}

/** POST /api/qa-agent/runs/:id/results/:resultId/analysis */
export async function analyzeFailure(runId, resultId) {
  const { run, result, testCase } = await loadFailure(runId, resultId);
  const planStep = await failedPlanStep(result);
  const history = result.testCaseId ? await qaAutomationRepository.historyOf(result.testCaseId, result.testCaseVersion, result.id) : [];
  const signals = computeSignals(result, history, planStep);

  const screenshot = config.gemini.sendScreenshot ? await screenshotOf(run, result) : null;
  const available = new Set(['test_case', 'signals']);
  if (result.errorMessage) available.add('error');
  if (result.failedStepTitle) available.add('failed_step');
  if (result.consoleErrors.length) available.add('console');
  if (result.failedRequests.length) available.add('network');
  if (history.length) available.add('history');
  if (result.pageUrl) available.add('page');
  if (screenshot) available.add('screenshot');

  const { value: context, counts } = redactDeep({
    run: run.runKey,
    browser: 'Chromium (headless), fresh empty QA database',
    testCase: {
      caseKey: result.caseKey,
      title: testCase?.title || result.title,
      testType: testCase?.testType || '',
      preconditions: testCase?.preconditions || '',
      testData: testCase?.testData || '',
      steps: (testCase?.steps || []).map((step, i) => `${i + 1}. ${step}`),
      expectedResult: testCase?.expectedResult || '',
      editedSinceRun: Boolean(testCase && testCase.version !== result.testCaseVersion),
    },
    result: {
      status: result.status,
      durationMs: result.durationMs,
      failedStep: result.failedStep ? `${result.failedStep}. ${result.failedStepTitle}` : null,
      failedPlanStep: planStep,
      error: clip(result.errorMessage, 3000),
      stepsBefore: result.steps.slice(0, 40).map((step) => `${step.title}: ${step.error ? 'failed' : 'ok'}`),
    },
    page: { url: result.pageUrl || '', title: result.pageTitle || '' },
    console: result.consoleErrors.slice(0, 20),
    network: result.failedRequests.slice(0, 20),
    history: history.map((item) => ({ run: item.runKey, status: item.status, failedStep: item.failedStep })),
    signals: signals.map(({ code, text, suggests }) => ({ code, text, suggests })),
    screenshotAttached: Boolean(screenshot),
  });

  return withFeatureLock(
    result.id,
    async () => {
      let ai;
      let analysis;
      try {
        ai = await generateJson({
          systemInstruction: SYSTEM_INSTRUCTION,
          prompt: buildAnalysisPrompt(context),
          responseSchema: ANALYSIS_SCHEMA,
          timeoutMs: config.qaAgent.aiTimeoutMs,
          image: screenshot ? { mimeType: 'image/png', base64: screenshot.toString('base64') } : undefined,
        });
        analysis = validateAnalysis(ai.text, { available, signals });
      } catch (error) {
        throw toAiError(error, result.id, {
          task: 'QA failure analysis',
          subject: `${result.caseKey} in ${run.runKey}`,
          invalid: 'The AI returned an invalid failure analysis. Nothing was saved. Please try again.',
        });
      }
      // The answer is shown to people: redact it as well, in case it repeats something sensitive.
      const { value: clean, counts: answerCounts } = redactDeep(analysis);
      if (analysis.removed.length) {
        console.warn(`[BugSnap AI] QA failure analysis for ${result.caseKey} in ${run.runKey}: removed ${analysis.removed.length} ungrounded fact(s).`);
      }
      const saved = await qaAutomationRepository.saveAnalysis({
        resultId: result.id,
        classification: clean.classification,
        confidence: clean.confidence,
        summary: clean.summary,
        evidence: clean.evidence,
        causes: clean.causes,
        recommendation: clean.recommendation,
        signals,
        model: ai.modelVersion || config.gemini.model,
        promptVersion: PROMPT_VERSION,
        usage: ai.usage,
        redactions: addCounts({ ...counts }, answerCounts),
      });
      return { ...saved, removedFacts: analysis.removed.length };
    },
    { name: 'qa-failure-analysis', busyMessage: 'The AI is already analysing this failure. Please wait for it to finish.' }
  );
}

function validateDefectRequest(body) {
  const value = body ?? {};
  if (typeof value !== 'object' || Array.isArray(value)) throw new ValidationError([{ field: 'body', message: 'Request body must be a JSON object.' }]);
  if (value.override !== undefined && typeof value.override !== 'boolean') {
    throw new ValidationError([{ field: 'override', message: 'Override must be true or false.' }]);
  }
  return { override: value.override === true };
}

function buildCaptureInput({ run, result, testCase, analysis, screenshot }) {
  const title = clip(`${result.caseKey} fails: ${testCase?.title || result.title}`, 150);
  const errorLine = firstLine(result.errorMessage);
  const failedAt = result.failedStep ? `Step ${result.failedStep}: ${result.failedStepTitle}` : 'Before the first step';
  const steps = (testCase?.steps || []).map((step, i) => `${i + 1}. ${step}`).join('\n');
  const consoleLines = result.consoleErrors.slice(0, 5).map((item) => `- [${item.type}] ${firstLine(item.message)}`);
  const networkLines = result.failedRequests.slice(0, 5).map((item) => `- ${item.method} ${item.url} → ${item.status || item.failure || 'failed'}`);

  const sections = [
    `Found by the BugSnap QA Agent in test run ${run.runKey} (${run.environment?.name || 'isolated QA instance'}, ${run.environment?.browser || 'Chromium (headless)'}).`,
    `Feature: ${testCase?.feature ? `${testCase.feature.featureKey} ${testCase.feature.name}` : 'unknown'}`,
    `Test case: ${result.caseKey} (version ${result.testCaseVersion}) ${testCase?.title || result.title}`,
    `Failed at: ${failedAt}`,
    `Error: ${clip(errorLine, 600)}`,
    testCase?.preconditions?.length ? `Preconditions:\n${[].concat(testCase.preconditions).map((p) => `- ${p}`).join('\n')}` : '',
    steps ? `Steps to reproduce:\n${steps}` : '',
    consoleLines.length ? `Browser errors:\n${consoleLines.join('\n')}` : '',
    networkLines.length ? `Failed requests:\n${networkLines.join('\n')}` : '',
    analysis ? `AI failure analysis (${analysis.classification.replace('_', ' ')}, ${analysis.confidence} confidence):\n${analysis.summary}` : '',
  ].filter(Boolean);
  const description = clip(redactText(sections.join('\n\n')).text, 5000);

  return {
    title: redactText(title).text,
    description,
    expectedResult: clip(redactText(testCase?.expectedResult || '').text, 2000),
    actualResult: clip(redactText(`${failedAt} failed. ${errorLine}`).text, 2000),
    page: { url: result.pageUrl || run.environment?.frontendUrl || 'http://localhost', title: result.pageTitle || '' },
    capturedAt: result.createdAt,
    environment: { browserName: 'Chromium', os: 'QA Agent (headless)', viewport: { width: 1280, height: 720 } },
    jsErrors: result.consoleErrors.length
      ? {
          included: true,
          status: 'collected',
          note: 'Recorded by the QA Agent during the failed test.',
          items: result.consoleErrors.slice(0, 100).map((item) => ({
            type: 'error',
            message: redactText(item.message || '').text,
          })),
        }
      : undefined,
    screenshot: `data:image/png;base64,${screenshot.toString('base64')}`,
  };
}

/** POST /api/qa-agent/runs/:id/results/:resultId/defect { override? } */
/**
 * POST /api/qa-agent/runs/:id/results/:resultId/defect
 * @param {object} [internal] createdBy "agent" when the fully automatic agent creates it (never from a request)
 */
export async function createDefect(runId, resultId, body, { createdBy = 'person' } = {}) {
  const request = validateDefectRequest(body);
  const { run, result, testCase } = await loadFailure(runId, resultId);
  if (!result.testCaseId) throw new AppError(409, 'The test case of this result was deleted.', undefined, { code: 'TEST_CASE_DELETED' });

  return withFeatureLock(
    result.testCaseId,
    async () => {
      const existing = (await qaAutomationRepository.defectsFor([result.id])).get(result.id);
      if (existing) return { defect: existing, created: false };

      const analysis = (await qaAutomationRepository.analysesFor([result.id])).get(result.id) || null;
      if (analysis && !BUG_CLASSIFICATIONS.includes(analysis.classification) && !request.override) {
        throw new AppError(
          409,
          `The failure analysis classified this as "${analysis.classification.replace('_', ' ')}", not a product defect. Confirm to create a bug anyway.`,
          undefined,
          { code: 'NOT_A_PRODUCT_DEFECT' }
        );
      }

      const signature = failureSignature(result);
      const earlier = await qaAutomationRepository.findDefectBySignature(result.testCaseId, signature);
      if (earlier) {
        const linked = await qaAutomationRepository.createDefect({
          resultId: result.id,
          testCaseId: result.testCaseId,
          captureId: earlier.captureId,
          signature,
          linkedExisting: true,
          createdBy,
        });
        return { defect: { ...linked, captureStatus: earlier.captureStatus }, created: false };
      }

      const screenshot = await screenshotOf(run, result);
      if (!screenshot) {
        throw new AppError(409, 'This failure has no screenshot, so a BugSnap bug cannot be created from it.', undefined, { code: 'NO_SCREENSHOT' });
      }
      const capture = await createCapture(buildCaptureInput({ run, result, testCase, analysis, screenshot }));
      const defect = await qaAutomationRepository.createDefect({
        resultId: result.id,
        testCaseId: result.testCaseId,
        captureId: capture.id,
        signature,
        linkedExisting: false,
        createdBy,
      });
      console.log(`[BugSnap AI] QA Agent created bug capture ${capture.id} for ${result.caseKey} in ${run.runKey}${createdBy === 'agent' ? ' (automatically)' : ''}.`);
      return { defect: { ...defect, captureStatus: capture.status }, created: true };
    },
    { name: 'qa-defect', busyMessage: 'A bug is already being created for this test case. Please wait.' }
  );
}
