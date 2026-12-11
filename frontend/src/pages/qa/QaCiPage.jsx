// AI QA Agent → CI/CD Automation: pipelines started by GitHub Actions (.github/workflows/qa-agent.yml)
// or imported from their artifacts. Tabs: Overview (metrics, trend, recent commits, detected features),
// Pipeline History, Quality Gates, CI/CD Settings. One pipeline's stages and results: QaCiPipelinePage.
// Every number comes from stored pipelines; nothing is simulated.
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { downloadQaCiCatalog, fetchQaCiCatalogPreview, fetchQaCiDashboard, fetchQaCiPipelines, syncQaCiFromGithub } from '../../services/qaAgentApi.js';
import { useApiLoad } from '../../hooks/useApiLoad.js';
import StatCard from '../../components/StatCard.jsx';
import StateMessage from '../../components/StateMessage.jsx';
import { StackedColumns } from '../../components/qa/QaCharts.jsx';
import { formatDateTime } from '../../utils/format.js';
import { CI_STATUS_LABELS, CI_TRIGGER_LABELS, CI_MODE_LABELS, GateBadge, pct, shortSha } from './qaCiLabels.jsx';

const TABS = [
  ['overview', 'Pipeline Overview'],
  ['history', 'Pipeline History'],
  ['gates', 'Quality Gates'],
  ['settings', 'CI/CD Settings'],
];
const POLL_MS = 5000;

const describeError = (error) => `${error.message}${error.details?.length ? ` ${error.details.map((d) => d.message).join(' ')}` : ''}`;

/** Reloads every few seconds while a pipeline is running. */
function usePolling(active, reload) {
  useEffect(() => {
    if (!active) return undefined;
    const timer = setInterval(reload, POLL_MS);
    return () => clearInterval(timer);
  }, [active, reload]);
}

function Overview({ dashboard }) {
  const m = dashboard.metrics;
  return (
    <>
      <section className="stats-grid" aria-label="Pipeline statistics">
        <StatCard label="Pipelines" value={m.pipelines} hint={`${m.running} running`} icon="list" tone="total" testId="ci-stat-pipelines" />
        <StatCard label="Gate Passed" value={m.successful} hint="Quality gate PASSED" icon="checkCircle" tone="approved" testId="ci-stat-passed" />
        <StatCard label="Gate Failed" value={m.failed} hint="Quality gate FAILED" icon="alert" tone="draft" testId="ci-stat-failed" />
        <StatCard label="Blocked" value={m.blocked} hint="Agent, runner or environment problem" icon="lock" tone="pending" testId="ci-stat-blocked" />
      </section>
      <section className="stats-grid" aria-label="Test statistics">
        <StatCard label="Features Detected" value={m.featuresDetected} hint="Mapped from changed code" icon="code" tone="analyzed" testId="ci-stat-features" />
        <StatCard label="Test Cases Generated" value={m.testCasesGenerated} hint="AI drafts, waiting for approval" icon="edit" tone="pending" testId="ci-stat-generated" />
        <StatCard label="Tests Executed" value={m.testsExecuted} hint={`${m.passed} passed · ${m.failedTests} failed`} icon="checkCircle" tone="total" testId="ci-stat-executed" />
        <StatCard label="Defects Detected" value={m.defectsDetected} hint={`Automation coverage ${pct(m.automationCoverage)}`} icon="bug" tone="draft" testId="ci-stat-defects" />
      </section>

      <section className="viz-grid" aria-label="Pipeline trend">
        <StackedColumns
          title="Test results per pipeline (last 20 finished)"
          series={['Passed', 'Failed', 'Not run, skipped or blocked']}
          columns={dashboard.trend.map((p) => ({ label: p.pipelineKey, values: [p.passed, p.failed, p.notRun], details: [{ label: 'Gate', value: p.gateStatus || 'N/A' }] }))}
          testId="ci-chart-trend"
        />
      </section>

      <section className="panel" aria-labelledby="ci-commits-heading">
        <div className="panel-header">
          <h2 id="ci-commits-heading">Recent Commits</h2>
        </div>
        {dashboard.commits.length === 0 ? (
          <p className="muted">No pipeline yet. Push a commit or open a pull request: the QA Agent workflow tests it, then use “Sync from GitHub” in CI/CD Settings.</p>
        ) : (
          <div className="table-scroll">
            <table className="captures-table qa-table" data-testid="ci-commits-table">
              <caption className="visually-hidden">Latest pipeline of each commit</caption>
              <thead>
                <tr>
                  <th scope="col">Commit</th>
                  <th scope="col">Branch</th>
                  <th scope="col">Message</th>
                  <th scope="col">Author</th>
                  <th scope="col">Pipeline</th>
                  <th scope="col">Gate</th>
                </tr>
              </thead>
              <tbody>
                {dashboard.commits.map((c) => (
                  <tr key={c.headSha}>
                    <td className="qa-nowrap"><code title={c.headSha}>{shortSha(c.headSha)}</code></td>
                    <td className="cell-muted">{c.branch || '—'}</td>
                    <td>{c.subject || '—'}</td>
                    <td className="cell-muted">{c.author || '—'}</td>
                    <td><Link to={`/qa-agent/ci/${c.id}`}>{c.pipelineKey}</Link></td>
                    <td><GateBadge status={c.gateStatus} running={!['completed', 'failed', 'cancelled'].includes(c.status)} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="panel" aria-labelledby="ci-features-heading">
        <div className="panel-header">
          <h2 id="ci-features-heading">Detected Features</h2>
        </div>
        {dashboard.features.length === 0 ? (
          <p className="muted">No change has been mapped to a feature yet. Features come from the approved-test catalog (qa/catalog.json).</p>
        ) : (
          <div className="table-scroll">
            <table className="captures-table qa-table" data-testid="ci-features-table">
              <caption className="visually-hidden">Features that changes were mapped to</caption>
              <thead>
                <tr>
                  <th scope="col">Feature</th>
                  <th scope="col">Pipelines</th>
                  <th scope="col">Latest pipeline</th>
                  <th scope="col">Latest gate</th>
                </tr>
              </thead>
              <tbody>
                {dashboard.features.map((f) => (
                  <tr key={f.featureKey}>
                    <td><span className="cell-title">{f.featureKey}</span> {f.name}</td>
                    <td>{f.pipelines}</td>
                    <td>{f.lastPipelineId ? <Link to={`/qa-agent/ci/${f.lastPipelineId}`}>{f.lastPipeline}</Link> : '—'}</td>
                    <td><GateBadge status={f.lastGate} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}

function History({ pipelines }) {
  if (pipelines.length === 0) {
    return (
      <StateMessage type="empty" title="No pipelines yet">
        Pipelines appear here when GitHub Actions runs the QA Agent workflow and you sync its results, or when this backend runs one itself.
      </StateMessage>
    );
  }
  return (
    <div className="table-scroll">
      <table className="captures-table qa-table" data-testid="ci-history-table">
        <caption className="visually-hidden">Pipelines, newest first</caption>
        <thead>
          <tr>
            <th scope="col">Pipeline</th>
            <th scope="col">Trigger</th>
            <th scope="col">Branch</th>
            <th scope="col">Commit</th>
            <th scope="col">Scope</th>
            <th scope="col">Status</th>
            <th scope="col">Gate</th>
            <th scope="col">Results</th>
            <th scope="col" className="col-captured">Date</th>
          </tr>
        </thead>
        <tbody>
          {pipelines.map((p) => (
            <tr key={p.id}>
              <td className="qa-nowrap">
                <Link to={`/qa-agent/ci/${p.id}`} className="cell-title">{p.pipelineKey}</Link>
                {p.origin === 'imported' && <span className="muted qa-small"> · GitHub</span>}
              </td>
              <td className="cell-muted">{CI_TRIGGER_LABELS[p.trigger] || p.trigger}{p.pullRequest?.number ? ` #${p.pullRequest.number}` : ''}</td>
              <td className="cell-muted">{p.branch || '—'}{p.targetBranch ? ` → ${p.targetBranch}` : ''}</td>
              <td className="qa-nowrap"><code title={p.headSha}>{shortSha(p.headSha)}</code></td>
              <td className="cell-muted">{CI_MODE_LABELS[p.mode] || p.mode}</td>
              <td className="cell-muted">{CI_STATUS_LABELS[p.status] || p.status}</td>
              <td><GateBadge status={p.gateStatus} running={['received', 'running'].includes(p.status)} /></td>
              <td className="cell-muted">
                {p.summary?.total !== undefined ? `${p.summary.passed} passed · ${p.summary.failed} failed · ${p.summary.notRun + p.summary.blocked} not run` : '—'}
              </td>
              <td className="cell-muted col-captured">{formatDateTime(p.createdAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const RULE_LABELS = {
  criticalSmokeTestsPass: 'Critical and smoke tests pass',
  noConfirmedCriticalDefects: 'No confirmed critical defects',
  requiredSuitesComplete: 'Required test suites complete',
  noInfrastructureErrors: 'No infrastructure errors',
  minExecutionCoverage: 'Minimum execution coverage',
  minPassPercentage: 'Minimum pass percentage',
  requireApprovedTestsForCodeChanges: 'Approved tests cover every code change',
};
const ruleValue = (value) => (value === true ? 'On' : value === false ? 'Off' : value === null ? 'Off' : `${value}%`);

function Gates({ settings, pipelines }) {
  const gates = settings.gates;
  const recent = pipelines.filter((p) => p.gateStatus).slice(0, 10);
  return (
    <>
      <section className="panel" aria-labelledby="ci-gate-config-heading">
        <div className="panel-header">
          <h2 id="ci-gate-config-heading">Quality gate configuration</h2>
        </div>
        <p className="muted">
          From <code>{gates.source === 'defaults' ? 'built-in defaults' : gates.source}</code>. Change it with a reviewed pull request; pull requests are judged by the version on
          their target branch. {gates.config?.enforce === false && <strong>Not enforced: a failed gate does not fail the workflow.</strong>}
        </p>
        {gates.errors?.length > 0 && <p className="notice notice-error" role="alert">Configuration problems: {gates.errors.join(' ')}</p>}
        {gates.config && (
          <dl className="qa-ci-settings" data-testid="ci-gate-rules">
            {Object.entries(gates.config.rules).map(([key, value]) => (
              <div key={key}>
                <dt>{RULE_LABELS[key] || key}</dt>
                <dd>{ruleValue(value)}</dd>
              </div>
            ))}
            <div>
              <dt>Data-changing tests in CI</dt>
              <dd>{gates.config.policy.runDataChangingTests ? 'Run' : 'Not run'}</dd>
            </div>
            <div>
              <dt>No test execution for</dt>
              <dd>{gates.config.policy.skipExecutionFor.join(', ').replaceAll('_', ' ') || 'Every change runs tests'}</dd>
            </div>
            <div>
              <dt>Defects</dt>
              <dd>{{ draft: 'Drafts only', approval: 'Drafts that wait for a person’s approval', create: 'Created automatically (not on CI runners)' }[gates.config.policy.defects]}</dd>
            </div>
          </dl>
        )}
      </section>
      <section className="panel" aria-labelledby="ci-gate-results-heading">
        <div className="panel-header">
          <h2 id="ci-gate-results-heading">Recent gate results</h2>
        </div>
        {recent.length === 0 ? (
          <p className="muted">No gate has been evaluated yet.</p>
        ) : (
          <ul className="qa-ci-gate-list" data-testid="ci-gate-results">
            {recent.map((p) => (
              <li key={p.id}>
                <GateBadge status={p.gateStatus} /> <Link to={`/qa-agent/ci/${p.id}`}>{p.pipelineKey}</Link>{' '}
                <span className="muted">{p.branch || 'detached'} @ {shortSha(p.headSha)}</span>
                {p.gate?.reasons?.length > 0 && <span className="qa-small"> · {p.gate.reasons.join("; ")}</span>}
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

function Settings({ settings, onSynced }) {
  const preview = useApiLoad((signal) => fetchQaCiCatalogPreview(signal), []).load;
  const [sync, setSync] = useState({ busy: false, result: null, error: '' });
  const [download, setDownload] = useState({ busy: false, error: '' });

  async function runSync() {
    setSync({ busy: true, result: null, error: '' });
    try {
      const result = await syncQaCiFromGithub();
      setSync({ busy: false, result, error: '' });
      onSynced();
    } catch (error) {
      setSync({ busy: false, result: null, error: describeError(error) });
    }
  }

  async function exportCatalog() {
    setDownload({ busy: true, error: '' });
    try {
      await downloadQaCiCatalog();
      setDownload({ busy: false, error: '' });
    } catch (error) {
      setDownload({ busy: false, error: describeError(error) });
    }
  }

  const rows = [
    ['Pipelines', settings.enabled ? 'Enabled' : 'Disabled (QA_CI_ENABLED=false)'],
    ['This backend', settings.runner ? 'CI runner (imports the catalog into its throw-away database)' : 'Dashboard (receives results from GitHub)'],
    ['AI for pipelines', settings.ai ? 'On: drafts and failure analysis (never for forks, never approves)' : settings.aiSwitch ? 'Off here: no Gemini key or model on this backend' : 'Off (QA_CI_AI=false)'],
    ['Workflow', settings.workflowFile],
    ['Quality gates file', settings.gatesFile],
    ['Approved-test catalog', settings.catalogFile],
    ['Pipeline time limit', `${settings.pipelineTimeoutMinutes} minutes`],
    ['GitHub repository', settings.github.repository || 'Not configured (QA_CI_GITHUB_REPOSITORY)'],
    ['GitHub sync', settings.github.syncConfigured ? `Configured (workflow ${settings.github.workflow})` : 'Not configured: set QA_CI_GITHUB_REPOSITORY and QA_CI_GITHUB_TOKEN (read-only Actions access)'],
    ['Notifications', 'GitHub job summary and one pull request comment'],
  ];
  return (
    <>
      <section className="panel" aria-labelledby="ci-settings-heading">
        <div className="panel-header">
          <h2 id="ci-settings-heading">CI/CD settings</h2>
        </div>
        <p className="muted">Read-only: set in backend/.env and in the workflow file (see docs/QA_AGENT.md, “CI/CD pipeline”).</p>
        <dl className="qa-ci-settings" data-testid="ci-settings">
          {rows.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="panel" aria-labelledby="ci-catalog-heading">
        <div className="panel-header">
          <h2 id="ci-catalog-heading">Approved-test catalog</h2>
        </div>
        <p className="muted">
          CI runners start with an empty database: they run only the tests in <code>{settings.catalogFile}</code>. Export the approved test cases here, commit the file in a pull
          request, and its review decides what CI runs. Drafts are never exported.
        </p>
        {preview.status === 'ready' && (
          <p data-testid="ci-catalog-preview">
            {preview.data.testCases} approved test case(s) in {preview.data.features} feature(s), {preview.data.automated} with validated automation.
            {preview.data.excluded.length > 0 && <> {preview.data.excluded.length} left out because they look like they contain a secret.</>}
          </p>
        )}
        <button type="button" className="btn btn-secondary" onClick={exportCatalog} disabled={download.busy}>
          {download.busy ? 'Exporting…' : 'Export catalog.json'}
        </button>
        {download.error && <p className="notice notice-error" role="alert">{download.error}</p>}
      </section>

      <section className="panel" aria-labelledby="ci-sync-heading">
        <div className="panel-header">
          <h2 id="ci-sync-heading">Results from GitHub</h2>
        </div>
        <p className="muted">Imports finished pipelines from their “qa-agent-results” artifacts: results, screenshots, failure analyses and defect drafts. Each is imported once.</p>
        <button type="button" className="btn btn-primary" onClick={runSync} disabled={sync.busy || !settings.github.syncConfigured}>
          {sync.busy ? 'Syncing…' : 'Sync from GitHub'}
        </button>
        {sync.result && (
          <p className="notice" role="status" data-testid="ci-sync-result">
            Checked {sync.result.checked} workflow run(s): {sync.result.imported.length} imported{sync.result.imported.length ? ` (${sync.result.imported.join(', ')})` : ''},{' '}
            {sync.result.skipped} already imported or without results{sync.result.errors.length ? `, ${sync.result.errors.length} could not be imported` : ''}.
          </p>
        )}
        {sync.result?.errors.length > 0 && (
          <ul className="qa-small">
            {sync.result.errors.map((e) => <li key={e}>{e}</li>)}
          </ul>
        )}
        {sync.error && <p className="notice notice-error" role="alert">{sync.error}</p>}
      </section>
    </>
  );
}

function QaCiPage() {
  const [params, setParams] = useSearchParams();
  const tab = TABS.some(([id]) => id === params.get('tab')) ? params.get('tab') : 'overview';
  const { load, reload } = useApiLoad((signal) => fetchQaCiDashboard(signal), []);
  const list = useApiLoad((signal) => fetchQaCiPipelines(null, signal), []);
  const running = load.status === 'ready' && load.data.metrics.running > 0;
  const reloadAll = () => {
    reload();
    list.reload();
  };
  usePolling(running, reload);
  usePolling(running, list.reload);

  return (
    <div className="qa-page">
      <header className="page-header">
        <h1>CI/CD Automation</h1>
        <p className="page-subtitle">
          The QA Agent on every push, pull request, merge, nightly and manual run (GitHub Actions). Pipelines here come from GitHub or from this backend. Every number comes from a real pipeline.
        </p>
      </header>

      <nav className="details-tabs" aria-label="CI/CD sections">
        {TABS.map(([id, label]) => (
          <Link key={id} to={`?tab=${id}`} className={`details-tab${tab === id ? ' active' : ''}`} aria-current={tab === id ? 'page' : undefined} onClick={(e) => { e.preventDefault(); setParams({ tab: id }); }}>
            {label}
          </Link>
        ))}
      </nav>

      {(load.status === 'error' || list.load.status === 'error') && (
        <StateMessage type="error" title="Could not load the CI/CD pipelines" action={<button type="button" className="btn btn-secondary" onClick={reloadAll}>Try again</button>}>
          {(load.error || list.load.error).message}
        </StateMessage>
      )}
      {load.status === 'loading' && !load.data && <StateMessage type="loading" title="Loading pipelines…" />}

      {load.data && tab === 'overview' && <Overview dashboard={load.data} />}
      {list.load.data && tab === 'history' && <History pipelines={list.load.data} />}
      {load.data && list.load.data && tab === 'gates' && <Gates settings={load.data.settings} pipelines={list.load.data} />}
      {load.data && tab === 'settings' && <Settings settings={load.data.settings} onSynced={reloadAll} />}
    </div>
  );
}

export default QaCiPage;
