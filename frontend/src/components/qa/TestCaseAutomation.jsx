// A test case's automation: status, the validated step plan, the compiled Playwright test.
import { Link } from 'react-router-dom';
import { fetchQaTestCaseAutomation, qaScriptUrl } from '../../services/qaAgentApi.js';
import { useApiLoad } from '../../hooks/useApiLoad.js';
import Icon from '../Icon.jsx';
import { SCRIPT_STATUS_LABELS, describeStep, outcomeTone } from './qaLabels.js';
import { formatDateTime } from '../../utils/format.js';

function TestCaseAutomation({ testCase }) {
  // Reload when the test case changes (an edit can make the script out of date).
  const { load } = useApiLoad((signal) => fetchQaTestCaseAutomation(testCase.id, signal), [testCase.id, testCase.version, testCase.status]);
  const data = load.data;
  const script = data?.script;

  return (
    <section className="details-card qa-card" aria-labelledby="qa-automation-heading" data-testid="test-case-automation">
      <div className="qa-card-header">
        <h2 id="qa-automation-heading" className="qa-card-title">
          Automation
        </h2>
        <Link to={`/qa-agent/automation?featureId=${testCase.feature.id}`} className="btn btn-small btn-secondary">
          Open Automation
        </Link>
      </div>
      {load.status === 'error' && <p className="notice notice-error">{load.error.message}</p>}
      {data && !script && (
        <p className="muted">
          {testCase.automationFeasibility === 'manual_required'
            ? 'This test case is manual only.'
            : testCase.status === 'approved'
              ? 'No automation yet. Generate it on the Automation page.'
              : 'Approve this test case to automate it.'}
        </p>
      )}
      {script && (
        <>
          <p>
            <span className={`pill ${outcomeTone(script.status)}`} data-testid="script-status">
              {SCRIPT_STATUS_LABELS[script.status]}
            </span>{' '}
            <span className="muted qa-small">
              Generated {formatDateTime(script.updatedAt)} from version {script.testCaseVersion} · {script.model} · {script.promptVersion}
            </span>
          </p>
          {data.blocker && script.status === 'validated' && (
            <p className="notice notice-error" data-testid="script-blocker">
              {data.blocker}
            </p>
          )}
          {data.needsApproval && <p className="notice notice-info">Destructive or changes data: each run needs your approval.</p>}
          {script.reason && <p className="notice notice-info">Not automatable: {script.reason}</p>}
          {script.validationErrors.length > 0 && (
            <div className="notice-block notice-block-error" data-testid="script-errors">
              <p className="notice-block-title">Why the plan was rejected</p>
              <ul>
                {script.validationErrors.map((error) => (
                  <li key={error}>{error}</li>
                ))}
              </ul>
            </div>
          )}
          {script.plan?.steps?.length > 0 && (
            <>
              <h3 className="qa-subheading">Step plan</h3>
              <ol className="qa-steps" data-testid="plan-steps">
                {script.plan.steps.map((step, i) => (
                  <li key={i}>
                    {step.description} <span className="muted qa-small">({describeStep(step)}{step.caseStep ? ` · test step ${step.caseStep}` : ' · setup'})</span>
                  </li>
                ))}
              </ol>
            </>
          )}
          {script.code && (
            <details className="qa-collapsible">
              <summary>Playwright TypeScript ({testCase.caseKey}.spec.ts)</summary>
              <pre className="qa-code" data-testid="script-code">
                {script.code}
              </pre>
              <a href={qaScriptUrl(testCase.id)} className="btn btn-small btn-secondary" download>
                <Icon name="download" size={14} /> Download .spec.ts
              </a>
            </details>
          )}
        </>
      )}
    </section>
  );
}

export default TestCaseAutomation;
