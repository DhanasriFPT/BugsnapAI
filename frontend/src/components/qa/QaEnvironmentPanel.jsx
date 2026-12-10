// The isolated QA instance the generated tests run against: its state, and start / stop.
import { useState } from 'react';
import { fetchQaEnvironment, startQaEnvironment, stopQaEnvironment } from '../../services/qaAgentApi.js';
import { useApiLoad } from '../../hooks/useApiLoad.js';
import Icon from '../Icon.jsx';

const STATUS_TEXT = {
  stopped: 'Stopped — starts automatically when needed',
  starting: 'Starting…',
  running: 'Running',
  stopping: 'Stopping…',
  failed: 'Failed to start',
};

/** @param {number} [props.refreshKey] change it to re-read the state (e.g. after an action that starts the instance) */
function QaEnvironmentPanel({ refreshKey = 0 }) {
  const { load, setData, reload } = useApiLoad((signal) => fetchQaEnvironment(signal), [refreshKey]);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const env = load.data;

  async function act(kind) {
    setBusy(kind);
    setError('');
    try {
      setData(kind === 'start' ? await startQaEnvironment() : await stopQaEnvironment());
    } catch (err) {
      setError(err.message);
      reload();
    } finally {
      setBusy('');
    }
  }

  return (
    <section className="panel qa-env-panel" aria-labelledby="qa-env-heading" data-testid="qa-environment">
      <div className="panel-header">
        <h2 id="qa-env-heading">QA instance</h2>
        {env && !env.problem && (
          <div className="qa-export-buttons">
            {env.status === 'running' ? (
              <button type="button" className="btn btn-small btn-secondary" onClick={() => act('stop')} disabled={Boolean(busy)}>
                {busy === 'stop' ? 'Stopping…' : 'Stop'}
              </button>
            ) : (
              <button type="button" className="btn btn-small btn-secondary" onClick={() => act('start')} disabled={Boolean(busy)}>
                <Icon name="spark" size={14} /> {busy === 'start' ? 'Starting… (about 10–40 s)' : 'Start now'}
              </button>
            )}
          </div>
        )}
      </div>
      {load.status === 'error' && <p className="notice notice-error qa-repo-line">{load.error.message}</p>}
      {env && (
        <div className="qa-repo-line qa-env-body">
          {env.problem ? (
            <p className="notice notice-error" role="alert">{env.problem}</p>
          ) : (
            <>
              <p>
                <strong data-testid="qa-environment-status">{STATUS_TEXT[busy === 'start' ? 'starting' : env.status] ?? env.status}</strong>
                {env.status === 'running' && (
                  <>
                    {' '}
                    · <a href={env.frontendUrl} target="_blank" rel="noreferrer">{env.frontendUrl}</a> · API {env.backendUrl}
                  </>
                )}
              </p>
              <p className="muted qa-small">
                A separate copy of BugSnap with its own database <code>{env.database}</code>, emptied before every run. Your real data is never
                used. No AI key, Jira or FlowPilot credentials. Stops after {env.idleStopMinutes} minutes without use.
              </p>
            </>
          )}
          {(error || env.error) && (
            <p className="notice notice-error" role="alert">
              {error || env.error}
            </p>
          )}
        </div>
      )}
    </section>
  );
}

export default QaEnvironmentPanel;
