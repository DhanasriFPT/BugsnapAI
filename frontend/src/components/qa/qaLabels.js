// Labels shared by the AI QA Agent pages.

export const SOURCE_LABELS = {
  manual: 'Entered by hand',
  git_commit: 'Git commit',
  git_branch: 'Branch comparison',
  git_working_tree: 'Uncommitted changes',
  changed_files: 'Listed files',
};

export const RISK_LEVELS = ['low', 'medium', 'high', 'critical'];
export const RISK_LABELS = { low: 'Low', medium: 'Medium', high: 'High', critical: 'Critical' };

export const FILE_STATUS_LABELS = {
  added: 'Added',
  modified: 'Modified',
  deleted: 'Deleted',
  renamed: 'Renamed',
  copied: 'Copied',
  'type-changed': 'Type changed',
  listed: 'Listed',
};

/** "git_branch" + { base, head } → "main ← feature/x" */
export function describeGitRef(source, gitRef = {}) {
  if (source === 'git_commit') return gitRef.shortSha || gitRef.commit?.slice(0, 7) || '';
  if (source === 'git_branch') return `${gitRef.base} ← ${gitRef.head}`;
  if (source === 'git_working_tree') return gitRef.headSha ? `on top of ${gitRef.headSha.slice(0, 7)}` : '';
  if (source === 'changed_files') return `${gitRef.files?.length ?? 0} files`;
  return '';
}

// ---- Test cases ----

export const SCENARIO_TYPE_LABELS = {
  functional: 'Functional',
  negative: 'Negative',
  boundary: 'Boundary',
  ui_validation: 'UI validation',
  api_validation: 'API validation',
  integration: 'Integration',
  regression: 'Regression',
  security: 'Security',
  accessibility: 'Accessibility',
  error_handling: 'Error handling',
};
export const PRIORITY_LABELS = { low: 'Low', medium: 'Medium', high: 'High', critical: 'Critical' };
export const SEVERITY_LABELS = { low: 'Low', medium: 'Medium', high: 'High', critical: 'Critical' };
export const TEST_TYPE_LABELS = { ui: 'UI', api: 'API', integration: 'Integration' };
export const CASE_STATUS_LABELS = { draft: 'Draft', approved: 'Approved' };
export const FEASIBILITY_LABELS = { automatable: 'Automatable', manual_required: 'Manual only' };
export const AUTOMATION_STATUS_LABELS = {
  not_generated: 'Not generated',
  generated: 'Script generated',
  validated: 'Script validated',
  failed_validation: 'Script failed validation',
  manual_required: 'Manual only',
};
export const TAG_LABELS = { smoke: 'Smoke', regression: 'Regression' };

export const options = (labels) => Object.entries(labels).map(([value, label]) => ({ value, label }));

// ---- Automation and runs ----

export const SCRIPT_STATUS_LABELS = {
  validated: 'Validated',
  failed_validation: 'Failed validation',
  not_automatable: 'Not automatable',
};
export const RUN_STATUS_LABELS = {
  queued: 'Queued',
  starting: 'Starting QA instance',
  running: 'Running',
  passed: 'Passed',
  failed: 'Failed',
  error: 'Error',
  cancelled: 'Cancelled',
};
export const RESULT_STATUS_LABELS = { passed: 'Passed', failed: 'Failed', timed_out: 'Timed out', skipped: 'Skipped', error: 'Error' };
export const ACTIVE_RUN_STATUSES = ['queued', 'starting', 'running'];

/** pill colour for run and result statuses */
export function outcomeTone(status) {
  if (status === 'passed' || status === 'validated') return 'pill-good';
  if (['failed', 'timed_out', 'error', 'failed_validation'].includes(status)) return 'pill-bad';
  if (['queued', 'starting', 'running'].includes(status)) return 'pill-warn';
  return '';
}

export function formatDuration(ms) {
  if (ms === null || ms === undefined) return '—';
  if (ms < 1000) return `${ms} ms`;
  const seconds = ms / 1000;
  return seconds < 60 ? `${seconds.toFixed(1)} s` : `${Math.floor(seconds / 60)} min ${Math.round(seconds % 60)} s`;
}

/** One plan step in words: "Click button “Save”". */
export function describeStep(step) {
  const target = step.target
    ? step.target.by === 'role'
      ? `${step.target.role}${step.target.name ? ` “${step.target.name}”` : ''}`
      : `${step.target.by} “${step.target.name}”`
    : '';
  switch (step.action) {
    case 'goto':
      return `Open ${step.path}`;
    case 'apiRequest':
      return `${step.method} ${step.path} → expect ${step.expectedStatus}`;
    case 'expectResponseText':
      return `Response contains “${step.value}”`;
    case 'expectUrl':
      return `Address starts with ${step.path}`;
    case 'fill':
    case 'select':
      return `${step.action === 'fill' ? 'Fill' : 'Select'} ${target} with “${step.value}”`;
    case 'press':
      return `Press ${step.key} in ${target}`;
    case 'expectText':
      return `${target} contains “${step.value}”`;
    case 'expectVisible':
      return `${target} is visible`;
    case 'expectHidden':
      return `${target} is hidden`;
    default:
      return `${step.action[0].toUpperCase()}${step.action.slice(1)} ${target}`;
  }
}

// ---- Failure analysis ----

export const CLASSIFICATION_LABELS = {
  product_defect: 'Product defect',
  test_issue: 'Test issue',
  test_data: 'Test data problem',
  environment: 'Environment problem',
  flaky: 'Flaky',
  unknown: 'Unknown',
};
export const CLASSIFICATION_TONE = {
  product_defect: 'pill-bad',
  test_issue: 'pill-warn',
  test_data: 'pill-warn',
  environment: 'pill-warn',
  flaky: 'pill-warn',
  unknown: '',
};
export const EVIDENCE_SOURCE_LABELS = {
  error: 'Error',
  failed_step: 'Failed step',
  test_case: 'Test case',
  console: 'Console',
  network: 'Network',
  history: 'History',
  signals: 'Signals',
  screenshot: 'Screenshot',
  page: 'Page',
};
/** Classifications for which a bug is the expected next step (others need confirmation). */
export const BUG_CLASSIFICATIONS = ['product_defect', 'unknown'];

/** Commit triggers: what the agent did after a git commit (post-commit hook). */
export const COMMIT_TRIGGER_STATUS_LABELS = {
  received: 'Received',
  analysing: 'Analysing',
  waiting: 'Waiting for another run',
  running: 'Running tests',
  completed: 'Tests ran',
  no_related_tests: 'No related tests',
  skipped: 'Skipped',
  failed: 'Failed',
};
export const ACTIVE_COMMIT_TRIGGER_STATUSES = ['received', 'analysing', 'waiting', 'running'];

/** Agent runs (Live Execution Monitor and the commit panel). */
export const AGENT_JOB_STATUS_LABELS = { running: 'Working', waiting: 'Waiting for you', completed: 'Completed', failed: 'Failed', cancelled: 'Cancelled', interrupted: 'Interrupted' };
export const AGENT_JOB_STATUS_TONE = { running: 'pill-warn', waiting: 'pill-confidence-medium', completed: 'pill-good', failed: 'pill-bad', cancelled: '', interrupted: 'pill-bad' };
// A fully automatic run waiting for the AI rate limit / quota waits for the provider, not for a person.
// (An agent run has waitingFor.reason; the agent run summary on a commit trigger has aiQuotaResumeAt.)
export const isWaitingForAiQuota = (job) => job?.status === 'waiting' && (job.waitingFor?.reason === 'ai_quota' || Boolean(job.aiQuotaResumeAt));
// A fully automatic run queued behind another agent run: it starts by itself (oldest first).
// (An agent run has waitingFor.reason; the agent run summary on a commit trigger has waitingReason.)
export const isQueued = (job) => job?.status === 'waiting' && (job.waitingFor?.reason === 'queued' || job.waitingReason === 'queued');
/** Waits for something other than a person, and continues by itself. */
export const continuesByItself = (job) => isWaitingForAiQuota(job) || isQueued(job);
export const agentJobStatusLabel = (job) =>
  isWaitingForAiQuota(job) ? 'Waiting for AI quota' : isQueued(job) ? 'Queued' : AGENT_JOB_STATUS_LABELS[job.status] ?? job.status;
export const agentJobStatusTone = (job) => (continuesByItself(job) ? 'pill-warn' : AGENT_JOB_STATUS_TONE[job.status] ?? '');
