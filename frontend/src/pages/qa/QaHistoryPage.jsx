// AI QA Agent → Execution History (and Execution Reports): every run ever made, never changed after it
// finished, with its build. Pick two runs to compare them (current build vs previous build).
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { downloadQaRunReport, fetchQaFeatures, fetchQaHistory, fetchQaRunComparison } from '../../services/qaAgentApi.js';
import { useApiLoad } from '../../hooks/useApiLoad.js';
import StateMessage from '../../components/StateMessage.jsx';
import RunComparison from '../../components/qa/RunComparison.jsx';
import { RUN_STATUS_LABELS, formatDuration, outcomeTone } from '../../components/qa/qaLabels.js';
import { formatDateTime } from '../../utils/format.js';

const ACTIVE = ['queued', 'starting', 'running'];
const pct = (value) => (value === null || value === undefined ? 'N/A' : `${value}%`);
const shortBuild = (build) => (build?.commitSha ? `${build.version ? `v${build.version} · ` : ''}${build.commitSha.slice(0, 7)}${build.uncommittedChanges ? ' *' : ''}` : 'Not recorded');

/** @param {{ mode: 'history' | 'reports' }} props */
function QaHistoryPage({ mode = 'history' }) {
  const [params, setParams] = useSearchParams();
  const featureId = params.get('featureId') || '';
  const { load, reload } = useApiLoad((signal) => fetchQaHistory(featureId, signal), [featureId]);
  const features = useApiLoad((signal) => fetchQaFeatures(signal), []).load.data || [];
  const [selected, setSelected] = useState([]);
  const [compare, setCompare] = useState({ busy: false, data: null, error: '' });
  const [download, setDownload] = useState({ busy: '', error: '' });
  const runs = load.data ?? [];
  const isReports = mode === 'reports';
  const shown = isReports ? runs.filter((r) => !ACTIVE.includes(r.status)) : runs;

  function toggle(id) {
    setCompare({ busy: false, data: null, error: '' });
    setSelected((current) => (current.includes(id) ? current.filter((x) => x !== id) : [...current, id].slice(-2)));
  }

  async function runCompare() {
    setCompare({ busy: true, data: null, error: '' });
    try {
      setCompare({ busy: false, data: await fetchQaRunComparison(selected[0], selected[1]), error: '' });
    } catch (error) {
      setCompare({ busy: false, data: null, error: error.message });
    }
  }

  async function save(id, format) {
    setDownload({ busy: `${id}:${format}`, error: '' });
    try {
      await downloadQaRunReport(id, format);
      setDownload({ busy: '', error: '' });
    } catch (error) {
      setDownload({ busy: '', error: error.message });
    }
  }

  return (
    <div className="qa-page">
      <header className="page-header">
        <h1>{isReports ? 'Execution Reports' : 'Execution History'}</h1>
        <p className="page-subtitle">
          {isReports
            ? 'The test execution report of every finished run, built from its recorded results. Download as PDF, Excel, HTML or JSON.'
            : 'Every run with its build and results. Results are never changed after a run finishes. Select two runs to compare them.'}
        </p>
      </header>

      <section className="panel" aria-labelledby="qa-history-heading">
        <div className="panel-header">
          <h2 id="qa-history-heading">
            Runs {load.status === 'ready' && <span className="panel-count">{shown.length}</span>}
          </h2>
          <label className="qa-inline-field">
            <span className="visually-hidden">Feature</span>
            <select className="select" value={featureId} onChange={(e) => setParams(e.target.value ? { featureId: e.target.value } : {})} aria-label="Filter by feature">
              <option value="">All features</option>
              {features.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.featureKey} {f.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        {load.status === 'loading' && !load.data && <StateMessage type="loading" title="Loading runs…" />}
        {load.status === 'error' && (
          <StateMessage type="error" title="Could not load the history" action={<button type="button" className="btn btn-secondary" onClick={reload}>Try again</button>}>
            {load.error.message}
          </StateMessage>
        )}
        {load.data && shown.length === 0 && (
          <StateMessage type="empty" title="No runs yet">
            Run automated test cases from the Automation page; their results appear here.
          </StateMessage>
        )}
        {download.error && <p className="notice notice-error" role="alert">{download.error}</p>}
        {shown.length > 0 && (
          <div className="table-scroll">
            <table className="captures-table qa-table" data-testid="history-table">
              <caption className="visually-hidden">Runs, newest first</caption>
              <thead>
                <tr>
                  {!isReports && <th scope="col"><span className="visually-hidden">Compare</span></th>}
                  <th scope="col">Run</th>
                  <th scope="col">Test suite</th>
                  <th scope="col">Build</th>
                  <th scope="col">Status</th>
                  <th scope="col">Results</th>
                  <th scope="col">Pass %</th>
                  <th scope="col">Duration</th>
                  <th scope="col" className="col-captured">Date</th>
                  <th scope="col">Report</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((run) => (
                  <tr key={run.id}>
                    {!isReports && (
                      <td>
                        <input
                          type="checkbox"
                          checked={selected.includes(run.id)}
                          onChange={() => toggle(run.id)}
                          disabled={ACTIVE.includes(run.status)}
                          aria-label={`Compare ${run.runKey}`}
                        />
                      </td>
                    )}
                    <td>
                      <Link to={`/qa-agent/runs/${run.id}`} className="cell-title">
                        {run.runKey}
                      </Link>
                    </td>
                    <td className="cell-muted">{run.testSuite || '—'}</td>
                    <td className="cell-muted" title={run.build?.commitSha || ''}>
                      {shortBuild(run.build)}
                    </td>
                    <td>
                      <span className={`pill ${outcomeTone(run.status)}`}>{RUN_STATUS_LABELS[run.status]}</span>
                    </td>
                    <td className="cell-muted">
                      {run.summary.passed} passed · {run.summary.failed} failed · {run.summary.notRun} not run · {run.summary.total} total
                    </td>
                    <td>{pct(run.summary.passPercentage)}</td>
                    <td className="cell-muted">{formatDuration(run.durationMs)}</td>
                    <td className="cell-muted col-captured">{formatDateTime(run.createdAt)}</td>
                    <td>
                      {ACTIVE.includes(run.status) ? (
                        <span className="muted">Running</span>
                      ) : (
                        <span className="qa-download-row">
                          <Link to={`/qa-agent/runs/${run.id}/report`}>View</Link>
                          {isReports && (
                            <>
                              <button type="button" className="btn btn-small btn-secondary" onClick={() => save(run.id, 'pdf')} disabled={Boolean(download.busy)}>
                                PDF
                              </button>
                              <button type="button" className="btn btn-small btn-secondary" onClick={() => save(run.id, 'xlsx')} disabled={Boolean(download.busy)}>
                                Excel
                              </button>
                            </>
                          )}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {!isReports && <p className="muted qa-small">* the build had uncommitted changes.</p>}
      </section>

      {!isReports && (
        <section className="panel" aria-labelledby="qa-compare-heading">
          <div className="panel-header">
            <h2 id="qa-compare-heading">Compare builds</h2>
            <button type="button" className="btn btn-primary btn-small" onClick={runCompare} disabled={selected.length !== 2 || compare.busy}>
              {compare.busy ? 'Comparing…' : 'Compare selected runs'}
            </button>
          </div>
          {selected.length !== 2 && !compare.data && <p className="muted">Select two finished runs above. The newer run is compared with the older one.</p>}
          {compare.error && <p className="notice notice-error" role="alert">{compare.error}</p>}
          {compare.data && <RunComparison comparison={compare.data} />}
        </section>
      )}
    </div>
  );
}

export default QaHistoryPage;
