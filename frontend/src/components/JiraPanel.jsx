// Screen 10: Send to Jira (submission form) and Screen 11: Jira submission result.
//
// - Only approved reports can be sent; the form is prefilled from the approved report
//   (sanitized on the backend, like the exports) and every Jira field can be edited.
// - Projects, issue types, required fields and priorities come from the connected Jira
//   site, per project: no two projects are assumed to be the same.
// - Nothing is sent until the user confirms in a dialog. Failed submissions keep the
//   form as it was, so the user can fix it and retry; the backend refuses duplicates.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  fetchCaptureJira,
  fetchJiraFields,
  fetchJiraIssueTypes,
  fetchJiraProjects,
  fetchJiraStatus,
  jiraConnectUrl,
  submitToJira,
} from '../services/api.js';
import { SEVERITY_OPTIONS, PRIORITY_OPTIONS } from '../constants/reportRules.js';
import { formatDateTime } from '../utils/format.js';
import { Field } from './ReportEditor.jsx';
import ConfirmDialog from './ConfirmDialog.jsx';
import StateMessage from './StateMessage.jsx';
import Icon from './Icon.jsx';

const SUMMARY_MAX = 255;
const DESCRIPTION_MAX = 30_000;
const MAX_LABELS = 10;

const labelOf = (options, value) => options.find((o) => o.value === value)?.label ?? value;
const parseLabels = (text) => [...new Set(text.split(/[\s,]+/).filter(Boolean))];
const formatSize = (bytes) => (bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1048576).toFixed(1)} MB`);

const ATTACHMENT_TEXT = {
  attached: 'Screenshot attached to the issue.',
  skipped: 'Screenshot not attached',
  failed: 'The issue was created, but the screenshot could not be attached',
  not_requested: 'No screenshot attached (not selected).',
};

// ---- Screen 11: result ---------------------------------------------------------------

export function JiraResult({ submission, linkedExisting = false }) {
  const { issue, attachment } = submission;
  return (
    <section className="jira-result details-card" aria-labelledby="jira-result-heading" data-testid="jira-result">
      <div className="jira-result-head">
        <span className="export-check" aria-hidden="true">
          <Icon name="check" size={28} />
        </span>
        <div>
          <h3 id="jira-result-heading" className="export-title">
            Issue successfully created!
          </h3>
          <p role="status">
            The issue{' '}
            <a href={issue.url} target="_blank" rel="noopener noreferrer" className="jira-key" data-testid="jira-issue-key">
              {issue.key}
            </a>{' '}
            was {linkedExisting ? 'found in Jira and linked to this report' : 'created'} in the {submission.projectKey} project.
          </p>
        </div>
      </div>

      <dl className="info-list">
        <div className="info-row">
          <dt>Jira issue key</dt>
          <dd>{issue.key}</dd>
        </div>
        <div className="info-row">
          <dt>Jira issue URL</dt>
          <dd className="break-all" data-testid="jira-issue-url">
            {issue.url}
          </dd>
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
          <dd data-testid="jira-attachment-status">
            {ATTACHMENT_TEXT[attachment.status]}
            {attachment.note ? `: ${attachment.note}` : attachment.status === 'skipped' || attachment.status === 'failed' ? '.' : ''}
          </dd>
        </div>
      </dl>

      <a className="btn btn-primary" href={issue.url} target="_blank" rel="noopener noreferrer">
        <Icon name="external" size={16} /> Open in Jira
      </a>
    </section>
  );
}

// ---- Screen 10: form -----------------------------------------------------------------------

// Loads a list with an AbortController; returns { state, data, error }.
function useLoader(load, deps) {
  const [result, setResult] = useState({ state: 'idle', data: null, error: null });
  useEffect(() => {
    if (!load) {
      setResult({ state: 'idle', data: null, error: null });
      return undefined;
    }
    const controller = new AbortController();
    setResult({ state: 'loading', data: null, error: null });
    load(controller.signal)
      .then((data) => setResult({ state: 'ready', data, error: null }))
      .catch((error) => {
        if (error.name !== 'AbortError') setResult({ state: 'error', data: null, error });
      });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return result;
}

function retryHint(error) {
  return error?.retryAfterSeconds ? ` Try again in about ${error.retryAfterSeconds} seconds.` : '';
}

function JiraForm({ captureId, data, onSubmitted }) {
  const { draft, report, submission } = data;
  const [form, setForm] = useState(() => ({
    projectKey: submission?.projectKey || '',
    issueTypeId: submission?.issueTypeId || '',
    summary: draft.summary,
    description: draft.description,
    priorityId: '',
    labelsText: draft.labels.join(' '),
    attachScreenshot: draft.screenshot.attachable,
    extraFields: {},
  }));
  const [priorityTouched, setPriorityTouched] = useState(false);
  const [fieldErrors, setFieldErrors] = useState({});
  const [submit, setSubmit] = useState({ confirmOpen: false, busy: false, error: null, needsRetryConfirm: false, confirmNotCreated: false });
  const busyRef = useRef(false);

  const set = (name, value) => {
    setForm((previous) => ({ ...previous, [name]: value }));
    setFieldErrors((previous) => ({ ...previous, [name]: undefined }));
  };

  const projects = useLoader((signal) => fetchJiraProjects(signal), []);
  const issueTypes = useLoader(form.projectKey ? (signal) => fetchJiraIssueTypes(form.projectKey, signal) : null, [form.projectKey]);
  const meta = useLoader(
    form.projectKey && form.issueTypeId ? (signal) => fetchJiraFields(form.projectKey, form.issueTypeId, signal) : null,
    [form.projectKey, form.issueTypeId]
  );

  // Prefill the priority from the severity mapping, once per project/issue type, unless the user chose one.
  const fields = meta.data;
  const suggested = fields?.priorities?.find((p) => p.name.toLowerCase() === (draft.suggestedPriorityName || '').toLowerCase()) || null;
  useEffect(() => {
    if (!fields) return;
    setForm((previous) => {
      // A priority the user chose is kept, unless the newly chosen project doesn't have it.
      const stillValid = previous.priorityId === '' || Boolean(fields.priorities?.some((p) => p.id === previous.priorityId));
      if (priorityTouched && stillValid) return previous;
      return { ...previous, priorityId: suggested?.id || '' };
    });
  }, [fields, suggested?.id, priorityTouched]);

  // An issue type that does not exist in the newly chosen project is cleared.
  useEffect(() => {
    if (issueTypes.state === 'ready' && form.issueTypeId && !issueTypes.data.issueTypes.some((t) => t.id === form.issueTypeId)) {
      setForm((previous) => ({ ...previous, issueTypeId: '' }));
    }
  }, [issueTypes, form.issueTypeId]);

  const labels = parseLabels(form.labelsText);
  const project = projects.data?.projects.find((p) => p.key === form.projectKey);
  const issueType = issueTypes.data?.issueTypes.find((t) => t.id === form.issueTypeId);

  function clientProblems() {
    const problems = {};
    if (!form.projectKey) problems.projectKey = 'Choose a Jira project.';
    if (!form.issueTypeId) problems.issueTypeId = 'Choose an issue type.';
    if (!form.summary.trim()) problems.summary = 'Summary is required.';
    else if (form.summary.trim().length > SUMMARY_MAX) problems.summary = `Summary must be ${SUMMARY_MAX} characters or fewer.`;
    if (form.description.length > DESCRIPTION_MAX) problems.description = `Description must be ${DESCRIPTION_MAX} characters or fewer.`;
    if (labels.length > MAX_LABELS) problems.labels = `At most ${MAX_LABELS} labels.`;
    if (labels.some((label) => label.length > 255)) problems.labels = 'Each label must be 255 characters or fewer.';
    if (fields?.priorityRequired && !form.priorityId) problems.priorityId = 'Jira requires a priority for this issue type.';
    for (const field of fields?.inputFields || []) {
      if (String(form.extraFields[field.fieldId] ?? '').trim() === '') problems[`extraFields.${field.fieldId}`] = `${field.name} is required by Jira.`;
    }
    return problems;
  }

  const blocked = Boolean(fields && (fields.blockingFields.length > 0 || !fields.permissions.createIssues));
  const ready = meta.state === 'ready' && !blocked;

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
      const created = await submitToJira(captureId, {
        revision: report.revision,
        projectKey: form.projectKey,
        issueTypeId: form.issueTypeId,
        summary: form.summary.trim(),
        description: form.description,
        priorityId: form.priorityId,
        labels,
        attachScreenshot: form.attachScreenshot,
        extraFields: Object.fromEntries((fields?.inputFields || []).map((f) => [f.fieldId, form.extraFields[f.fieldId]])),
        confirmNotCreated: submit.confirmNotCreated,
      });
      setSubmit({ confirmOpen: false, busy: false, error: null, needsRetryConfirm: false, confirmNotCreated: false });
      onSubmitted(created);
    } catch (error) {
      // Keep everything the user typed; show what went wrong.
      const byField = {};
      for (const detail of error.details || []) {
        const key = detail.field.startsWith('extraFields.') || ['projectKey', 'issueTypeId', 'summary', 'description', 'priorityId', 'labels'].includes(detail.field)
          ? detail.field
          : detail.field.startsWith('labels[') ? 'labels' : null;
        if (key) byField[key] = detail.message;
      }
      setFieldErrors(byField);
      setSubmit((previous) => ({
        ...previous,
        confirmOpen: false,
        busy: false,
        error,
        needsRetryConfirm: error.code === 'JIRA_CONFIRM_RETRY' || previous.needsRetryConfirm,
      }));
      if (error.code === 'JIRA_ALREADY_SUBMITTED') onSubmitted(null); // reload: show the existing issue
    } finally {
      busyRef.current = false;
    }
  }

  const error = submit.error;
  const severityLabel = labelOf(SEVERITY_OPTIONS, draft.severity);

  return (
    <form className="jira-form" aria-label="Send to Jira" onSubmit={openConfirm} noValidate>
      {submission?.status === 'failed' && !error && (
        <p className="notice notice-warn" data-testid="jira-previous-attempt">
          <Icon name="alert" size={14} /> The last attempt failed: {submission.lastError?.message} You can correct the fields and try again.
        </p>
      )}
      {(submission?.status === 'unknown' || submission?.status === 'pending') && !error && (
        <p className="notice notice-warn" data-testid="jira-previous-attempt">
          <Icon name="alert" size={14} /> The last attempt did not get a clear answer from Jira. Sending again is safe: BugSnap AI first checks
          Jira for an issue created by that attempt, so no duplicate is made.
        </p>
      )}

      <fieldset className="editor-fieldset">
        <legend>Where to create the issue</legend>
        {projects.state === 'error' && (
          <p className="notice notice-error" role="alert">
            Could not load Jira projects: {projects.error.message}
            {retryHint(projects.error)}
          </p>
        )}
        {projects.state === 'ready' && projects.data.projects.length === 0 && (
          <p className="notice notice-warn" role="alert" data-testid="jira-no-projects">
            Your Jira account cannot create issues in any project on this site. Ask a Jira administrator for the “Create issues” permission.
          </p>
        )}
        <div className="field-row">
          <Field label="Jira project" required error={fieldErrors.projectKey}>
            {(props) => (
              <select
                {...props}
                className="input"
                value={form.projectKey}
                disabled={projects.state !== 'ready'}
                onChange={(event) => {
                  set('projectKey', event.target.value);
                  set('issueTypeId', '');
                  setForm((previous) => ({ ...previous, extraFields: {} }));
                }}
              >
                <option value="">{projects.state === 'loading' ? 'Loading projects…' : 'Choose a project'}</option>
                {(projects.data?.projects || []).map((p) => (
                  <option key={p.id} value={p.key}>
                    {p.name} ({p.key})
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label="Issue type" required error={fieldErrors.issueTypeId}>
            {(props) => (
              <select
                {...props}
                className="input"
                value={form.issueTypeId}
                disabled={issueTypes.state !== 'ready'}
                onChange={(event) => {
                  set('issueTypeId', event.target.value);
                  setForm((previous) => ({ ...previous, extraFields: {} }));
                }}
              >
                <option value="">
                  {!form.projectKey ? 'Choose a project first' : issueTypes.state === 'loading' ? 'Loading issue types…' : 'Choose an issue type'}
                </option>
                {(issueTypes.data?.issueTypes || []).map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            )}
          </Field>
        </div>
        {projects.data && !projects.data.isLast && (
          <p className="field-hint">Showing the first {projects.data.projects.length} of {projects.data.total} projects.</p>
        )}
        {issueTypes.state === 'error' && (
          <p className="notice notice-error" role="alert">
            Could not load issue types: {issueTypes.error.message}
            {retryHint(issueTypes.error)}
          </p>
        )}
        {meta.state === 'loading' && <p className="muted small">Loading the fields of this issue type…</p>}
        {meta.state === 'error' && (
          <p className="notice notice-error" role="alert">
            Could not load the Jira fields: {meta.error.message}
            {retryHint(meta.error)}
          </p>
        )}
        {fields && !fields.permissions.createIssues && (
          <p className="notice notice-error" role="alert">
            Your Jira account cannot create issues in {project?.name || form.projectKey}. Choose another project.
          </p>
        )}
        {fields?.blockingFields.length > 0 && (
          <p className="notice notice-error" role="alert" data-testid="jira-blocking-fields">
            {issueType?.name || 'This issue type'} requires fields BugSnap AI can&apos;t fill:{' '}
            {fields.blockingFields.map((f) => f.name).join(', ')}. Choose another issue type.
          </p>
        )}
      </fieldset>

      {ready && (
        <>
          <fieldset className="editor-fieldset">
            <legend>Issue details</legend>
            <Field label="Summary" required error={fieldErrors.summary} hint={`${form.summary.trim().length}/${SUMMARY_MAX} characters · from the bug title`}>
              {(props) => <input {...props} className="input" value={form.summary} maxLength={SUMMARY_MAX + 50} onChange={(e) => set('summary', e.target.value)} />}
            </Field>
            {fields.supports.description ? (
              <Field
                label="Description"
                required={fields.descriptionRequired}
                error={fieldErrors.description}
                hint="Built from the approved report: description, steps, expected and actual result, observed evidence, AI possible causes (marked as unconfirmed), environment and the capture ID. “## ” starts a heading, “1. ” a numbered step and “- ” a bullet."
              >
                {(props) => (
                  <textarea {...props} className="input jira-description" rows={18} value={form.description} onChange={(e) => set('description', e.target.value)} />
                )}
              </Field>
            ) : (
              <p className="notice notice-warn">This issue type has no Description field in Jira, so the report details can&apos;t be sent.</p>
            )}

            <div className="field-row">
              {fields.supports.priority ? (
                <Field
                  label="Priority"
                  required={fields.priorityRequired}
                  error={fieldErrors.priorityId}
                  hint={
                    suggested
                      ? `Suggested from severity ${severityLabel} → ${suggested.name}. Report priority: ${labelOf(PRIORITY_OPTIONS, draft.reportPriority)}.`
                      : `No ${draft.suggestedPriorityName ? `“${draft.suggestedPriorityName}”` : 'mapped'} priority in this project for severity ${severityLabel}. Report priority: ${labelOf(PRIORITY_OPTIONS, draft.reportPriority)}.`
                  }
                >
                  {(props) => (
                    <select
                      {...props}
                      className="input"
                      value={form.priorityId}
                      onChange={(e) => {
                        setPriorityTouched(true);
                        set('priorityId', e.target.value);
                      }}
                    >
                      <option value="">{fields.priorityRequired ? 'Choose a priority' : 'Jira default'}</option>
                      {fields.priorities.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  )}
                </Field>
              ) : (
                <p className="muted small">This issue type has no Priority field in Jira.</p>
              )}
              {fields.supports.labels && (
                <Field
                  label="Labels"
                  error={fieldErrors.labels}
                  hint={`Separate with spaces or commas (no spaces inside a label). “${draft.trackingLabel}” is always added so BugSnap AI can find this issue again.`}
                >
                  {(props) => <input {...props} className="input" value={form.labelsText} onChange={(e) => set('labelsText', e.target.value)} />}
                </Field>
              )}
            </div>

            {fields.inputFields.map((field) => {
              const key = `extraFields.${field.fieldId}`;
              const value = form.extraFields[field.fieldId] ?? '';
              const change = (next) => {
                setForm((previous) => ({ ...previous, extraFields: { ...previous.extraFields, [field.fieldId]: next } }));
                setFieldErrors((previous) => ({ ...previous, [key]: undefined }));
              };
              return (
                <Field key={field.fieldId} label={field.name} required error={fieldErrors[key]} hint="Required by this Jira project.">
                  {(props) =>
                    field.kind === 'option' ? (
                      <select {...props} className="input" value={value} onChange={(e) => change(e.target.value)}>
                        <option value="">Choose…</option>
                        {field.allowedValues.map((option) => (
                          <option key={option.id} value={option.id}>
                            {option.name}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        {...props}
                        className="input"
                        type={field.kind === 'number' ? 'number' : 'text'}
                        value={value}
                        onChange={(e) => change(e.target.value)}
                      />
                    )
                  }
                </Field>
              );
            })}
            {fields.captureIdField && (
              <p className="muted small">
                The capture ID is also written to the Jira field “{fields.captureIdField.name}”.
              </p>
            )}
          </fieldset>

          <fieldset className="editor-fieldset">
            <legend>Attachments</legend>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={form.attachScreenshot}
                disabled={!draft.screenshot.attachable || !fields.permissions.createAttachments || fields.attachments.enabled === false}
                onChange={(e) => set('attachScreenshot', e.target.checked)}
              />
              Attach the screenshot ({draft.screenshot.mimeType === 'image/png' ? 'PNG' : 'JPEG'}, {formatSize(draft.screenshot.sizeBytes)})
            </label>
            {!fields.permissions.createAttachments && (
              <p className="muted small" data-testid="jira-no-attach-permission">
                Your Jira account can&apos;t add attachments in this project; the issue will be created without the screenshot.
              </p>
            )}
            {fields.attachments.enabled === false && <p className="muted small">Attachments are turned off on this Jira site.</p>}
            {form.attachScreenshot && fields.permissions.createAttachments && (
              <p className="notice notice-warn small">
                <Icon name="alert" size={14} /> Screenshots are images and are not redacted. Check it shows no personal data before sending it to
                Jira.
              </p>
            )}
          </fieldset>
        </>
      )}

      {error && (
        <div className="notice notice-error jira-error" role="alert" data-testid="jira-submit-error">
          <Icon name="alert" size={14} />
          <div>
            <p>
              {error.message}
              {retryHint(error)}
            </p>
            {error.code !== 'VALIDATION_FAILED' && error.details?.length > 0 && (
              <ul className="settings-list">
                {error.details.map((d, i) => (
                  <li key={i}>{d.field === 'jira' ? d.message : `${d.field}: ${d.message}`}</li>
                ))}
              </ul>
            )}
            {['JIRA_NOT_CONNECTED', 'JIRA_REAUTH_REQUIRED'].includes(error.code) && (
              <a className="btn btn-secondary btn-small" href={jiraConnectUrl(`/captures/${captureId}/jira`)}>
                Reconnect Jira
              </a>
            )}
            {error.code === 'REPORT_CONFLICT' && <p>Reload the page to load the latest approved report.</p>}
          </div>
        </div>
      )}
      {submit.needsRetryConfirm && (
        <label className="checkbox">
          <input type="checkbox" checked={submit.confirmNotCreated} onChange={(e) => setSubmit((p) => ({ ...p, confirmNotCreated: e.target.checked }))} />I
          checked Jira and the issue was not created; send it again.
        </label>
      )}

      <div className="editor-actions">
        <button type="submit" className="btn btn-primary" disabled={!ready || submit.busy || (submit.needsRetryConfirm && !submit.confirmNotCreated)}>
          <Icon name="link" size={16} /> {submit.busy ? 'Sending…' : error ? 'Try again' : 'Send to Jira'}
        </button>
      </div>

      <ConfirmDialog
        open={submit.confirmOpen}
        title="Create this Jira issue?"
        confirmLabel="Create issue"
        confirmVariant="primary"
        busyLabel="Creating issue…"
        busy={submit.busy}
        onConfirm={confirmSubmit}
        onCancel={() => setSubmit((previous) => ({ ...previous, confirmOpen: false }))}
      >
        <p>
          A new <strong>{issueType?.name}</strong> will be created in <strong>{project ? `${project.name} (${project.key})` : form.projectKey}</strong>:
        </p>
        <p className="jira-confirm-summary">“{form.summary.trim()}”</p>
        <p>
          Priority: {fields?.priorities?.find((p) => p.id === form.priorityId)?.name || 'Jira default'} · Labels:{' '}
          {[...labels, draft.trackingLabel].join(', ')} · Screenshot: {form.attachScreenshot ? 'attached' : 'not attached'}
        </p>
        <p className="muted small">The issue is created in Jira right away and can&apos;t be removed from BugSnap AI.</p>
      </ConfirmDialog>
    </form>
  );
}

// ---- the tab ---------------------------------------------------------------------------------

function JiraPanel({ captureId, reportKey }) {
  const [load, setLoad] = useState({ state: 'loading', data: null, status: null, error: '' });
  const [justCreated, setJustCreated] = useState(null);

  const reload = useCallback(
    (signal) =>
      Promise.all([
        fetchCaptureJira(captureId, signal).catch((error) => {
          if (error.code === 'REPORT_NOT_FOUND') return null;
          throw error;
        }),
        fetchJiraStatus(signal),
      ])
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
      <h2 className="ai-title">Send to Jira</h2>
    </div>
  );

  if (load.state === 'loading') return <StateMessage type="loading" title="Loading Jira details…" />;
  if (load.state === 'error') {
    return (
      <StateMessage
        type="error"
        title="Could not load the Jira details"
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
      <StateMessage
        type="info"
        title="No report to send yet"
        action={
          <a href="#report" className="btn btn-primary">
            <Icon name="spark" size={16} /> Go to the AI report
          </a>
        }
      >
        Analyze the capture with AI, review the draft and approve it before sending it to Jira.
      </StateMessage>
    );
  }

  const submission = justCreated || data.submission;
  if (submission?.status === 'created') {
    return (
      <div className="export">
        {header}
        <JiraResult submission={submission} linkedExisting={justCreated?.linkedExisting} />
      </div>
    );
  }

  const previous =
    data.previousSubmissions?.length > 0 ? (
      <p className="muted small">
        Earlier report versions were sent as {data.previousSubmissions.map((s) => s.issue.key).join(', ')}.
      </p>
    ) : null;

  if (data.report.status !== 'approved') {
    return (
      <StateMessage
        type="info"
        title="Approve the report to send it to Jira"
        action={
          <a href="#report" className="btn btn-primary">
            <Icon name="edit" size={16} /> Review the report
          </a>
        }
      >
        {`The report is ${data.report.status === 'reviewed' ? 'reviewed but not approved' : 'still an AI draft'}. Only approved reports can be sent to Jira.`}
      </StateMessage>
    );
  }

  if (status.status === 'not-configured') {
    return (
      <StateMessage
        type="info"
        title="Jira is not set up"
        action={
          <Link to="/settings" className="btn btn-secondary">
            <Icon name="settings" size={16} /> Open Settings
          </Link>
        }
      >
        An administrator must add the Jira OAuth settings to the backend before reports can be sent to Jira.
      </StateMessage>
    );
  }

  if (status.status !== 'connected') {
    return (
      <StateMessage
        type="info"
        title={status.status === 'reauth-required' ? 'Reconnect Jira' : 'Connect Jira'}
        action={
          <a className="btn btn-primary" href={jiraConnectUrl(`/captures/${captureId}/jira`)}>
            <Icon name="link" size={16} /> {status.status === 'reauth-required' ? 'Reconnect Jira' : 'Connect Jira'}
          </a>
        }
      >
        {status.status === 'reauth-required'
          ? 'The Jira authorization expired or was revoked. Reconnect to send this report.'
          : 'Connect your Jira Cloud account to send this approved report to Jira.'}
      </StateMessage>
    );
  }

  return (
    <div className="export">
      {header}
      <p className="muted small jira-site-line">
        Connected to <strong>{status.site.url}</strong> as {status.account.displayName}. Review and edit the fields, then send.
      </p>
      {previous}
      <JiraForm
        key={data.report.id}
        captureId={captureId}
        data={data}
        onSubmitted={(created) => {
          if (created) setJustCreated(created);
          else reload();
        }}
      />
    </div>
  );
}

export default JiraPanel;
