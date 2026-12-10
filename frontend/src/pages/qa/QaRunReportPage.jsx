// AI QA Agent → Execution report of one run: built from the run's recorded results only, with
// downloads (PDF, Excel, HTML, JSON) and the comparison with the previous run of the same tests.
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { downloadQaRunReport, fetchQaRunReport } from '../../services/qaAgentApi.js';
import { useApiLoad } from '../../hooks/useApiLoad.js';
import Icon from '../../components/Icon.jsx';
import StateMessage from '../../components/StateMessage.jsx';
import RunComparison from '../../components/qa/RunComparison.jsx';
import { CLASSIFICATION_LABELS, formatDuration } from '../../components/qa/qaLabels.js';
import { formatDateTime } from '../../utils/format.js';

const pct = (value) => (value === null || value === undefined ? 'N/A' : `${value}%`);
const FORMATS = [
  ['pdf', 'PDF'],
  ['xlsx', 'Excel'],
  ['html', 'HTML'],
  ['json', 'JSON'],
];
const VERDICT_TONE = { Passed: 'pill-good', 'Passed with risks': 'pill-warn', 'Not ready': 'pill-bad', Inconclusive: 'pill-warn', 'In progress': '' };

function buildText(build) {
  if (!build?.commitSha && !build?.version) return 'Not recorded';
  const details = [build.branch, build.uncommittedChanges ? `${build.uncommittedChanges} uncommitted change(s)` : null].filter(Boolean).join(', ');
  return `${build.version ? `v${build.version}` : ''}${build.commitSha ? ` · ${build.commitSha.slice(0, 7)}` : ''}${details ? ` (${details})` : ''}`;
}

function CaseTable({ rows, testId }) {
  if (rows.length === 0) return <p className="muted qa-small">None.</p>;
  return (
    <div className="table-scroll">
      <table className="captures-table qa-table" data-testid={testId}>
        <thead>
          <tr>
            <th scope="col">Test case</th>
            <th scope="col">Feature · type · priority</th>
            <th scope="col">Expected result</th>
            <th scope="col">Actual result</th>
            <th scope="col">Duration</th>
            <th scope="col">Evidence</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.resultId}>
              <td>
                {r.testCaseId ? <Link to={`/qa-agent/test-cases/${r.testCaseId}`}>{r.caseKey}</Link> : r.caseKey}
                <div className="cell-muted">{r.title}</div>
              </td>
              <td className="cell-muted">
                {r.featureKey} · {r.testType.replace(/_/g, ' ')} · {r.priority || 'N/A'}
              </td>
              <td>{r.expectedResult || '—'}</td>
              <td>
                {r.actualResult}
                {r.analysis && <div className="cell-muted">AI: {CLASSIFICATION_LABELS[r.analysis.classification]} ({r.analysis.confidence})</div>}
              </td>
              <td className="cell-muted">{formatDuration(r.durationMs)}</td>
              <td className="cell-muted">
                {r.screenshotUrl ? <a href={r.screenshotUrl}>Screenshot</a> : '—'}
                <div>Trace: not recorded</div>
                {r.bug && (
                  <div>
                    <Link to={`/captures/${r.bug.captureId}`}>Bug</Link> ({r.bug.severity || 'not assessed'})
                  </div>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function QaRunReportPage() {
  const { id } = useParams();
  const { load, reload } = useApiLoad((signal) => fetchQaRunReport(id, signal), [id]);
  const [download, setDownload] = useState({ busy: '', message: '', error: '' });

  const backLink = (
    <Link to={`/qa-agent/runs/${id}`} className="back-link">
      <Icon name="arrowLeft" size={16} /> Back to the run
    </Link>
  );
  if (load.status === 'loading' && !load.data) {
    return (
      <div className="details qa-page">
        {backLink}
        <StateMessage type="loading" title="Building the report…" />
      </div>
    );
  }
  if (load.status === 'error') {
    return (
      <div className="details qa-page">
        {backLink}
        <StateMessage type="error" title="Could not load the report" action={<button type="button" className="btn btn-secondary" onClick={reload}>Try again</button>}>
          {load.error.message}
        </StateMessage>
      </div>
    );
  }

  const { report, comparison } = load.data;
  const { header: h, summary: s, coverage } = report;
  const finished = h.status !== 'queued' && h.status !== 'starting' && h.status !== 'running';
  const byBucket = (bucket) => report.testCases.filter((r) => r.bucket === bucket);

  async function save(format) {
    setDownload({ busy: format, message: '', error: '' });
    try {
      const { fileName } = await downloadQaRunReport(id, format);
      setDownload({ busy: '', message: `Downloaded ${fileName}.`, error: '' });
    } catch (error) {
      setDownload({ busy: '', message: '', error: error.message });
    }
  }

  return (
    <div className="details qa-page">
      {backLink}
      <header className="bug-header">
        <div className="bug-header-meta">
          <span className="cell-id">{h.executionId}</span>
          <span className={`pill ${VERDICT_TONE[report.assessment.verdict] || ''}`} data-testid="report-verdict">
            {report.assessment.verdict}
          </span>
        </div>
        <h1 className="details-title">Execution report: {h.testSuite || h.executionId}</h1>
        <p className="details-reported">
          {h.executedBy ? `Executed by ${h.executedBy}` : 'Executed by: not recorded'} · {formatDateTime(h.executionDate)} · {formatDuration(h.durationMs)}
        </p>
        <div className="qa-download-row" data-testid="report-downloads">
          {FORMATS.map(([format, label]) => (
            <button key={format} type="button" className="btn btn-small btn-secondary" onClick={() => save(format)} disabled={!finished || Boolean(download.busy)}>
              <Icon name="download" size={14} /> {download.busy === format ? 'Preparing…' : label}
            </button>
          ))}
        </div>
        {!finished && <p className="notice notice-info">Downloads are available when the run has finished.</p>}
        {download.message && <p className="notice notice-success" role="status">{download.message}</p>}
        {download.error && <p className="notice notice-error" role="alert">{download.error}</p>}
      </header>

      <section className="details-card qa-card" aria-labelledby="r-summary">
        <h2 id="r-summary" className="qa-card-title">Executive summary</h2>
        <p data-testid="report-summary">{report.executiveSummary}</p>
        <dl className="meta-list">
          <dt>Features</dt>
          <dd>{h.features.join(', ') || 'Not recorded'}</dd>
          <dt>Build</dt>
          <dd data-testid="report-build">{buildText(h.build)}</dd>
          <dt>Environment</dt>
          <dd>
            {h.environment} · {h.browser}
          </dd>
        </dl>
      </section>

      <section className="stats-grid qa-run-stats" aria-label="Execution summary" data-testid="report-stats">
        {[
          ['Total', s.total],
          ['Passed', s.passed],
          ['Failed', s.failed],
          ['Skipped', s.skipped],
          ['Blocked', s.blocked],
          ['Not run', s.notRun],
          ['Pass %', pct(s.passPercentage)],
          ['Fail %', pct(s.failPercentage)],
          ['Execution coverage', pct(s.executionCoverage)],
          ['Automation coverage', pct(coverage.automation?.percentage)],
          ['Requirement coverage', pct(coverage.requirements?.percentage)],
          ['Infrastructure errors', s.infrastructureErrors],
        ].map(([label, value]) => (
          <div key={label} className="stat-card">
            <p className="stat-label">{label}</p>
            <p className="stat-value">{value}</p>
          </div>
        ))}
      </section>
      <p className="muted qa-small">
        Executed = Passed + Failed ({s.executed}). Pass % and Fail % are of executed tests; execution coverage is executed of total. N/A when there is nothing to divide by.
        Blocked is always 0: the agent does not start test cases that are not ready.
      </p>

      {coverage.requirements?.untested.length > 0 && (
        <section className="details-card qa-card" aria-labelledby="r-untested">
          <h2 id="r-untested" className="qa-card-title">Acceptance criteria not tested</h2>
          <ul className="qa-evidence-list">
            {coverage.requirements.untested.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </section>
      )}

      {[
        ['Failed test cases', 'failed'],
        ['Not run', 'notRun'],
        ['Skipped test cases', 'skipped'],
        ['Passed test cases', 'passed'],
      ].map(([title, bucket]) => (
        <section key={bucket} className="details-card qa-card" aria-label={title}>
          <h2 className="qa-card-title">
            {title} <span className="panel-count">{byBucket(bucket).length}</span>
          </h2>
          <CaseTable rows={byBucket(bucket)} testId={`report-${bucket}`} />
        </section>
      ))}

      <section className="details-card qa-card" aria-labelledby="r-defects">
        <h2 id="r-defects" className="qa-card-title">
          Defects <span className="panel-count">{report.defects.count}</span>
        </h2>
        {report.defects.items.length === 0 ? (
          <p className="muted qa-small">No bugs were created from this run.</p>
        ) : (
          <ul className="qa-evidence-list" data-testid="report-defects">
            {report.defects.items.map((bug) => (
              <li key={bug.captureId}>
                <Link to={`/captures/${bug.captureId}`}>{bug.title}</Link> — {bug.caseKeys.join(', ')} · severity {bug.severity || 'not assessed'} · {bug.status}
              </li>
            ))}
          </ul>
        )}
        <p className="muted qa-small">
          Severity: critical {report.defects.severityDistribution.critical} · high {report.defects.severityDistribution.high} · medium {report.defects.severityDistribution.medium} · low{' '}
          {report.defects.severityDistribution.low} · not assessed {report.defects.severityDistribution.notAssessed}
        </p>
      </section>

      <section className="details-card qa-card" aria-labelledby="r-risks">
        <h2 id="r-risks" className="qa-card-title">Risks, recommendations and assessment</h2>
        <h3 className="qa-subtitle">Risks and limitations</h3>
        <ul className="qa-evidence-list" data-testid="report-risks">
          {[...report.risks, ...report.limitations].map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
        <h3 className="qa-subtitle">Recommendations</h3>
        <ul className="qa-evidence-list" data-testid="report-recommendations">
          {report.recommendations.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
        <h3 className="qa-subtitle">Final QA assessment</h3>
        <p>
          <span className="qa-verdict">{report.assessment.verdict}</span> — {report.assessment.reason}
        </p>
      </section>

      <section className="details-card qa-card" aria-labelledby="r-compare">
        <h2 id="r-compare" className="qa-card-title">Compared with the previous run</h2>
        {comparison ? (
          <RunComparison comparison={comparison} />
        ) : (
          <p className="muted" data-testid="no-comparison">
            {finished ? 'No earlier finished run of the same test cases.' : 'Available when the run has finished.'}
          </p>
        )}
      </section>
    </div>
  );
}

export default QaRunReportPage;
