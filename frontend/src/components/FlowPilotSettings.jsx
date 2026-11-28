// Settings → FlowPilot integration: shows whether BugSnap AI can create Bugs in FlowPilot.
// The FlowPilot account's email, password and token never reach the browser; this shows
// only the account name, its role, the checks and the target project.
import { useCallback, useEffect, useState } from 'react';
import { fetchFlowPilotStatus } from '../services/api.js';
import StateMessage from './StateMessage.jsx';
import Icon from './Icon.jsx';

const STATUS_LABELS = {
  connected: ['Connected', 'pill-good'],
  'needs-attention': ['Needs attention', 'pill-warn'],
  error: ['Not connected', 'pill-bad'],
  'not-configured': ['Not set up', 'pill-warn'],
};

export function FlowPilotStatusPill({ status }) {
  const [label, tone] = STATUS_LABELS[status] || [status, 'pill-warn'];
  return (
    <span className={`pill ${tone}`} data-testid="flowpilot-connection-status">
      {label}
    </span>
  );
}

function FlowPilotSettings() {
  const [load, setLoad] = useState({ state: 'loading', status: null, error: '' });
  const [checking, setChecking] = useState(false);

  const reload = useCallback((signal) => {
    setChecking(true);
    return fetchFlowPilotStatus(signal)
      .then((status) => setLoad({ state: 'ready', status, error: '' }))
      .catch((error) => {
        if (error.name !== 'AbortError') setLoad({ state: 'error', status: null, error: error.message });
      })
      .finally(() => setChecking(false));
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    reload(controller.signal);
    return () => controller.abort();
  }, [reload]);

  if (load.state === 'loading') return <StateMessage type="loading" title="Checking the FlowPilot connection…" />;
  if (load.state === 'error') {
    return (
      <StateMessage
        type="error"
        title="Could not check FlowPilot"
        action={
          <button type="button" className="btn btn-secondary" onClick={() => reload()}>
            Try again
          </button>
        }
      >
        {load.error}
      </StateMessage>
    );
  }

  const { status } = load;
  return (
    <>
      <div className="settings-status">
        <span className="export-icon flowpilot-icon" aria-hidden="true">
          <Icon name="checkCircle" size={22} />
        </span>
        <div>
          <p className="settings-status-line">
            Connection status: <FlowPilotStatusPill status={status.status} />
          </p>
          <p className="muted small">
            BugSnap AI creates Bug work items in FlowPilot (FDETracker) with a dedicated FlowPilot account. Its sign-in stays on
            the BugSnap AI server.
          </p>
        </div>
      </div>

      <dl className="info-list settings-info">
        <div className="info-row">
          <dt>FlowPilot web app</dt>
          <dd>
            <a href={status.webUrl} target="_blank" rel="noopener noreferrer" data-testid="flowpilot-web-url">
              {status.webUrl}
            </a>
          </dd>
        </div>
        <div className="info-row">
          <dt>FlowPilot API</dt>
          <dd>{status.apiUrl}</dd>
        </div>
        {status.account && (
          <div className="info-row">
            <dt>BugSnap AI account</dt>
            <dd data-testid="flowpilot-account">
              {status.account.name}
              {status.account.role && <span className="muted small"> (role: {status.account.role})</span>}
            </dd>
          </div>
        )}
        <div className="info-row">
          <dt>Target project</dt>
          <dd data-testid="flowpilot-project">
            {status.project ? (
              <>
                <a href={status.project.url} target="_blank" rel="noopener noreferrer">
                  {status.project.name} ({status.project.key})
                </a>
                <span className="muted small"> · {status.project.status === 'ACTIVE' ? 'Active' : 'Inactive'}</span>
              </>
            ) : (
              <span>
                Key <strong>{status.projectKey}</strong>
                {status.configured && status.status !== 'error' ? ' (not found yet)' : ''}
              </span>
            )}
          </dd>
        </div>
      </dl>

      {status.status === 'not-configured' && (
        <div className="notice notice-warn settings-block" data-testid="flowpilot-not-configured">
          <div>
            <p>
              <strong>FlowPilot is not set up yet.</strong> Add the BugSnap AI account&apos;s sign-in to <code>backend/.env</code>, then
              restart the backend:
            </p>
            <ul className="settings-list">
              {status.missingSettings.map((name) => (
                <li key={name}>
                  <code>{name}</code>
                </li>
              ))}
            </ul>
            <p className="muted small">See “FlowPilot integration” in the README for creating the account and the project.</p>
          </div>
        </div>
      )}

      {status.status === 'error' && (
        <p className="notice notice-error" role="alert" data-testid="flowpilot-error">
          <Icon name="alert" size={14} /> {status.error.message}
        </p>
      )}

      {status.checks && (
        <ul className="flowpilot-checks" aria-label="FlowPilot checks">
          {status.checks.map((check) => (
            <li key={check.id} className={check.ok ? 'check-ok' : 'check-missing'}>
              <Icon name={check.ok ? 'check' : 'alert'} size={16} />
              <span>
                <strong>{check.label}:</strong> {check.message}
              </span>
            </li>
          ))}
        </ul>
      )}

      {status.extraPermissions?.length > 0 && (
        <p className="notice notice-warn small" data-testid="flowpilot-extra-permissions">
          <Icon name="alert" size={14} /> The account has more permissions than BugSnap AI needs ({status.extraPermissions.join(', ')}). A
          FlowPilot administrator can give it a role with only projects:view, work_items:view and work_items:create.
        </p>
      )}

      <div className="settings-actions">
        <button type="button" className="btn btn-secondary" onClick={() => reload()} disabled={checking}>
          {checking ? 'Checking…' : 'Check again'}
        </button>
      </div>
    </>
  );
}

export default FlowPilotSettings;
