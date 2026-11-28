// Help: how BugSnap AI works, what the statuses mean, live system status
// (from /api/health) and fixes for common problems.
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { fetchHealth } from '../services/api.js';
import { BUG_STATUSES } from '../constants/statuses.js';
import Icon from '../components/Icon.jsx';

const WORKFLOW = [
  {
    title: 'Capture Bug',
    text: 'Open the webpage where the bug occurs, click the BugSnap AI Chrome extension, enter a bug title and description, then click Capture and Save. The screenshot, page URL, title, time and browser details are recorded automatically; expected and actual results are optional.',
    link: { to: '/bugs', label: 'Go to All Bugs' },
  },
  {
    title: 'Generate AI Report',
    text: 'Open the bug and click Generate AI Report. Gemini receives redacted evidence (no passwords, tokens or emails) and writes a draft report: description, steps, expected and actual result, suggested severity, possible causes and missing information. AI suggestions are labelled as such.',
  },
  {
    title: 'Review and Approve',
    text: 'On the same page, edit the report, save it, and click Approve Report when it is correct. A report is never approved automatically. The original AI draft and the captured evidence are never changed.',
    link: { to: '/bugs?status=pending', label: 'See bugs pending review' },
  },
  {
    title: 'Export or Create FlowPilot Bug',
    text: 'An approved report can be downloaded as PDF or JSON, or created as a Bug work item in FlowPilot with Create FlowPilot Bug. Each report can be created in FlowPilot only once; its key and link are saved with the report.',
    link: { to: '/approved', label: 'Go to Approved Reports' },
  },
];

const TROUBLESHOOTING = [
  ['The badge in the header says "Database unavailable"', 'The local PostgreSQL server is not running. Run npm run db:start in the project folder, then reload this page.'],
  ['"Cannot reach the backend"', 'Start the backend with npm run dev:backend and reload the page.'],
  ['"AI analysis is not configured" when generating an AI report', 'Set GEMINI_API_KEY and GEMINI_MODEL in backend/.env (npm run ai:models lists models), then restart the backend.'],
  ['The extension shows an old version or no page details', 'Open chrome://extensions and click Reload on BugSnap AI, then reload the website tab.'],
  ['JavaScript errors were "not active on this page"', 'The tab was opened before the extension was installed or reloaded. Reload the website, reproduce the bug and capture again.'],
  ['Settings → FlowPilot says "Not set up"', 'Add FLOWPILOT_EMAIL and FLOWPILOT_PASSWORD (the BugSnap AI account in FlowPilot) to backend/.env and restart the backend. See "FlowPilot integration" in the README.'],
  ['Settings → FlowPilot "Needs attention" or "Not connected"', 'The checks on the Settings page say what to fix: start FlowPilot (API on port 8001), correct the account password, give the account the work_items:create permission, or make it the owner of the active BUGSNAP project.'],
];

function SystemStatus() {
  const [health, setHealth] = useState({ state: 'loading', data: null });

  useEffect(() => {
    const controller = new AbortController();
    fetchHealth(controller.signal)
      .then((data) => setHealth({ state: 'ready', data }))
      .catch((error) => {
        if (error.name !== 'AbortError') setHealth({ state: 'error', data: null });
      });
    return () => controller.abort();
  }, []);

  if (health.state === 'loading') return <p className="muted">Checking…</p>;
  const data = health.data;
  const rows = [
    ['Backend', health.state === 'ready', health.state === 'ready' ? 'Online' : 'Not reachable'],
    ['Database', data?.database?.status === 'connected', data?.database?.status === 'connected' ? 'Connected' : 'Unavailable'],
    ['AI analysis (Gemini)', Boolean(data?.ai?.configured), data?.ai?.configured ? `Configured (${data.ai.model})` : 'Not configured'],
    ['FlowPilot integration', Boolean(data?.flowpilot?.configured), data?.flowpilot?.configured ? 'Configured' : 'Not set up'],
  ];

  return (
    <dl className="help-status" data-testid="help-system-status">
      {rows.map(([label, ok, text]) => (
        <div key={label} className="help-status-row">
          <dt>{label}</dt>
          <dd>
            <span className={`pill ${ok ? 'pill-good' : 'pill-warn'}`}>{text}</span>
          </dd>
        </div>
      ))}
    </dl>
  );
}

function HelpPage() {
  return (
    <div className="help">
      <header className="page-header">
        <h1>Help</h1>
        <p className="page-subtitle">How BugSnap AI works, what the statuses mean, and how to fix common problems.</p>
      </header>

      <div className="help-grid">
        <section className="details-card help-card" aria-labelledby="help-workflow-heading">
          <h2 id="help-workflow-heading" className="settings-title">
            How it works
          </h2>
          <ol className="help-steps">
            {WORKFLOW.map((step, index) => (
              <li key={step.title}>
                <span className="help-step-number" aria-hidden="true">
                  {index + 1}
                </span>
                <div>
                  <h3>{step.title}</h3>
                  <p>{step.text}</p>
                  {step.link && (
                    <Link to={step.link.to} className="help-link">
                      {step.link.label} <span aria-hidden="true">→</span>
                    </Link>
                  )}
                </div>
              </li>
            ))}
          </ol>
        </section>

        <div className="help-side">
          <section className="details-card help-card" aria-labelledby="help-status-heading">
            <h2 id="help-status-heading" className="settings-title">
              System status
            </h2>
            <SystemStatus />
          </section>

          <section className="details-card help-card" aria-labelledby="help-statuses-heading">
            <h2 id="help-statuses-heading" className="settings-title">
              Statuses
            </h2>
            <dl className="help-defs">
              {BUG_STATUSES.map((s) => (
                <div key={s.value}>
                  <dt>
                    <span className={`status-badge status-${s.value}`}>{s.label}</span>
                  </dt>
                  <dd>{s.description}</dd>
                </div>
              ))}
            </dl>
            <p className="muted small">Pending review = AI draft + Reviewed.</p>
          </section>
        </div>
      </div>

      <section className="details-card help-card" aria-labelledby="help-trouble-heading">
        <h2 id="help-trouble-heading" className="settings-title">
          Troubleshooting
        </h2>
        <div className="help-faq">
          {TROUBLESHOOTING.map(([question, answer]) => (
            <details key={question}>
              <summary>{question}</summary>
              <p>{answer}</p>
            </details>
          ))}
        </div>
        <p className="muted small help-more">
          <Icon name="file" size={14} /> The README in the project folder has the full setup guide, every API endpoint, the
          privacy rules and a demonstration guide.
        </p>
      </section>
    </div>
  );
}

export default HelpPage;
