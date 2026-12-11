// AI analysis of a capture → a saved DRAFT report.
//
// Steps: find capture → check there is enough evidence → make sure no other
// analysis of this capture is running → redact evidence → ask Gemini → validate
// the answer → save report + mark capture "analyzed" in one transaction.
//
// Logging rule: never log evidence, AI output or the API key; only IDs, kinds and timings.
import fs from 'node:fs/promises';
import config from '../config/env.js';
import { pool, withTransaction } from '../db/pool.js';
import { toAppError } from '../db/errors.js';
import { captureRepository, reportRepository, screenshotStore } from '../repositories/index.js';
import { CAPTURE_STATUS } from '../constants/captureStatus.js';
import { REPORT_STATUS } from '../constants/reportStatus.js';
import { AppError, NotFoundError } from '../utils/errors.js';
import { assessEvidence, buildEvidence } from '../ai/evidence.js';
import { SYSTEM_INSTRUCTION, PROMPT_VERSION, buildUserPrompt } from '../ai/prompt.js';
import { RESPONSE_SCHEMA, validateAiReport, AiOutputError } from '../ai/reportSchema.js';
import { generateJson, AiProviderError, rateLimitMessage } from '../ai/geminiClient.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function assertValidId(id) {
  if (!UUID_PATTERN.test(id)) throw new AppError(400, 'Invalid capture ID.', undefined, { code: 'VALIDATION_FAILED' });
}

// Provider problems → HTTP answers the dashboard can explain.
const PROVIDER_ERRORS = {
  'not-configured': [503, 'AI_NOT_CONFIGURED', 'AI analysis is not configured. Set GEMINI_API_KEY and GEMINI_MODEL in backend/.env, then restart the backend.'],
  timeout: [504, 'AI_TIMEOUT', 'The AI service did not respond in time. Please try again.'],
  'rate-limit': [429, 'AI_RATE_LIMITED', 'The AI service rate limit was reached. Please wait a minute and try again.'],
  unavailable: [502, 'AI_UNAVAILABLE', 'The AI service is unavailable right now. Please try again later.'],
  auth: [502, 'AI_AUTH_FAILED', 'The AI service rejected the API key. Check GEMINI_API_KEY in backend/.env.'],
  model: [502, 'AI_MODEL_NOT_FOUND', `The AI model "${config.gemini.model}" was not found. Check GEMINI_MODEL (list models with "npm run ai:models").`],
  'bad-request': [502, 'AI_REQUEST_REJECTED', 'The AI service rejected the request. Check GEMINI_MODEL supports structured JSON output.'],
  blocked: [502, 'AI_BLOCKED', 'The AI service declined to analyze this evidence (safety filter). Nothing was saved.'],
  empty: [502, 'AI_INVALID_RESPONSE', 'The AI returned an empty answer. Nothing was saved. Please try again.'],
};

function toAnalysisError(error, captureId) {
  if (error instanceof AiProviderError) {
    const [status, code, fixed] = PROVIDER_ERRORS[error.kind] || PROVIDER_ERRORS.unavailable;
    const message = error.kind === 'rate-limit' ? rateLimitMessage(error.retryAfterSeconds) : fixed;
    return new AppError(status, message, undefined, {
      code,
      logMessage: `AI analysis of capture ${captureId} failed: ${error.kind} (${error.message})`,
      retryAfterSeconds: error.kind === 'rate-limit' ? error.retryAfterSeconds || 60 : undefined,
    });
  }
  if (error instanceof AiOutputError) {
    return new AppError(502, 'The AI returned an invalid report. Nothing was saved. Please try again.', undefined, {
      code: 'AI_INVALID_RESPONSE',
      // Problems name fields only (e.g. "severitySuggestion must be one of …"), never content.
      logMessage: `AI analysis of capture ${captureId}: ${error.message}`,
    });
  }
  return error;
}

// One analysis per capture at a time, across all backend processes:
// a PostgreSQL advisory lock keyed on the capture ID.
async function withAnalysisLock(captureId, work) {
  let lockClient;
  try {
    lockClient = await pool.connect();
  } catch (error) {
    throw toAppError(error);
  }
  try {
    const { rows } = await lockClient.query(
      "SELECT pg_try_advisory_lock(hashtextextended('analysis:' || $1, 0)) AS locked",
      [captureId]
    );
    if (!rows[0].locked) {
      throw new AppError(409, 'An AI analysis of this capture is already running. Please wait for it to finish.', undefined, {
        code: 'AI_ANALYSIS_IN_PROGRESS',
      });
    }
    try {
      return await work();
    } finally {
      await lockClient
        .query("SELECT pg_advisory_unlock(hashtextextended('analysis:' || $1, 0))", [captureId])
        .catch(() => {});
    }
  } finally {
    lockClient.release();
  }
}

// An approved report is final: re-analysing would put a new draft on top of it.
function assertNotApproved(latest) {
  if (latest?.status === REPORT_STATUS.APPROVED) {
    throw new AppError(409, 'The report of this capture is approved. Reopen it before analyzing again.', undefined, {
      code: 'REPORT_APPROVED',
    });
  }
}

async function loadScreenshot(capture) {
  const buffer = await fs.readFile(screenshotStore.resolvePath(capture.screenshot.fileName));
  return { mimeType: capture.screenshot.mimeType, base64: buffer.toString('base64') };
}

/** @returns {Promise<object>} the saved draft report */
export async function analyzeCapture(captureId) {
  assertValidId(captureId);
  const capture = await captureRepository.findById(captureId);
  if (!capture) throw new NotFoundError(`Capture ${captureId} was not found.`);

  // Don't ask the AI to guess from almost nothing.
  const assessment = assessEvidence(capture);
  if (!assessment.sufficient) {
    throw new AppError(
      422,
      'There is not enough evidence to analyze this capture. Nothing was sent to the AI.',
      assessment.missing.map((message) => ({ field: 'evidence', message })),
      { code: 'AI_INSUFFICIENT_EVIDENCE' }
    );
  }

  assertNotApproved(await reportRepository.findLatestByCapture(captureId));

  return withAnalysisLock(captureId, async () => {
    const includeScreenshot = config.gemini.sendScreenshot;
    const { evidence, redactions, sources } = buildEvidence(capture, { includeScreenshot });
    const startedAt = Date.now();

    let ai;
    let validated;
    try {
      ai = await generateJson({
        systemInstruction: SYSTEM_INSTRUCTION,
        prompt: buildUserPrompt(evidence),
        responseSchema: RESPONSE_SCHEMA,
        image: includeScreenshot ? await loadScreenshot(capture) : undefined,
      });
      validated = validateAiReport(ai.text, { sources });
    } catch (error) {
      throw toAnalysisError(error, captureId);
    }

    const meta = {
      provider: 'gemini',
      model: config.gemini.model,
      modelVersion: ai.modelVersion || null,
      promptVersion: PROMPT_VERSION,
      durationMs: Date.now() - startedAt,
      evidenceShared: sources,
      screenshotShared: includeScreenshot,
      redactions,
      removedUngroundedFacts: validated.removedFacts,
      usage: ai.usage || null,
    };

    const saved = await withTransaction(async (client) => {
      // Checked again under a row lock: the report may have been approved meanwhile.
      assertNotApproved(await reportRepository.findLatestByCaptureForUpdate(client, captureId));
      const report = await reportRepository.createDraft(client, {
        captureId,
        model: config.gemini.model,
        severity: validated.report.severitySuggestion,
        content: validated.report,
        meta,
      });
      await captureRepository.setStatus(client, captureId, CAPTURE_STATUS.ANALYZED);
      return report;
    });

    console.log(
      `[BugSnap AI] Capture ${captureId} analyzed: report v${saved.version} saved as draft ` +
        `(${meta.durationMs} ms, ${Object.values(redactions).reduce((a, b) => a + b, 0)} value(s) redacted).`
    );
    return saved;
  });
}

// GET /api/captures/:id/report lives in reportService.js (with review and approval).
export { getLatestReport } from './reportService.js';
