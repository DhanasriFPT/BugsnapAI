// CI/CD quality gates: configurable rules evaluated on a pipeline's real results.
//
// The configuration lives in the repository (qa/quality-gates.json) so changes to it are reviewed like
// code; for a pull request the CLI reads it from the TARGET branch, so a pull request cannot weaken
// the gate it is judged by. Unknown keys are rejected and every value is checked.
//
// Result:
//   BLOCKED  the gate cannot judge the build: the agent or the QA instance failed, a required run did
//            not complete, or tests could not run (infrastructure errors). Never reported as passed.
//   FAILED   a rule failed on real results.
//   PASSED   every enabled rule passed.
// Pure: no I/O.

export const GATE_STATUSES = ['PASSED', 'FAILED', 'BLOCKED'];
export const DEFECT_POLICIES = ['draft', 'approval', 'create'];

export const DEFAULT_GATE_CONFIG = Object.freeze({
  version: 1,
  // false = report the gate result but never fail the pipeline step.
  enforce: true,
  rules: {
    criticalSmokeTestsPass: true,
    noConfirmedCriticalDefects: true,
    requiredSuitesComplete: true,
    noInfrastructureErrors: true,
    minExecutionCoverage: 90,
    minPassPercentage: null,
    requireApprovedTestsForCodeChanges: false,
  },
  policy: {
    // Data-changing tests run only on the throw-away QA instance, and only when this is true.
    runDataChangingTests: false,
    // Changes of these kinds start no test run (the gate passes with a note).
    skipExecutionFor: ['documentation_only', 'test_only'],
    // draft: defects are prepared in the report only; approval: prepared and listed for a person to
    // create; create: created automatically (only on a backend with a persistent database, never in CI).
    defects: 'approval',
    developBranches: ['develop', 'development', 'dev'],
    mainBranches: ['main', 'master'],
    // Fully automatic pipelines, like the local commit mode (QA_AGENT_AUTONOMOUS): the agent approves the
    // test cases the AI generated for the change, automates and RUNS them with the approved tests, also
    // runs data-changing tests (throw-away QA instance), and the dashboard that imports the pipeline
    // creates BugSnap bugs for product defects. Only when AI is available; never for pull requests from
    // forks. The gate then also rests on tests no person has reviewed (they are labelled everywhere).
    autonomous: false,
  },
});

const isObject = (value) => value && typeof value === 'object' && !Array.isArray(value);
const percentOrNull = (value) => value === null || (typeof value === 'number' && value >= 0 && value <= 100);
const BRANCH = /^[A-Za-z0-9._/-]{1,200}$/;

/** Checks a gate configuration and fills in defaults. @returns {{ config: object, errors: string[] }} */
export function parseGateConfig(raw) {
  const errors = [];
  if (raw === undefined || raw === null) return { config: structuredClone(DEFAULT_GATE_CONFIG), errors };
  if (!isObject(raw)) return { config: structuredClone(DEFAULT_GATE_CONFIG), errors: ['The quality gate configuration must be a JSON object.'] };
  const config = structuredClone(DEFAULT_GATE_CONFIG);
  for (const key of Object.keys(raw)) if (!['version', 'enforce', 'rules', 'policy', '$comment'].includes(key)) errors.push(`Unknown key "${key}".`);
  if (raw.version !== undefined && raw.version !== 1) errors.push('version must be 1.');
  if (raw.enforce !== undefined) {
    if (typeof raw.enforce !== 'boolean') errors.push('enforce must be true or false.');
    else config.enforce = raw.enforce;
  }
  const checks = {
    rules: {
      criticalSmokeTestsPass: (v) => typeof v === 'boolean',
      noConfirmedCriticalDefects: (v) => typeof v === 'boolean',
      requiredSuitesComplete: (v) => typeof v === 'boolean',
      noInfrastructureErrors: (v) => typeof v === 'boolean',
      minExecutionCoverage: percentOrNull,
      minPassPercentage: percentOrNull,
      requireApprovedTestsForCodeChanges: (v) => typeof v === 'boolean',
    },
    policy: {
      runDataChangingTests: (v) => typeof v === 'boolean',
      autonomous: (v) => typeof v === 'boolean',
      skipExecutionFor: (v) => Array.isArray(v) && v.every((c) => ['documentation_only', 'test_only', 'configuration_change'].includes(c)),
      defects: (v) => DEFECT_POLICIES.includes(v),
      developBranches: (v) => Array.isArray(v) && v.length <= 10 && v.every((b) => typeof b === 'string' && BRANCH.test(b)),
      mainBranches: (v) => Array.isArray(v) && v.length >= 1 && v.length <= 10 && v.every((b) => typeof b === 'string' && BRANCH.test(b)),
    },
  };
  for (const section of ['rules', 'policy']) {
    if (raw[section] === undefined) continue;
    if (!isObject(raw[section])) {
      errors.push(`${section} must be an object.`);
      continue;
    }
    for (const [key, value] of Object.entries(raw[section])) {
      if (key === '$comment') continue;
      const check = checks[section][key];
      if (!check) errors.push(`Unknown ${section} key "${key}".`);
      else if (!check(value)) errors.push(`${section}.${key} has an invalid value.`);
      else config[section][key] = value;
    }
  }
  return { config, errors };
}

const pct = (value) => (value === null || value === undefined ? 'N/A' : `${value}%`);

/**
 * @param {object} config - from parseGateConfig
 * @param {{ agentError?: string|null, executionSkipped?: string|null, codeChange: boolean,
 *           selected: number, runs: Array<{ runKey: string, status: string, errorMessage?: string }>,
 *           summary: { total: number, passed: number, failed: number, skipped: number, notRun: number,
 *                      infrastructureErrors: number, executionCoverage: number|null, passPercentage: number|null },
 *           smokeFailures: Array<{ caseKey: string, title: string }>,
 *           confirmedCriticalDefects: Array<{ caseKey: string, title: string }>,
 *           suspectedDefects: Array<{ caseKey: string, severity: string }>, pendingApproval: number }} metrics
 */
export function evaluateGate(config, metrics) {
  const rules = [];
  const rule = (id, name, status, expected, actual, reason = '') => rules.push({ id, name, status, expected, actual, reason });
  const r = config.rules;
  const s = metrics.summary;

  if (metrics.agentError) {
    rule('agentAvailable', 'QA Agent reachable and completed', 'blocked', 'The agent completes the pipeline', 'Failed', metrics.agentError);
  }
  if (metrics.executionSkipped) {
    rule('execution', 'Tests executed', 'skipped', 'Testable change', 'No test run', metrics.executionSkipped);
  } else if (!metrics.agentError) {
    if (r.requiredSuitesComplete) {
      const incomplete = metrics.runs.filter((run) => !['passed', 'failed'].includes(run.status));
      rule('requiredSuitesComplete', 'Required test suites completed', incomplete.length ? 'blocked' : 'passed', 'Every selected run finishes',
        incomplete.length ? incomplete.map((run) => `${run.runKey}: ${run.status}`).join(', ') : `${metrics.runs.length} run(s) finished`,
        incomplete.map((run) => run.errorMessage).filter(Boolean).join(' ').slice(0, 500));
    }
    if (r.noInfrastructureErrors) {
      rule('noInfrastructureErrors', 'No infrastructure errors', s.infrastructureErrors ? 'blocked' : 'passed', '0',
        String(s.infrastructureErrors), s.infrastructureErrors ? 'Playwright could not run some tests: their results are unknown, not passed.' : '');
    }
    if (r.criticalSmokeTestsPass) {
      rule('criticalSmokeTestsPass', 'Critical and smoke tests pass', metrics.smokeFailures.length ? 'failed' : 'passed', '0 failed',
        `${metrics.smokeFailures.length} failed`, metrics.smokeFailures.map((c) => c.caseKey).join(', '));
    }
    if (r.minExecutionCoverage !== null && metrics.selected > 0) {
      const ok = s.executionCoverage !== null && s.executionCoverage >= r.minExecutionCoverage;
      rule('minExecutionCoverage', 'Execution coverage', ok ? 'passed' : 'failed', `≥ ${r.minExecutionCoverage}%`, pct(s.executionCoverage),
        ok ? '' : `${s.skipped + s.notRun} of ${s.total} selected test(s) did not execute.`);
    }
    if (r.minPassPercentage !== null && metrics.selected > 0) {
      const ok = s.passPercentage !== null && s.passPercentage >= r.minPassPercentage;
      rule('minPassPercentage', 'Pass percentage', ok ? 'passed' : 'failed', `≥ ${r.minPassPercentage}%`, pct(s.passPercentage));
    }
  }
  if (r.noConfirmedCriticalDefects) {
    const confirmed = metrics.confirmedCriticalDefects || [];
    rule('noConfirmedCriticalDefects', 'No confirmed critical defects', confirmed.length ? 'failed' : 'passed', '0', String(confirmed.length),
      confirmed.length ? confirmed.map((d) => d.caseKey).join(', ')
        : (metrics.suspectedDefects || []).length ? `${metrics.suspectedDefects.length} suspected defect(s) wait for a person to confirm them.` : '');
  }
  if (r.requireApprovedTestsForCodeChanges && metrics.codeChange && !metrics.executionSkipped) {
    rule('requireApprovedTestsForCodeChanges', 'Approved tests cover the change', metrics.selected ? 'passed' : 'failed', '≥ 1 approved test selected',
      String(metrics.selected), metrics.selected ? '' : `No approved, automated test covers this change${metrics.pendingApproval ? ` (${metrics.pendingApproval} draft(s) wait for approval)` : ''}.`);
  }

  const status = rules.some((x) => x.status === 'blocked') ? 'BLOCKED' : rules.some((x) => x.status === 'failed') ? 'FAILED' : 'PASSED';
  const reasons = rules.filter((x) => x.status === 'failed' || x.status === 'blocked').map((x) => `${x.name}: ${x.actual}${x.reason ? ` (${x.reason})` : ''}`);
  const requiredActions = [];
  if (rules.some((x) => x.id === 'agentAvailable')) requiredActions.push('Check the QA Agent job log and re-run the pipeline; no test results were recorded.');
  if (rules.some((x) => x.id === 'noInfrastructureErrors' && x.status === 'blocked')) requiredActions.push('Fix the test runner or QA instance problem and re-run.');
  if (rules.some((x) => x.id === 'requiredSuitesComplete' && x.status === 'blocked')) requiredActions.push('Re-run the pipeline: a required test run did not finish.');
  if (rules.some((x) => x.id === 'criticalSmokeTestsPass' && x.status === 'failed')) requiredActions.push('Investigate the failed critical/smoke tests before merging.');
  if (rules.some((x) => x.id === 'noConfirmedCriticalDefects' && x.status === 'failed')) requiredActions.push('Fix or triage the confirmed critical defects.');
  if (rules.some((x) => x.id === 'minExecutionCoverage' && x.status === 'failed')) requiredActions.push('Make the skipped or not-run tests runnable, or lower minExecutionCoverage in a reviewed change.');
  if (rules.some((x) => x.id === 'requireApprovedTestsForCodeChanges' && x.status === 'failed')) requiredActions.push('Approve and automate test cases for the changed feature, then export the catalog.');
  return {
    status,
    enforced: config.enforce,
    rules,
    reasons,
    blockingDefects: metrics.confirmedCriticalDefects || [],
    requiredActions,
    // The process exit code the CI step should use.
    exitCode: config.enforce && status !== 'PASSED' ? 1 : 0,
  };
}
