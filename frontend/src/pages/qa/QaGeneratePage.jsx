// AI QA Agent → Generate Test Cases: pick a feature, check it is ready, and let the AI design
// test scenarios and cases. Everything generated is a draft until a person approves it.
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { fetchQaFeature, fetchQaFeatures, generateQaTestCases } from '../../services/qaAgentApi.js';
import { useApiLoad } from '../../hooks/useApiLoad.js';
import StateMessage from '../../components/StateMessage.jsx';
import Icon from '../../components/Icon.jsx';
import { Field } from '../../components/ReportEditor.jsx';
import RiskBadge from '../../components/qa/RiskBadge.jsx';
import MissingRequirements from '../../components/qa/MissingRequirements.jsx';
import RequirementAnalysis from '../../components/qa/RequirementAnalysis.jsx';
import TestCaseTable from '../../components/qa/TestCaseTable.jsx';

const INSTRUCTIONS_MAX = 2000;

/** Same rule as the backend: changed code alone is not enough to design tests from. */
function hasWrittenRequirements(feature) {
  return Boolean(feature.description || feature.requirements || feature.acceptanceCriteria.length);
}

function Readiness({ feature }) {
  const written = hasWrittenRequirements(feature);
  return (
    <section className="details-card qa-card" aria-labelledby="qa-ready-heading" data-testid="generation-readiness">
      <div className="qa-card-header">
        <h2 id="qa-ready-heading" className="qa-card-title">
          {feature.featureKey} · {feature.name}
        </h2>
        <RiskBadge level={feature.risk.level} />
      </div>
      <ul className="qa-plain-list qa-checklist">
        <li className={written ? 'qa-ok' : 'qa-not-ok'}>
          <Icon name={written ? 'check' : 'alert'} size={14} />{' '}
          {written ? 'Has written requirements to design tests from' : 'No description, requirements or acceptance criteria yet'}
        </li>
        <li className={feature.acceptanceCriteria.length ? 'qa-ok' : 'qa-not-ok'}>
          <Icon name={feature.acceptanceCriteria.length ? 'check' : 'alert'} size={14} /> {feature.acceptanceCriteria.length} acceptance
          criteri{feature.acceptanceCriteria.length === 1 ? 'on' : 'a'}
          {feature.acceptanceCriteria.length === 0 && ' — every generated case will need review'}
        </li>
        <li className="qa-ok">
          <Icon name="code" size={14} /> {feature.changedFiles.length} changed file{feature.changedFiles.length === 1 ? '' : 's'},{' '}
          {feature.relatedApis.length} related API{feature.relatedApis.length === 1 ? '' : 's'}
        </li>
      </ul>
      <MissingRequirements items={feature.missingRequirements} />
      <p className="qa-small muted">
        Sent to the AI: the requirements, the detected file paths, module names and API routes, and the titles of existing test cases.
        File contents are never sent. Emails, tokens and similar values are redacted first.
      </p>
      <Link to={`/qa-agent/features/${feature.id}`} className="link-arrow">
        Open or edit the feature <Icon name="arrowRight" size={14} />
      </Link>
    </section>
  );
}

function GenerationResult({ result }) {
  const { run, testCases, duplicates } = result;
  return (
    <section className="details-card qa-card" aria-labelledby="qa-result-heading" data-testid="generation-result">
      <div className="qa-card-header">
        <h2 id="qa-result-heading" className="qa-card-title">
          {testCases.length} draft test case{testCases.length === 1 ? '' : 's'} created
        </h2>
        <Link to={`/qa-agent/test-cases?featureId=${run.featureId}`} className="btn btn-small btn-secondary">
          Review in the repository
        </Link>
      </div>
      {duplicates.length > 0 && (
        <div className="notice notice-info" data-testid="duplicates-skipped">
          Skipped {duplicates.length} duplicate{duplicates.length === 1 ? '' : 's'}:{' '}
          {duplicates.map((d) => `“${d.title}” (same as ${d.duplicateOf})`).join('; ')}
        </div>
      )}
      {testCases.some((c) => c.requiresReview) && (
        <p className="notice notice-error" role="status">
          {testCases.filter((c) => c.requiresReview).length} case(s) need review before approval — see the “Needs review” badges.
        </p>
      )}
      <TestCaseTable testCases={testCases} showFeature={false} />
      <h3 className="qa-subheading qa-result-analysis">Requirement analysis</h3>
      <RequirementAnalysis run={run} />
    </section>
  );
}

function QaGeneratePage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const featureId = searchParams.get('feature') || '';
  const features = useApiLoad((signal) => fetchQaFeatures(signal), []);
  const [feature, setFeature] = useState({ status: 'idle', data: null, error: null });
  const [instructions, setInstructions] = useState('');
  const [generation, setGeneration] = useState({ busy: false, error: null, result: null });

  useEffect(() => {
    setGeneration({ busy: false, error: null, result: null });
    if (!featureId) return setFeature({ status: 'idle', data: null, error: null });
    const controller = new AbortController();
    setFeature({ status: 'loading', data: null, error: null });
    fetchQaFeature(featureId, controller.signal)
      .then((data) => setFeature({ status: 'ready', data, error: null }))
      .catch((error) => error.name !== 'AbortError' && setFeature({ status: 'error', data: null, error }));
    return () => controller.abort();
  }, [featureId]);

  async function generate(event) {
    event.preventDefault();
    setGeneration({ busy: true, error: null, result: null });
    try {
      setGeneration({ busy: false, error: null, result: await generateQaTestCases(featureId, instructions.trim()) });
    } catch (error) {
      setGeneration({ busy: false, error, result: null });
    }
  }

  const ready = feature.status === 'ready' && hasWrittenRequirements(feature.data);

  return (
    <div className="qa-page">
      <header className="page-header">
        <h1>Generate Test Cases</h1>
        <p className="page-subtitle">
          The AI analyses a feature’s requirements and designs test scenarios and test cases. They are drafts: review, edit and approve
          them in the Test Case Repository.
        </p>
      </header>

      {features.load.status === 'error' && (
        <StateMessage type="error" title="Could not load features" action={<button type="button" className="btn btn-secondary" onClick={features.reload}>Try again</button>}>
          {features.load.error.message}
        </StateMessage>
      )}
      {features.load.status === 'ready' && features.load.data.length === 0 && (
        <StateMessage
          type="empty"
          title="No features yet"
          action={
            <Link to="/qa-agent/features/new" className="btn btn-primary">
              <Icon name="plus" size={16} /> New Feature
            </Link>
          }
        >
          Add a feature with its requirements first.
        </StateMessage>
      )}

      {features.load.status !== 'error' && (features.load.data?.length ?? 1) > 0 && (
        <form className="details-card qa-card" onSubmit={generate} noValidate>
          <Field label="Feature" required>
            {(props) => (
              <select
                {...props}
                className="input"
                value={featureId}
                disabled={generation.busy || features.load.status !== 'ready'}
                onChange={(e) => setSearchParams(e.target.value ? { feature: e.target.value } : {})}
              >
                <option value="">{features.load.status === 'ready' ? 'Choose a feature…' : 'Loading features…'}</option>
                {(features.load.data ?? []).map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.featureKey} · {f.name}
                    {f.testCases.total > 0 ? ` (${f.testCases.total} test cases)` : ''}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field
            label="Guidance for the AI (optional)"
            hint={`For example “Focus on validation errors” or “Include accessibility checks”. ${instructions.length}/${INSTRUCTIONS_MAX}`}
          >
            {(props) => (
              <textarea
                {...props}
                className="input"
                rows={2}
                maxLength={INSTRUCTIONS_MAX}
                value={instructions}
                disabled={generation.busy}
                onChange={(e) => setInstructions(e.target.value)}
              />
            )}
          </Field>
          <div className="qa-form-actions">
            <button type="submit" className="btn btn-primary" disabled={!ready || generation.busy}>
              <Icon name="spark" size={16} />
              {generation.busy ? 'Generating…' : 'Generate test cases'}
            </button>
          </div>
          {generation.busy && (
            <p className="notice notice-info" role="status" data-testid="generation-progress">
              The AI is analysing the requirements and designing test cases. This usually takes 10–60 seconds. Nothing is saved until it
              finishes and its answer passes validation.
            </p>
          )}
          {generation.error && (
            <div className="notice notice-error" role="alert" data-testid="generation-error">
              {generation.error.message}
              {generation.error.code === 'AI_INSUFFICIENT_REQUIREMENTS' && (
                <>
                  {' '}
                  <Link to={`/qa-agent/features/${featureId}`}>Add requirements to the feature</Link>.
                </>
              )}
            </div>
          )}
        </form>
      )}

      {feature.status === 'loading' && <StateMessage type="loading" title="Loading feature…" />}
      {feature.status === 'error' && (
        <StateMessage type="error" title="Could not load the feature">
          {feature.error.message}
        </StateMessage>
      )}
      {feature.status === 'ready' && !generation.result && <Readiness feature={feature.data} />}
      {generation.result && <GenerationResult result={generation.result} />}
    </div>
  );
}

export default QaGeneratePage;
