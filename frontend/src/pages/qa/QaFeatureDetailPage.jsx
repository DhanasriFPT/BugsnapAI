// AI QA Agent → one feature: its requirements (editable), what its changes affect, and its risk.
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  deleteQaFeature,
  fetchQaFeature,
  fetchQaFeatureAnalysis,
  fetchQaTestCases,
  redetectQaFeature,
  updateQaFeature,
} from '../../services/qaAgentApi.js';
import { useApiLoad } from '../../hooks/useApiLoad.js';
import Icon from '../../components/Icon.jsx';
import StateMessage from '../../components/StateMessage.jsx';
import ConfirmDialog from '../../components/ConfirmDialog.jsx';
import RiskBadge from '../../components/qa/RiskBadge.jsx';
import MissingRequirements from '../../components/qa/MissingRequirements.jsx';
import ImpactDetails from '../../components/qa/ImpactDetails.jsx';
import FeatureFields, { bodyFromForm, fieldErrorsOf, formFromFeature } from '../../components/qa/FeatureFields.jsx';
import { SOURCE_LABELS, describeGitRef } from '../../components/qa/qaLabels.js';
import RequirementAnalysis from '../../components/qa/RequirementAnalysis.jsx';
import TestCaseTable from '../../components/qa/TestCaseTable.jsx';
import { formatDateTime } from '../../utils/format.js';

/** The AI's requirement analysis and the feature's test cases (Phase 2). */
function TestDesign({ featureId }) {
  const analysis = useApiLoad((signal) => fetchQaFeatureAnalysis(featureId, signal), [featureId]);
  const cases = useApiLoad((signal) => fetchQaTestCases({ featureId }, signal), [featureId]);
  const testCases = cases.load.data ?? [];
  const approved = testCases.filter((c) => c.status === 'approved').length;
  const latestRun = analysis.load.data?.runs[0];

  return (
    <>
      <section className="details-card qa-card" aria-labelledby="qa-cases-heading" data-testid="feature-test-cases">
        <div className="qa-card-header">
          <h2 id="qa-cases-heading" className="qa-card-title">
            Test cases
            {cases.load.status === 'ready' && (
              <span className="muted qa-small" data-testid="feature-case-counts">
                {' '}
                {testCases.length} total · {approved} approved · {testCases.length - approved} draft
              </span>
            )}
          </h2>
          <div className="qa-header-actions">
            {testCases.length > 0 && (
              <Link to={`/qa-agent/test-cases?featureId=${featureId}`} className="btn btn-small btn-secondary">
                Open in repository
              </Link>
            )}
            <Link to={`/qa-agent/generate?feature=${featureId}`} className="btn btn-small btn-primary">
              <Icon name="spark" size={14} /> Generate test cases
            </Link>
          </div>
        </div>
        {cases.load.status === 'error' && <p className="notice notice-error" role="alert">{cases.load.error.message}</p>}
        {cases.load.status === 'ready' && testCases.length === 0 && <p className="muted">No test cases yet. Generate them from this feature’s requirements.</p>}
        {testCases.length > 0 && <TestCaseTable testCases={testCases} showFeature={false} />}
      </section>

      <section className="details-card qa-card" aria-labelledby="qa-analysis-heading">
        <h2 id="qa-analysis-heading" className="qa-card-title">
          Requirement analysis
        </h2>
        {analysis.load.status === 'error' && <p className="notice notice-error" role="alert">{analysis.load.error.message}</p>}
        {analysis.load.status === 'ready' && !analysis.load.data.latest && (
          <p className="muted">The AI has not analysed this feature yet. It does so when you generate test cases.</p>
        )}
        {latestRun && latestRun.status === 'failed' && (
          <p className="notice notice-error" data-testid="last-run-failed">
            The last generation attempt ({formatDateTime(latestRun.startedAt)}) failed: {latestRun.errorCode}. Nothing was saved from it.
          </p>
        )}
        {analysis.load.data?.latest && <RequirementAnalysis run={analysis.load.data.latest} />}
      </section>
    </>
  );
}

function Requirements({ feature }) {
  const empty = <span className="muted">Not provided</span>;
  return (
    <dl className="meta-list qa-requirements" data-testid="feature-requirements">
      <dt>Description</dt>
      <dd className="qa-prewrap">{feature.description || empty}</dd>
      <dt>Requirements / user stories</dt>
      <dd className="qa-prewrap">{feature.requirements || empty}</dd>
      <dt>Acceptance criteria</dt>
      <dd>
        {feature.acceptanceCriteria.length === 0 ? (
          empty
        ) : (
          <ul className="qa-plain-list">
            {feature.acceptanceCriteria.map((item) => (
              <li key={item.id}>
                <span className="qa-criterion-id">{item.id}</span> {item.text}
              </li>
            ))}
          </ul>
        )}
      </dd>
      <dt>Testing scope</dt>
      <dd className="qa-prewrap">{feature.testingScope || empty}</dd>
    </dl>
  );
}

function QaFeatureDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { load, reload, setData } = useApiLoad((signal) => fetchQaFeature(id, signal), [id]);
  const feature = load.data;

  const [editing, setEditing] = useState(null); // form values while editing
  const [save, setSave] = useState({ busy: false, error: null, errors: {} });
  const [redetect, setRedetect] = useState({ busy: false, error: null, done: false });
  const [remove, setRemove] = useState({ open: false, busy: false, error: '' });

  const backLink = (
    <Link to="/qa-agent/features" className="back-link">
      <Icon name="arrowLeft" size={16} />
      Back to New Features
    </Link>
  );

  if (load.status === 'loading' && !feature) {
    return (
      <div className="details qa-page">
        {backLink}
        <StateMessage type="loading" title="Loading feature…" />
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
          title={notFound ? 'Feature not found' : 'Could not load the feature'}
          action={
            !notFound && (
              <button type="button" className="btn btn-secondary" onClick={reload}>
                Try again
              </button>
            )
          }
        >
          {load.error.message}
        </StateMessage>
      </div>
    );
  }

  async function saveEdits(event) {
    event.preventDefault();
    setSave({ busy: true, error: null, errors: {} });
    try {
      setData(await updateQaFeature(id, bodyFromForm(editing)));
      setEditing(null);
      setSave({ busy: false, error: null, errors: {} });
    } catch (error) {
      setSave({ busy: false, error, errors: fieldErrorsOf(error) });
    }
  }

  async function runRedetect() {
    setRedetect({ busy: true, error: null, done: false });
    try {
      setData(await redetectQaFeature(id));
      setRedetect({ busy: false, error: null, done: true });
    } catch (error) {
      setRedetect({ busy: false, error, done: false });
    }
  }

  async function confirmDelete() {
    setRemove((current) => ({ ...current, busy: true, error: '' }));
    try {
      await deleteQaFeature(id);
      navigate('/qa-agent/features');
    } catch (error) {
      setRemove((current) => ({ ...current, busy: false, error: error.message }));
    }
  }

  const gitRef = describeGitRef(feature.source, feature.gitRef);

  return (
    <div className="details qa-page">
      {backLink}

      <header className="bug-header">
        <div className="bug-header-meta">
          <span className="cell-id" data-testid="feature-key">{feature.featureKey}</span>
          <RiskBadge level={feature.risk.level} />
          <span className="pill">{SOURCE_LABELS[feature.source]}</span>
          {gitRef && <code className="qa-ref">{gitRef}</code>}
        </div>
        <h1 className="details-title">{feature.name}</h1>
        <p className="details-reported">
          Created {formatDateTime(feature.createdAt)} · Updated {formatDateTime(feature.updatedAt)}
        </p>
        <div className="qa-header-actions">
          {feature.source !== 'manual' && (
            <button type="button" className="btn btn-secondary" onClick={runRedetect} disabled={redetect.busy}>
              <Icon name="search" size={16} />
              {redetect.busy ? 'Detecting…' : 'Detect changes again'}
            </button>
          )}
          <button type="button" className="btn btn-ghost-danger" onClick={() => setRemove({ open: true, busy: false, error: '' })}>
            <Icon name="trash" size={16} />
            Delete
          </button>
        </div>
        {redetect.done && <p className="notice notice-success" role="status">Changes detected again from the repository.</p>}
        {redetect.error && <p className="notice notice-error" role="alert">{redetect.error.message}</p>}
      </header>

      {feature.requirementsSource === 'ai_inferred' && (
        <p className="notice notice-warn" data-testid="requirements-ai-inferred">
          These requirements were inferred by the AI from the code change (fully automatic mode). No person has verified
          them: tests built from them check what the code does, not necessarily what was intended. Edit them to confirm.
        </p>
      )}
      {feature.requirementsSource === 'commit_message' && (
        <p className="notice notice-info" data-testid="requirements-from-commit">
          The acceptance criteria come from the commit message&apos;s &quot;Acceptance:&quot; section.
        </p>
      )}
      <MissingRequirements items={feature.missingRequirements} />

      <section className="details-card qa-card" aria-labelledby="qa-req-heading">
        <div className="qa-card-header">
          <h2 id="qa-req-heading" className="qa-card-title">
            Requirements
          </h2>
          {!editing && (
            <button type="button" className="btn btn-small btn-secondary" onClick={() => setEditing(formFromFeature(feature))}>
              <Icon name="edit" size={14} /> Edit
            </button>
          )}
        </div>
        {editing ? (
          <form onSubmit={saveEdits} noValidate>
            <FeatureFields form={editing} onChange={setEditing} errors={save.errors} riskEstimate={feature.risk.estimate} disabled={save.busy} />
            {save.error && Object.keys(save.errors).length === 0 && (
              <p className="notice notice-error" role="alert">
                {save.error.message}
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
          <Requirements feature={feature} />
        )}
      </section>

      <section className="details-card qa-card" aria-labelledby="qa-impact-heading">
        <h2 id="qa-impact-heading" className="qa-card-title">
          What the changes affect
        </h2>
        <ImpactDetails impact={feature} />
      </section>

      <TestDesign featureId={feature.id} />

      <ConfirmDialog
        open={remove.open}
        title={`Delete ${feature.featureKey}?`}
        confirmLabel="Delete feature"
        busyLabel="Deleting…"
        busy={remove.busy}
        error={remove.error}
        onConfirm={confirmDelete}
        onCancel={() => setRemove({ open: false, busy: false, error: '' })}
      >
        “{feature.name}”, its detected changes and its draft test cases will be deleted. Your code and git history are not changed. A feature
        with approved test cases cannot be deleted.
      </ConfirmDialog>
    </div>
  );
}

export default QaFeatureDetailPage;
