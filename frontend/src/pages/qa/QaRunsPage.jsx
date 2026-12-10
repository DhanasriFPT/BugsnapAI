// AI QA Agent → Test Runs: every run of generated tests, newest first.
import { Link } from 'react-router-dom';
import { fetchQaRuns } from '../../services/qaAgentApi.js';
import { useApiLoad } from '../../hooks/useApiLoad.js';
import StateMessage from '../../components/StateMessage.jsx';
import Icon from '../../components/Icon.jsx';
import { RUN_STATUS_LABELS, formatDuration, outcomeTone } from '../../components/qa/qaLabels.js';
import { formatDateTime } from '../../utils/format.js';

function QaRunsPage() {
  const { load, reload } = useApiLoad((signal) => fetchQaRuns(signal), []);
  const runs = load.data ?? [];
  return (
    <div className="qa-page">
      <header className="page-header page-header-row">
        <div>
          <h1>Test Runs</h1>
          <p className="page-subtitle">Every run of the generated Playwright tests against the isolated QA instance, with real results.</p>
        </div>
        <Link to="/qa-agent/automation" className="btn btn-primary">
          <Icon name="arrowRight" size={16} /> Start a run
        </Link>
      </header>

      <section className="panel" aria-labelledby="qa-runs-heading">
        <div className="panel-header">
          <h2 id="qa-runs-heading">
            Runs {load.status === 'ready' && <span className="panel-count">{runs.length}</span>}
          </h2>
          <button type="button" className="btn btn-small btn-secondary" onClick={reload}>
            Refresh
          </button>
        </div>
        {load.status === 'loading' && !load.data && <StateMessage type="loading" title="Loading runs…" />}
        {load.status === 'error' && (
          <StateMessage type="error" title="Could not load runs" action={<button type="button" className="btn btn-secondary" onClick={reload}>Try again</button>}>
            {load.error.message}
          </StateMessage>
        )}
        {load.data && runs.length === 0 && (
          <StateMessage type="empty" title="No runs yet">
            Generate automation for approved test cases, then run them from the Automation page.
          </StateMessage>
        )}
        {runs.length > 0 && (
          <div className="table-scroll">
            <table className="captures-table qa-table" data-testid="runs-table">
              <caption className="visually-hidden">Test runs, newest first</caption>
              <thead>
                <tr>
                  <th scope="col">Run</th>
                  <th scope="col">Status</th>
                  <th scope="col">Results</th>
                  <th scope="col">Duration</th>
                  <th scope="col">Executed by</th>
                  <th scope="col" className="col-captured">Started</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((run) => (
                  <tr key={run.id}>
                    <td>
                      <Link to={`/qa-agent/runs/${run.id}`} className="cell-title">
                        {run.runKey}
                      </Link>
                    </td>
                    <td>
                      <span className={`pill ${outcomeTone(run.status)}`}>{RUN_STATUS_LABELS[run.status]}</span>
                    </td>
                    <td className="cell-muted">
                      {run.totals.passed} passed · {run.totals.failed} failed
                      {run.totals.errors > 0 && ` · ${run.totals.errors} errors`} · {run.totals.total} total
                    </td>
                    <td className="cell-muted">{formatDuration(run.durationMs)}</td>
                    <td className="cell-muted">{run.executedBy || '—'}</td>
                    <td className="cell-muted col-captured">{formatDateTime(run.startedAt || run.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

export default QaRunsPage;
