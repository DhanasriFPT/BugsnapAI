// Builds the sanitized export of an approved report. Both the JSON and the PDF
// export are made from this one object, so they always contain the same data.
//
// Sanitizing:
//   - Every free-text value (report text, page URL/title, JavaScript errors, the tester's
//     original description) goes through the same redaction as the AI evidence:
//     passwords, tokens, API keys, private keys, URL logins, emails and card numbers
//     are replaced by labels such as [REDACTED_EMAIL]. Counts are included in the export.
//   - Internal details are left out: screenshot file names, the full user agent,
//     AI token usage and timings.
//   - IDs, versions, statuses and timestamps are produced by BugSnap AI itself and are
//     copied without redaction.
import { redactDeep } from '../ai/redact.js';
import { reviewFromAiDraft } from '../validators/reportValidator.js';

export const EXPORT_FORMAT = 'bugsnap-ai.bug-report';
export const EXPORT_FORMAT_VERSION = 1;

const MAX_ERRORS_EXPORTED = 50;
const MAX_STACK_EXPORTED = 4000;

const sizeText = (size) => (size?.width && size?.height ? `${size.width}x${size.height}` : '');
const shortId = (id) => String(id).split('-')[0];

// Which fields the reviewer changed compared with the AI draft (for traceability).
const COMPARED_FIELDS = [
  'title', 'description', 'reproductionSteps', 'expectedResult', 'actualResult',
  'severity', 'observedEvidence', 'possibleCauses',
];

function changedFields(report) {
  const original = reviewFromAiDraft(report.report, report.report.severitySuggestion);
  return COMPARED_FIELDS.filter((field) => JSON.stringify(original[field]) !== JSON.stringify(report.review[field]));
}

/** Download file name without extension, e.g. "bugsnap-report-9db3ef35-v2". */
export function exportBaseName(report) {
  return `bugsnap-report-${shortId(report.captureId)}-v${report.version}`;
}

/**
 * @param {object} report - An approved report (with `review`).
 * @param {object} capture - Its capture.
 * @param {{ screenshotIncluded?: boolean, exportedAt?: Date }} [options]
 * @returns {object} the export document (plain JSON)
 */
export function buildReportDocument(report, capture, { screenshotIncluded = false, exportedAt = new Date() } = {}) {
  const review = report.review;
  const env = capture.environment || {};
  const jsErrors = capture.jsErrors || {};
  const errorItems = jsErrors.included ? jsErrors.items || [] : [];

  // Everything a person or a website wrote: redacted.
  const { value: text, counts } = redactDeep({
    report: {
      title: review.title,
      description: review.description,
      reproductionSteps: review.reproductionSteps,
      expectedResult: review.expectedResult,
      actualResult: review.actualResult,
      observedEvidence: review.observedEvidence,
      possibleCauses: review.possibleCauses,
    },
    evidence: {
      reportedByTester: {
        title: capture.title,
        description: capture.description,
        expectedResult: capture.expectedResult || '',
        actualResult: capture.actualResult || '',
      },
      page: { url: capture.page?.url || '', title: capture.page?.title || '' },
      javascriptErrors: errorItems.slice(0, MAX_ERRORS_EXPORTED).map((item) => ({
        type: item.type,
        message: item.message || '',
        source: item.source ? `${item.source}:${item.line}:${item.column}` : '',
        stack: (item.stack || '').slice(0, MAX_STACK_EXPORTED),
        timestamp: item.timestamp || null,
      })),
      environment: {
        browser: [env.browserName, env.browserVersion].filter(Boolean).join(' '),
        operatingSystem: [env.os, env.osVersion].filter(Boolean).join(' '),
        language: env.language || '',
        timezone: env.timezone || '',
        viewport: sizeText(env.viewport),
        screen: sizeText(env.screen),
      },
    },
  });

  const totalRedacted = Object.values(counts).reduce((sum, n) => sum + n, 0);

  return {
    format: EXPORT_FORMAT,
    formatVersion: EXPORT_FORMAT_VERSION,
    exportedAt: exportedAt.toISOString(),
    report: {
      id: report.id,
      captureId: report.captureId,
      version: report.version,
      status: report.status,
      ...text.report,
      severity: review.severity,
      priority: review.priority,
      reviewedAt: report.reviewedAt,
      approvedAt: report.approvedAt,
    },
    evidence: {
      capturedAt: capture.capturedAt,
      reportedByTester: text.evidence.reportedByTester,
      page: text.evidence.page,
      environment: text.evidence.environment,
      javascriptErrors: {
        collection: jsErrors.included ? jsErrors.status : 'not-included',
        count: errorItems.length,
        exported: text.evidence.javascriptErrors.length,
        notKept: jsErrors.droppedCount || 0,
        items: text.evidence.javascriptErrors,
      },
      screenshotIncluded,
    },
    traceability: {
      source: report.source,
      aiModel: report.model,
      aiPromptVersion: report.meta?.promptVersion || null,
      aiGeneratedAt: report.createdAt,
      aiSuggestedSeverity: report.report.severitySuggestion,
      changedFromAiDraft: changedFields(report),
    },
    sanitization: {
      redactedValues: totalRedacted,
      redactedByType: counts,
      note:
        'Passwords, tokens, API keys, private keys, URL logins, email addresses and card numbers were replaced ' +
        'with [REDACTED…] labels. Screenshots are images and cannot be redacted automatically.',
    },
  };
}
