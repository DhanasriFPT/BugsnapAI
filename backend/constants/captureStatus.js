// Lifecycle of a capture. Every capture has exactly one status.
//   draft    → evidence captured, not analyzed yet (all new captures)
//   analyzed → AI report generated, waiting for QA review/approval
//   approved → its report was approved by QA (see reportService.js)
export const CAPTURE_STATUS = Object.freeze({
  DRAFT: 'draft',
  ANALYZED: 'analyzed',
  APPROVED: 'approved',
});

export const CAPTURE_STATUSES = Object.freeze(Object.values(CAPTURE_STATUS));
