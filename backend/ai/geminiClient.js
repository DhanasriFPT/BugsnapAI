// Talks to Gemini through Google's official SDK (@google/genai).
// This is the ONLY file that knows about the provider. Every failure is turned
// into an AiProviderError with a "kind" the API maps to a clear HTTP response.
import { GoogleGenAI, ApiError } from '@google/genai';
import config from '../config/env.js';

export class AiProviderError extends Error {
  /**
   * @param {'not-configured'|'timeout'|'rate-limit'|'unavailable'|'auth'|'model'|'blocked'|'empty'|'bad-request'} kind
   * @param {string} message - For server logs only (never contains the key or evidence).
   * @param {{ retryAfterSeconds?: number }} [extra]
   */
  constructor(kind, message, { retryAfterSeconds } = {}) {
    super(message);
    this.name = 'AiProviderError';
    this.kind = kind;
    if (retryAfterSeconds) this.retryAfterSeconds = retryAfterSeconds;
  }
}

const RETRYABLE_STATUS_CODES = [500, 502, 503, 504]; // not 429: retrying a rate limit makes it worse

let client = null;

export function isGeminiConfigured() {
  return Boolean(config.gemini.apiKey && config.gemini.model);
}

function getClient() {
  if (!isGeminiConfigured()) {
    throw new AiProviderError('not-configured', 'GEMINI_API_KEY or GEMINI_MODEL is not set');
  }
  if (!client) {
    client = new GoogleGenAI({
      apiKey: config.gemini.apiKey,
      ...(config.gemini.baseUrl && { httpOptions: { baseUrl: config.gemini.baseUrl } }),
    });
  }
  return client;
}

// Gemini error bodies look like {"error":{"code":429,"status":"RESOURCE_EXHAUSTED",
// "details":[{"@type":".../google.rpc.RetryInfo","retryDelay":"30s"}]}}.
function parseProviderError(error) {
  try {
    const body = JSON.parse(error.message);
    const details = body?.error?.details || [];
    const retryInfo = details.find((d) => String(d['@type']).endsWith('RetryInfo'));
    const errorInfo = details.find((d) => String(d['@type']).endsWith('ErrorInfo'));
    const seconds = Number.parseFloat(retryInfo?.retryDelay);
    return {
      status: body?.error?.status,
      reason: errorInfo?.reason,
      // The provider's explanation (e.g. why a schema was rejected). It never contains the key.
      detail: typeof body?.error?.message === 'string' ? body.error.message.replace(/\s+/g, ' ').slice(0, 400) : undefined,
      retryAfterSeconds: Number.isFinite(seconds) ? Math.ceil(seconds) : undefined,
    };
  } catch {
    return {};
  }
}

function toProviderError(error, timedOut, timeoutMs) {
  if (timedOut) return new AiProviderError('timeout', `No response within ${timeoutMs} ms`);
  if (error instanceof ApiError) {
    const { status, reason, detail, retryAfterSeconds } = parseProviderError(error);
    const label = `HTTP ${error.status}${status ? ` ${status}` : ''}${reason ? ` ${reason}` : ''}`;
    if (error.status === 429) return new AiProviderError('rate-limit', label, { retryAfterSeconds });
    // A wrong key comes back as 400 INVALID_ARGUMENT with reason API_KEY_INVALID, not 401/403.
    if (error.status === 401 || error.status === 403 || reason === 'API_KEY_INVALID') return new AiProviderError('auth', label);
    if (error.status === 404) return new AiProviderError('model', label);
    if (error.status >= 500) return new AiProviderError('unavailable', label);
    return new AiProviderError('bad-request', detail ? `${label}: ${detail}` : label);
  }
  // Network failures (DNS, connection refused, aborted) have no HTTP status.
  return new AiProviderError('unavailable', `Network error: ${error?.cause?.code || error?.name || 'unknown'}`);
}

/**
 * Asks Gemini for a JSON answer.
 * @param {{ systemInstruction: string, prompt: string, responseSchema: object,
 *           image?: { mimeType: string, base64: string }, timeoutMs?: number }} request
 *   timeoutMs defaults to GEMINI_TIMEOUT_MS.
 * @returns {Promise<{ text: string, modelVersion?: string, usage?: object }>}
 */
export async function generateJson({ systemInstruction, prompt, responseSchema, image, timeoutMs = config.gemini.timeoutMs }) {
  const ai = getClient();
  const parts = [{ text: prompt }];
  if (image) parts.push({ inlineData: { mimeType: image.mimeType, data: image.base64 } });

  // Our own timer, so a timeout is reported as a timeout (not as a generic abort).
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  let response;
  try {
    response = await ai.models.generateContent({
      model: config.gemini.model,
      contents: [{ role: 'user', parts }],
      config: {
        systemInstruction,
        responseMimeType: 'application/json',
        responseSchema,
        temperature: 0.2, // low: we want careful, repeatable reports
        abortSignal: controller.signal,
        httpOptions: {
          timeout: timeoutMs,
          retryOptions: {
            attempts: config.gemini.maxAttempts,
            httpStatusCodes: RETRYABLE_STATUS_CODES,
            initialDelay: 1,
            maxDelay: 4,
          },
        },
      },
    });
  } catch (error) {
    throw toProviderError(error, timedOut, timeoutMs);
  } finally {
    clearTimeout(timer);
  }

  // A blocked prompt or answer comes back as HTTP 200 without usable text.
  const blockReason = response.promptFeedback?.blockReason;
  const finishReason = response.candidates?.[0]?.finishReason;
  if (blockReason || ['SAFETY', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII', 'RECITATION'].includes(finishReason)) {
    throw new AiProviderError('blocked', `Blocked by provider (${blockReason || finishReason})`);
  }

  const text = response.text;
  if (!text) throw new AiProviderError('empty', `Empty response (finishReason: ${finishReason || 'unknown'})`);

  return {
    text,
    modelVersion: response.modelVersion,
    usage: response.usageMetadata
      ? {
          promptTokens: response.usageMetadata.promptTokenCount,
          outputTokens: response.usageMetadata.candidatesTokenCount,
          totalTokens: response.usageMetadata.totalTokenCount,
        }
      : undefined,
  };
}

/** Models this API key can use for generateContent (for "npm run ai:models"). */
export async function listGenerateContentModels() {
  if (!config.gemini.apiKey) throw new AiProviderError('not-configured', 'GEMINI_API_KEY is not set');
  const ai = new GoogleGenAI({
    apiKey: config.gemini.apiKey,
    ...(config.gemini.baseUrl && { httpOptions: { baseUrl: config.gemini.baseUrl } }),
  });
  const models = [];
  const pager = await ai.models.list({ config: { pageSize: 100 } });
  for await (const model of pager) {
    if ((model.supportedActions || []).includes('generateContent')) {
      models.push({ name: model.name?.replace(/^models\//, ''), displayName: model.displayName });
    }
  }
  return models;
}

/**
 * The message for a 429. A short wait is a per-minute limit; a long one (Gemini's free tier allows a fixed
 * number of requests a day) means the quota is used up until the time Gemini gives.
 * @param {number|undefined} retryAfterSeconds
 * @param {Date} [now]
 */
export function rateLimitMessage(retryAfterSeconds, now = new Date()) {
  if (!retryAfterSeconds || retryAfterSeconds <= 300) return 'The AI service rate limit was reached. Please wait a minute and try again.';
  const at = new Date(now.getTime() + retryAfterSeconds * 1000);
  const hours = Math.floor(retryAfterSeconds / 3600);
  const minutes = Math.ceil((retryAfterSeconds % 3600) / 60);
  const wait = hours ? `${hours} h ${minutes} min` : `${minutes} min`;
  const time = at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return `The AI quota is used up (the Gemini free tier allows a limited number of requests a day). It is available again in about ${wait}, around ${time}. Nothing was saved.`;
}

