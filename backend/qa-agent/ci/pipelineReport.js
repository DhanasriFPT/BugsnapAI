// CI/CD: the detailed report of one pipeline (11 sections), built only from stored data.
//
// Verified evidence (what git and Playwright recorded) is kept apart from AI and rule-based
// opinions: every recommendation and failure classification says where it came from, and the final
// assessment lists facts first. Unknown values are reported as unknown, never guessed.
//
// Counting:
//   Total        tests in scope that can be automated: selected + blocked (automation failed validation)
//                + not run (left out: not automated, data-changing, ...). Manual-only cases are counted
//                separately, as manual test cases.
//   Executed     = Passed + Failed
//   Pass %       = Passed / Executed × 100          Fail % = Failed / Executed × 100
//   Coverage %   = Executed / Total × 100           (null → "N/A" when the denominator is 0)
//   Automation % = Automated / Approved in scope × 100
//   Playwright "error" (could not run) → Not run AND an infrastructure error; never passed.
// Pure: no I/O.
import { percentage } from '../reports/executionReport.js';
import { CATEGORY_LABELS } from './changeClassifier.js';

export const PIPELINE_REPORT_FORMAT = 'bugsnap-qa-ci-pipeline-report';
export const PIPELINE_REPORT_VERSION = 1;

const bucket = (status) => (status === 'passed' ? 'passed' : status === 'failed' || status === 'timed_out' ? 'failed' : status === 'skipped' ? 'skipped' : 'notRun');
const short = (sha) => (sha ? sha.slice(0, 7) : null);
const firstLine = (text) => (text || '').split('\n').find((line) => line.trim())?.trim() || '';
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Totals from results plus the cases that never reached Playwright. Exported for unit tests. */
export function pipelineTotals(results, { blocked = 0, notRun = 0, approvedInScope = 0, automatedInScope = 0 } = {}) {
  const counts = { passed: 0, failed: 0, skipped: 0, notRun, blocked, infrastructureErrors: 0 };
  for (const r of results) {
    counts[bucket(r.status)] += 1;
    if (r.status === 'error') counts.infrastructureErrors += 1;
  }
  const total = counts.passed + counts.failed + counts.skipped + counts.notRun + counts.blocked;
  const executed = counts.passed + counts.failed;
  return {
    total,
    executed,
    ...counts,
    passPercentage: percentage(counts.passed, executed),
    failPercentage: percentage(counts.failed, executed),
    executionCoverage: percentage(executed, total),
    automationCoverage: percentage(automatedInScope, approvedInScope),
  };
}

/** Newly failing / fixed / persistent / newly skipped, by test case key. Exported for unit tests. */
export function compareWithPrevious(current, previous) {
  if (!previous) return null;
  const before = new Map((previous.results || []).map((r) => [r.caseKey, bucket(r.status)]));
  const now = new Map(current.map((r) => [r.caseKey, bucket(r.status)]));
  const out = { previous: previous.label || 'previous pipeline', newlyFailing: [], fixed: [], persistentFailures: [], newlySkipped: [], newTests: [], removedTests: [] };
  for (const [key, status] of now) {
    const was = before.get(key);
    if (was === undefined) out.newTests.push(key);
    else if (status === 'failed' && was !== 'failed') out.newlyFailing.push(key);
    else if (status === 'failed' && was === 'failed') out.persistentFailures.push(key);
    else if (status === 'passed' && was === 'failed') out.fixed.push(key);
    else if ((status === 'skipped' || status === 'notRun') && was !== status && (was === 'passed' || was === 'failed')) out.newlySkipped.push(key);
  }
  for (const key of before.keys()) if (!now.has(key)) out.removedTests.push(key);
  out.coverageChange = previous.executionCoverage === undefined || previous.executionCoverage === null ? null : { before: previous.executionCoverage };
  return out;
}

/**
 * @param {{ pipeline: object, runs: Array<{ run: object, results: object[] }>, links?: { app?: string, api?: string, runUrl?: string },
 *           generatedAt?: string }} input
 */
export function buildPipelineReport({ pipeline, runs = [], links = {}, generatedAt = new Date().toISOString() }) {
  const results = runs.flatMap(({ run, results: rs }) => rs.map((r) => ({ ...r, runId: run.id, runKey: run.runKey })));
  const sel = pipeline.selection || {};
  const blockedCases = sel.blocked || [];
  const leftOut = (sel.leftOut || []).filter((c) => c.status !== 'MANUAL');
  const manual = (sel.leftOut || []).filter((c) => c.status === 'MANUAL');
  // Selected cases that never got a result (the run failed before Playwright reported them).
  const reported = new Set(results.map((r) => r.caseKey));
  const missing = (sel.selected || []).filter((c) => !reported.has(c.caseKey) && (pipeline.runIds || []).length);
  const unselectedRuns = (sel.selected || []).length && !(pipeline.runIds || []).length && pipeline.status !== 'running';
  const notRun = leftOut.length + missing.length + (unselectedRuns ? sel.selected.length : 0);
  const approvedInScope = (sel.selected || []).length + blockedCases.length + leftOut.length + manual.length;
  const automatedInScope = (sel.selected || []).length + leftOut.filter((c) => c.automated).length;
  const totals = pipelineTotals(results, { blocked: blockedCases.length, notRun, approvedInScope, automatedInScope });

  const change = pipeline.change || {};
  const classification = change.classification || {};
  const impact = pipeline.impact || {};
  const files = change.files || [];
  const filesBy = (status) => files.filter((f) => f.status === status).map((f) => (f.previousPath ? `${f.previousPath} → ${f.path}` : f.path));
  const mapped = impact.mapped || [];
  const failures = pipeline.failures || [];
  const failureOf = new Map(failures.map((f) => [`${f.runId}:${f.resultId}`, f]));
  const defects = pipeline.defects || [];
  const defectOf = new Map(defects.map((d) => [`${d.runId}:${d.resultId}`, d]));
  const artifactUrl = (r, name) => {
    const index = (r.artifacts || []).findIndex((a) => a.name === name);
    return index === -1 || !links.api ? '' : `${links.api}/api/qa-agent/runs/${r.runId}/results/${r.id}/artifacts/${index}`;
  };
  const started = pipeline.createdAt ? new Date(pipeline.createdAt).getTime() : null;
  const finished = pipeline.finishedAt ? new Date(pipeline.finishedAt).getTime() : null;

  const sections = {
    build: {
      project: 'BugSnap AI',
      repository: pipeline.repository || 'Not recorded',
      branch: pipeline.branch || 'Not recorded',
      targetBranch: pipeline.targetBranch || null,
      commitSha: pipeline.headSha,
      commitMessage: firstLine(pipeline.commit?.message) || pipeline.commit?.subject || 'Not recorded',
      commitAuthor: pipeline.commit?.author || 'Not recorded',
      pullRequest: pipeline.pullRequest?.number ? `#${pipeline.pullRequest.number}${pipeline.pullRequest.title ? ` ${pipeline.pullRequest.title}` : ''}` : null,
      pipelineId: pipeline.ci?.workflowRunId ? String(pipeline.ci.workflowRunId) : pipeline.pipelineKey,
      pipelineUrl: pipeline.ci?.runUrl || null,
      buildNumber: pipeline.ci?.runNumber ? `${pipeline.ci.runNumber}${pipeline.ci.runAttempt > 1 ? ` (attempt ${pipeline.ci.runAttempt})` : ''}` : 'Not recorded',
      buildVersion: pipeline.buildVersion || 'Not recorded',
      executionId: pipeline.pipelineKey,
      runs: runs.map(({ run }) => run.runKey),
      trigger: pipeline.trigger,
      mode: pipeline.mode,
      environment: runs[0]?.run.environment?.name ? `${runs[0].run.environment.name} (${runs[0].run.environment.browser || 'browser not recorded'})` : 'No test run',
      executionDate: pipeline.createdAt,
      durationMs: started && finished ? finished - started : null,
      origin: pipeline.origin,
    },
    changeImpact: {
      compared: pipeline.compared || {},
      classification: {
        primary: classification.primary || 'unknown',
        primaryLabel: CATEGORY_LABELS[classification.primary] || 'Unknown change',
        categories: classification.categories || [],
        intent: classification.intent || null,
        confidence: classification.confidence || 'low',
        notes: classification.notes || [],
        source: 'rules',
      },
      newFeatures: classification.primary === 'new_feature' ? [pipeline.commit?.subject || firstLine(pipeline.commit?.message) || 'New feature (unnamed)'] : [],
      modifiedFeatures: mapped.filter((m) => !m.uncertain).map((m) => ({ featureKey: m.featureKey, name: m.name, confidence: m.confidence, reasons: m.reasons })),
      uncertainFeatures: mapped.filter((m) => m.uncertain).map((m) => ({ featureKey: m.featureKey, name: m.name, confidence: m.confidence, reasons: m.reasons })),
      changedFiles: { added: filesBy('added'), modified: [...filesBy('modified'), ...filesBy('type-changed')], deleted: filesBy('deleted'), renamed: [...filesBy('renamed'), ...filesBy('copied')], total: change.totalFiles ?? files.length },
      impactedModules: (impact.modules || []).map((m) => m.name),
      impactedApis: impact.apis || [],
      impactedPages: (impact.pages || []).map((p) => p.path),
      risk: impact.risk || { level: 'unknown', reasons: [] },
      scope: { mode: pipeline.mode, reasons: sel.reasons || {}, catalog: sel.catalog || null },
    },
    testCases: {
      total: approvedInScope + (sel.pendingApproval || []).length,
      newlyGenerated: (sel.generated?.testCases || []).length,
      reused: approvedInScope,
      approved: approvedInScope,
      pendingApproval: (sel.pendingApproval || []).length + (sel.generated?.testCases || []).filter((c) => c.status !== 'approved').length,
      // Fully automatic mode: generated test cases the agent approved itself (nobody reviewed them).
      agentApproved: (sel.generated?.testCases || []).filter((c) => c.status === 'approved').length,
      agentApprovedRun: (sel.selected || []).filter((c) => c.agentApproved).length,
      autonomous: { enabled: sel.autonomous?.enabled === true, reason: sel.autonomous?.reason || null },
      automated: automatedInScope,
      manual: manual.length,
      generation: sel.generated ? { status: sel.generated.status, message: sel.generated.message, featureKey: sel.generated.featureKey || null, source: 'ai' } : null,
    },
    execution: totals,
    results: [
      ...results.map((r) => ({
        caseKey: r.caseKey,
        title: r.title,
        featureKey: r.testCase?.featureKey || null,
        feature: r.testCase?.featureName || null,
        expected: r.testCase?.expectedResult || 'Not recorded',
        actual: bucket(r.status) === 'passed' ? 'As expected' : r.failedStepTitle ? `Step ${r.failedStep} "${r.failedStepTitle}" failed: ${firstLine(r.errorMessage)}` : firstLine(r.errorMessage) || r.status,
        status: { passed: 'PASSED', failed: 'FAILED', skipped: 'SKIPPED', notRun: 'NOT_RUN' }[bucket(r.status)],
        infrastructureError: r.status === 'error',
        durationMs: r.durationMs,
        error: r.errorMessage || '',
        screenshotUrl: artifactUrl(r, 'screenshot'),
        traceUrl: artifactUrl(r, 'trace'),
        defect: defectOf.get(`${r.runId}:${r.id}`)?.title || null,
        runKey: r.runKey,
      })),
      ...blockedCases.map((c) => ({ caseKey: c.caseKey, title: c.title, featureKey: c.featureKey, feature: null, expected: 'Not recorded', actual: c.reason, status: 'BLOCKED', infrastructureError: false, durationMs: 0, error: c.reason, screenshotUrl: '', traceUrl: '', defect: null, runKey: null })),
      ...[...leftOut, ...missing.map((c) => ({ ...c, reason: 'The test run ended before this test reported a result.' }))].map((c) => ({
        caseKey: c.caseKey, title: c.title, featureKey: c.featureKey, feature: null, expected: 'Not recorded', actual: c.reason, status: 'NOT_RUN', infrastructureError: false, durationMs: 0, error: '', screenshotUrl: '', traceUrl: '', defect: null, runKey: null,
      })),
    ],
    failures: results
      .filter((r) => bucket(r.status) === 'failed' || r.status === 'error')
      .map((r) => {
        const analysis = failureOf.get(`${r.runId}:${r.id}`) || null;
        return {
          caseKey: r.caseKey,
          title: r.title,
          error: firstLine(r.errorMessage),
          failedStep: r.failedStep ? `${r.failedStep}. ${r.failedStepTitle}` : null,
          evidence: [
            r.errorMessage ? 'Playwright error message' : null,
            artifactUrl(r, 'screenshot') ? 'Masked screenshot' : null,
            artifactUrl(r, 'trace') ? 'Playwright trace' : null,
            (r.consoleErrors || []).length ? `${r.consoleErrors.length} browser console error(s)` : null,
            (r.failedRequests || []).length ? `${r.failedRequests.length} failed network request(s)` : null,
          ].filter(Boolean),
          classification: analysis?.classification || (r.status === 'error' ? 'infrastructure' : 'not_analysed'),
          confidence: analysis?.confidence || null,
          hypothesis: analysis?.summary || (r.status === 'error' ? 'Playwright could not run the test.' : 'Not analysed.'),
          recommendation: analysis?.recommendation || '',
          source: analysis?.source || null,
          signals: (analysis?.signals || []).map((s) => s.text),
        };
      }),
    defects: {
      policy: pipeline.defectPolicy || 'approval',
      total: defects.length,
      drafts: defects.filter((d) => d.state === 'draft').length,
      confirmed: defects.filter((d) => d.state === 'created').length,
      duplicates: defects.filter((d) => d.state === 'duplicate').length,
      critical: defects.filter((d) => d.severity === 'critical').length,
      high: defects.filter((d) => d.severity === 'high').length,
      items: defects,
    },
    regression: compareWithPrevious(results, pipeline.previous),
    gate: pipeline.gate || { status: pipeline.gateStatus || 'BLOCKED', rules: [], reasons: ['The quality gate was not evaluated.'], requiredActions: [] },
  };
  if (sections.regression?.coverageChange) sections.regression.coverageChange.after = totals.executionCoverage;

  sections.recommendations = recommendations(sections, pipeline);
  sections.assessment = assessment(sections, pipeline);
  return {
    format: PIPELINE_REPORT_FORMAT,
    version: PIPELINE_REPORT_VERSION,
    generatedAt,
    title: `QA pipeline ${pipeline.pipelineKey}: ${sections.build.branch} @ ${short(pipeline.headSha)}`,
    pipeline: { id: pipeline.id, pipelineKey: pipeline.pipelineKey, status: pipeline.status, errorMessage: pipeline.errorMessage || '' },
    links: { app: links.app || null, runUrl: pipeline.ci?.runUrl || null },
    sections,
  };
}

// Rule-based recommendations; AI failure analyses are quoted with their source.
function recommendations(s, pipeline) {
  const items = [];
  const add = (area, text, source = 'rules') => items.push({ area, text, source });
  if (s.changeImpact.uncertainFeatures.length) {
    add('Feature mapping', `${plural(s.changeImpact.uncertainFeatures.length, 'feature')} may be affected only through shared code (${s.changeImpact.uncertainFeatures.map((f) => f.featureKey).join(', ')}): confirm whether they need testing.`);
  }
  if (s.changeImpact.classification.primary !== 'documentation_only' && s.changeImpact.classification.primary !== 'test_only' && !s.changeImpact.modifiedFeatures.length) {
    add('Missing coverage', 'No catalog feature matches the changed files: this change is not covered by approved tests. Add a feature with acceptance criteria, approve its test cases and export the catalog.');
  }
  if (s.testCases.pendingApproval) add('Approvals', `${plural(s.testCases.pendingApproval, 'test case')} wait for a person to approve them; they did not run.`);
  const notAutomated = s.results.filter((r) => r.status === 'NOT_RUN').length;
  if (notAutomated) add('Automation', `${plural(notAutomated, 'test')} in scope did not run (see Detailed results for each reason).`);
  if (s.execution.blocked) add('Automation', `${plural(s.execution.blocked, 'test')} failed automation validation: generate their automation again in the dashboard and export the catalog.`);
  if (s.execution.infrastructureErrors) add('Infrastructure', 'Playwright could not run some tests: check the runner log and re-run before drawing conclusions.');
  for (const f of s.failures) {
    if (f.classification === 'flaky') add('Flaky tests', `${f.caseKey} looks flaky: ${f.hypothesis}`, f.source || 'ai');
    else if (f.classification === 'product_defect') add('Defect investigation', `${f.caseKey}: ${f.hypothesis}${f.recommendation ? ` ${f.recommendation}` : ''}`, f.source || 'ai');
    else if (f.classification === 'test_issue' || f.classification === 'test_data') add('Test maintenance', `${f.caseKey}: ${f.recommendation || f.hypothesis}`, f.source || 'ai');
  }
  if (s.regression?.newlyFailing.length) add('Regression risk', `Newly failing since ${s.regression.previous}: ${s.regression.newlyFailing.join(', ')}.`);
  if (s.changeImpact.changedFiles.deleted.length) add('Regression risk', `${plural(s.changeImpact.changedFiles.deleted.length, 'file')} deleted: check features that used them.`);
  if (['high', 'critical'].includes(s.changeImpact.risk.level) && pipeline.mode === 'impacted') {
    add('Additional tests', 'High-risk change tested with the impacted scope only: run the full regression (manual run, scope "full") before merging.');
  }
  return items;
}

function assessment(s, pipeline) {
  const e = s.execution;
  const tested = e.executed ? `${plural(e.executed, 'test')} executed (${e.passed} passed, ${e.failed} failed)` : 'No test executed';
  const notTested = [
    e.notRun ? `${e.notRun} not run` : null,
    e.blocked ? `${e.blocked} blocked` : null,
    e.skipped ? `${e.skipped} skipped` : null,
    s.testCases.pendingApproval ? `${s.testCases.pendingApproval} pending approval` : null,
    s.testCases.manual ? `${s.testCases.manual} manual only` : null,
  ].filter(Boolean);
  const risks = [];
  if (s.gate.status !== 'PASSED') risks.push(...s.gate.reasons);
  if (!s.changeImpact.modifiedFeatures.length && s.changeImpact.classification.primary !== 'documentation_only' && s.changeImpact.classification.primary !== 'test_only') risks.push('The change is not mapped to any tested feature.');
  if (s.testCases.agentApprovedRun) risks.push(`Fully automatic mode: ${plural(s.testCases.agentApprovedRun, 'executed test')} ${s.testCases.agentApprovedRun === 1 ? 'was' : 'were'} generated and approved by the agent, not reviewed by a person.`);
  if (e.infrastructureErrors) risks.push(`${e.infrastructureErrors} infrastructure error(s): those results are unknown.`);
  if (pipeline.errorMessage) risks.push(pipeline.errorMessage);
  let recommendation;
  if (s.gate.status === 'BLOCKED') recommendation = 'NOT READY: the pipeline could not produce a complete, trustworthy result. Fix the blocking problem and re-run.';
  else if (s.gate.status === 'FAILED') recommendation = 'NOT READY: the quality gate failed. See the reasons and required actions.';
  else if (!e.executed) recommendation = 'NO TEST EVIDENCE: the gate passed, but no test ran for this change. Review it manually.';
  else if (risks.length) recommendation = 'READY WITH RISKS: the gate passed; review the listed risks.';
  else recommendation = 'READY: the quality gate passed on executed tests.';
  return {
    whatChanged: `${s.changeImpact.classification.primaryLabel}: ${plural(s.changeImpact.changedFiles.total, 'changed file')}${s.changeImpact.modifiedFeatures.length ? `, affecting ${s.changeImpact.modifiedFeatures.map((f) => f.featureKey).join(', ')}` : ''}.`,
    whatWasTested: tested,
    passed: e.passed,
    failed: e.failed,
    notTested: notTested.length ? notTested.join(', ') : 'Everything in scope ran.',
    risks,
    recommendation,
    // Facts above come from git and Playwright; the recommendation is a fixed rule on the gate result.
    basis: 'Verified evidence: git diff and Playwright results. Classification of failures may come from AI or rules (marked per item).',
  };
}
