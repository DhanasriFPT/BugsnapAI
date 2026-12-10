// AI QA Agent → Test Case Repository: every test case, filterable, with bulk approve /
// regenerate / delete drafts, and CSV / Excel export of exactly what the filters show.
import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  approveQaTestCases,
  deleteQaDraftTestCases,
  downloadQaTestCases,
  fetchQaFeatures,
  fetchQaTestCases,
  regenerateQaTestCases,
} from '../../services/qaAgentApi.js';
import { useApiLoad } from '../../hooks/useApiLoad.js';
import StateMessage from '../../components/StateMessage.jsx';
import ConfirmDialog from '../../components/ConfirmDialog.jsx';
import Icon from '../../components/Icon.jsx';
import TestCaseTable from '../../components/qa/TestCaseTable.jsx';
import { CASE_STATUS_LABELS, PRIORITY_LABELS, SCENARIO_TYPE_LABELS, TEST_TYPE_LABELS, options } from '../../components/qa/qaLabels.js';

const FILTERS = [
  { key: 'status', label: 'Status', options: options(CASE_STATUS_LABELS) },
  { key: 'priority', label: 'Priority', options: options(PRIORITY_LABELS) },
  { key: 'testType', label: 'Type', options: options(TEST_TYPE_LABELS) },
  { key: 'scenarioType', label: 'Scenario', options: options(SCENARIO_TYPE_LABELS) },
];
const FILTER_KEYS = ['featureId', 'review', ...FILTERS.map((f) => f.key)];
const MAX_REGENERATE = 20;

function QaTestCasesPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const filters = useMemo(
    () => Object.fromEntries(FILTER_KEYS.map((key) => [key, searchParams.get(key) || ''])),
    [searchParams]
  );
  const filterKey = JSON.stringify(filters);
  const { load, reload } = useApiLoad((signal) => fetchQaTestCases(filters, signal), [filterKey]);
  const features = useApiLoad((signal) => fetchQaFeatures(signal), []);
  const testCases = load.data ?? [];

  const [selected, setSelected] = useState(() => new Set());
  const [action, setAction] = useState({ kind: null, busy: false, error: '', message: '' });
  const [instructions, setInstructions] = useState('');
  const [exporting, setExporting] = useState({ format: null, error: '' });

  const selectedCases = testCases.filter((c) => selected.has(c.id));
  const selectedDrafts = selectedCases.filter((c) => c.status === 'draft');
  const selectedFeatures = new Set(selectedCases.map((c) => c.feature.id));
  const filtered = FILTER_KEYS.some((key) => filters[key]);

  function setFilter(key, value) {
    const next = new URLSearchParams(searchParams);
    if (value) next.set(key, value);
    else next.delete(key);
    setSearchParams(next);
    setSelected(new Set());
  }

  function onSelect(ids, checked) {
    setSelected((current) => {
      const next = new Set(current);
      ids.forEach((id) => (checked ? next.add(id) : next.delete(id)));
      return next;
    });
  }

  async function run(kind, work) {
    setAction({ kind, busy: true, error: '', message: '' });
    try {
      const message = await work();
      setAction({ kind: null, busy: false, error: '', message });
      setSelected(new Set());
      setInstructions('');
      reload();
    } catch (error) {
      setAction({ kind, busy: false, error: error.message, message: '' });
    }
  }

  const approve = () =>
    run('approve', async () => {
      const result = await approveQaTestCases([...selected]);
      return `Approved ${result.approved.length} test case(s).${result.alreadyApproved.length ? ` ${result.alreadyApproved.length} were already approved.` : ''}`;
    });

  const regenerate = () =>
    run('regenerate', async () => {
      const result = await regenerateQaTestCases(selectedDrafts.map((c) => c.id), instructions.trim());
      return `Regenerated ${result.testCases.length} test case(s). They are still drafts.`;
    });

  const removeDrafts = () =>
    run('delete', async () => {
      const result = await deleteQaDraftTestCases(selectedDrafts.map((c) => c.id));
      return `Deleted ${result.deleted.length} draft(s).${result.keptApproved.length ? ` Kept approved: ${result.keptApproved.join(', ')}.` : ''}`;
    });

  async function download(format) {
    setExporting({ format, error: '' });
    try {
      await downloadQaTestCases(format, filters);
      setExporting({ format: null, error: '' });
    } catch (error) {
      setExporting({ format: null, error: error.message });
    }
  }

  let regenerateBlocker = '';
  if (selectedDrafts.length === 0) regenerateBlocker = 'Select draft test cases to regenerate.';
  else if (selectedFeatures.size > 1) regenerateBlocker = 'Select test cases of one feature at a time.';
  else if (selectedDrafts.length > MAX_REGENERATE) regenerateBlocker = `Select at most ${MAX_REGENERATE} test cases.`;

  return (
    <div className="qa-page">
      <header className="page-header page-header-row">
        <div>
          <h1>Test Case Repository</h1>
          <p className="page-subtitle">
            Every generated or edited test case. AI-generated cases are drafts until a person approves them; only approved cases go on to
            automation.
          </p>
        </div>
        <Link to="/qa-agent/generate" className="btn btn-primary">
          <Icon name="spark" size={16} />
          Generate Test Cases
        </Link>
      </header>

      <section className="panel" aria-labelledby="qa-cases-heading">
        <div className="panel-header">
          <h2 id="qa-cases-heading">
            Test cases
            {load.status === 'ready' && <span className="panel-count">{testCases.length}</span>}
          </h2>
          <div className="qa-export-buttons">
            <button type="button" className="btn btn-small btn-secondary" onClick={() => download('csv')} disabled={Boolean(exporting.format) || testCases.length === 0}>
              <Icon name="download" size={14} /> {exporting.format === 'csv' ? 'Exporting…' : 'CSV'}
            </button>
            <button type="button" className="btn btn-small btn-secondary" onClick={() => download('xlsx')} disabled={Boolean(exporting.format) || testCases.length === 0}>
              <Icon name="download" size={14} /> {exporting.format === 'xlsx' ? 'Exporting…' : 'Excel'}
            </button>
          </div>
        </div>

        <div className="toolbar qa-filters" data-testid="test-case-filters">
          <label className="qa-filter">
            <span>Feature</span>
            <select className="select" value={filters.featureId} onChange={(e) => setFilter('featureId', e.target.value)}>
              <option value="">All features</option>
              {(features.load.data ?? []).map((f) => (
                <option key={f.id} value={f.id}>
                  {f.featureKey} · {f.name}
                </option>
              ))}
            </select>
          </label>
          {FILTERS.map((filter) => (
            <label key={filter.key} className="qa-filter">
              <span>{filter.label}</span>
              <select className="select" value={filters[filter.key]} onChange={(e) => setFilter(filter.key, e.target.value)}>
                <option value="">All</option>
                {filter.options.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
          ))}
          <label className="checkbox qa-filter-check">
            <input type="checkbox" checked={filters.review === 'true'} onChange={(e) => setFilter('review', e.target.checked ? 'true' : '')} />
            Needs review only
          </label>
        </div>

        {exporting.error && <p className="notice notice-error" role="alert">{exporting.error}</p>}
        {action.message && <p className="notice notice-success" role="status" data-testid="bulk-result">{action.message}</p>}
        {action.error && !action.kind && <p className="notice notice-error" role="alert">{action.error}</p>}

        {selected.size > 0 && (
          <div className="qa-bulk-bar" data-testid="bulk-actions">
            <strong>{selected.size} selected</strong>
            <button type="button" className="btn btn-small btn-primary" onClick={() => setAction({ kind: 'approve', busy: false, error: '', message: '' })}>
              <Icon name="checkCircle" size={14} /> Approve
            </button>
            <button
              type="button"
              className="btn btn-small btn-secondary"
              disabled={Boolean(regenerateBlocker)}
              title={regenerateBlocker || undefined}
              onClick={() => setAction({ kind: 'regenerate', busy: false, error: '', message: '' })}
            >
              <Icon name="spark" size={14} /> Regenerate
            </button>
            <button
              type="button"
              className="btn btn-small btn-ghost-danger"
              disabled={selectedDrafts.length === 0}
              onClick={() => setAction({ kind: 'delete', busy: false, error: '', message: '' })}
            >
              <Icon name="trash" size={14} /> Delete drafts
            </button>
            <button type="button" className="btn btn-small btn-secondary" onClick={() => setSelected(new Set())}>
              Clear selection
            </button>
            {regenerateBlocker && selectedDrafts.length > 0 && <span className="muted qa-small">{regenerateBlocker}</span>}
          </div>
        )}

        {load.status === 'loading' && !load.data && <StateMessage type="loading" title="Loading test cases…" />}
        {load.status === 'error' && (
          <StateMessage type="error" title="Could not load test cases" action={<button type="button" className="btn btn-secondary" onClick={reload}>Try again</button>}>
            {load.error.message}
          </StateMessage>
        )}
        {load.data && testCases.length === 0 && (
          filtered ? (
            <StateMessage type="info" title="No test cases match these filters" />
          ) : (
            <StateMessage
              type="empty"
              title="No test cases yet"
              action={
                <Link to="/qa-agent/generate" className="btn btn-primary">
                  <Icon name="spark" size={16} /> Generate Test Cases
                </Link>
              }
            >
              Generate test cases for a feature. They appear here as drafts for review.
            </StateMessage>
          )
        )}
        {testCases.length > 0 && <TestCaseTable testCases={testCases} selected={selected} onSelect={onSelect} />}
      </section>

      <ConfirmDialog
        open={action.kind === 'approve'}
        title={`Approve ${selected.size} test case(s)?`}
        confirmLabel="Approve"
        confirmVariant="primary"
        busyLabel="Approving…"
        busy={action.busy}
        error={action.error}
        onConfirm={approve}
        onCancel={() => setAction({ kind: null, busy: false, error: '', message: '' })}
      >
        Approved test cases can be automated in the next step.
        {selectedCases.some((c) => c.requiresReview) && (
          <strong> {selectedCases.filter((c) => c.requiresReview).length} of them are marked “Needs review” — check them first.</strong>
        )}
      </ConfirmDialog>

      <ConfirmDialog
        open={action.kind === 'regenerate'}
        title={`Regenerate ${selectedDrafts.length} draft(s)?`}
        confirmLabel="Regenerate"
        confirmVariant="primary"
        busyLabel="Regenerating…"
        busy={action.busy}
        error={action.error}
        onConfirm={regenerate}
        onCancel={() => setAction({ kind: null, busy: false, error: '', message: '' })}
      >
        <p>The AI rewrites the selected drafts and replaces their content. Their IDs stay the same.</p>
        <label className="field-label" htmlFor="qa-regenerate-instructions">
          Guidance for the AI (optional)
        </label>
        <textarea
          id="qa-regenerate-instructions"
          className="input"
          rows={3}
          maxLength={2000}
          value={instructions}
          disabled={action.busy}
          onChange={(e) => setInstructions(e.target.value)}
        />
      </ConfirmDialog>

      <ConfirmDialog
        open={action.kind === 'delete'}
        title={`Delete ${selectedDrafts.length} draft(s)?`}
        confirmLabel="Delete drafts"
        busyLabel="Deleting…"
        busy={action.busy}
        error={action.error}
        onConfirm={removeDrafts}
        onCancel={() => setAction({ kind: null, busy: false, error: '', message: '' })}
      >
        Only drafts are deleted. {selectedCases.length - selectedDrafts.length > 0 && `${selectedCases.length - selectedDrafts.length} approved case(s) in the selection are kept.`}
      </ConfirmDialog>
    </div>
  );
}

export default QaTestCasesPage;
