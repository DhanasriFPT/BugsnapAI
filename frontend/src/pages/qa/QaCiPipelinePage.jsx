// AI QA Agent → CI/CD Automation → one pipeline: the agent's stages live, then everything it found:
// change impact and features, generated test cases (drafts), automated results, failure analysis,
// defect drafts, the quality gate, recommendations and the report downloads.
import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { cancelQaCiPipeline, downloadQaCiReport, fetchQaCiPipeline, fetchQaCiPipelineReport } from '../../services/qaAgentApi.js';
import { useApiLoad } from '../../hooks/useApiLoad.js';
import StatCard from '../../components/StatCard.jsx';
import StateMessage from '../../components/StateMessage.jsx';
import { formatDateTime } from '../../utils/format.js';
import { formatDuration } from '../../components/qa/qaLabels.js';
import {
  CI_MODE_LABELS, CI_STAGE_LABELS, CI_STAGE_TONE, CI_STATUS_LABELS, CI_TRIGGER_LABELS, DEFECT_STATE_LABELS, FAILURE_LABELS, GateBadge, RESULT_LABELS, RESULT_TONE, pct, shortSha,
} from './qaCiLabels.jsx';

const POLL_MS = 2000;
const FINISHED = ['completed', 'failed', 'cancelled'];
const FORMATS = [['html', 'HTML'], ['pdf', 'PDF'], ['xlsx', 'Excel'], ['json', 'JSON'], ['junit', 'JUnit XML']];
const isHttps = (url) => typeof url === 'string' && url.startsWith('https://');

function Stages({ stages }) {
  return (
    <ol className="qa-ci-stages" data-testid="ci-stages">
      {stages.map((stage) => (
        <li key={stage.id} className={`qa-ci-stage qa-ci-stage-${stage.status}`}>
          <span className={`pill ${CI_STAGE_TONE[stage.status] || ''}`}>{CI_STAGE_LABELS[stage.status] || stage.status}</span>
          <span className="qa-ci-stage-name">{stage.name}</span>
          {stage.message && <span className="qa-ci-stage-message">{stage.message}</span>}
          {stage.attempts > 1 && <span className="muted qa-small"> ({stage.attempts} attempts)</span>}
        </li>
      ))}
    </ol>
  );
}

function Section({ id, title, children }) {
  return (
    <section className="panel" aria-labelledby={id}>
      <div className="panel-header">
        <h2 id={id}>{title}</h2>
      </div>
      {children}
    </section>
  );
}

function Downloads({ id }) {
  const [state, setState] = useState({ busy: '', error: '' });
  async function get(format) {
    setState({ busy: format, error: '' });
    try {
      await downloadQaCiReport(id, format);
      setState({ busy: '', error: '' });
    } catch (error) {
      setState({ busy: '', error: error.message });
    }
  }
  return (
    <>
      <div className="qa-download-row" data-testid="ci-downloads">
        {FORMATS.map(([format, label]) => (
          <button key={format} type="button" className="btn btn-secondary btn-small" onClick={() => get(format)} disabled={Boolean(state.busy)}>
            {state.busy === format ? 'Preparing…' : label}
          </button>
        ))}
      </div>
      {state.error && <p className="notice notice-error" role="alert">{state.error}</p>}
    </>
  );
}

function Report({ pipeline, report }) {
  const s = report.sections;
  const runIdOf = Object.fromEntries((pipeline.runs || []).map((r) => [r.runKey, r.id]));
  const generated = pipeline.selection?.generated;
  return (
    <>
      <Section id="ci-impact-heading" title="Change impact and detected features">
        <dl className="qa-ci-settings">
          <div><dt>Change</dt><dd>{s.changeImpact.classification.primaryLabel} ({s.changeImpact.classification.confidence} confidence)</dd></div>
          <div><dt>Compared</dt><dd>{s.changeImpact.compared.description || '—'}</dd></div>
          <div>
            <dt>Changed files</dt>
            <dd>
              {s.changeImpact.changedFiles.total} ({s.changeImpact.changedFiles.added.length} added, {s.changeImpact.changedFiles.modified.length} modified,{' '}
              {s.changeImpact.changedFiles.deleted.length} deleted, {s.changeImpact.changedFiles.renamed.length} renamed)
            </dd>
          </div>
          <div><dt>Risk</dt><dd>{s.changeImpact.risk.level}</dd></div>
          <div><dt>Scope</dt><dd>{CI_MODE_LABELS[pipeline.mode] || pipeline.mode}</dd></div>
        </dl>
        {s.changeImpact.classification.notes?.length > 0 && <p className="muted qa-small">{s.changeImpact.classification.notes.join(' ')}</p>}
        {s.changeImpact.modifiedFeatures.length + s.changeImpact.uncertainFeatures.length === 0 ? (
          <p className="muted">No catalog feature matches the changed files.</p>
        ) : (
          <ul data-testid="ci-features">
            {[...s.changeImpact.modifiedFeatures, ...s.changeImpact.uncertainFeatures].map((f) => (
              <li key={f.featureKey}>
                <strong>{f.featureKey}</strong> {f.name}{' '}
                <span className={`pill pill-confidence-${f.confidence}`}>{f.confidence} confidence</span>
                {s.changeImpact.uncertainFeatures.includes(f) && <span className="pill">uncertain</span>}
                <span className="muted qa-small"> · {f.reasons.join('; ')}</span>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section id="ci-generated-heading" title="Generated test cases">
        {pipeline.selection?.autonomous?.enabled && (
          <p data-testid="ci-autonomous">
            <span className="pill pill-warn">Fully automatic</span> The agent approved and ran the tests it generated, and ran data-changing tests in
            the runner’s throwaway database. Nobody reviewed those tests: the gate rests on them too.
          </p>
        )}
        <p>{generated?.message || 'No test case was generated.'}</p>
        {generated?.testCases?.length > 0 && (
          <ul data-testid="ci-generated">
            {generated.testCases.map((c) => (
              <li key={c.caseKey}>
                <strong>{c.caseKey}</strong> {c.title}{' '}
                {c.status === 'approved' ? (
                  <span className="pill pill-warn" title="Generated and approved by the agent in fully automatic mode: review it in the Test Case Repository">Approved by the agent: not reviewed</span>
                ) : (
                  <span className="pill pill-warn">Draft: not run</span>
                )}
                <span className="muted qa-small"> · {c.scenarioType} · {c.priority}</span>
              </li>
            ))}
          </ul>
        )}
        {(pipeline.selection?.pendingApproval || []).length > 0 && (
          <p className="muted">
            {pipeline.selection.pendingApproval.length} draft test case(s) in scope wait for approval in the{' '}
            <Link to="/qa-agent/test-cases?status=draft">Test Case Repository</Link>; drafts never run in CI.
          </p>
        )}
      </Section>

      <Section id="ci-execution-heading" title="Automation execution">
        <section className="stats-grid" aria-label="Execution totals">
          <StatCard label="Executed" value={s.execution.executed} hint={`of ${s.execution.total} in scope`} icon="checkCircle" tone="total" testId="ci-exec-executed" />
          <StatCard label="Passed" value={s.execution.passed} hint={`Pass rate ${pct(s.execution.passPercentage)}`} icon="checkCircle" tone="approved" testId="ci-exec-passed" />
          <StatCard label="Failed" value={s.execution.failed} hint={`${s.execution.infrastructureErrors} infrastructure error(s)`} icon="alert" tone="draft" testId="ci-exec-failed" />
          <StatCard label="Not run" value={s.execution.notRun + s.execution.blocked + s.execution.skipped} hint={`Coverage ${pct(s.execution.executionCoverage)}`} icon="list" tone="pending" testId="ci-exec-notrun" />
        </section>
        {s.results.length === 0 ? (
          <p className="muted">{pipeline.selection?.executionSkipped || 'No test was in scope.'}</p>
        ) : (
          <div className="table-scroll">
            <table className="captures-table qa-table" data-testid="ci-results-table">
              <caption className="visually-hidden">Test results</caption>
              <thead>
                <tr>
                  <th scope="col">Test case</th>
                  <th scope="col">Feature</th>
                  <th scope="col">Status</th>
                  <th scope="col">Actual result</th>
                  <th scope="col">Duration</th>
                  <th scope="col">Evidence</th>
                </tr>
              </thead>
              <tbody>
                {s.results.map((r) => (
                  <tr key={`${r.runKey || 'none'}-${r.caseKey}`}>
                    <td><span className="cell-title">{r.caseKey}</span> {r.title}</td>
                    <td className="cell-muted">{r.featureKey || '—'}</td>
                    <td><span className={`pill ${RESULT_TONE[r.status] || ''}`}>{RESULT_LABELS[r.status] || r.status}</span></td>
                    <td className="qa-small">{r.actual}</td>
                    <td className="cell-muted qa-nowrap">{r.durationMs ? formatDuration(r.durationMs) : '—'}</td>
                    <td className="qa-nowrap">{r.runKey && runIdOf[r.runKey] ? <Link to={`/qa-agent/runs/${runIdOf[r.runKey]}`}>{r.runKey}</Link> : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      <Section id="ci-failures-heading" title="Failed test analysis">
        {s.failures.length === 0 ? (
          <p className="muted">No test failed.</p>
        ) : (
          <ul className="qa-ci-failures" data-testid="ci-failures">
            {s.failures.map((f) => (
              <li key={f.caseKey}>
                <p>
                  <strong>{f.caseKey}</strong> {f.title}{' '}
                  <span className={`pill ${f.classification === 'product_defect' ? 'pill-bad' : 'pill-warn'}`}>{FAILURE_LABELS[f.classification] || f.classification}</span>
                  {f.confidence && <span className="muted qa-small"> · {f.confidence} confidence</span>}
                  <span className="muted qa-small"> · {f.source === 'ai' ? 'AI analysis (not verified)' : f.source === 'rules' ? 'Rule-based analysis' : 'Not analysed'}</span>
                </p>
                <p className="qa-small"><strong>Error:</strong> {f.error || '—'}{f.failedStep && <> (step {f.failedStep})</>}</p>
                <p className="qa-small"><strong>Hypothesis:</strong> {f.hypothesis}</p>
                {f.recommendation && <p className="qa-small"><strong>Recommendation:</strong> {f.recommendation}</p>}
                {f.evidence.length > 0 && <p className="muted qa-small">Evidence: {f.evidence.join(', ')}</p>}
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section id="ci-defects-heading" title="Defect reports">
        <p className="muted">
          Policy: {{ draft: 'drafts only', approval: 'drafts wait for a person’s approval', create: 'created automatically' }[s.defects.policy]}. {s.defects.total} potential defect(s),{' '}
          {s.defects.critical} critical, {s.defects.duplicates} duplicate(s).
        </p>
        {s.defects.items.length > 0 && (
          <ul className="qa-ci-failures" data-testid="ci-defects">
            {s.defects.items.map((d) => (
              <li key={`${d.runId}-${d.caseKey}`}>
                <p>
                  <strong>{d.title}</strong> <span className={`pill ${d.severity === 'critical' || d.severity === 'high' ? 'pill-bad' : 'pill-warn'}`}>{d.severity}</span>{' '}
                  <span className="pill">{DEFECT_STATE_LABELS[d.state] || d.state}</span>
                  {d.relatedBug && <> · <Link to={`/captures/${d.relatedBug}`}>{d.state === 'created' ? 'bug created by the agent' : 'existing bug'}</Link></>}
                  {d.autoCreate && d.state === 'draft' && <span className="pill">to be created by the agent on import</span>}
                </p>
                <p className="qa-small"><strong>Expected:</strong> {d.expected || '—'} <strong>Actual:</strong> {d.actual || '—'}</p>
                <p className="muted qa-small">Suspected cause ({d.analysisSource === 'ai' ? 'AI, not verified' : 'rules'}): {d.suspectedCause}</p>
                {d.note && <p className="muted qa-small">{d.note}</p>}
                {d.state === 'draft' && d.runId && (
                  <p className="qa-small">
                    Review it and create the bug from the <Link to={`/qa-agent/runs/${d.runId}`}>test run</Link>.
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section id="ci-gate-heading" title="Quality gate">
        <p>
          <GateBadge status={s.gate.status} /> {s.gate.enforced === false && <span className="muted">(not enforced)</span>}
        </p>
        {s.gate.rules?.length > 0 && (
          <div className="table-scroll">
            <table className="captures-table qa-table" data-testid="ci-gate-table">
              <caption className="visually-hidden">Quality gate rules</caption>
              <thead>
                <tr>
                  <th scope="col">Rule</th>
                  <th scope="col">Expected</th>
                  <th scope="col">Actual</th>
                  <th scope="col">Result</th>
                </tr>
              </thead>
              <tbody>
                {s.gate.rules.map((rule) => (
                  <tr key={rule.id}>
                    <td>{rule.name}{rule.reason && <div className="muted qa-small">{rule.reason}</div>}</td>
                    <td className="cell-muted">{rule.expected}</td>
                    <td className="cell-muted">{rule.actual}</td>
                    <td><span className={`pill ${rule.status === 'passed' ? 'pill-good' : rule.status === 'failed' ? 'pill-bad' : rule.status === 'blocked' ? 'pill-warn' : ''}`}>{rule.status}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {s.gate.requiredActions?.length > 0 && (
          <>
            <h3 className="qa-ci-subheading">Required actions</h3>
            <ul>{s.gate.requiredActions.map((a) => <li key={a}>{a}</li>)}</ul>
          </>
        )}
      </Section>

      <Section id="ci-assessment-heading" title="Release readiness and recommendations">
        <p data-testid="ci-recommendation"><strong>{s.assessment.recommendation}</strong></p>
        <dl className="qa-ci-settings">
          <div><dt>What changed</dt><dd>{s.assessment.whatChanged}</dd></div>
          <div><dt>What was tested</dt><dd>{s.assessment.whatWasTested}</dd></div>
          <div><dt>Not tested</dt><dd>{s.assessment.notTested}</dd></div>
        </dl>
        {s.recommendations.length > 0 && (
          <ul>
            {s.recommendations.map((r) => (
              <li key={`${r.area}-${r.text}`}><strong>{r.area}:</strong> {r.text}{r.source === 'ai' && <span className="muted qa-small"> (AI)</span>}</li>
            ))}
          </ul>
        )}
        <p className="muted qa-small">{s.assessment.basis}</p>
      </Section>

      <Section id="ci-reports-heading" title="Execution reports">
        <p className="muted">
          Built from the stored pipeline and its test runs.
          {isHttps(pipeline.ci?.runUrl) && (
            <> Screenshots, traces and the published reports are in the <a href={pipeline.ci.runUrl} target="_blank" rel="noreferrer">GitHub workflow run</a> (artifact “qa-agent-results”).</>
          )}
        </p>
        <Downloads id={pipeline.id} />
      </Section>
    </>
  );
}

function QaCiPipelinePage() {
  const { id } = useParams();
  const { load, reload } = useApiLoad((signal) => fetchQaCiPipeline(id, signal), [id]);
  const pipeline = load.data;
  const finished = pipeline && FINISHED.includes(pipeline.status);
  const report = useApiLoad((signal) => (finished ? fetchQaCiPipelineReport(id, signal) : Promise.resolve(null)), [id, finished]);
  const [cancel, setCancel] = useState({ busy: false, error: '' });

  useEffect(() => {
    if (!pipeline || finished) return undefined;
    const timer = setInterval(reload, POLL_MS);
    return () => clearInterval(timer);
  }, [pipeline, finished, reload]);

  async function cancelPipeline() {
    setCancel({ busy: true, error: '' });
    try {
      await cancelQaCiPipeline(id);
      setCancel({ busy: false, error: '' });
      reload();
    } catch (error) {
      setCancel({ busy: false, error: error.message });
    }
  }

  if (load.status === 'error') {
    return (
      <div className="qa-page">
        <StateMessage type="error" title="Could not load the pipeline" action={<Link to="/qa-agent/ci?tab=history" className="btn btn-secondary">Back to the pipelines</Link>}>
          {load.error.message}
        </StateMessage>
      </div>
    );
  }
  if (!pipeline) return <div className="qa-page"><StateMessage type="loading" title="Loading the pipeline…" /></div>;

  return (
    <div className="qa-page">
      <p><Link to="/qa-agent/ci?tab=history">← CI/CD Automation</Link></p>
      <header className="page-header page-header-row">
        <div>
          <h1>
            Pipeline {pipeline.pipelineKey} <GateBadge status={pipeline.gateStatus} running={!finished} />
          </h1>
          <p className="page-subtitle">
            {CI_TRIGGER_LABELS[pipeline.trigger] || pipeline.trigger}
            {pipeline.pullRequest?.number ? ` #${pipeline.pullRequest.number}${pipeline.pullRequest.title ? ` “${pipeline.pullRequest.title}”` : ''}` : ''} on{' '}
            <strong>{pipeline.branch || 'detached HEAD'}</strong>
            {pipeline.targetBranch ? ` → ${pipeline.targetBranch}` : ''} @ <code title={pipeline.headSha}>{shortSha(pipeline.headSha)}</code>
            {pipeline.commit?.message ? ` · ${pipeline.commit.message.split('\n')[0]}` : ''}
          </p>
          <p className="muted qa-small">
            {CI_STATUS_LABELS[pipeline.status]} · {pipeline.origin === 'imported' ? 'Imported from GitHub Actions' : 'Processed by this backend'} · started {formatDateTime(pipeline.createdAt)}
            {pipeline.finishedAt && ` · finished ${formatDateTime(pipeline.finishedAt)}`}
            {isHttps(pipeline.ci?.runUrl) && <> · <a href={pipeline.ci.runUrl} target="_blank" rel="noreferrer">workflow run {pipeline.ci.workflowRunId}</a></>}
          </p>
        </div>
        {!finished && (
          <button type="button" className="btn btn-secondary" onClick={cancelPipeline} disabled={cancel.busy}>
            {cancel.busy ? 'Cancelling…' : 'Cancel pipeline'}
          </button>
        )}
      </header>
      {cancel.error && <p className="notice notice-error" role="alert">{cancel.error}</p>}
      {pipeline.errorMessage && (
        <div className="notice-block notice-block-warn" role="alert">
          <p className="notice-block-title">The pipeline did not complete</p>
          <p>{pipeline.errorMessage}</p>
          <p className="qa-small">No result was recorded for unfinished stages: nothing here is reported as passed.</p>
        </div>
      )}

      <Section id="ci-stages-heading" title="Agent execution">
        <Stages stages={pipeline.stages || []} />
      </Section>

      {report.load.status === 'error' && <StateMessage type="error" title="Could not build the report">{report.load.error.message}</StateMessage>}
      {report.load.data && <Report pipeline={pipeline} report={report.load.data} />}

      <details className="qa-collapsible panel">
        <summary>Audit log ({(pipeline.audit || []).length})</summary>
        <ul className="qa-small" data-testid="ci-audit">
          {(pipeline.audit || []).map((a, i) => (
            <li key={i}>
              {formatDateTime(a.at)} · {a.actor} · {a.action}{a.detail ? `: ${a.detail}` : ''}
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}

export default QaCiPipelinePage;
