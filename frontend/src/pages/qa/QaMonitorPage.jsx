// AI QA Agent → Live Execution Monitor: start the coordinated agent for a feature and follow it stage
// by stage. It stops and asks when a person must decide (approve test cases, approve destructive tests),
// shows each test live while Playwright runs, and can be cancelled, retried or resumed.
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { agentJobStatusLabel, agentJobStatusTone, continuesByItself } from '../../components/qa/qaLabels.js';
import {
  cancelQaAgentJob,
  continueQaAgentJob,
  fetchQaAgentJob,
  fetchQaAgentJobs,
  fetchQaFeatures,
  fetchQaRun,
  retryQaAgentJob,
  startQaAgentJob,
} from '../../services/qaAgentApi.js';
import { useApiLoad } from '../../hooks/useApiLoad.js';
import StateMessage from '../../components/StateMessage.jsx';
import { LiveProgress } from './QaRunDetailPage.jsx';
import { formatDateTime } from '../../utils/format.js';

const POLL_MS = 1500;
const EXECUTED_BY_KEY = 'bugsnap.qaAgent.executedBy';
const STAGE_LABELS = { pending: 'Pending', running: 'Running', waiting: 'Waiting', done: 'Done', skipped: 'Skipped', failed: 'Failed', cancelled: 'Cancelled' };
const STAGE_TONE = { running: 'pill-warn', waiting: 'pill-confidence-medium', done: 'pill-good', skipped: '', failed: 'pill-bad', cancelled: '', pending: '' };

const describeError = (error) => `${error.message}${error.details?.length ? ` ${error.details.map((d) => `${d.field}: ${d.message}`).join(' ')}` : ''}`;

function StartForm({ onStarted }) {
  const features = useApiLoad((signal) => fetchQaFeatures(signal), []).load.data || [];
  const [form, setForm] = useState({ featureId: '', generate: 'if-none', analyseFailures: true, executedBy: localStorage.getItem(EXECUTED_BY_KEY) || '' });
  const [state, setState] = useState({ busy: false, error: '' });

  async function start(event) {
    event.preventDefault();
    setState({ busy: true, error: '' });
    try {
      localStorage.setItem(EXECUTED_BY_KEY, form.executedBy.trim());
      const job = await startQaAgentJob(form);
      setState({ busy: false, error: '' });
      onStarted(job);
    } catch (error) {
      setState({ busy: false, error: describeError(error) });
    }
  }

  return (
    <form className="panel qa-agent-start" onSubmit={start} aria-labelledby="qa-agent-start-heading">
      <div className="panel-header">
        <h2 id="qa-agent-start-heading">Run the QA Agent</h2>
      </div>
      <p className="muted">
        Analyses the feature, generates test cases, automation and runs them on the isolated QA instance, analyses failures and prepares bugs and the report. It stops and asks
        you to approve test cases and destructive tests. Bugs are never created automatically.
      </p>
      <div className="qa-agent-start-fields">
        <label className="qa-filter">
          <span>Feature</span>
          <select className="select" value={form.featureId} onChange={(e) => setForm({ ...form, featureId: e.target.value })} required>
            <option value="">Choose a feature…</option>
            {features.map((f) => (
              <option key={f.id} value={f.id}>
                {f.featureKey} · {f.name}
              </option>
            ))}
          </select>
        </label>
        <label className="qa-filter">
          <span>Executed by (optional)</span>
          <input className="input" value={form.executedBy} maxLength={100} onChange={(e) => setForm({ ...form, executedBy: e.target.value })} />
        </label>
        <fieldset className="qa-filter">
          <legend>Test cases</legend>
          <label>
            <input type="radio" name="generate" checked={form.generate === 'if-none'} onChange={() => setForm({ ...form, generate: 'if-none' })} /> Generate only if the feature has none
          </label>
          <label>
            <input type="radio" name="generate" checked={form.generate === 'always'} onChange={() => setForm({ ...form, generate: 'always' })} /> Generate more test cases
          </label>
        </fieldset>
        <label className="qa-check">
          <input type="checkbox" checked={form.analyseFailures} onChange={(e) => setForm({ ...form, analyseFailures: e.target.checked })} /> Analyse failures with AI (uses AI
          requests)
        </label>
      </div>
      <button type="submit" className="btn btn-primary" disabled={state.busy || !form.featureId}>
        {state.busy ? 'Starting…' : 'Start the agent'}
      </button>
      {state.error && <p className="notice notice-error" role="alert">{state.error}</p>}
    </form>
  );
}

function WaitingPanel({ job, onChanged }) {
  const [approvals, setApprovals] = useState(new Set());
  const [state, setState] = useState({ busy: false, error: '' });
  const waiting = job.waitingFor;
  if (!waiting) return null;

  async function proceed() {
    setState({ busy: true, error: '' });
    try {
      onChanged(await continueQaAgentJob(job.id, waiting.stage === 'approveDestructive' ? { approveDestructive: [...approvals] } : {}));
      setState({ busy: false, error: '' });
    } catch (error) {
      setState({ busy: false, error: describeError(error) });
    }
  }

  if (waiting.reason === 'ai_quota') {
    const stageLabel = job.stages.find((s) => s.key === waiting.stage)?.label || waiting.stage;
    return (
      <div className="notice-block notice-block-warn qa-confirm" data-testid="agent-waiting-ai-quota">
        <p className="notice-block-title">Waiting for the AI quota</p>
        <p>
          The AI service refused more requests (rate limit or used-up daily quota). Nothing is lost: the agent resumes “{stageLabel}” by itself at{' '}
          <strong>{formatDateTime(waiting.resumeAt)}</strong> and continues without a person.
        </p>
        <div className="qa-failure-actions">
          <button type="button" className="btn btn-small" onClick={proceed} disabled={state.busy}>
            {state.busy ? 'Trying…' : 'Try now'}
          </button>
        </div>
        {state.error && <p className="notice notice-error" role="alert">{state.error}</p>}
      </div>
    );
  }

  if (waiting.reason === 'queued') {
    const stageLabel = job.stages.find((s) => s.key === waiting.stage)?.label || waiting.stage;
    return (
      <div className="notice-block notice-block-warn qa-confirm" data-testid="agent-waiting-queued">
        <p className="notice-block-title">Queued</p>
        <p>
          Another agent run is working, and one agent run works at a time. This run starts “{stageLabel}” by itself when it is its turn (oldest first), and continues
          without a person.
        </p>
      </div>
    );
  }

  return (
    <div className="notice-block notice-block-warn qa-confirm" data-testid="agent-waiting">
      {waiting.stage === 'approve' ? (
        <>
          <p className="notice-block-title">Review the generated test cases</p>
          <p>
            Approve the test cases to automate in the <Link to={`/qa-agent/test-cases?featureId=${job.featureId}&status=draft`}>Test Case Repository</Link>, then continue. Drafts
            you do not approve are left out.
          </p>
          <ul>
            {waiting.drafts.map((c) => (
              <li key={c.id}>
                <Link to={`/qa-agent/test-cases/${c.id}`}>{c.caseKey}</Link>: {c.title}
              </li>
            ))}
          </ul>
        </>
      ) : (
        <>
          <p className="notice-block-title">Approve destructive tests</p>
          <p>These tests change data. They run only against the isolated QA database. Tests you do not approve are left out of the run.</p>
          {waiting.cases.map((c) => (
            <label key={c.id} className="qa-check">
              <input
                type="checkbox"
                checked={approvals.has(c.id)}
                onChange={(e) => {
                  const next = new Set(approvals);
                  if (e.target.checked) next.add(c.id);
                  else next.delete(c.id);
                  setApprovals(next);
                }}
              />{' '}
              Approve {c.caseKey}: {c.title}
            </label>
          ))}
        </>
      )}
      <div className="qa-failure-actions">
        <button type="button" className="btn btn-primary btn-small" onClick={proceed} disabled={state.busy}>
          {state.busy ? 'Continuing…' : 'Continue'}
        </button>
      </div>
      {state.error && <p className="notice notice-error" role="alert">{state.error}</p>}
    </div>
  );
}

function JobView({ jobId, onStatusChange }) {
  const { load, reload, setData } = useApiLoad((signal) => fetchQaAgentJob(jobId, signal), [jobId]);
  const job = load.data;
  const [run, setRun] = useState(null);
  const [action, setAction] = useState({ busy: false, error: '' });
  // Also refreshed while it waits for the AI quota or its turn, so the page shows it continuing by itself.
  const working = job && (job.status === 'running' || continuesByItself(job));
  const executing = job && job.currentStage === 'execute' && working && job.runId;
  const status = job?.status;

  // Keep the list of agent runs in step with the one shown here.
  useEffect(() => {
    if (status) onStatusChange?.();
  }, [status, onStatusChange]);

  useEffect(() => {
    if (!working) return undefined;
    const timer = setTimeout(() => fetchQaAgentJob(jobId).then(setData, () => {}), POLL_MS);
    return () => clearTimeout(timer);
  }, [working, jobId, job, setData]);

  useEffect(() => {
    if (!executing) return undefined;
    let stop = false;
    fetchQaRun(job.runId).then((r) => !stop && setRun(r), () => {});
    return () => {
      stop = true;
    };
  }, [executing, job]);

  if (!job) return load.status === 'error' ? <StateMessage type="error" title="Could not load the agent run">{load.error.message}</StateMessage> : null;

  async function act(fn) {
    setAction({ busy: true, error: '' });
    try {
      setData(await fn(job.id));
      setAction({ busy: false, error: '' });
      setTimeout(reload, 300);
    } catch (error) {
      setAction({ busy: false, error: describeError(error) });
    }
  }

  return (
    <section className="details-card qa-card" aria-labelledby="qa-job-heading" data-testid="agent-job">
      <div className="qa-job-head">
        <h2 id="qa-job-heading" className="qa-card-title">
          <span className="cell-id" data-testid="agent-job-key">{job.jobKey}</span> {job.featureKey} {job.featureName}
        </h2>
        <span className={`pill ${agentJobStatusTone(job)}`} data-testid="agent-job-status">
          {agentJobStatusLabel(job)}
        </span>
        {job.options.autonomous && (
          <span className="pill pill-warn" title="Started by a commit in fully automatic mode: the agent approves, runs and reports without a person." data-testid="agent-job-autonomous">
            Fully automatic
          </span>
        )}
        <span className="qa-download-row">
          {['failed', 'interrupted'].includes(job.status) && (
            <button type="button" className="btn btn-small btn-primary" onClick={() => act(retryQaAgentJob)} disabled={action.busy}>
              {job.status === 'interrupted' ? 'Resume' : 'Retry from the failed stage'}
            </button>
          )}
          {!['completed', 'cancelled'].includes(job.status) && (
            <button type="button" className="btn btn-small btn-ghost-danger" onClick={() => act(cancelQaAgentJob)} disabled={action.busy}>
              Cancel
            </button>
          )}
        </span>
      </div>
      <p className="muted qa-small">
        Started {formatDateTime(job.createdAt)}
        {job.options.executedBy && ` by ${job.options.executedBy}`}
        {job.runId && (
          <>
            {' · '}
            <Link to={`/qa-agent/runs/${job.runId}`}>{job.runKey || 'Test run'}</Link> · <Link to={`/qa-agent/runs/${job.runId}/report`}>Report</Link>
          </>
        )}
      </p>
      {job.errorMessage && <p className="notice notice-error" data-testid="agent-job-error">{job.errorMessage}</p>}
      {action.error && <p className="notice notice-error" role="alert">{action.error}</p>}
      {job.status === 'waiting' && <WaitingPanel key={job.updatedAt} job={job} onChanged={(next) => { setData(next); setTimeout(reload, 300); }} />}

      <ol className="qa-stages" data-testid="agent-stages">
        {job.stages.map((stage) => (
          <li key={stage.key} className={`qa-stage qa-stage-${stage.status}`} data-testid={`stage-${stage.key}`}>
            <span className={`pill ${STAGE_TONE[stage.status]}`}>{STAGE_LABELS[stage.status]}</span>
            <div>
              <strong>{stage.label}</strong>
              {stage.attempts > 1 && <span className="muted qa-small"> · attempt {stage.attempts}</span>}
              {stage.message && <p className="qa-stage-message">{stage.message}</p>}
              {stage.key === 'defects' && stage.details?.proposed?.length > 0 && (
                <ul className="qa-evidence-list qa-small">
                  {stage.details.proposed.map((p) => (
                    <li key={p.resultId}>
                      {p.caseKey}: {p.title} — <Link to={`/qa-agent/runs/${job.runId}`}>review and create the bug</Link>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </li>
        ))}
      </ol>
      {executing && run?.progress && <LiveProgress progress={run.progress} />}
    </section>
  );
}

function QaMonitorPage() {
  const [params, setParams] = useSearchParams();
  const jobs = useApiLoad((signal) => fetchQaAgentJobs(signal), []);
  const list = jobs.load.data || [];
  // The chosen agent run, else the one working or waiting, else the latest.
  const selected = params.get('job') || list.find((j) => ['running', 'waiting'].includes(j.status))?.id || list[0]?.id || '';

  return (
    <div className="qa-page">
      <header className="page-header">
        <h1>Live Execution Monitor</h1>
        <p className="page-subtitle">Run the coordinated QA Agent for a feature and follow every stage live. Every result comes from real execution.</p>
      </header>

      <StartForm
        onStarted={(job) => {
          setParams({ job: job.id });
          jobs.reload();
        }}
      />

      {selected && <JobView key={selected} jobId={selected} onStatusChange={jobs.reload} />}

      <section className="panel" aria-labelledby="qa-jobs-heading">
        <div className="panel-header">
          <h2 id="qa-jobs-heading">
            Agent runs {jobs.load.status === 'ready' && <span className="panel-count">{list.length}</span>}
          </h2>
          <button type="button" className="btn btn-small btn-secondary" onClick={jobs.reload}>
            Refresh
          </button>
        </div>
        {jobs.load.data && list.length === 0 && <StateMessage type="empty" title="The agent has not run yet">Choose a feature above and start the agent.</StateMessage>}
        {list.length > 0 && (
          <div className="table-scroll">
            <table className="captures-table qa-table" data-testid="agent-jobs-table">
              <thead>
                <tr>
                  <th scope="col">Agent run</th>
                  <th scope="col">Feature</th>
                  <th scope="col">Status</th>
                  <th scope="col">Stage</th>
                  <th scope="col">Test run</th>
                  <th scope="col" className="col-captured">Started</th>
                </tr>
              </thead>
              <tbody>
                {list.map((job) => (
                  <tr key={job.id}>
                    <td>
                      <button type="button" className="link-button cell-title" onClick={() => setParams({ job: job.id })}>
                        {job.jobKey}
                      </button>
                    </td>
                    <td className="cell-muted">
                      {job.featureKey} {job.featureName}
                    </td>
                    <td>
                      <span className={`pill ${agentJobStatusTone(job)}`}>{agentJobStatusLabel(job)}</span>
                    </td>
                    <td className="cell-muted">{job.stages.find((s) => s.key === job.currentStage)?.label || '—'}</td>
                    <td>{job.runId ? <Link to={`/qa-agent/runs/${job.runId}`}>{job.runKey}</Link> : '—'}</td>
                    <td className="cell-muted col-captured">{formatDateTime(job.createdAt)}</td>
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

export default QaMonitorPage;
