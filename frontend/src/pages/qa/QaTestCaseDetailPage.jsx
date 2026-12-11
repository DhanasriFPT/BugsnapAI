// AI QA Agent → one test case: view, edit (with version check), approve / reopen,
// regenerate with guidance, delete (drafts only).
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  approveQaTestCases,
  deleteQaTestCase,
  fetchQaFeature,
  fetchQaTestCase,
  regenerateQaTestCases,
  reopenQaTestCase,
  updateQaTestCase,
} from '../../services/qaAgentApi.js';
import { useApiLoad } from '../../hooks/useApiLoad.js';
import Icon from '../../components/Icon.jsx';
import StateMessage from '../../components/StateMessage.jsx';
import ConfirmDialog from '../../components/ConfirmDialog.jsx';
import TestCaseFields, { bodyFromForm, formFromTestCase, testCaseErrorsOf } from '../../components/qa/TestCaseFields.jsx';
import { AgentApprovedBadge, CaseStatusBadge, DestructiveBadge, PriorityBadge, ReviewBadge } from '../../components/qa/TestCaseBadges.jsx';
import {
  AUTOMATION_STATUS_LABELS,
  FEASIBILITY_LABELS,
  SCENARIO_TYPE_LABELS,
  SEVERITY_LABELS,
  TAG_LABELS,
  TEST_TYPE_LABELS,
} from '../../components/qa/qaLabels.js';
import TestCaseAutomation from '../../components/qa/TestCaseAutomation.jsx';
import { formatDateTime } from '../../utils/format.js';

function riskRefs(feature) {
  return feature.risk.reasons.map((_, i) => `RISK-${i + 1}`);
}

function CaseView({ testCase }) {
  const none = <span className="muted">None</span>;
  return (
    <dl className="meta-list qa-requirements" data-testid="test-case-view">
      <dt>Module</dt>
      <dd>{testCase.module}</dd>
      <dt>Scenario</dt>
      <dd>
        {SCENARIO_TYPE_LABELS[testCase.scenarioType]}
        {testCase.scenario?.title && <span className="muted"> · {testCase.scenario.ref}: {testCase.scenario.title}</span>}
      </dd>
      <dt>Description</dt>
      <dd className="qa-prewrap">{testCase.description || none}</dd>
      <dt>Preconditions</dt>
      <dd>{testCase.preconditions.length ? <ul className="qa-plain-list">{testCase.preconditions.map((p, i) => <li key={i}>{p}</li>)}</ul> : none}</dd>
      <dt>Test data</dt>
      <dd>
        {testCase.testData.length ? (
          <ul className="qa-plain-list">
            {testCase.testData.map((d, i) => (
              <li key={i}>
                <code>{d.name}</code>: {d.value}
              </li>
            ))}
          </ul>
        ) : (
          none
        )}
      </dd>
      <dt>Steps</dt>
      <dd>
        <ol className="qa-steps" data-testid="test-case-steps">
          {testCase.steps.map((step, i) => (
            <li key={i}>{step}</li>
          ))}
        </ol>
      </dd>
      <dt>Expected result</dt>
      <dd className="qa-prewrap" data-testid="expected-result">{testCase.expectedResult}</dd>
      <dt>Severity if it fails</dt>
      <dd>{testCase.severity ? SEVERITY_LABELS[testCase.severity] : 'Not applicable'}</dd>
      <dt>Test type</dt>
      <dd>{TEST_TYPE_LABELS[testCase.testType]}</dd>
      <dt>Automation</dt>
      <dd>
        {FEASIBILITY_LABELS[testCase.automationFeasibility]} · {AUTOMATION_STATUS_LABELS[testCase.automationStatus]}
        {testCase.manualReason && <div className="muted">{testCase.manualReason}</div>}
      </dd>
      <dt>Requirement references</dt>
      <dd data-testid="requirement-refs">{testCase.requirementRefs.length ? testCase.requirementRefs.join(', ') : none}</dd>
      <dt>Tags</dt>
      <dd>{testCase.tags.length ? testCase.tags.map((t) => TAG_LABELS[t]).join(', ') : none}</dd>
    </dl>
  );
}

function QaTestCaseDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { load, reload, setData } = useApiLoad((signal) => fetchQaTestCase(id, signal), [id]);
  const testCase = load.data;
  const featureId = testCase?.feature.id;
  const feature = useApiLoad((signal) => (featureId ? fetchQaFeature(featureId, signal) : Promise.resolve(null)), [featureId]);

  const [editing, setEditing] = useState(null);
  const [save, setSave] = useState({ busy: false, error: null, errors: {} });
  const [status, setStatus] = useState({ busy: false, error: '' });
  const [dialog, setDialog] = useState({ kind: null, busy: false, error: '' });
  const [instructions, setInstructions] = useState('');

  const backLink = (
    <Link to="/qa-agent/test-cases" className="back-link">
      <Icon name="arrowLeft" size={16} />
      Back to Test Case Repository
    </Link>
  );

  if (load.status === 'loading' && !testCase) {
    return (
      <div className="details qa-page">
        {backLink}
        <StateMessage type="loading" title="Loading test case…" />
      </div>
    );
  }
  if (load.status === 'error') {
    const notFound = load.error.status === 404 || load.error.status === 400;
    return (
      <div className="details qa-page">
        {backLink}
        <StateMessage
          type="error"
          title={notFound ? 'Test case not found' : 'Could not load the test case'}
          action={!notFound && <button type="button" className="btn btn-secondary" onClick={reload}>Try again</button>}
        >
          {load.error.message}
        </StateMessage>
      </div>
    );
  }

  const allowedRefs = feature.load.data
    ? [...feature.load.data.acceptanceCriteria.map((c) => c.id), ...riskRefs(feature.load.data), 'REQUIREMENTS', 'DESCRIPTION']
    : [];

  async function saveEdits(event) {
    event.preventDefault();
    const body = bodyFromForm(editing, testCase);
    if (!body) return setEditing(null);
    setSave({ busy: true, error: null, errors: {} });
    try {
      setData(await updateQaTestCase(id, body));
      setEditing(null);
      setSave({ busy: false, error: null, errors: {} });
    } catch (error) {
      setSave({ busy: false, error, errors: testCaseErrorsOf(error) });
    }
  }

  async function changeStatus(work) {
    setStatus({ busy: true, error: '' });
    try {
      await work();
      reload();
      setStatus({ busy: false, error: '' });
    } catch (error) {
      setStatus({ busy: false, error: error.message });
    }
  }

  async function confirmDialog() {
    setDialog((current) => ({ ...current, busy: true, error: '' }));
    try {
      if (dialog.kind === 'delete') {
        await deleteQaTestCase(id);
        navigate('/qa-agent/test-cases');
        return;
      }
      const result = await regenerateQaTestCases([id], instructions.trim());
      setData(result.testCases[0]);
      setInstructions('');
      setDialog({ kind: null, busy: false, error: '' });
    } catch (error) {
      setDialog((current) => ({ ...current, busy: false, error: error.message }));
    }
  }

  const isDraft = testCase.status === 'draft';

  return (
    <div className="details qa-page">
      {backLink}

      <header className="bug-header">
        <div className="bug-header-meta">
          <span className="cell-id" data-testid="case-key">{testCase.caseKey}</span>
          <CaseStatusBadge status={testCase.status} />
          <PriorityBadge priority={testCase.priority} />
          <ReviewBadge testCase={testCase} />
          <AgentApprovedBadge testCase={testCase} />
          <DestructiveBadge testCase={testCase} />
          <span className="pill">{testCase.source === 'ai' ? 'AI generated' : 'Edited'}</span>
        </div>
        <h1 className="details-title">{testCase.title}</h1>
        <p className="details-reported">
          <Link to={`/qa-agent/features/${testCase.feature.id}`}>
            {testCase.feature.featureKey} · {testCase.feature.name}
          </Link>{' '}
          · Version {testCase.version} · Updated {formatDateTime(testCase.updatedAt)}
          {testCase.approvedAt && ` · Approved ${formatDateTime(testCase.approvedAt)}`}
        </p>
        <div className="qa-header-actions">
          {isDraft ? (
            <button type="button" className="btn btn-primary" disabled={status.busy || Boolean(editing)} onClick={() => changeStatus(() => approveQaTestCases([id]))}>
              <Icon name="checkCircle" size={16} /> {status.busy ? 'Approving…' : 'Approve'}
            </button>
          ) : (
            <button type="button" className="btn btn-secondary" disabled={status.busy} onClick={() => changeStatus(() => reopenQaTestCase(id))}>
              {status.busy ? 'Reopening…' : 'Reopen as draft'}
            </button>
          )}
          {isDraft && (
            <button type="button" className="btn btn-secondary" disabled={Boolean(editing)} onClick={() => setDialog({ kind: 'regenerate', busy: false, error: '' })}>
              <Icon name="spark" size={16} /> Regenerate
            </button>
          )}
          {isDraft && (
            <button type="button" className="btn btn-ghost-danger" onClick={() => setDialog({ kind: 'delete', busy: false, error: '' })}>
              <Icon name="trash" size={16} /> Delete
            </button>
          )}
        </div>
        {status.error && <p className="notice notice-error" role="alert">{status.error}</p>}
      </header>

      {testCase.requiresReview && (
        <div className="notice-block notice-block-warn" data-testid="review-reasons">
          <p className="notice-block-title">Check before approving</p>
          <ul>
            {testCase.reviewReasons.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        </div>
      )}
      {testCase.destructive && (
        <p className="notice notice-error">
          This test deletes or changes shared data. It will never run automatically without a separate approval.
        </p>
      )}

      <section className="details-card qa-card" aria-labelledby="qa-case-heading">
        <div className="qa-card-header">
          <h2 id="qa-case-heading" className="qa-card-title">
            Test case
          </h2>
          {!editing && (
            <button type="button" className="btn btn-small btn-secondary" onClick={() => setEditing(formFromTestCase(testCase))}>
              <Icon name="edit" size={14} /> Edit
            </button>
          )}
        </div>
        {editing ? (
          <form onSubmit={saveEdits} noValidate>
            {!isDraft && <p className="notice notice-info">Saving changes returns this approved test case to draft for another review.</p>}
            <TestCaseFields form={editing} onChange={setEditing} errors={save.errors} allowedRefs={allowedRefs} disabled={save.busy} />
            {save.error && Object.keys(save.errors).length === 0 && (
              <p className="notice notice-error" role="alert">
                {save.error.message}
                {save.error.code === 'TEST_CASE_VERSION_CONFLICT' && (
                  <>
                    {' '}
                    <button type="button" className="btn btn-small btn-secondary" onClick={() => { setEditing(null); setSave({ busy: false, error: null, errors: {} }); reload(); }}>
                      Reload
                    </button>
                  </>
                )}
              </p>
            )}
            <div className="qa-form-actions">
              <button type="button" className="btn btn-secondary" onClick={() => setEditing(null)} disabled={save.busy}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={save.busy}>
                {save.busy ? 'Saving…' : 'Save changes'}
              </button>
            </div>
          </form>
        ) : (
          <CaseView testCase={testCase} />
        )}
      </section>

      <TestCaseAutomation testCase={testCase} />

      <ConfirmDialog
        open={dialog.kind === 'delete'}
        title={`Delete ${testCase.caseKey}?`}
        confirmLabel="Delete test case"
        busyLabel="Deleting…"
        busy={dialog.busy}
        error={dialog.error}
        onConfirm={confirmDialog}
        onCancel={() => setDialog({ kind: null, busy: false, error: '' })}
      >
        This draft test case will be deleted.
      </ConfirmDialog>
      <ConfirmDialog
        open={dialog.kind === 'regenerate'}
        title={`Regenerate ${testCase.caseKey}?`}
        confirmLabel="Regenerate"
        confirmVariant="primary"
        busyLabel="Regenerating…"
        busy={dialog.busy}
        error={dialog.error}
        onConfirm={confirmDialog}
        onCancel={() => setDialog({ kind: null, busy: false, error: '' })}
      >
        <p>The AI rewrites this draft and replaces its content. The ID stays the same.</p>
        <label className="field-label" htmlFor="qa-case-regenerate-instructions">
          Guidance for the AI (optional)
        </label>
        <textarea
          id="qa-case-regenerate-instructions"
          className="input"
          rows={3}
          maxLength={2000}
          value={instructions}
          disabled={dialog.busy}
          onChange={(e) => setInstructions(e.target.value)}
        />
      </ConfirmDialog>
    </div>
  );
}

export default QaTestCaseDetailPage;
