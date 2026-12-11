// Small badges shared by the test case table and details page.
import { CASE_STATUS_LABELS, PRIORITY_LABELS } from './qaLabels.js';

export function PriorityBadge({ priority }) {
  return <span className={`severity severity-${priority}`}>{PRIORITY_LABELS[priority] ?? priority}</span>;
}

export function CaseStatusBadge({ status }) {
  return (
    <span className={`pill ${status === 'approved' ? 'pill-good' : ''}`} data-testid="case-status">
      {CASE_STATUS_LABELS[status] ?? status}
    </span>
  );
}

export function ReviewBadge({ testCase }) {
  if (!testCase.requiresReview) return null;
  return (
    <span className="tab-badge tab-badge-warn" title={testCase.reviewReasons.join('\n')}>
      Needs review
    </span>
  );
}

/** Approved by the fully automatic agent, not by a person. */
export function AgentApprovedBadge({ testCase }) {
  if (testCase.status !== 'approved' || testCase.approvedBy !== 'agent') return null;
  return (
    <span className="pill pill-warn" title="Approved automatically by the agent (fully automatic mode). No person has reviewed it." data-testid="agent-approved">
      Approved by agent
    </span>
  );
}

export function DestructiveBadge({ testCase }) {
  if (!testCase.destructive) return null;
  return <span className="pill pill-bad" title="Deletes or changes shared data. Needs approval before it can run.">Destructive</span>;
}
