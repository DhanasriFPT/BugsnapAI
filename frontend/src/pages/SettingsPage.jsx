// Screen 9: Settings → FlowPilot integration (and, when enabled, the hidden Jira integration).
// Shows the connection status and lets the user connect or disconnect Jira Cloud.
// Tokens never reach the browser: "Connect Jira" is a redirect through the backend
// (OAuth 2.0 3LO), and the status shows non-sensitive fields only.
import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { disconnectJira, fetchJiraStatus, jiraConnectUrl } from '../services/api.js';
import { formatDateTime } from '../utils/format.js';
import ConfirmDialog from '../components/ConfirmDialog.jsx';
import StateMessage from '../components/StateMessage.jsx';
import Icon from '../components/Icon.jsx';
import FlowPilotSettings from '../components/FlowPilotSettings.jsx';
import { JIRA_ENABLED } from '../constants/features.js';

// ?jira=error&reason=… after the OAuth callback → what the user should know.
export const CONNECT_ERRORS = {
  'access-denied': 'Jira was not connected: access was not granted on the Atlassian consent page.',
  'state-invalid':
    'Jira was not connected: the sign-in link expired or did not come from this browser. Please click Connect Jira again.',
  'code-rejected': 'Jira was not connected: Atlassian did not accept the sign-in. Please try again.',
  'client-rejected': 'Jira was not connected: Atlassian rejected the app credentials. Check JIRA_CLIENT_ID and JIRA_CLIENT_SECRET.',
  'no-site': 'Jira was not connected: your Atlassian account has no Jira Cloud site this app can use.',
  'site-not-authorized': 'Jira was not connected: the site in JIRA_SITE_URL was not among the sites you authorized.',
  'jira-unavailable': 'Jira was not connected: Atlassian could not be reached. Please try again later.',
  'not-configured': 'Jira is not set up on this BugSnap AI server yet.',
  'storage-failed': 'Jira was not connected: the database is unavailable. Please try again later.',
  'authorization-failed': 'Jira was not connected: Atlassian reported an authorization error. Please try again.',
};
const DEFAULT_CONNECT_ERROR = 'Jira could not be connected. Please try again.';

const REAUTH_REASONS = {
  'refresh-token-rejected': 'Atlassian no longer accepts the saved authorization (it expired or access was revoked).',
  'unauthorized-after-refresh': 'Jira refused the saved authorization (access may have been revoked).',
  'token-decrypt-failed': 'The saved authorization could not be read (the encryption key changed).',
  'no-refresh-token': 'The authorization expired and could not be renewed.',
  'client-rejected': 'Atlassian rejected the app credentials.',
};

const STATUS_LABELS = {
  connected: ['Connected', 'pill-good'],
  disconnected: ['Not connected', 'pill-warn'],
  'reauth-required': ['Reconnect required', 'pill-bad'],
  'not-configured': ['Not set up', 'pill-warn'],
};

function JiraStatusPill({ status }) {
  const [label, tone] = STATUS_LABELS[status] || [status, 'pill-warn'];
  return (
    <span className={`pill ${tone}`} data-testid="jira-connection-status">
      {label}
    </span>
  );
}

function JiraSettings() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [load, setLoad] = useState({ state: 'loading', status: null, error: '' });
  const [dialog, setDialog] = useState({ open: false, busy: false, error: '' });
  const [notice, setNotice] = useState(null);

  const reload = useCallback((signal) => {
    setLoad((previous) => ({ ...previous, state: previous.status ? 'ready' : 'loading' }));
    return fetchJiraStatus(signal)
      .then((status) => setLoad({ state: 'ready', status, error: '' }))
      .catch((error) => {
        if (error.name !== 'AbortError') setLoad({ state: 'error', status: null, error: error.message });
      });
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    reload(controller.signal);
    return () => controller.abort();
  }, [reload]);

  // Result of the OAuth redirect: show it once, then clean the URL.
  useEffect(() => {
    const result = searchParams.get('jira');
    if (!result) return;
    if (result === 'connected') setNotice({ type: 'success', text: 'Jira connected. You can now send approved reports to Jira.' });
    else setNotice({ type: 'error', text: CONNECT_ERRORS[searchParams.get('reason')] || DEFAULT_CONNECT_ERROR });
    setSearchParams({}, { replace: true });
  }, [searchParams, setSearchParams]);

  async function confirmDisconnect() {
    setDialog({ open: true, busy: true, error: '' });
    try {
      const status = await disconnectJira();
      setLoad({ state: 'ready', status, error: '' });
      setDialog({ open: false, busy: false, error: '' });
      setNotice({ type: 'success', text: 'Jira disconnected. The saved tokens were deleted from BugSnap AI.' });
    } catch (error) {
      setDialog({ open: true, busy: false, error: error.message });
    }
  }

  if (load.state === 'loading') return <StateMessage type="loading" title="Checking the Jira connection…" />;
  if (load.state === 'error') {
    return (
      <StateMessage
        type="error"
        title="Could not load the Jira settings"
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
  const connectButton = (label) => (
    <a className="btn btn-primary" href={jiraConnectUrl('/settings')}>
      <Icon name="link" size={16} /> {label}
    </a>
  );

  return (
    <>
      {notice && (
        <p className={`notice notice-${notice.type}`} role={notice.type === 'error' ? 'alert' : 'status'} data-testid="jira-settings-notice">
          <Icon name={notice.type === 'error' ? 'alert' : 'check'} size={14} /> {notice.text}
        </p>
      )}

      <div className="settings-status">
        <span className="export-icon jira-icon" aria-hidden="true">
          <Icon name="link" size={22} />
        </span>
        <div>
          <p className="settings-status-line">
            Connection status: <JiraStatusPill status={status.status} />
          </p>
          <p className="muted small">BugSnap AI keeps one Jira connection for this installation. Tokens stay encrypted on the server.</p>
        </div>
      </div>

      {status.status === 'not-configured' && (
        <div className="notice notice-warn settings-block">
          <div>
            <p>
              <strong>Jira is not set up on this server yet.</strong> An administrator must create an Atlassian OAuth 2.0 app and add
              these settings to <code>backend/.env</code>, then restart the backend:
            </p>
            <ul className="settings-list">
              {status.missingSettings.map((name) => (
                <li key={name}>
                  <code>{name}</code>
                </li>
              ))}
            </ul>
            <p className="muted small">See “Jira integration” in the README for the step-by-step setup.</p>
          </div>
        </div>
      )}

      {status.status === 'disconnected' && (
        <div className="settings-block">
          <p>Connect your Jira Cloud account to create Jira issues from approved bug reports.</p>
          <p className="muted small">
            You will be sent to Atlassian to approve access, then brought back here. BugSnap AI asks to read projects, create issues and
            attachments, read your profile name and stay connected.
          </p>
          <div className="settings-actions">{connectButton('Connect Jira')}</div>
        </div>
      )}

      {(status.status === 'connected' || status.status === 'reauth-required') && (
        <>
          {status.status === 'reauth-required' && (
            <p className="notice notice-error" role="alert">
              <Icon name="alert" size={14} />
              {REAUTH_REASONS[status.reason] || 'The Jira authorization is no longer valid.'} Reconnect Jira to continue.
            </p>
          )}
          <dl className="info-list settings-info">
            <div className="info-row">
              <dt>Jira site</dt>
              <dd>
                <a href={status.site.url} target="_blank" rel="noopener noreferrer" data-testid="jira-site-url">
                  {status.site.url}
                </a>
                {status.site.name && <span className="muted small"> ({status.site.name})</span>}
              </dd>
            </div>
            <div className="info-row">
              <dt>Connected account</dt>
              <dd data-testid="jira-account">{status.account.displayName || 'Unknown name'}</dd>
            </div>
            <div className="info-row">
              <dt>Connected</dt>
              <dd>{formatDateTime(status.connectedAt)}</dd>
            </div>
            {status.permissions?.length > 0 && (
              <div className="info-row">
                <dt>Access granted</dt>
                <dd>
                  <ul className="settings-list">
                    {status.permissions.map((p) => (
                      <li key={p.scope}>{p.label}</li>
                    ))}
                  </ul>
                </dd>
              </div>
            )}
          </dl>
          <div className="settings-actions">
            {status.status === 'reauth-required' && connectButton('Reconnect Jira')}
            <button type="button" className="btn btn-ghost-danger" onClick={() => setDialog({ open: true, busy: false, error: '' })}>
              Disconnect Jira
            </button>
          </div>
          <p className="muted small">
            Disconnecting deletes the saved tokens from BugSnap AI. To remove the app&apos;s access completely, also remove it under
            “Connected apps” in your Atlassian account settings.
          </p>
        </>
      )}

      <ConfirmDialog
        open={dialog.open}
        title="Disconnect Jira?"
        confirmLabel="Disconnect"
        busyLabel="Disconnecting…"
        busy={dialog.busy}
        error={dialog.error}
        onConfirm={confirmDisconnect}
        onCancel={() => setDialog({ open: false, busy: false, error: '' })}
      >
        <p>BugSnap AI will delete the saved Jira tokens. Issues already created in Jira are not changed.</p>
        <p>You can connect again at any time.</p>
      </ConfirmDialog>
    </>
  );
}

function SettingsPage() {
  return (
    <div className="settings">
      <header className="page-header">
        <h1>Settings</h1>
        <p className="page-subtitle">Integrations for this BugSnap AI installation.</p>
      </header>
      <section className="details-card settings-card" aria-labelledby="flowpilot-settings-heading">
        <h2 id="flowpilot-settings-heading" className="settings-title">
          FlowPilot integration
        </h2>
        <FlowPilotSettings />
      </section>
      {/* The Atlassian Jira screens are hidden unless the dashboard is built with VITE_ENABLE_JIRA=true. */}
      {JIRA_ENABLED && (
        <section className="details-card settings-card" aria-labelledby="jira-settings-heading">
          <h2 id="jira-settings-heading" className="settings-title">
            Jira integration
          </h2>
          <JiraSettings />
        </section>
      )}
    </div>
  );
}

export default SettingsPage;
