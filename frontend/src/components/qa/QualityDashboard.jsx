// QA dashboard: widgets and charts from GET /api/qa-agent/dashboard. Test counts are each automated
// test case's LATEST result; trends and builds come from finished runs. Nothing is estimated.
import { Link } from 'react-router-dom';
import { fetchQaDashboard } from '../../services/qaAgentApi.js';
import { useApiLoad } from '../../hooks/useApiLoad.js';
import StatCard from '../StatCard.jsx';
import StateMessage from '../StateMessage.jsx';
import { BarList, StackedBar, StackedColumns } from './QaCharts.jsx';

const pct = (value) => (value === null || value === undefined ? 'N/A' : `${value}%`);

export default function QualityDashboard() {
  const { load, reload } = useApiLoad((signal) => fetchQaDashboard(signal), []);
  if (load.status === 'error') {
    return (
      <StateMessage type="error" title="Could not load the quality dashboard" action={<button type="button" className="btn btn-secondary" onClick={reload}>Try again</button>}>
        {load.error.message}
      </StateMessage>
    );
  }
  const data = load.data;
  const w = data?.widgets;
  const value = (pick) => (w ? pick(w) : '—');
  const c = data?.charts;

  return (
    <section aria-labelledby="qa-quality-heading" data-testid="quality-dashboard">
      <div className="panel-header qa-section-header">
        <h2 id="qa-quality-heading">Quality dashboard</h2>
        <span className="qa-download-row">
          <Link to="/qa-agent/reports">Execution reports</Link>
          <Link to="/qa-agent/history">Execution history</Link>
        </span>
      </div>
      <p className="muted qa-small">Test results are the latest result of each automated test case.</p>

      <section className="stats-grid" aria-label="Quality statistics">
        <StatCard label="Features Tested" value={value((x) => x.featuresTested)} hint={w ? `of ${w.features} features` : ''} icon="code" tone="total" testId="qa-dash-features-tested" />
        <StatCard label="Test Cases" value={value((x) => x.testCases)} hint={w ? `${w.approvedTestCases} approved` : ''} icon="list" tone="total" testId="qa-dash-test-cases" />
        <StatCard label="Automated" value={value((x) => x.automatedTestCases)} hint="Current validated scripts" icon="code" tone="analyzed" testId="qa-dash-automated" />
        <StatCard label="Manual" value={value((x) => x.manualTestCases)} hint="Manual only" icon="edit" tone="pending" testId="qa-dash-manual" />
      </section>
      <section className="stats-grid" aria-label="Latest test results">
        <StatCard label="Passed Tests" value={value((x) => x.passed)} hint="Latest result" icon="checkCircle" tone="approved" testId="qa-dash-passed" />
        <StatCard label="Failed Tests" value={value((x) => x.failed)} hint="Latest result" icon="alert" tone="draft" testId="qa-dash-failed" />
        <StatCard label="Skipped Tests" value={value((x) => x.skipped)} hint={w ? `${w.notRun} not run · ${w.blocked} blocked` : ''} icon="list" tone="pending" testId="qa-dash-skipped" />
        <StatCard label="Pass Rate" value={value((x) => pct(x.passPercentage))} hint="Passed / (passed + failed)" icon="checkCircle" tone="approved" testId="qa-dash-pass-rate" />
      </section>
      <section className="stats-grid" aria-label="Coverage and defects">
        <StatCard label="Automation Coverage" value={value((x) => pct(x.automationCoverage))} hint="Automated / approved" icon="code" tone="analyzed" testId="qa-dash-automation-coverage" />
        <StatCard label="Active Defects" value={value((x) => x.activeDefects)} hint="Bugs from QA failures" icon="bug" tone="draft" to="/bugs" testId="qa-dash-active-defects" />
        <StatCard label="Critical Defects" value={value((x) => x.criticalDefects)} hint="Severity critical" icon="alert" tone="draft" testId="qa-dash-critical-defects" />
        <StatCard label="Test Runs" value={value((x) => x.runs)} hint="All runs" icon="list" tone="total" to="/qa-agent/history" testId="qa-dash-runs" />
      </section>

      {c && (
        <div className="viz-grid">
          <StackedColumns
            title="Test execution trend (last 20 finished runs)"
            series={['Passed', 'Failed', 'Skipped or not run']}
            columns={c.trend.map((run) => ({
              label: run.runKey,
              values: [run.passed, run.failed, run.skipped + run.notRun],
              details: [{ label: 'Pass %', value: pct(run.passPercentage) }],
            }))}
            testId="chart-trend"
          />
          <BarList
            title="Pass / fail distribution (latest results)"
            rows={[
              { label: 'Passed', value: c.passFail.passed },
              { label: 'Failed', value: c.passFail.failed },
              { label: 'Skipped', value: c.passFail.skipped },
              { label: 'Not run', value: c.passFail.notRun },
              { label: 'Never run', value: c.passFail.neverRun },
            ]}
            testId="chart-pass-fail"
          />
          <StackedBar
            title="Automation coverage (approved test cases)"
            parts={[
              { label: 'Automated', value: c.automationCoverage.automated },
              { label: 'Manual only', value: c.automationCoverage.manual },
              { label: 'Not automated yet', value: c.automationCoverage.notAutomated },
            ]}
            testId="chart-automation"
          />
          <BarList
            title="Feature-wise automation coverage"
            unit="%"
            max={100}
            rows={c.featureCoverage.map((f) => ({
              label: `${f.featureKey} ${f.name}`,
              value: f.automationCoverage ?? 0,
              display: pct(f.automationCoverage),
              details: [
                { label: 'Automated', value: `${f.automated} of ${f.approved}` },
                { label: 'Executed', value: String(f.executed) },
                { label: 'Passing', value: String(f.passing) },
              ],
            }))}
            empty="No feature has approved test cases yet."
            testId="chart-features"
          />
          <BarList
            title="Defect severity distribution"
            rows={[
              { label: 'Critical', value: c.defectSeverity.critical },
              { label: 'High', value: c.defectSeverity.high },
              { label: 'Medium', value: c.defectSeverity.medium },
              { label: 'Low', value: c.defectSeverity.low },
              { label: 'Not assessed yet', value: c.defectSeverity.notAssessed },
            ]}
            testId="chart-severity"
          />
          <BarList
            title="Build comparison (pass % of each build's latest run)"
            unit="%"
            max={100}
            rows={c.builds.map((b) => ({
              label: `${b.version ? `v${b.version} · ` : ''}${b.commitSha.slice(0, 7)}${b.uncommittedChanges ? ' *' : ''}`,
              value: b.summary.passPercentage ?? 0,
              display: pct(b.summary.passPercentage),
              details: [
                { label: 'Latest run', value: b.latestRun },
                { label: 'Runs', value: String(b.runs) },
                { label: 'Passed / failed', value: `${b.summary.passed} / ${b.summary.failed}` },
              ],
            }))}
            empty="No finished run has a recorded build yet."
            testId="chart-builds"
          />
        </div>
      )}
    </section>
  );
}
