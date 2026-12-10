// AI QA Agent → Agent Settings: the configuration the agent really uses (read-only, from backend/.env).
import { fetchQaSettings } from '../../services/qaAgentApi.js';
import { useApiLoad } from '../../hooks/useApiLoad.js';
import StateMessage from '../../components/StateMessage.jsx';
import { formatDuration } from '../../components/qa/qaLabels.js';

const yesNo = (value) => (value ? 'Yes' : 'No');

function Section({ title, rows, testId }) {
  return (
    <section className="details-card qa-card" aria-label={title} data-testid={testId}>
      <h2 className="qa-card-title">{title}</h2>
      <dl className="meta-list">
        {rows.map(([label, value]) => (
          <div key={label} className="qa-settings-row">
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function QaSettingsPage() {
  const { load, reload } = useApiLoad((signal) => fetchQaSettings(signal), []);
  const s = load.data;
  return (
    <div className="qa-page">
      <header className="page-header">
        <h1>Agent Settings</h1>
        <p className="page-subtitle">The configuration the QA Agent uses. Read-only: {s ? s.howToChange : 'settings come from backend/.env.'}</p>
      </header>
      {load.status === 'loading' && !s && <StateMessage type="loading" title="Loading settings…" />}
      {load.status === 'error' && (
        <StateMessage type="error" title="Could not load the settings" action={<button type="button" className="btn btn-secondary" onClick={reload}>Try again</button>}>
          {load.error.message}
        </StateMessage>
      )}
      {s && (
        <>
          <Section
            title="Test environment"
            testId="settings-environment"
            rows={[
              ['Status', s.environment.available ? 'Available' : `Unavailable: ${s.environment.problem}`],
              ['Application', s.environment.frontendUrl],
              ['API', s.environment.backendUrl],
              ['Database', `${s.environment.database} (emptied before every run)`],
              ['Credentials', s.environment.credentials],
              ['Start time limit', formatDuration(s.environment.startTimeoutMs)],
              ['Stops when idle for', formatDuration(s.environment.idleStopMs)],
              ['Repository', `${s.target.repository} (${s.target.variable})`],
            ]}
          />
          <Section
            title="Execution"
            testId="settings-execution"
            rows={[
              ['Browser', s.execution.browser],
              ['Parallel browsers', String(s.execution.maxWorkers)],
              ['Time limit per test', formatDuration(s.execution.testTimeoutMs)],
              ['Time limit per run', formatDuration(s.execution.runTimeoutMs)],
              ['Test cases per run', `At most ${s.execution.maxCasesPerRun}; one run at a time`],
              ['Automation per request', `At most ${s.execution.maxAutomatePerRequest} test cases`],
              ['Screenshots', s.execution.screenshots],
              ['Traces', s.execution.traces === 'on-failure' ? 'On failure (not masked; QA test data only)' : 'Off'],
              ['Videos', s.execution.videos],
            ]}
          />
          <Section
            title="AI"
            testId="settings-ai"
            rows={[
              ['Provider', s.ai.provider],
              ['Configured', yesNo(s.ai.configured)],
              ['Model', s.ai.model || 'Not set'],
              ['Time limit', formatDuration(s.ai.timeoutMs)],
              ['Screenshots sent to the AI', yesNo(s.ai.sendScreenshot)],
              ['Privacy', s.ai.redaction],
            ]}
          />
          <section className="details-card qa-card" aria-label="Safety rules">
            <h2 className="qa-card-title">Safety rules (always on)</h2>
            <ul className="qa-evidence-list">
              {s.safety.map((rule) => (
                <li key={rule}>{rule}</li>
              ))}
            </ul>
          </section>
        </>
      )}
    </div>
  );
}

export default QaSettingsPage;
