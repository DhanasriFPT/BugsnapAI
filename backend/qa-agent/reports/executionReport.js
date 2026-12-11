// AI QA Agent, phase 5: the test execution report of one run.
//
// Built only from what was stored for the run (results exactly as Playwright reported them, the
// failure analyses and bugs people asked for, the build and scope recorded when the run started).
// No AI is used: every number follows the formulas below and every sentence comes from a rule, so
// each statement can be traced to the data. Unknown values are reported as unknown, never guessed.
//
// Counting (the spec's formulas):
//   Total       = Passed + Failed + Skipped + Blocked + Not run + In progress
//   Executed    = Passed + Failed
//   Pass %      = Passed / Executed × 100        Fail % = Failed / Executed × 100
//   Coverage %  = Executed / Total × 100         (null = "N/A" when the denominator is 0)
// Mapping from Playwright: passed → Passed; failed and timed out → Failed; skipped → Skipped;
// error (Playwright could not run the test) → Not run, and counted as an infrastructure error;
// a test case with no result yet → In progress while the run is active, otherwise Not run.
// Blocked is always 0: the agent refuses to start a run with test cases that are not ready.

export const REPORT_FORMAT = 'bugsnap-qa-execution-report';
export const REPORT_VERSION = 1;

export const STATUS_LABELS = { passed: 'Passed', failed: 'Failed', skipped: 'Skipped', notRun: 'Not run', inProgress: 'In progress' };
export const TRACES_NOTE = 'Not recorded: Playwright traces were switched off for this run (QA_AGENT_TRACES=off).';
export const TRACES_ON_NOTE = 'Recorded for failed tests only. Traces are NOT masked; they contain only test data from the isolated QA instance. Open them with "npx playwright show-trace <file>".';
const artifactUrl = (links, run, result, name) => {
  const index = result.artifacts.findIndex((artifact) => artifact.name === name);
  return index === -1 ? '' : `${links.api}/api/qa-agent/runs/${run.id}/results/${result.id}/artifacts/${index}`;
};
const CLASSIFICATIONS = ['product_defect', 'test_issue', 'test_data', 'environment', 'flaky', 'unknown'];
const SEVERITIES = ['critical', 'high', 'medium', 'low'];
const ACTIVE = ['queued', 'starting', 'running'];

/** Percentage rounded to one decimal, or null when the denominator is 0 (shown as "N/A"). */
export function percentage(part, whole) {
  if (!whole) return null;
  return Math.round((part / whole) * 1000) / 10;
}

export const formatPercentage = (value) => (value === null || value === undefined ? 'N/A' : `${value}%`);

function bucketOf(status) {
  if (status === 'passed') return 'passed';
  if (status === 'failed' || status === 'timed_out') return 'failed';
  if (status === 'skipped') return 'skipped';
  return 'notRun';
}

const firstLine = (text) => (text || '').split('\n').find((line) => line.trim())?.trim() || '';
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const humanize = (value) => (value ? String(value).replace(/_/g, ' ') : '');

/** Execution summary from bucket counts (exported for unit tests). */
export function summarize({ passed = 0, failed = 0, skipped = 0, blocked = 0, notRun = 0, inProgress = 0, infrastructureErrors = 0 }) {
  const total = passed + failed + skipped + blocked + notRun + inProgress;
  const executed = passed + failed;
  return {
    total,
    passed,
    failed,
    skipped,
    blocked,
    notRun,
    inProgress,
    executed,
    infrastructureErrors,
    passPercentage: percentage(passed, executed),
    failPercentage: percentage(failed, executed),
    executionCoverage: percentage(executed, total),
  };
}

function actualResultOf(result) {
  if (result.status === 'passed') return `As expected: all ${plural(result.steps.length, 'step')} passed.`;
  if (result.status === 'skipped') return 'Skipped by Playwright.';
  const error = firstLine(result.errorMessage);
  const at = result.failedStep ? `Failed at step ${result.failedStep}: ${result.failedStepTitle}.` : '';
  if (result.status === 'timed_out') return `${at} The test exceeded its time limit. ${error}`.trim();
  if (result.status === 'error') return `Not run: ${error || 'Playwright did not report a result.'}`;
  return `${at} ${error}`.trim();
}

/**
 * @param {object} input
 * @param {object} input.run          the run (with build, scope, environment, totals)
 * @param {object[]} input.results    its results
 * @param {Map<string, object>} input.analyses  result id → failure analysis
 * @param {Map<string, object>} input.defects   result id → defect (with captureTitle, severity, priority)
 * @param {Map<string, object>} [input.currentCases] test case id → current test case (fallback for results recorded before phase 5)
 * @param {{ api: string, app: string }} input.links absolute base URLs for links in the report
 * @param {string} [input.generatedAt]
 */
export function buildExecutionReport({ run, results, analyses, defects, currentCases = new Map(), links, generatedAt = new Date().toISOString() }) {
  const active = ACTIVE.includes(run.status);

  // ---- Per test case ----
  const rows = results.map((result) => {
    const snapshot = result.testCase || {};
    const current = currentCases.get(result.testCaseId);
    const analysis = analyses.get(result.id) || null;
    const defect = defects.get(result.id) || null;
    const bucket = bucketOf(result.status);
    return {
      resultId: result.id,
      testCaseId: result.testCaseId,
      caseKey: result.caseKey,
      title: result.title,
      testCaseVersion: result.testCaseVersion,
      featureKey: snapshot.featureKey || current?.feature.featureKey || '',
      featureName: snapshot.featureName || current?.feature.name || '',
      testType: snapshot.testType || current?.testType || '',
      priority: snapshot.priority || current?.priority || '',
      requirementRefs: snapshot.requirementRefs || current?.requirementRefs || [],
      expectedResult: snapshot.expectedResult ?? current?.expectedResult ?? '',
      actualResult: actualResultOf(result),
      bucket,
      status: STATUS_LABELS[bucket],
      playwrightStatus: result.status,
      durationMs: result.durationMs,
      failureReason: bucket === 'passed' || bucket === 'skipped' ? '' : firstLine(result.errorMessage),
      failedStep: result.failedStep ? `${result.failedStep}. ${result.failedStepTitle}` : '',
      screenshotUrl: artifactUrl(links, run, result, 'screenshot'),
      traceUrl: artifactUrl(links, run, result, 'trace'),
      analysis: analysis
        ? { classification: analysis.classification, confidence: analysis.confidence, summary: analysis.summary, recommendation: analysis.recommendation }
        : null,
      bug: defect
        ? {
            captureId: defect.captureId,
            title: defect.captureTitle || '',
            url: `${links.app}/captures/${defect.captureId}`,
            status: defect.captureStatus,
            severity: defect.severity,
            priority: defect.priority,
            linkedExisting: defect.linkedExisting,
            createdBy: defect.createdBy || 'person',
          }
        : null,
      fromSnapshot: Boolean(result.testCase),
    };
  });

  const count = (bucket) => rows.filter((row) => row.bucket === bucket).length;
  const missing = Math.max(0, (run.testCaseIds?.length || run.totals.total) - rows.length);
  const summary = summarize({
    passed: count('passed'),
    failed: count('failed'),
    skipped: count('skipped'),
    blocked: 0,
    notRun: count('notRun') + (active ? 0 : missing),
    inProgress: active ? missing : 0,
    infrastructureErrors: rows.filter((row) => row.playwrightStatus === 'error').length,
  });

  // ---- Coverage (as recorded when the run started) ----
  const scopeFeatures = run.scope?.features || null;
  let automationCoverage = null;
  let requirementCoverage = null;
  if (scopeFeatures) {
    const approved = scopeFeatures.reduce((sum, f) => sum + f.testCases.approved, 0);
    const manual = scopeFeatures.reduce((sum, f) => sum + f.testCases.manual, 0);
    const automated = scopeFeatures.reduce((sum, f) => sum + f.testCases.automated, 0);
    automationCoverage = { approved, automated, manual, percentage: percentage(automated, approved) };

    const executedRefs = new Set(rows.filter((r) => r.bucket === 'passed' || r.bucket === 'failed').flatMap((r) => r.requirementRefs));
    const passedRefs = new Set(rows.filter((r) => r.bucket === 'passed').flatMap((r) => r.requirementRefs));
    const criteria = scopeFeatures.flatMap((f) => f.acceptanceCriteria.map((c) => ({ ...c, featureKey: f.featureKey })));
    const tested = criteria.filter((c) => executedRefs.has(c.id));
    const verified = criteria.filter((c) => passedRefs.has(c.id));
    requirementCoverage = {
      criteria: criteria.length,
      tested: tested.length,
      verified: verified.length,
      percentage: percentage(tested.length, criteria.length),
      verifiedPercentage: percentage(verified.length, criteria.length),
      untested: criteria.filter((c) => !executedRefs.has(c.id)).map((c) => `${c.featureKey} ${c.id}: ${c.text}`),
    };
  }

  // ---- Defects and failure analysis ----
  const bugs = new Map();
  for (const row of rows) {
    if (row.bug && !bugs.has(row.bug.captureId)) bugs.set(row.bug.captureId, { ...row.bug, caseKeys: [row.caseKey] });
    else if (row.bug) bugs.get(row.bug.captureId).caseKeys.push(row.caseKey);
  }
  const bugList = [...bugs.values()];
  const severityDistribution = Object.fromEntries([...SEVERITIES, 'notAssessed'].map((key) => [key, 0]));
  for (const bug of bugList) severityDistribution[SEVERITIES.includes(bug.severity) ? bug.severity : 'notAssessed'] += 1;

  const failedRows = rows.filter((r) => r.bucket === 'failed' || r.bucket === 'notRun');
  const analysed = failedRows.filter((r) => r.analysis);
  const classifications = Object.fromEntries(CLASSIFICATIONS.map((c) => [c, analysed.filter((r) => r.analysis.classification === c).length]));

  // ---- Risks, recommendations, assessment (rules) ----
  const risks = [];
  const recommendations = [];
  const build = run.build || {};
  if (summary.failed) risks.push(`${plural(summary.failed, 'test')} failed: ${rows.filter((r) => r.bucket === 'failed').map((r) => r.caseKey).join(', ')}.`);
  if (summary.notRun) risks.push(`${plural(summary.notRun, 'test')} did not run (${summary.infrastructureErrors} infrastructure error(s)), so their behaviour is unknown.`);
  if (summary.skipped) risks.push(`${plural(summary.skipped, 'test')} were skipped.`);
  if (classifications.product_defect) risks.push(`The failure analysis points to ${plural(classifications.product_defect, 'product defect')}.`);
  if (classifications.flaky) risks.push(`${plural(classifications.flaky, 'failure')} looked flaky: results may not be repeatable.`);
  if (failedRows.length > analysed.length) risks.push(`${plural(failedRows.length - analysed.length, 'failure')} have not been analysed yet.`);
  // Fully automatic mode: say plainly what no person checked.
  const inferred = (scopeFeatures || []).filter((f) => f.requirementsSource === 'ai_inferred');
  if (inferred.length) {
    risks.push(
      `The requirements of ${inferred.map((f) => f.featureKey).join(', ')} were inferred by the AI from the code change and not verified by a person: ` +
        'passing tests show that the code does what the AI read from it, not necessarily what was intended.'
    );
  }
  const agentApproved = (scopeFeatures || []).reduce((total, f) => total + (f.testCases.approvedByAgent || 0), 0);
  if (agentApproved) risks.push(`${plural(agentApproved, 'test case')} in scope were approved by the agent, not reviewed by a person.`);
  const agentBugs = bugList.filter((bug) => bug.createdBy === 'agent' && !bug.linkedExisting).length;
  if (agentBugs) recommendations.push(`Review the ${plural(agentBugs, 'bug')} the agent created automatically before sending them on.`);
  if (requirementCoverage?.untested.length) risks.push(requirementCoverage.untested.length === 1 ? '1 acceptance criterion was not tested by this run.' : `${requirementCoverage.untested.length} acceptance criteria were not tested by this run.`);
  if (automationCoverage?.manual) risks.push(`${plural(automationCoverage.manual, 'approved test case')} are manual only and are not part of automated runs.`);
  if (build.uncommittedChanges) risks.push(`The tested build had ${plural(build.uncommittedChanges, 'uncommitted change')}: the results may not match any commit.`);
  if (!build.commitSha) risks.push('The build (git commit) was not recorded for this run.');
  if (run.status === 'cancelled') risks.push('The run was cancelled before it finished.');

  const limitations = [
    'Tests ran in headless Chromium only, against an isolated QA instance whose database was emptied before the run; other browsers and real data were not tested.',
    'Results cover only the automated test cases selected for this run.',
    run.environment?.traces === 'on-failure' ? TRACES_ON_NOTE : TRACES_NOTE,
  ];

  const unanalysed = failedRows.filter((r) => !r.analysis).map((r) => r.caseKey);
  const defectsWithoutBug = analysed.filter((r) => r.analysis.classification === 'product_defect' && !r.bug).map((r) => r.caseKey);
  const testIssues = analysed.filter((r) => ['test_issue', 'test_data'].includes(r.analysis.classification)).map((r) => r.caseKey);
  const environmentIssues = analysed.filter((r) => r.analysis.classification === 'environment').map((r) => r.caseKey);
  if (unanalysed.length) recommendations.push(`Analyse the failures of ${unanalysed.join(', ')}.`);
  if (defectsWithoutBug.length) recommendations.push(`Create BugSnap bugs for the product defects in ${defectsWithoutBug.join(', ')}.`);
  if (bugList.some((b) => b.status !== 'approved')) recommendations.push('Review, analyse and approve the bugs that are still drafts, then export them.');
  if (testIssues.length) recommendations.push(`Fix the automation or test data of ${testIssues.join(', ')} and generate their automation again.`);
  if (environmentIssues.length || summary.notRun) recommendations.push('Check the QA instance, then re-run the tests that did not run or failed for environment reasons.');
  if (classifications.flaky) recommendations.push('Re-run the flaky tests to confirm whether they fail consistently.');
  if (requirementCoverage?.untested.length) recommendations.push('Add or run test cases for the acceptance criteria that were not tested.');
  if (automationCoverage?.manual) recommendations.push('Execute the manual-only test cases by hand.');
  if (recommendations.length === 0 && !active) recommendations.push('No action needed for this run.');

  let assessment;
  if (active) assessment = { verdict: 'In progress', reason: 'The run has not finished yet.' };
  else if (summary.executed === 0) assessment = { verdict: 'Inconclusive', reason: 'No test was executed, so nothing can be concluded.' };
  else if (summary.failed > 0) {
    assessment = { verdict: 'Not ready', reason: `${plural(summary.failed, 'test')} failed (${formatPercentage(summary.failPercentage)} of executed tests).` };
  } else if (summary.notRun > 0 || summary.skipped > 0 || (requirementCoverage && requirementCoverage.untested.length > 0)) {
    assessment = { verdict: 'Passed with risks', reason: 'Every executed test passed, but some tests or acceptance criteria were not covered.' };
  } else assessment = { verdict: 'Passed', reason: 'Every test in the run passed and every acceptance criterion in scope was tested.' };

  const featureNames = (scopeFeatures || [...new Map(rows.map((r) => [r.featureKey, { featureKey: r.featureKey, name: r.featureName }])).values()])
    .filter((f) => f.featureKey)
    .map((f) => `${f.featureKey} ${f.name}`);

  const executiveSummary = active
    ? `Run ${run.runKey} is in progress: ${summary.passed + summary.failed + summary.skipped + summary.notRun} of ${summary.total} test results recorded so far.`
    : `Run ${run.runKey} executed ${summary.executed} of ${plural(summary.total, 'test case')} for ${featureNames.join(', ') || 'unknown features'}: ` +
      `${summary.passed} passed, ${summary.failed} failed, ${summary.skipped} skipped, ${summary.notRun} not run. ` +
      `Pass rate ${formatPercentage(summary.passPercentage)}, execution coverage ${formatPercentage(summary.executionCoverage)}. ` +
      `${bugList.length ? `${plural(bugList.length, 'bug')} linked. ` : ''}Assessment: ${assessment.verdict}.`;

  const environment = run.environment || {};
  return {
    format: REPORT_FORMAT,
    formatVersion: REPORT_VERSION,
    generatedAt,
    header: {
      projectName: 'BugSnap AI',
      features: featureNames,
      buildVersion: build.version || null,
      build: { version: build.version || null, commitSha: build.commitSha || null, branch: build.branch || null, uncommittedChanges: build.uncommittedChanges ?? null },
      environment: environment.name || '',
      executionId: run.runKey,
      runId: run.id,
      runUrl: `${links.app}/qa-agent/runs/${run.id}`,
      status: run.status,
      executionDate: run.startedAt || run.createdAt,
      finishedAt: run.finishedAt,
      durationMs: run.durationMs,
      browser: environment.browser || '',
      testSuite: run.testSuite || '',
      executedBy: run.executedBy || '',
    },
    executiveSummary,
    features: scopeFeatures
      ? scopeFeatures.map((f) => ({
          featureKey: f.featureKey,
          name: f.name,
          acceptanceCriteria: f.acceptanceCriteria.length,
          requirementsSource: f.requirementsSource || 'person',
          testCases: f.testCases,
        }))
      : null,
    coverage: { automation: automationCoverage, requirements: requirementCoverage, execution: summary.executionCoverage },
    summary,
    testCases: rows,
    defects: { count: bugList.length, items: bugList, severityDistribution },
    failureAnalysis: {
      failures: failedRows.length,
      analysed: analysed.length,
      classifications,
      items: analysed.map((r) => ({ caseKey: r.caseKey, ...r.analysis })),
    },
    automation: {
      workers: environment.workers ?? null,
      testTimeoutMs: environment.testTimeoutMs ?? null,
      runTimeoutMs: environment.runTimeoutMs ?? null,
      approvedDestructive: run.approvedDestructive?.length ?? 0,
      screenshots: rows.filter((r) => r.screenshotUrl).length,
      traces: run.environment?.traces === 'on-failure' ? TRACES_ON_NOTE : TRACES_NOTE,
      traceFiles: rows.filter((r) => r.traceUrl).length,
      errorMessage: run.errorMessage || '',
    },
    environment: {
      name: environment.name || '',
      frontendUrl: environment.frontendUrl || '',
      backendUrl: environment.backendUrl || '',
      database: environment.database || '',
      browser: environment.browser || '',
    },
    risks,
    limitations,
    recommendations,
    assessment,
  };
}
