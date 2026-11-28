// Step 4 of the bug workflow: Create FlowPilot Bug (form) and its result, on the bug details page.
//
// - Only approved reports can be sent. The form is prefilled from the approved report
//   (sanitized on the backend, like the exports) and every field can be edited.
// - Priority starts from the QA reviewer's priority (mapped to FlowPilot's LOW / MEDIUM /
//   HIGH / CRITICAL) and can be changed before sending.
// - Nothing is sent until the user confirms. Failures keep the form; the backend refuses
//   duplicates and checks FlowPilot for an earlier attempt before retrying.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { fetchCaptureFlowPilot, fetchFlowPilotStatus, submitToFlowPilot } from '../services/api.js';
import { PRIORITY_OPTIONS, SEVERITY_OPTIONS } from '../constants/reportRules.js';
import { formatDateTime } from '../utils/format.js';
import { Field } from './ReportEditor.jsx';
import ConfirmDialog from './ConfirmDialog.jsx';
import StateMessage from './StateMessage.jsx';
import Icon from './Icon.jsx';

const TITLE_MAX = 200;
const DESCRIPTION_MAX = 10_000;
const MAX_LABELS = 19; // FlowPilot allows 20; BugSnap AI adds its tracking label
export const FLOWPILOT_PRIORITY_OPTIONS = [
  { value: 'CRITICAL', label: 'Critical' },
  { value: 'HIGH', label: 'High' },
  { value: 'MEDIUM', label: 'Medium' },
  { value: 'LOW', label: 'Low' },
];

const labelOf = (options, value) => options.find((o) => o.value === value)?.label ?? value;
const parseLabels = (text) => [...new Set(text.split(',').map((label) => label.trim()).filter(Boolean))];
const formatSize = (bytes) => (bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1048576).toFixed(1)} MB`);

const ATTACHMENT_TEXT = {
  attached: 'Screenshot attached to the work item.',
  skipped: 'Screenshot not attached',
  failed: 'The Bug was created, but the screenshot could not be attached',
  not_requested: 'No screenshot attached (not selected).',
};

// ---- Screen 11: result -----------------------------------------------------------------

export function FlowPilotResult({ submission, linkedExisting = false }) {
  const { workItem, attachment } = submission;
  return (
    <section className="jira-result details-card" aria-labelledby="flowpilot-result-heading" data-testid="flowpilot-result">
      <div className="jira-result-head">
        <span className="export-check" aria-hidden="true">
          <Icon name="check" size={28} />
        </span>
        <div>
          <h3 id="flowpilot-result-heading" className="export-title">
            Bug created in FlowPilot
          </h3>
          <p role="status">
            Work item{' '}
            <a href={workItem.url} target="_blank" rel="noopener noreferrer" className="jira-key" data-testid="flowpilot-work-item-key">
              {workItem.key}
            </a>{' '}
            was {linkedExisting ? 'found in FlowPilot and linked to this report' : 'created'} in the {submission.projectKey} project.
          </p>
        </div>
      </div>

      <dl className="info-list">
        <div className="info-row">
          <dt>Work item</dt>
          <dd>
            {workItem.key} <span className="muted small">(ID {workItem.id})</span>
          </dd>
        </div>
        <div className="info-row">
          <dt>Work item URL</dt>
          <dd className="break-all" data-testid="flowpilot-work-item-url">
            {workItem.url}
          </dd>
        </div>
        <div className="info-row">
          <dt>Priority</dt>
          <dd>{labelOf(FLOWPILOT_PRIORITY_OPTIONS, submission.priority)}</dd>
        </div>
        <div className="info-row">
          <dt>Submitted</dt>
          <dd>{formatDateTime(submission.submittedAt)}</dd>
        </div>
        <div className="info-row">
          <dt>BugSnap AI report</dt>
          <dd>Version {submission.reportVersion}</dd>
        </div>
        <div className="info-row">
          <dt>Screenshot</dt>
          <dd data-testid="flowpilot-attachment-status">
            {ATTACHMENT_TEXT[attachment.status]}
            {attachment.note ? `: ${attachment.note}` : attachment.status === 'skipped' || attachment.status === 'failed' ? '.' : ''}
          </dd>
        </div>
      </dl>

      <a className="btn btn-primary" href={workItem.url} target="_blank" rel="noopener noreferrer">
        <Icon name="external" size={16} /> Open in FlowPilot
      </a>
    </section>
  );
}

// ---- Screen 10: form -----------------------------------------------------------------------------

const retryHint = (error) => (error?.retryAfterSeconds ? ` Try again in about ${error.retryAfterSeconds} seconds.` : '');

function FlowPilotForm({ captureId, data, status, onSubmitted }) {
  const { draft, report, submission } = data;
  const [form, setForm] = useState(() => ({
    title: draft.title,
    description: draft.description,
    priority: draft.priority,
    labelsText: draft.labels.join(', '),
    attachScreenshot: draft.screenshot.attachable,
  }));
  const [fieldErrors, setFieldErrors] = useState({});
  const [submit, setSubmit] = useState({ confirmOpen: false, busy: false, error: null });
  const busyRef = useRef(false);

  const set = (name, value) => {
    setForm((previous) => ({ ...previous, [name]: value }));
    setFieldErrors((previous) => ({ ...previous, [name]: undefined }));
  };
  const labels = parseLabels(form.labelsText);

  function clientProblems() {
    const problems = {};
    if (!form.title.trim()) problems.title = 'Title is required.';
    else if (form.title.trim().length > TITLE_MAX) problems.title = `Title must be ${TITLE_MAX} characters or fewer.`;
    if (form.description.length > DESCRIPTION_MAX) problems.description = `Description must be ${DESCRIPTION_MAX} characters or fewer.`;
    if (!form.priority) problems.priority = 'Choose a priority.';
    if (labels.length > MAX_LABELS) problems.labels = `At most ${MAX_LABELS} labels.`;
    else if (labels.some((label) => label.length > 50)) problems.labels = 'Each label must be 50 characters or fewer.';
    return problems;
  }

  function openConfirm(event) {
    event.preventDefault();
    const problems = clientProblems();
    setFieldErrors(problems);
    if (Object.keys(problems).length > 0) return;
    setSubmit((previous) => ({ ...previous, confirmOpen: true, error: null }));
  }

  async function confirmSubmit() {
    if (busyRef.current) return; // a double click can't send twice
    busyRef.current = true;
    setSubmit((previous) => ({ ...previous, busy: true, error: null }));
    try {
      const created = await submitToFlowPilot(captureId, {
        revision: report.revision,
        title: form.title.trim(),
        description: form.description,
        priority: form.priority,
        labels,
        attachScreenshot: form.attachScreenshot,
      });
      setSubmit({ confirmOpen: false, busy: false, error: null });
      onSubmitted(created);
    } catch (error) {
      // Keep everything the user typed; show what went wrong.
      const byField = {};
      for (const detail of error.details || []) {
        const key = ['title', 'description', 'priority', 'labels'].includes(detail.field) ? detail.field : detail.field.startsWith('labels[') ? 'labels' : null;
        if (key) byField[key] = detail.message;
      }
      setFieldErrors(byField);
      setSubmit({ confirmOpen: false, busy: false, error });
      if (error.code === 'FLOWPILOT_ALREADY_SUBMITTED') onSubmitted(null); // reload: show the existing work item
    } finally {
      busyRef.current = false;
    }
  }

  const error = submit.error;
  const reviewPriorityLabel = labelOf(PRIORITY_OPTIONS, draft.reviewPriority);

  return (
    <form className="jira-form" aria-label="Create FlowPilot Bug" onSubmit={openConfirm} noValidate>
      {submission?.status === 'failed' && !error && (
        <p className="notice notice-warn" data-testid="flowpilot-previous-attempt">
          <Icon name="alert" size={14} /> The last attempt failed: {submission.lastError?.message} You can correct the fields and try again.
        </p>
      )}
      {(submission?.status === 'unknown' || submission?.status === 'pending') && !error && (
        <p className="notice notice-warn" data-testid="flowpilot-previous-attempt">
          <Icon name="alert" size={14} /> The last attempt did not get a clear answer from FlowPilot. Sending again is safe: BugSnap AI first
          checks FlowPilot for a Bug created by that attempt, so no duplicate is made.
        </p>
      )}

      <fieldset className="editor-fieldset">
        <legend>Where</legend>
        <dl className="flowpilot-target">
          <div>
            <dt>FlowPilot project</dt>
            <dd data-testid="flowpilot-target-project">
              {status.project.name} ({status.project.key})
            </dd>
          </div>
          <div>
            <dt>Work item type</dt>
            <dd>
              <span className="pill pill-bad">Bug</span>
            </dd>
          </div>
        </dl>
      </fieldset>

      <fieldset className="editor-fieldset">
        <legend>Bug details</legend>
        <Field label="Title" required error={fieldErrors.title} hint={`${form.title.trim().length}/${TITLE_MAX} characters · from the bug title`}>
          {(props) => <input {...props} className="input" value={form.title} onChange={(e) => set('title', e.target.value)} />}
        </Field>
        <Field
          label="Description"
          error={fieldErrors.description}
          hint="Built from the approved report: description, steps, expected and actual result, observed evidence, AI possible causes (marked as unconfirmed), environment and the capture ID. FlowPilot shows it as plain text."
        >
          {(props) => <textarea {...props} className="input jira-description" rows={18} value={form.description} onChange={(e) => set('description', e.target.value)} />}
        </Field>
        <div className="field-row">
          <Field
            label="Priority"
            required
            error={fieldErrors.priority}
            hint={`Chosen by the QA reviewer: ${reviewPriorityLabel}${draft.severity ? ` · severity ${labelOf(SEVERITY_OPTIONS, draft.severity)}` : ''}. You can change it before sending.`}
          >
            {(props) => (
              <select {...props} className="input" value={form.priority} onChange={(e) => set('priority', e.target.value)}>
                <option value="">Choose a priority</option>
                {FLOWPILOT_PRIORITY_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field
            label="Labels"
            error={fieldErrors.labels}
            hint={`Separate with commas. “${draft.trackingLabel}” is always added so BugSnap AI can find this Bug again.`}
          >
            {(props) => <input {...props} className="input" value={form.labelsText} onChange={(e) => set('labelsText', e.target.value)} />}
          </Field>
        </div>
      </fieldset>

      <fieldset className="editor-fieldset">
        <legend>Attachments</legend>
        <label className="checkbox">
          <input
            type="checkbox"
            checked={form.attachScreenshot}
            disabled={!draft.screenshot.attachable}
            onChange={(e) => set('attachScreenshot', e.target.checked)}
          />
          Attach the screenshot ({draft.screenshot.mimeType === 'image/png' ? 'PNG' : 'JPEG'}, {formatSize(draft.screenshot.sizeBytes)})
        </label>
        {!draft.screenshot.attachable && <p className="muted small">The screenshot can&apos;t be attached (FlowPilot accepts PNG or JPEG up to 10 MB).</p>}
        {form.attachScreenshot && (
          <p className="notice notice-warn small">
            <Icon name="alert" size={14} /> Screenshots are images and are not redacted. Check it shows no personal data before sending it to
            FlowPilot.
          </p>
        )}
      </fieldset>

      {error && (
        <div className="notice notice-error jira-error" role="alert" data-testid="flowpilot-submit-error">
          <Icon name="alert" size={14} />
          <div>
            <p>
              {error.message}
              {retryHint(error)}
            </p>
            {error.code !== 'VALIDATION_FAILED' && error.details?.length > 0 && (
              <ul className="settings-list">
                {error.details.map((d, i) => (
                  <li key={i}>{d.message}</li>
                ))}
              </ul>
            )}
            {['FLOWPILOT_AUTH_FAILED', 'FLOWPILOT_NOT_READY', 'FLOWPILOT_NOT_CONFIGURED'].includes(error.code) && (
              <Link className="btn btn-secondary btn-small" to="/settings">
                Open Settings
              </Link>
            )}
            {error.code === 'REPORT_CONFLICT' && <p>Reload the page to load the latest approved report.</p>}
          </div>
        </div>
      )}

      <div className="editor-actions">
        <button type="submit" className="btn btn-primary" disabled={submit.busy}>
          <Icon name="checkCircle" size={16} /> {submit.busy ? 'Creating…' : error ? 'Try again' : 'Create FlowPilot Bug'}
        </button>
      </div>

      <ConfirmDialog
        open={submit.confirmOpen}
        title="Create this FlowPilot Bug?"
        confirmLabel="Create FlowPilot Bug"
        confirmVariant="primary"
        busyLabel="Creating FlowPilot Bug…"
        busy={submit.busy}
        onConfirm={confirmSubmit}
        onCancel={() => setSubmit((previous) => ({ ...previous, confirmOpen: false }))}
      >
        <p>
          A new <strong>Bug</strong> will be created in <strong>{status.project.name} ({status.project.key})</strong>:
        </p>
        <p className="jira-confirm-summary">“{form.title.trim()}”</p>
        <p>
          Priority: {labelOf(FLOWPILOT_PRIORITY_OPTIONS, form.priority)} · Labels: {[...labels, draft.trackingLabel].join(', ')} · Screenshot:{' '}
          {form.attachScreenshot ? 'attached' : 'not attached'}
        </p>
        <p className="muted small">The work item is created in FlowPilot right away and can&apos;t be removed from BugSnap AI.</p>
      </ConfirmDialog>
    </form>
  );
}

// ---- the section -----------------------------------------------------------------------------------

/**
 * @param {{ captureId: string, reportKey: string, onlyIfCreated?: boolean }} props
 *   onlyIfCreated: show only an existing FlowPilot Bug (e.g. after its report was reopened), nothing else.
 */
function FlowPilotPanel({ captureId, reportKey, onlyIfCreated = false }) {
  const [load, setLoad] = useState({ state: 'loading', data: null, status: null, error: '' });
  const [justCreated, setJustCreated] = useState(null);

  const reload = useCallback(
    (signal) =>
      Promise.all([fetchCaptureFlowPilot(captureId, signal), fetchFlowPilotStatus(signal)])
        .then(([data, status]) => setLoad({ state: 'ready', data, status, error: '' }))
        .catch((error) => {
          if (error.name !== 'AbortError') setLoad({ state: 'error', data: null, status: null, error: error.message });
        }),
    [captureId]
  );

  useEffect(() => {
    const controller = new AbortController();
    setLoad((previous) => ({ ...previous, state: 'loading' }));
    reload(controller.signal);
    return () => controller.abort();
  }, [reload, reportKey]);

  const header = (
    <div className="ai-toolbar">
      <h3 className="ai-title">Create FlowPilot Bug</h3>
    </div>
  );

  const submission = justCreated || load.data?.submission;
  if (onlyIfCreated) {
    return load.state === 'ready' && submission?.status === 'created' ? (
      <div className="export">
        {header}
        <FlowPilotResult submission={submission} linkedExisting={justCreated?.linkedExisting} />
      </div>
    ) : null;
  }

  if (load.state === 'loading') return <StateMessage type="loading" title="Loading FlowPilot details…" />;
  if (load.state === 'error') {
    return (
      <StateMessage
        type="error"
        title="Could not load the FlowPilot details"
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

  const { data, status } = load;
  if (!data) {
    return (
      <StateMessage type="info" title="No report to send yet">
        Generate the AI report, review it and approve it before creating a FlowPilot Bug.
      </StateMessage>
    );
  }

  if (submission?.status === 'created') {
    return (
      <div className="export">
        {header}
        <FlowPilotResult submission={submission} linkedExisting={justCreated?.linkedExisting} />
      </div>
    );
  }

  if (data.report.status !== 'approved') {
    return (
      <StateMessage type="info" title="Approve the report to create a FlowPilot Bug">
        {`The report is ${data.report.status === 'reviewed' ? 'reviewed but not approved' : 'still an AI draft'}. Only QA-approved reports can be sent to FlowPilot.`}
      </StateMessage>
    );
  }

  if (status.status !== 'connected') {
    const titles = {
      'not-configured': 'FlowPilot is not set up',
      'needs-attention': 'FlowPilot needs attention',
      error: 'FlowPilot is not reachable',
    };
    const texts = {
      'not-configured': 'Add the BugSnap AI account’s FlowPilot sign-in to backend/.env (see Settings → FlowPilot integration).',
      'needs-attention': (status.checks || []).filter((c) => !c.ok).map((c) => c.message).join(' '),
      error: status.error?.message,
    };
    return (
      <StateMessage
        type="info"
        title={titles[status.status] || 'FlowPilot is not ready'}
        action={
          <Link to="/settings" className="btn btn-secondary">
            <Icon name="settings" size={16} /> Open Settings
          </Link>
        }
      >
        {texts[status.status]}
      </StateMessage>
    );
  }

  return (
    <div className="export">
      {header}
      <p className="muted small jira-site-line">
        Connected to FlowPilot at <strong>{status.webUrl}</strong> as {status.account.name}. Review and edit the fields, then click Create FlowPilot Bug.
      </p>
      {data.previousSubmissions?.length > 0 && (
        <p className="muted small">Earlier report versions were sent as {data.previousSubmissions.map((s) => s.workItem.key).join(', ')}.</p>
      )}
      <FlowPilotForm
        key={data.report.id}
        captureId={captureId}
        data={data}
        status={status}
        onSubmitted={(created) => {
          if (created) setJustCreated(created);
          else reload();
        }}
      />
    </div>
  );
}

export default FlowPilotPanel;
