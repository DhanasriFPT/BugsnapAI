// Lifecycle of a report (one version of a capture's bug report).
//   draft    → AI-generated, not reviewed by a person yet
//   reviewed → a QA engineer edited and saved it
//   approved → a QA engineer explicitly approved it; read-only, can be exported
export const REPORT_STATUS = Object.freeze({
  DRAFT: 'draft',
  REVIEWED: 'reviewed',
  APPROVED: 'approved',
});

// Jira's default priority names, so a future Jira export can map them 1:1.
export const PRIORITIES = Object.freeze(['highest', 'high', 'medium', 'low', 'lowest']);
