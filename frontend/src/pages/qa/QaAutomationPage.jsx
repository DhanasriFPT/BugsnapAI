// AI QA Agent → Automation: approved test cases, their generated Playwright tests, and starting runs.
import { useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { fetchQaAutomation, fetchQaFeatures, generateQaAutomation, startQaRun } from '../../services/qaAgentApi.js';
import { useApiLoad } from '../../hooks/useApiLoad.js';
import StateMessage from '../../components/StateMessage.jsx';
import ConfirmDialog from '../../components/ConfirmDialog.jsx';
import Icon from '../../components/Icon.jsx';
import QaEnvironmentPanel from '../../components/qa/QaEnvironmentPanel.jsx';
import { DestructiveBadge, PriorityBadge } from '../../components/qa/TestCaseBadges.jsx';
import { RESULT_STATUS_LABELS, SCRIPT_STATUS_LABELS, TEST_TYPE_LABELS, outcomeTone } from '../../components/qa/qaLabels.js';

const MAX_AUTOMATE = 20;
const EXECUTED_BY_KEY = 'bugsnap.qaAgent.executedBy';

function AutomationStatus({ automation }) {
  const script = automation.script;
  if (!script) return <span className="muted">Not generated</span>;
  return (
    <span className="qa-automation-status">
      <span className={`pill ${outcomeTone(script.status)}`}>{SCRIPT_STATUS_LABELS[script.status]}</span>
      {!automation.runnable && script.status === 'validated' && <span className="tab-badge tab-badge-warn" title={automation.blocker}>Out of date</span>}
      {automation.needsApproval && <span className="pill pill-warn" title="Destructive or changes data: needs approval for each run">Needs approval</span>}
    </span>
  );
}

function QaAutomationPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const featureId = searchParams.get('featureId') || '';
  const { load, reload } = useApiLoad((signal) => fetchQaAutomation({ featureId }, signal), [featureId]);
  const features = useApiLoad((signal) => fetchQaFeatures(signal), []);
  const testCases = useMemo(() => load.data ?? [], [load.data]);

  const [selected, setSelected] = useState(() => new Set());
  const [envRefresh, setEnvRefresh] = useState(0);
  const [generation, setGeneration] = useState({ busy: false, error: '', message: '' });
  const [runDialog, setRunDialog] = useState({ open: false, busy: false, error: '' });
  const [approvals, setApprovals] = useState(() => new Set());
  const [executedBy, setExecutedBy] = useState(() => localStorage.getItem(EXECUTED_BY_KEY) || '');

  const selectedCases = testCases.filter((c) => selected.has(c.id));
  const toAutomate = selectedCases.filter((c) => c.automationFeasibility === 'automatable');
  const toRun = selectedCases.filter((c) => c.automation.runnable);
  const needApproval = toRun.filter((c) => c.automation.needsApproval);
  const featureCount = new Set(toAutomate.map((c) => c.feature.id)).size;

  let generateBlocker = '';
  if (toAutomate.length === 0) generateBlocker = 'Select automatable test cases.';
  else if (featureCount > 1) generateBlocker = 'Select test cases of one feature at a time.';
  else if (toAutomate.length > MAX_AUTOMATE) generateBlocker = `Select at most ${MAX_AUTOMATE} test cases.`;

  function onSelect(ids, checked) {
    setSelected((current) => {
      const next = new Set(current);
      ids.forEach((id) => (checked ? next.add(id) : next.delete(id)));
      return next;
    });
  }

  async function generate() {
    setGeneration({ busy: true, error: '', message: '' });
    try {
      const result = await generateQaAutomation(toAutomate.map((c) => c.id));
      const ok = result.scripts.filter((s) => s.status === 'validated').length;
      const notOk = result.scripts.length - ok;
      setGeneration({
        busy: false,
        error: '',
        message: `Generated automation for ${result.scripts.length} test case(s): ${ok} validated${notOk ? `, ${notOk} not usable (see their status)` : ''}.${
          result.skipped.length ? ` Skipped (changed meanwhile): ${result.skipped.join(', ')}.` : ''
        }`,
      });
      reload();
    } catch (error) {
      setGeneration({ busy: false, error: error.message, message: '' });
    } finally {
      setEnvRefresh((n) => n + 1);
    }
  }

  async function run() {
    setRunDialog((current) => ({ ...current, busy: true, error: '' }));
    localStorage.setItem(EXECUTED_BY_KEY, executedBy.trim());
    try {
      const started = await startQaRun({
        testCaseIds: toRun.map((c) => c.id),
        approveDestructive: needApproval.filter((c) => approvals.has(c.id)).map((c) => c.id),
        executedBy: executedBy.trim(),
      });
      navigate(`/qa-agent/runs/${started.id}`);
    } catch (error) {
      const details = error.details?.length ? ` ${error.details.map((d) => `${d.field}: ${d.message}`).join(' ')}` : '';
      setRunDialog((current) => ({ ...current, busy: false, error: `${error.message}${details}` }));
    }
  }

  const allSelected = testCases.length > 0 && testCases.every((c) => selected.has(c.id));

  return (
    <div className="qa-page">
      <header className="page-header page-header-row">
        <div>
          <h1>Automation</h1>
          <p className="page-subtitle">
            Approved test cases become Playwright tests: the AI plans the steps from the real pages, BugSnap checks the plan and writes the
            TypeScript. Runs use an isolated QA instance, never your data.
          </p>
        </div>
        <Link to="/qa-agent/runs" className="btn btn-secondary">
          <Icon name="list" size={16} /> Test Runs
        </Link>
      </header>

      <QaEnvironmentPanel refreshKey={envRefresh} />

      <section className="panel" aria-labelledby="qa-automation-heading">
        <div className="panel-header">
          <h2 id="qa-automation-heading">
            Approved test cases
            {load.status === 'ready' && <span className="panel-count">{testCases.length}</span>}
          </h2>
        </div>
        <div className="toolbar qa-filters">
          <label className="qa-filter">
            <span>Feature</span>
            <select
              className="select"
              value={featureId}
              onChange={(e) => {
                setSearchParams(e.target.value ? { featureId: e.target.value } : {});
                setSelected(new Set());
              }}
            >
              <option value="">All features</option>
              {(features.load.data ?? []).map((f) => (
                <option key={f.id} value={f.id}>
                  {f.featureKey} · {f.name}
                </option>
              ))}
            </select>
          </label>
        </div>

        {generation.busy && (
          <p className="notice notice-info" role="status" data-testid="automation-progress">
            Starting the QA instance if needed, reading its pages and asking the AI for step plans. This can take a minute.
          </p>
        )}
        {generation.message && (
          <p className="notice notice-success" role="status" data-testid="automation-result">
            {generation.message}
          </p>
        )}
        {generation.error && <p className="notice notice-error" role="alert" data-testid="automation-error">{generation.error}</p>}

        {selected.size > 0 && (
          <div className="qa-bulk-bar" data-testid="automation-actions">
            <strong>{selected.size} selected</strong>
            <button type="button" className="btn btn-small btn-secondary" onClick={generate} disabled={Boolean(generateBlocker) || generation.busy} title={generateBlocker || undefined}>
              <Icon name="spark" size={14} /> {generation.busy ? 'Generating…' : 'Generate automation'}
            </button>
            <button
              type="button"
              className="btn btn-small btn-primary"
              disabled={toRun.length === 0 || generation.busy}
              title={toRun.length === 0 ? 'None of the selected test cases has validated, up-to-date automation.' : undefined}
              onClick={() => {
                setApprovals(new Set());
                setRunDialog({ open: true, busy: false, error: '' });
              }}
            >
              <Icon name="arrowRight" size={14} /> Run {toRun.length || ''}
            </button>
            {toRun.length > 0 && toRun.length < selected.size && (
              <span className="muted qa-small">{selected.size - toRun.length} selected case(s) cannot run yet and will be left out.</span>
            )}
          </div>
        )}

        {load.status === 'loading' && !load.data && <StateMessage type="loading" title="Loading test cases…" />}
        {load.status === 'error' && (
          <StateMessage type="error" title="Could not load test cases" action={<button type="button" className="btn btn-secondary" onClick={reload}>Try again</button>}>
            {load.error.message}
          </StateMessage>
        )}
        {load.data && testCases.length === 0 && (
          <StateMessage
            type="empty"
            title="No approved test cases"
            action={
              <Link to="/qa-agent/test-cases" className="btn btn-primary">
                Open the Test Case Repository
              </Link>
            }
          >
            Only approved test cases can be automated. Review and approve them in the repository.
          </StateMessage>
        )}
        {testCases.length > 0 && (
          <div className="table-scroll">
            <table className="captures-table qa-table" data-testid="automation-table">
              <caption className="visually-hidden">Approved test cases and their automation</caption>
              <thead>
                <tr>
                  <th scope="col" className="qa-select-col">
                    <input type="checkbox" aria-label="Select all test cases" checked={allSelected} onChange={(e) => onSelect(testCases.map((c) => c.id), e.target.checked)} />
                  </th>
                  <th scope="col">Test case</th>
                  <th scope="col">Priority</th>
                  <th scope="col">Type</th>
                  <th scope="col">Automation</th>
                  <th scope="col">Last result</th>
                </tr>
              </thead>
              <tbody>
                {testCases.map((testCase) => (
                  <tr key={testCase.id} className={selected.has(testCase.id) ? 'row-selected' : undefined}>
                    <td className="qa-select-col">
                      <input type="checkbox" aria-label={`Select ${testCase.caseKey}`} checked={selected.has(testCase.id)} onChange={(e) => onSelect([testCase.id], e.target.checked)} />
                    </td>
                    <td>
                      <Link to={`/qa-agent/test-cases/${testCase.id}`} className="cell-title">
                        {testCase.title}
                      </Link>
                      <span className="cell-id">
                        {testCase.caseKey} · {testCase.feature.featureKey}
                      </span>
                      <span className="qa-badges">
                        <DestructiveBadge testCase={testCase} />
                      </span>
                    </td>
                    <td>
                      <PriorityBadge priority={testCase.priority} />
                    </td>
                    <td className="cell-muted">{TEST_TYPE_LABELS[testCase.testType]}</td>
                    <td>
                      {testCase.automationFeasibility === 'manual_required' ? <span className="muted">Manual only</span> : <AutomationStatus automation={testCase.automation} />}
                    </td>
                    <td>
                      {testCase.lastResult ? (
                        <Link to={`/qa-agent/runs/${testCase.lastResult.runId}`} className={`pill ${outcomeTone(testCase.lastResult.status)}`}>
                          {RESULT_STATUS_LABELS[testCase.lastResult.status]} · {testCase.lastResult.runKey}
                        </Link>
                      ) : (
                        <span className="muted">Never run</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <ConfirmDialog
        open={runDialog.open}
        title={`Run ${toRun.length} test case(s)?`}
        confirmLabel="Start run"
        confirmVariant="primary"
        busyLabel="Starting…"
        busy={runDialog.busy}
        error={runDialog.error}
        onConfirm={run}
        onCancel={() => setRunDialog({ open: false, busy: false, error: '' })}
      >
        <p>
          The QA instance’s database is emptied, then the tests run in headless Chromium ({toRun.length} test case(s)). Results are exactly what
          Playwright reports.
        </p>
        <label className="field-label" htmlFor="qa-executed-by">
          Executed by (optional)
        </label>
        <input id="qa-executed-by" className="input" maxLength={100} value={executedBy} onChange={(e) => setExecutedBy(e.target.value)} />
        {needApproval.length > 0 && (
          <fieldset className="qa-fieldset qa-approvals" data-testid="destructive-approvals">
            <legend className="field-label">These tests delete or change data. Approve each one to run it:</legend>
            {needApproval.map((c) => (
              <label key={c.id} className="checkbox">
                <input
                  type="checkbox"
                  checked={approvals.has(c.id)}
                  onChange={(e) =>
                    setApprovals((current) => {
                      const next = new Set(current);
                      if (e.target.checked) next.add(c.id);
                      else next.delete(c.id);
                      return next;
                    })
                  }
                />
                Approve {c.caseKey}: {c.title}
              </label>
            ))}
          </fieldset>
        )}
      </ConfirmDialog>
    </div>
  );
}

export default QaAutomationPage;
