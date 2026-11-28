// Step 2 of the bug workflow: the AI report.
//   GenerateReportCard  a bug without a report: what is shared, one Generate AI Report button
//   AiNotes             a bug with a report: what the AI concluded that is NOT in the editable
//                       report (evidence summary, suggested severity and why, missing
//                       information, analysis details), and Regenerate.
// Everything here is labelled as AI output that a person must check: facts the AI observed
// and its hypotheses are shown separately in the report itself (ReportEditor).
import { useEffect, useState } from 'react';
import { formatDateTime, plural } from '../utils/format.js';
import Icon from './Icon.jsx';

const SOURCE_LABELS = {
  description: 'Description',
  expected_result: 'Expected result',
  actual_result: 'Actual result',
  page: 'Page',
  environment: 'Environment',
  javascript_errors: 'JavaScript errors',
  screenshot: 'Screenshot',
};

const SUFFICIENCY = {
  sufficient: { label: 'Evidence sufficient', tone: 'good' },
  limited: { label: 'Evidence limited', tone: 'warn' },
  insufficient: { label: 'Evidence insufficient', tone: 'bad' },
};

const REDACTION_LABELS = {
  email: 'email address',
  secret_value: 'password/secret value',
  token: 'token',
  api_key: 'API key',
  card_number: 'card number',
  url_credentials: 'URL login',
  private_key: 'private key',
};

const capitalize = (text) => (text ? text.charAt(0).toUpperCase() + text.slice(1) : '');

// Extra help for errors the user can act on.
function errorHint(error) {
  switch (error.code) {
    case 'AI_RATE_LIMITED':
      return error.retryAfterSeconds ? `You can try again in about ${error.retryAfterSeconds} seconds.` : '';
    case 'AI_NOT_CONFIGURED':
      return 'Ask the person who runs the backend to add a Gemini API key and model.';
    case 'AI_ANALYSIS_IN_PROGRESS':
      return 'Another AI report for this bug is being generated. Wait a moment, then reload the page.';
    default:
      return '';
  }
}

function ElapsedSeconds() {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(id);
  }, []);
  return <span>{seconds}s</span>;
}

function AnalyzingIndicator() {
  return (
    <div className="ai-loading" role="status" aria-live="polite">
      <span className="spinner" aria-hidden="true" />
      <div>
        <p className="ai-loading-title">Analyzing evidence with Gemini…</p>
        <p className="ai-loading-text">
          Sensitive values are redacted before sending. This usually takes 5–30 seconds (<ElapsedSeconds />).
        </p>
      </div>
    </div>
  );
}

function ErrorNotice({ error, onRetry }) {
  const insufficient = error.code === 'AI_INSUFFICIENT_EVIDENCE';
  const hint = errorHint(error);
  return (
    <div className={`notice-block ${insufficient ? 'notice-block-warn' : 'notice-block-error'}`} role="alert">
      <p className="notice-block-title">
        <Icon name="alert" size={16} /> {insufficient ? 'Not enough evidence for an AI report' : 'The AI report could not be generated'}
      </p>
      <p>{error.message}</p>
      {insufficient && error.details.length > 0 && (
        <>
          <p>Add some of this information, then capture the bug again:</p>
          <ul>
            {error.details.map((detail) => (
              <li key={detail.message}>{detail.message}</li>
            ))}
          </ul>
        </>
      )}
      {hint && <p>{hint}</p>}
      {!insufficient && error.code !== 'AI_NOT_CONFIGURED' && (
        <button type="button" className="btn btn-secondary btn-small" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}

/** A bug without a report yet: one clear Generate AI Report action. */
export function GenerateReportCard({ analysis }) {
  const { status, error, analyze } = analysis;
  const analyzing = status === 'analyzing';
  return (
    <div className="generate-card">
      <p>
        Gemini reads the bug title and description, expected and actual results, page address, browser details and
        JavaScript errors, after passwords, tokens, keys, card numbers and email addresses are redacted. The screenshot is
        not shared. It writes a draft report for you to review: description, reproduction steps, expected and actual result,
        suggested severity, possible causes and missing information.
      </p>
      <p className="muted small">
        The AI does not invent evidence: anything it cannot find in the capture is listed as missing information, and
        possible causes are marked as unconfirmed.
      </p>
      {analyzing && <AnalyzingIndicator />}
      {status === 'error' && error && <ErrorNotice error={error} onRetry={analyze} />}
      {!analyzing && (
        <button type="button" className="btn btn-primary" onClick={analyze}>
          <Icon name="spark" size={16} /> Generate AI Report
        </button>
      )}
    </div>
  );
}

/**
 * What the AI concluded beyond the editable report, plus Regenerate.
 * @param {{ analysis: object, editorDirty: boolean }} props
 */
export function AiNotes({ analysis, editorDirty }) {
  const { status, report: saved, error, analyze } = analysis;
  const analyzing = status === 'analyzing';
  const approved = saved.status === 'approved';
  const { report, meta } = saved;
  const sufficiency = SUFFICIENCY[report.evidenceSufficiency];
  const redactionTotal = Object.values(meta.redactions || {}).reduce((sum, n) => sum + n, 0);

  return (
    <section className="ai-notes" aria-labelledby="ai-notes-heading">
      <div className="ai-notes-head">
        <h3 id="ai-notes-heading">
          <Icon name="spark" size={16} /> AI analysis <span className="ai-tag">AI suggestion</span>
        </h3>
        <button
          type="button"
          className="btn btn-secondary btn-small"
          onClick={analyze}
          disabled={analyzing || approved || editorDirty}
          title={editorDirty ? 'Save or discard your changes first' : undefined}
        >
          <Icon name="spark" size={14} />
          {analyzing ? 'Generating…' : `Regenerate AI Report (creates v${saved.version + 1})`}
        </button>
      </div>

      {saved.status === 'draft' && (
        <p className="ai-draft-banner">
          <Icon name="alert" size={14} /> AI-generated draft — check it against the evidence before approving.
        </p>
      )}
      {approved && (
        <p className="muted small" data-testid="reanalyze-note">
          <Icon name="lock" size={14} /> The report is approved. Reopen it for editing before generating a new AI report.
        </p>
      )}
      {saved.status === 'reviewed' && !analyzing && (
        <p className="muted small" data-testid="reanalyze-note">
          Regenerating creates a new AI draft (v{saved.version + 1}) to review. Your reviewed v{saved.version} is kept in the
          history.
        </p>
      )}
      {editorDirty && !approved && <p className="muted small">Save or discard your changes before regenerating.</p>}
      {analyzing && <AnalyzingIndicator />}
      {status === 'error' && error && <ErrorNotice error={error} onRetry={analyze} />}

      <div className="ai-notes-grid">
        <div>
          <p className="ai-notes-label">Evidence summary</p>
          {sufficiency && <span className={`pill pill-${sufficiency.tone}`}>{sufficiency.label}</span>}
          <p className="ai-summary">{report.summary}</p>
        </div>
        <div>
          <p className="ai-notes-label">Suggested severity</p>
          <span className={`severity severity-${report.severitySuggestion}`} data-testid="ai-severity">
            {capitalize(report.severitySuggestion)}
          </span>
          <p className="small">{report.severityReason}</p>
        </div>
      </div>

      <div className="ai-missing">
        <p className="ai-notes-label">Missing information</p>
        {report.missingInformation.length === 0 ? (
          <p className="muted small">The AI found nothing important missing.</p>
        ) : (
          <ul className="missing-list">
            {report.missingInformation.map((item, index) => (
              <li key={index}>{item}</li>
            ))}
          </ul>
        )}
      </div>

      <details className="ai-details">
        <summary>Analysis details</summary>
        <dl className="meta-list">
          <dt>Report</dt>
          <dd>Version {saved.version}</dd>
          <dt>Model</dt>
          <dd>{saved.model}</dd>
          <dt>Generated</dt>
          <dd>{formatDateTime(saved.createdAt)}</dd>
          <dt>Duration</dt>
          <dd>{(meta.durationMs / 1000).toFixed(1)} s</dd>
          <dt>Evidence shared</dt>
          <dd>{(meta.evidenceShared || []).map((s) => SOURCE_LABELS[s]).join(', ')}</dd>
          <dt>Screenshot shared</dt>
          <dd>{meta.screenshotShared ? 'Yes' : 'No'}</dd>
          <dt>Redacted before sending</dt>
          <dd data-testid="ai-redactions">
            {redactionTotal === 0
              ? 'Nothing needed redacting'
              : `${plural(redactionTotal, 'value')} (${Object.entries(meta.redactions)
                  .map(([type, n]) => `${n} ${REDACTION_LABELS[type] || type}`)
                  .join(', ')})`}
          </dd>
          {meta.removedUngroundedFacts > 0 && (
            <>
              <dt>Unsupported claims removed</dt>
              <dd>{meta.removedUngroundedFacts}</dd>
            </>
          )}
          <dt>Prompt version</dt>
          <dd>{meta.promptVersion}</dd>
        </dl>
      </details>
    </section>
  );
}
