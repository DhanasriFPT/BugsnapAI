// AI QA Agent, phase 5: current build vs previous build — what changed between two runs.
// Works on two execution reports (buildExecutionReport), matching results by test case.

const executed = (row) => row.bucket === 'passed' || row.bucket === 'failed';
const brief = (row) => ({ caseKey: row.caseKey, title: row.title, testCaseId: row.testCaseId, failureReason: row.failureReason });
const delta = (now, before) => (now === null || before === null || now === undefined || before === undefined ? null : Math.round((now - before) * 10) / 10);

/**
 * @param {object} current  report of the newer run
 * @param {object} previous report of the older run
 */
export function compareRuns(current, previous) {
  const before = new Map(previous.testCases.filter((r) => r.testCaseId).map((r) => [r.testCaseId, r]));
  const now = new Map(current.testCases.filter((r) => r.testCaseId).map((r) => [r.testCaseId, r]));

  const newlyFailing = [];
  const fixed = [];
  const persistent = [];
  const regressions = [];
  const changedTests = [];
  for (const [id, row] of now) {
    const old = before.get(id);
    if (!old) continue;
    if (old.testCaseVersion !== row.testCaseVersion) changedTests.push({ ...brief(row), from: old.testCaseVersion, to: row.testCaseVersion });
    if (row.bucket === 'failed' && old.bucket === 'passed') {
      newlyFailing.push(brief(row));
      // Same test, same version: the application changed, not the test.
      if (old.testCaseVersion === row.testCaseVersion) regressions.push(brief(row));
    } else if (row.bucket === 'passed' && old.bucket === 'failed') fixed.push(brief(row));
    else if (row.bucket === 'failed' && old.bucket === 'failed') persistent.push(brief(row));
  }
  const added = [...now.values()].filter((row) => !before.has(row.testCaseId)).map(brief);
  const removed = [...before.values()].filter((row) => !now.has(row.testCaseId)).map(brief);
  const notExecutedNow = [...now.values()].filter((row) => !executed(row) && before.has(row.testCaseId) && executed(before.get(row.testCaseId))).map(brief);

  const oldBugs = new Set(previous.defects.items.map((bug) => bug.captureId));
  const newDefects = current.defects.items.filter((bug) => !oldBugs.has(bug.captureId));

  const coverage = (report) => ({
    execution: report.summary.executionCoverage,
    pass: report.summary.passPercentage,
    requirements: report.coverage.requirements?.percentage ?? null,
    automation: report.coverage.automation?.percentage ?? null,
  });
  const c = coverage(current);
  const p = coverage(previous);

  return {
    current: { runId: current.header.runId, executionId: current.header.executionId, build: current.header.build, date: current.header.executionDate, summary: current.summary },
    previous: { runId: previous.header.runId, executionId: previous.header.executionId, build: previous.header.build, date: previous.header.executionDate, summary: previous.summary },
    sameBuild: Boolean(current.header.build.commitSha && current.header.build.commitSha === previous.header.build.commitSha),
    newlyFailing,
    fixed,
    persistent,
    regressions,
    newDefects,
    added,
    removed,
    notExecutedNow,
    changedTests,
    coverage: {
      current: c,
      previous: p,
      change: { execution: delta(c.execution, p.execution), pass: delta(c.pass, p.pass), requirements: delta(c.requirements, p.requirements), automation: delta(c.automation, p.automation) },
    },
  };
}
