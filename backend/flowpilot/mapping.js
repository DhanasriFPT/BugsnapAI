// Maps an approved BugSnap AI report to a FlowPilot Bug work item.
//
//   Bug title                        → title (max 200)
//   Description, steps, expected and
//   actual result, observed evidence,
//   AI possible causes, environment,
//   capture ID                       → description (plain text sections; FlowPilot shows line breaks)
//   QA reviewer's priority           → priority (LOW / MEDIUM / HIGH / CRITICAL), editable before sending
//   Severity                         → label "severity-<level>" and a line in the description
//   Screenshot                       → attachment (uploaded after the work item exists)
//
// The text comes from the same sanitized document as the PDF/JSON exports, so secrets and
// personal data are already redacted. Observed evidence and AI hypotheses stay in separate
// sections, and nothing is invented.
//
// Pure functions, unit-tested in tests/unit/flowpilot.spec.js.
import { buildDescriptionText } from '../jira/fieldMapping.js';

export const TITLE_MAX = 200;
export const DESCRIPTION_MAX = 10_000;
export const LABEL_MAX = 50;
export const MAX_LABELS = 20;
export const FLOWPILOT_PRIORITIES = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];

/**
 * The QA reviewer chooses one of five priorities; FlowPilot has four.
 * "Highest" becomes CRITICAL, "Lowest" becomes LOW (FlowPilot has nothing lower).
 */
export const REVIEW_PRIORITY_TO_FLOWPILOT = Object.freeze({
  highest: 'CRITICAL',
  high: 'HIGH',
  medium: 'MEDIUM',
  low: 'LOW',
  lowest: 'LOW',
});

export const isValidLabel = (label) => typeof label === 'string' && label.trim().length > 0 && label.trim().length <= LABEL_MAX;

/** A label that identifies the work item created from this report (duplicate protection). */
export function trackingLabelFor(reportId) {
  return `bugsnap-${String(reportId).replace(/-/g, '').slice(0, 12)}`;
}

/** "## Heading" lines (shared description format) → plain-text headings with an underline. */
export function toPlainText(text) {
  return String(text ?? '').replace(/^## (.+)$/gm, (_, heading) => `${heading}\n${'-'.repeat(Math.min(heading.length, 60))}`);
}

/** Shortens the description to FlowPilot's limit, saying where the full report is. */
export function fitDescription(text, captureId) {
  if (text.length <= DESCRIPTION_MAX) return text;
  const note = `\n\n[Shortened to fit FlowPilot. The full report is in BugSnap AI, capture ${captureId}.]`;
  return `${text.slice(0, DESCRIPTION_MAX - note.length).trimEnd()}${note}`;
}

/**
 * The FlowPilot draft shown in the submission form.
 * @param {object} doc - buildReportDocument(report, capture)
 */
export function buildFlowPilotDraft(doc) {
  const reviewPriority = doc.report.priority || '';
  return {
    title: String(doc.report.title || '').replace(/\s*\n\s*/g, ' ').trim().slice(0, TITLE_MAX),
    description: fitDescription(toPlainText(buildDescriptionText(doc)), doc.report.captureId),
    priority: REVIEW_PRIORITY_TO_FLOWPILOT[reviewPriority] || '',
    reviewPriority,
    severity: doc.report.severity || '',
    labels: ['bugsnap-ai', ...(doc.report.severity ? [`severity-${doc.report.severity}`] : [])],
  };
}

/** The body of POST /api/work-items. */
export function buildWorkItemPayload({ projectId, title, description, priority, labels, trackingLabel }) {
  return {
    project_id: projectId,
    title,
    type: 'BUG',
    status: 'TODO',
    priority,
    description: description || null,
    labels: [...new Set([...labels.map((label) => label.trim()), trackingLabel])].slice(0, MAX_LABELS),
  };
}
