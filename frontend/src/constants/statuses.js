// One status per bug, shown everywhere in the dashboard. It is worked out from two backend
// values (nothing new is stored):
//   capture.status       draft | analyzed | approved   (backend/constants/captureStatus.js)
//   latest report status draft | reviewed | approved   (backend/validators/reportValidator.js)
//
//   New       captured, no AI report yet                    (capture draft)
//   AI draft  AI-generated report, not reviewed by QA yet  (latest report draft)
//   Reviewed  edited and saved by QA, waiting for approval (latest report reviewed)
//   Approved  approved by QA                               (capture approved)
//
// Every bug has exactly one status (its LATEST report decides), so counts never add up twice.
export const BUG_STATUSES = [
  { value: 'new', label: 'New', description: 'Captured, no AI report yet' },
  { value: 'ai-draft', label: 'AI draft', description: 'AI-generated report, not reviewed by QA yet' },
  { value: 'reviewed', label: 'Reviewed', description: 'Edited by QA, waiting for final approval' },
  { value: 'approved', label: 'Approved', description: 'Approved by QA' },
];

/** Waiting for QA: an AI draft, or a reviewed report not approved yet. */
export const PENDING_REVIEW = ['ai-draft', 'reviewed'];

export const getStatusLabel = (value) => BUG_STATUSES.find((status) => status.value === value)?.label ?? value;

/**
 * @param {{ status: string, report?: { status: string } | null }} capture - a capture summary, or a
 *   capture with its latest report attached
 */
export function bugStatusOf(capture) {
  if (capture.status === 'approved') return 'approved';
  if (capture.report?.status === 'reviewed') return 'reviewed';
  if (capture.report?.status === 'draft') return 'ai-draft';
  return 'new';
}

/** Dashboard and sidebar numbers. Each bug is counted once, under its one status. */
export function countBugs(captures) {
  const counts = { total: captures.length, new: 0, 'ai-draft': 0, reviewed: 0, approved: 0 };
  for (const capture of captures) counts[bugStatusOf(capture)] += 1;
  return { ...counts, pendingReview: counts['ai-draft'] + counts.reviewed };
}

/** Does a bug match a status filter? ("pending" = AI draft or Reviewed; "open" = not approved yet) */
export function matchesStatusFilter(capture, filter) {
  if (filter === 'all') return true;
  const status = bugStatusOf(capture);
  if (filter === 'open') return status !== 'approved';
  return filter === 'pending' ? PENDING_REVIEW.includes(status) : status === filter;
}

/** Severity names for the list (the report's current severity). */
export const SEVERITY_LABELS = { critical: 'Critical', high: 'High', medium: 'Medium', low: 'Low' };
