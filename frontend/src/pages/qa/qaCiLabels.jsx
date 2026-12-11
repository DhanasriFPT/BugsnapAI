// Labels and small pieces shared by the CI/CD Automation pages.

export const CI_TRIGGER_LABELS = {
  push: 'Push',
  pull_request: 'Pull request',
  pull_request_update: 'Pull request update',
  merge_develop: 'Merge to develop',
  merge_main: 'Merge to main',
  manual: 'Manual run',
  nightly: 'Nightly',
  local: 'Local',
};
export const CI_MODE_LABELS = {
  impacted: 'Impacted + smoke',
  pull_request: 'Pull request (impacted + related regression)',
  integration: 'Integration (all regression)',
  release: 'Release validation',
  full: 'Full regression',
};
export const CI_STATUS_LABELS = { received: 'Received', running: 'Running', completed: 'Completed', failed: 'Failed', cancelled: 'Cancelled' };
export const CI_STAGE_LABELS = { pending: 'Pending', running: 'Running', completed: 'Done', skipped: 'Skipped', failed: 'Failed' };
export const CI_STAGE_TONE = { running: 'pill-warn', completed: 'pill-good', skipped: '', failed: 'pill-bad', pending: '' };
export const RESULT_TONE = { PASSED: 'pill-good', FAILED: 'pill-bad', BLOCKED: 'pill-bad', NOT_RUN: '', SKIPPED: '', IN_PROGRESS: 'pill-warn' };
export const RESULT_LABELS = { PASSED: 'Passed', FAILED: 'Failed', BLOCKED: 'Blocked', NOT_RUN: 'Not run', SKIPPED: 'Skipped', IN_PROGRESS: 'In progress' };
export const FAILURE_LABELS = {
  product_defect: 'Product defect',
  test_issue: 'Test script issue',
  test_data: 'Test data problem',
  environment: 'Environment problem',
  flaky: 'Flaky test',
  infrastructure: 'Infrastructure error',
  unknown: 'Unknown',
  not_analysed: 'Not analysed',
};
export const DEFECT_STATE_LABELS = { draft: 'Draft: waits for approval', duplicate: 'Duplicate of an existing bug', created: 'Created' };

export const pct = (value) => (value === null || value === undefined ? 'N/A' : `${value}%`);
export const shortSha = (sha) => (sha ? sha.slice(0, 7) : '—');

const GATE_TONE = { PASSED: 'pill-good', FAILED: 'pill-bad', BLOCKED: 'pill-warn' };

/** The quality gate result as a badge; "Running" while the pipeline has none yet. */
export function GateBadge({ status, running = false }) {
  if (!status) return <span className="pill">{running ? 'Running' : 'No gate'}</span>;
  return (
    <span className={`pill ${GATE_TONE[status] || ''}`} data-testid="ci-gate-badge">
      {status}
    </span>
  );
}
