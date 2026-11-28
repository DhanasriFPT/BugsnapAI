// Decides WHAT evidence is sent to the AI, and redacts it first.
//
// Sent:     bug title/description/expected/actual, page URL and title, capture time,
//           browser/OS/language/timezone/screen sizes, JavaScript errors (trimmed).
// Not sent: the full user agent, file names, IDs, and, unless GEMINI_SEND_SCREENSHOT=true,
//           the screenshot (images can't be redacted).
import { redactDeep } from './redact.js';

const MAX_ERRORS_SENT = 30;
const MAX_STACK_SENT = 1500;
const MIN_DESCRIPTION_LENGTH = 30;

// Evidence "sources" the AI may cite for observed facts (see reportSchema.js).
export const EVIDENCE_SOURCES = [
  'description', 'expected_result', 'actual_result', 'page', 'environment', 'javascript_errors', 'screenshot',
];

const hasText = (value) => typeof value === 'string' && value.trim() !== '';

/**
 * Checks whether a capture has enough evidence to be worth analyzing.
 * Without this, the AI would be asked to "analyze" a one-line note and could only guess.
 * @returns {{ sufficient: boolean, missing: string[] }}
 */
export function assessEvidence(capture) {
  const errorCount = capture.jsErrors?.included ? capture.jsErrors.items?.length || 0 : 0;
  const hasResults = hasText(capture.expectedResult) || hasText(capture.actualResult);
  const hasDetailedDescription = (capture.description || '').trim().length >= MIN_DESCRIPTION_LENGTH;

  if (errorCount > 0 || hasResults || hasDetailedDescription) return { sufficient: true, missing: [] };

  return {
    sufficient: false,
    missing: [
      `A more detailed description (at least ${MIN_DESCRIPTION_LENGTH} characters: what you did and what went wrong)`,
      'The expected result',
      'The actual result',
      'JavaScript errors (reload the page before capturing so BugSnap AI can record them)',
    ],
  };
}

function sizeText(size) {
  return size?.width && size?.height ? `${size.width}x${size.height}` : '';
}

/**
 * Builds the redacted evidence object sent to the AI.
 * @param {object} capture - Full capture record.
 * @param {{ includeScreenshot: boolean }} options
 * @returns {{ evidence: object, redactions: Record<string, number>, sources: string[] }}
 */
export function buildEvidence(capture, { includeScreenshot }) {
  const env = capture.environment || {};
  const jsErrors = capture.jsErrors || {};
  const errorItems = jsErrors.included ? jsErrors.items || [] : [];

  const raw = {
    bugReportFromTester: {
      title: capture.title,
      description: capture.description,
      expectedResult: capture.expectedResult || '',
      actualResult: capture.actualResult || '',
    },
    page: { url: capture.page?.url || '', title: capture.page?.title || '' },
    capturedAt: capture.capturedAt,
    environment: {
      browser: [env.browserName, env.browserVersion].filter(Boolean).join(' '),
      operatingSystem: [env.os, env.osVersion].filter(Boolean).join(' '),
      language: env.language || '',
      timezone: env.timezone || '',
      viewport: sizeText(env.viewport),
      screen: sizeText(env.screen),
    },
    javascriptErrors: {
      collection: jsErrors.included ? jsErrors.status : 'not-included',
      note: jsErrors.note || '',
      count: errorItems.length,
      notKept: jsErrors.droppedCount || 0,
      items: errorItems.slice(0, MAX_ERRORS_SENT).map((item) => ({
        type: item.type,
        message: item.message,
        source: item.source ? `${item.source}:${item.line}:${item.column}` : '',
        stack: (item.stack || '').slice(0, MAX_STACK_SENT),
      })),
    },
    screenshot: includeScreenshot ? 'attached as an image' : 'not shared with the AI',
  };

  const { value: evidence, counts: redactions } = redactDeep(raw);

  // Which sources the AI is allowed to cite as observed facts.
  const sources = ['description', 'page'];
  if (hasText(capture.expectedResult)) sources.push('expected_result');
  if (hasText(capture.actualResult)) sources.push('actual_result');
  if (Object.values(raw.environment).some(hasText)) sources.push('environment');
  if (errorItems.length > 0) sources.push('javascript_errors');
  if (includeScreenshot) sources.push('screenshot');

  return { evidence, redactions, sources };
}
