// AI QA Agent → one test run: live progress while it runs, then each test case's real result,
// the step that failed, Playwright's error and the masked failure screenshot. Phase 4: what the
// browser recorded, AI failure analysis, creating a BugSnap bug and re-running the failed tests.
import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { cancelQaRun, fetchQaRun, qaArtifactUrl, startQaRun } from '../../services/qaAgentApi.js';
import FailureAnalysis, { RecordedEvidence } from '../../components/qa/FailureAnalysis.jsx';
import { useApiLoad } from '../../hooks/useApiLoad.js';
import Icon from '../../components/Icon.jsx';
import StateMessage from '../../components/StateMessage.jsx';
import { ACTIVE_RUN_STATUSES, RESULT_STATUS_LABELS, RUN_STATUS_LABELS, formatDuration, outcomeTone } from '../../components/qa/qaLabels.js';
import { formatDateTime } from '../../utils/format.js';

const POLL_MS = 1500;
const EXECUTED_BY_KEY = 'bugsnap.qaAgent.executedBy';
const FAILED = ['failed', 'timed_out', 'error'];

const PROGRESS_LABELS = { running: 'Running', passed: 'Passed', failed: 'Failed', timed_out: 'Timed out', skipped: 'Skipped', error: 'Error' };

/** Test-by-test state while Playwright runs (from the run's progress file). */
export function LiveProgress({ progress }) {
  const entries = Object.entries(progress.tests);
  const finished = entries.filter(([, t]) => t.state !== 'running').length;
  return (
    <section className="details-card qa-card" aria-label="Live progress" data-testid="live-progress">
      <h2 className="qa-card-title">
        Live progress{' '}
        <span className="panel-count">
          {finished} of {progress.total ?? '?'} finished
        </span>
      </h2>
      {entries.length === 0 ? (
        <p className="muted">Playwright is starting…</p>
      ) : (
        <ul className="qa-evidence-list">
          {entries.map(([caseKey, t]) => (
            <li key={caseKey}>
              <span className={`pill ${outcomeTone(t.state === 'running' ? 'running' : t.state)}`}>{PROGRESS_LABELS[t.state] || t.state}</span> {caseKey}
              {t.durationMs != null && <span className="muted qa-small"> · {formatDuration(t.durationMs)}</span>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function ResultCard({ runId, result, finished, onChange }) {
  const [open, setOpen] = useState(result.status !== 'passed');
  return (
    <li className="qa-result" data-testid="run-result">
      <div className="qa-result-head">
        <span className={`pill ${outcomeTone(result.status)}`} data-testid="result-status">
          {RESULT_STATUS_LABELS[result.status]}
        </span>
        {result.testCaseId ? (
          <Link to={`/qa-agent/test-cases/${result.testCaseId}`} className="cell-title">
            {result.caseKey}: {result.title}
          </Link>
        ) : (
          <span className="cell-title">
            {result.caseKey}: {result.title} <span className="muted">(deleted)</span>
          </span>
        )}
        <span className="muted qa-small">
          {formatDuration(result.durationMs)} · test case version {result.testCaseVersion}
        </span>
        <button type="button" className="btn btn-small btn-secondary qa-result-toggle" onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? 'Hide details' : 'Details'}
        </button>
      </div>
      {result.failedStep && (
        <p className="qa-failed-step" data-testid="failed-step">
          Failed at step {result.failedStep}: {result.failedStepTitle}
        </p>
      )}
      {open && (
        <div className="qa-result-body">
          {result.steps.length > 0 && (
            <ol className="qa-steps qa-run-steps">
              {result.steps.map((step, i) => (
                <li key={i} className={step.error ? 'qa-step-failed' : undefined}>
                  {step.title.replace(/^\d+\. /, '')} <span className="muted qa-small">{formatDuration(step.durationMs)}</span>
                </li>
              ))}
            </ol>
          )}
          {result.errorMessage && (
            <pre className="qa-code qa-error" data-testid="result-error">
              {result.errorMessage}
            </pre>
          )}
          {result.artifacts.filter((artifact) => artifact.name === 'trace').map((artifact) => (
            <p key={artifact.url} className="qa-small" data-testid="result-trace">
              <a href={qaArtifactUrl(artifact.url)} download>
                Download Playwright trace (.zip)
              </a>{' '}
              <span className="muted">
                — open with <code>npx playwright show-trace</code> or trace.playwright.dev. Not masked: it shows the QA instance's test data.
              </span>
            </p>
          ))}
          {result.artifacts.filter((artifact) => artifact.name === 'screenshot').map((artifact) => (
            <figure key={artifact.url} className="qa-screenshot">
              <img src={qaArtifactUrl(artifact.url)} alt={`Screenshot when ${result.caseKey} failed`} loading="lazy" />
              <figcaption className="muted qa-small">Page at the moment of failure. Password and sensitive fields are masked.</figcaption>
            </figure>
          ))}
          <RecordedEvidence result={result} />
        </div>
      )}
      {finished && FAILED.includes(result.status) && <FailureAnalysis runId={runId} result={result} onChange={onChange} />}
    </li>
  );
}

function QaRunDetailPage() {
  const { id } = useParams();
  const { load, reload, setData } = useApiLoad((signal) => fetchQaRun(id, signal), [id]);
  const run = load.data;
  const [cancel, setCancel] = useState({ busy: false, error: '' });
  const [rerun, setRerun] = useState({ busy: false, error: '', needApproval: [] });
  const navigate = useNavigate();
  const active = run && ACTIVE_RUN_STATUSES.includes(run.status);

  // Poll while the run is in progress.
  useEffect(() => {
    if (!active) return undefined;
    const timer = setTimeout(() => {
      fetchQaRun(id).then(setData, () => {});
    }, POLL_MS);
    return () => clearTimeout(timer);
  }, [active, id, run, setData]);

  const backLink = (
    <Link to="/qa-agent/runs" className="back-link">
      <Icon name="arrowLeft" size={16} /> Back to Test Runs
    </Link>
  );

  if (load.status === 'loading' && !run) {
    return (
      <div className="details qa-page">
        {backLink}
        <StateMessage type="loading" title="Loading run…" />
      </div>
    );
  }
  if (load.status === 'error' && !run) {
    const notFound = load.error.status === 404 || load.error.status === 400;
    return (
      <div className="details qa-page">
        {backLink}
        <StateMessage type="error" title={notFound ? 'Run not found' : 'Could not load the run'} action={!notFound && <button type="button" className="btn btn-secondary" onClick={reload}>Try again</button>}>
          {load.error.message}
        </StateMessage>
      </div>
    );
  }

  async function cancelRun() {
    setCancel({ busy: true, error: '' });
    try {
      setData(await cancelQaRun(id));
      setCancel({ busy: false, error: '' });
    } catch (error) {
      setCancel({ busy: false, error: error.message });
    }
  }

  const failedResults = run.results.filter((r) => FAILED.includes(r.status) && r.testCaseId);

  async function rerunFailed(approveDestructive = []) {
    setRerun({ busy: true, error: '', needApproval: [] });
    try {
      const started = await startQaRun({
        testCaseIds: [...new Set(failedResults.map((r) => r.testCaseId))],
        approveDestructive,
        executedBy: localStorage.getItem(EXECUTED_BY_KEY) || '',
      });
      navigate(`/qa-agent/runs/${started.id}`);
    } catch (error) {
      if (error.code === 'DESTRUCTIVE_NOT_APPROVED') {
        const keys = (error.details || []).map((d) => d.field);
        setRerun({ busy: false, error: '', needApproval: failedResults.filter((r) => keys.includes(r.caseKey)) });
      } else {
        const details = error.details?.length ? ` ${error.details.map((d) => `${d.field}: ${d.message}`).join(' ')}` : '';
        setRerun({ busy: false, error: `${error.message}${details}`, needApproval: [] });
      }
    }
  }

  function updateResult(updated) {
    setData({ ...run, results: run.results.map((r) => (r.id === updated.id ? updated : r)) });
  }

  const { totals } = run;
  return (
    <div className="details qa-page">
      {backLink}
      <header className="bug-header">
        <div className="bug-header-meta">
          <span className="cell-id" data-testid="run-key">{run.runKey}</span>
          <span className={`pill ${outcomeTone(run.status)}`} data-testid="run-status">
            {RUN_STATUS_LABELS[run.status]}
          </span>
        </div>
        <h1 className="details-title">
          Test run {run.runKey}
        </h1>
        <p className="details-reported">
          {run.executedBy ? `Executed by ${run.executedBy}` : 'Executed by: not recorded'} · Started {formatDateTime(run.startedAt || run.createdAt)}
          {run.finishedAt && ` · Took ${formatDuration(run.durationMs)}`}
        </p>
        {active && (
          <div className="qa-header-actions">
            <button type="button" className="btn btn-ghost-danger" onClick={cancelRun} disabled={cancel.busy}>
              {cancel.busy ? 'Cancelling…' : 'Cancel run'}
            </button>
          </div>
        )}
        {!active && (
          <div className="qa-header-actions">
            <Link to={`/qa-agent/runs/${run.id}/report`} className="btn btn-primary" data-testid="view-report">
              <Icon name="fileText" size={16} /> Execution report
            </Link>
          </div>
        )}
        {!active && failedResults.length > 0 && (
          <div className="qa-header-actions">
            <button type="button" className="btn btn-secondary" onClick={() => rerunFailed()} disabled={rerun.busy} data-testid="rerun-failed">
              {rerun.busy ? 'Starting…' : `Re-run ${failedResults.length} failed test${failedResults.length === 1 ? '' : 's'}`}
            </button>
          </div>
        )}
        {rerun.needApproval.length > 0 && (
          <div className="notice-block notice-block-warn qa-confirm" role="alertdialog" aria-label="Approve destructive tests" data-testid="rerun-approval">
            <p>These failed tests are destructive or change data. They run only against the isolated QA database. Approve them for this run?</p>
            <ul>
              {rerun.needApproval.map((r) => (
                <li key={r.id}>
                  {r.caseKey}: {r.title}
                </li>
              ))}
            </ul>
            <div className="qa-failure-actions">
              <button type="button" className="btn btn-small btn-primary" onClick={() => rerunFailed(rerun.needApproval.map((r) => r.testCaseId))}>
                Approve and re-run
              </button>
              <button type="button" className="btn btn-small btn-secondary" onClick={() => setRerun({ busy: false, error: '', needApproval: [] })}>
                Cancel
              </button>
            </div>
          </div>
        )}
        {rerun.error && <p className="notice notice-error" role="alert">{rerun.error}</p>}
        {cancel.error && <p className="notice notice-error" role="alert">{cancel.error}</p>}
      </header>

      {active && (
        <p className="notice notice-info" role="status" data-testid="run-progress">
          {run.status === 'running'
            ? `Running ${totals.total} test(s) in headless Chromium…`
            : 'Starting the QA instance and emptying its database…'}{' '}
          This page updates by itself.
        </p>
      )}
      {run.progress && <LiveProgress progress={run.progress} />}
      {run.errorMessage && <p className="notice notice-error" data-testid="run-error">{run.errorMessage}</p>}

      <section className="stats-grid qa-run-stats" aria-label="Run results">
        {[
          ['Passed', totals.passed, 'run-passed'],
          ['Failed', totals.failed, 'run-failed'],
          ['Errors', totals.errors, 'run-errors'],
          ['Total', totals.total, 'run-total'],
        ].map(([label, value, testId]) => (
          <div key={label} className="stat-card">
            <p className="stat-label">{label}</p>
            <p className="stat-value" data-testid={testId}>
              {active && label !== 'Total' ? '—' : value}
            </p>
          </div>
        ))}
      </section>

      {run.results.length > 0 && (
        <section className="details-card qa-card" aria-labelledby="qa-results-heading">
          <h2 id="qa-results-heading" className="qa-card-title">
            Results
          </h2>
          <ul className="qa-results">
            {run.results.map((result) => (
              <ResultCard key={result.id} runId={run.id} result={result} finished={!active} onChange={updateResult} />
            ))}
          </ul>
        </section>
      )}

      <section className="details-card qa-card" aria-labelledby="qa-env-used-heading">
        <h2 id="qa-env-used-heading" className="qa-card-title">
          Environment
        </h2>
        <dl className="meta-list" data-testid="run-environment">
          <dt>Target</dt>
          <dd>
            {run.environment.name}: {run.environment.frontendUrl} (API {run.environment.backendUrl})
          </dd>
          <dt>Database</dt>
          <dd>
            <code>{run.environment.database}</code> (emptied before the run)
          </dd>
          <dt>Browser</dt>
          <dd>
            {run.environment.browser}, {run.environment.workers} in parallel
          </dd>
          <dt>Time limits</dt>
          <dd>
            {formatDuration(run.environment.testTimeoutMs)} per test, {formatDuration(run.environment.runTimeoutMs)} per run
          </dd>
          <dt>Approved destructive tests</dt>
          <dd>{run.approvedDestructive.length}</dd>
        </dl>
      </section>
    </div>
  );
}

export default QaRunDetailPage;
