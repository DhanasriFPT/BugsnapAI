// Step 3 of the bug workflow: review and approve (shown on the bug details page).
// Report editor. The QA engineer reviews and edits the AI draft,
// saves it (status "Reviewed") and explicitly approves it (status "Approved").
//
// The original AI draft and the captured evidence are never changed here:
// edits are saved as a separate reviewed version of the report.
import { useId, useState } from 'react';
import {
  CONFIDENCE_OPTIONS,
  FACT_SOURCE_OPTIONS,
  LIMITS,
  PRIORITY_OPTIONS,
  SEVERITY_OPTIONS,
  getReportStatusLabel,
} from '../constants/reportRules.js';
import { formatDateTime } from '../utils/format.js';
import ConfirmDialog from './ConfirmDialog.jsx';
import StateMessage from './StateMessage.jsx';
import Icon from './Icon.jsx';

export function ReportStatusBadge({ status }) {
  return (
    <span className={`status-badge status-${status}`} data-testid="report-status">
      {getReportStatusLabel(status)}
    </span>
  );
}

function FieldError({ id, message }) {
  if (!message) return null;
  return (
    <p id={id} className="field-error" role="alert">
      {message}
    </p>
  );
}

// Label + control + error message, wired together for screen readers.
export function Field({ label, required, error, hint, children }) {
  const id = useId();
  const errorId = `${id}-error`;
  return (
    <div className={`field${error ? ' field-invalid' : ''}`}>
      <label htmlFor={id} className="field-label">
        {label}
        {required && <span className="field-required" aria-hidden="true"> *</span>}
      </label>
      {children({ id, 'aria-invalid': Boolean(error) || undefined, 'aria-describedby': error ? errorId : undefined })}
      {hint && <p className="field-hint">{hint}</p>}
      <FieldError id={errorId} message={error} />
    </div>
  );
}

function Select({ options, placeholder, ...props }) {
  return (
    <select className="input" {...props}>
      {placeholder && <option value="">{placeholder}</option>}
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
}

// Buttons shared by every editable list row.
function RowActions({ index, count, name, onMove, onRemove }) {
  return (
    <div className="row-actions">
      <button type="button" className="icon-btn" onClick={() => onMove(index, -1)} disabled={index === 0} aria-label={`Move ${name} ${index + 1} up`}>
        <Icon name="arrowUp" size={14} />
      </button>
      <button type="button" className="icon-btn" onClick={() => onMove(index, 1)} disabled={index === count - 1} aria-label={`Move ${name} ${index + 1} down`}>
        <Icon name="arrowDown" size={14} />
      </button>
      <button type="button" className="icon-btn icon-btn-danger" onClick={() => onRemove(index)} aria-label={`Remove ${name} ${index + 1}`}>
        <Icon name="close" size={14} />
      </button>
    </div>
  );
}

// Helpers for editing one list inside the form.
function listEditor(form, update, key) {
  const items = form[key];
  return {
    items,
    set: (index, value) => update({ [key]: items.map((item, i) => (i === index ? value : item)) }),
    add: (value) => update({ [key]: [...items, value] }),
    remove: (index) => update({ [key]: items.filter((_, i) => i !== index) }),
    move: (index, delta) => {
      const next = [...items];
      const [item] = next.splice(index, 1);
      next.splice(index + delta, 0, item);
      update({ [key]: next });
    },
  };
}

function ListSection({ id, title, required, subtitle, error, children, onAdd, addLabel, canAdd }) {
  return (
    <fieldset className="editor-list" aria-labelledby={id}>
      <legend id={id} className="field-label">
        {title}
        {required && <span className="field-required" aria-hidden="true"> *</span>}
      </legend>
      {subtitle && <p className="field-hint">{subtitle}</p>}
      {children}
      <FieldError id={`${id}-error`} message={error} />
      <button type="button" className="btn btn-secondary btn-small" onClick={onAdd} disabled={!canAdd}>
        <Icon name="plus" size={14} /> {addLabel}
      </button>
    </fieldset>
  );
}

function ApprovalChecklist({ readiness }) {
  return (
    <ul className="checklist" aria-label="Approval checklist">
      {readiness.map((item) => (
        <li key={item.field} className={item.ok ? 'check-ok' : 'check-missing'}>
          <Icon name={item.ok ? 'check' : 'alert'} size={14} />
          <span>{item.label}</span>
          <span className="visually-hidden">{item.ok ? '(done)' : '(missing)'}</span>
        </li>
      ))}
    </ul>
  );
}

function OriginalDraft({ report }) {
  const draft = report.report;
  return (
    <details className="ai-side-card original-draft">
      <summary>
        <h3>Original AI draft</h3>
      </summary>
      <p className="muted small">
        Saved unchanged for traceability (v{report.version}, {report.model}, {formatDateTime(report.createdAt)}). Editing
        changes only the reviewed report: this draft and the captured evidence are never changed.
      </p>
      <dl className="meta-list">
        <dt>Title</dt>
        <dd>{draft.title}</dd>
        <dt>Summary</dt>
        <dd>{draft.summary}</dd>
        <dt>Suggested severity</dt>
        <dd>{draft.severitySuggestion}</dd>
        <dt>Steps</dt>
        <dd>
          <ol>
            {draft.reproductionSteps.map((step, i) => (
              <li key={i}>{step}</li>
            ))}
          </ol>
        </dd>
        <dt>Expected result</dt>
        <dd>{draft.expectedResult}</dd>
        <dt>Actual result</dt>
        <dd>{draft.actualResult}</dd>
      </dl>
    </details>
  );
}

function ReportEditor({ report, editor, analysisStatus }) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const { form, update, dirty, fieldErrors: errors, action, readiness, approveBlocker } = editor;

  if (analysisStatus === 'loading') return <StateMessage type="loading" title="Loading report…" />;
  if (!report || !form) {
    return (
      <StateMessage type="info" title="No report to review yet">
        Generate the AI report first. Its draft will appear here for you to review, edit and approve.
      </StateMessage>
    );
  }

  const approved = report.status === 'approved';
  const busy = Boolean(action.busy);
  const steps = listEditor(form, update, 'reproductionSteps');
  const facts = listEditor(form, update, 'observedEvidence');
  const causes = listEditor(form, update, 'possibleCauses');
  const text = (key) => ({ value: form[key], onChange: (event) => update({ [key]: event.target.value }) });

  async function confirmApprove() {
    const ok = await editor.approve();
    if (ok) setConfirmOpen(false);
  }

  return (
    <div className="editor">
      <div className="ai-toolbar">
        <div>
          <h2 className="ai-title" id="report-editor-heading">Bug report</h2>
          <p className="editor-status">
            <ReportStatusBadge status={report.status} />
            <span>Version {report.version}</span>
            {report.reviewedAt && <span>· Last saved {formatDateTime(report.reviewedAt)}</span>}
            {dirty && <span className="unsaved" data-testid="unsaved-indicator">· Unsaved changes</span>}
          </p>
        </div>
        {!approved && (
          <div className="editor-actions">
            {dirty && (
              <button type="button" className="btn btn-secondary" onClick={editor.discard} disabled={busy}>
                Discard changes
              </button>
            )}
            <button type="button" className="btn btn-secondary" onClick={editor.save} disabled={busy || !dirty}>
              {action.busy === 'save' ? 'Saving…' : 'Save Changes'}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                editor.clearMessage();
                setConfirmOpen(true);
              }}
              disabled={busy || Boolean(approveBlocker)}
              aria-describedby="approve-blocker"
            >
              <Icon name="check" size={16} /> Approve Report
            </button>
          </div>
        )}
      </div>

      {approved && (
        <div className="notice-block notice-block-success" role="status">
          <p className="notice-block-title">
            <Icon name="lock" size={16} /> Approved {formatDateTime(report.approvedAt)} — read-only
          </p>
          <p>This report is final. Export it or create a FlowPilot Bug below. Reopen it if something needs to change.</p>
          <div className="notice-actions">
            <a href="#export" className="btn btn-primary btn-small">
              <Icon name="download" size={14} /> Export or Create FlowPilot Bug
            </a>
            <button type="button" className="btn btn-secondary btn-small" onClick={editor.reopen} disabled={busy}>
              {action.busy === 'reopen' ? 'Reopening…' : 'Reopen for editing'}
            </button>
          </div>
        </div>
      )}

      {action.notice && !confirmOpen && (
        <p className="notice notice-success" role="status" data-testid="editor-notice">
          <Icon name="check" size={14} /> {action.notice}
        </p>
      )}
      {action.error && !confirmOpen && (
        <div className="notice-block notice-block-error" role="alert" data-testid="editor-error">
          <p>{action.error.message}</p>
          {action.error.code === 'REPORT_CONFLICT' && (
            <p className="muted small">Copy anything you want to keep, then reload the page.</p>
          )}
        </div>
      )}

      <div className="ai-grid">
        <form
          className="ai-main editor-form"
          aria-label="Edit bug report"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (!approved && dirty) editor.save();
          }}
        >
          <fieldset disabled={approved || busy} className="editor-fieldset">
            <section className="ai-section">
              <Field label="Bug title" required error={errors.title}>
                {(a11y) => <input type="text" className="input" maxLength={LIMITS.title + 50} {...a11y} {...text('title')} />}
              </Field>
              <Field label="Description" required error={errors.description}>
                {(a11y) => <textarea className="input" rows={4} {...a11y} {...text('description')} />}
              </Field>
              <div className="field-row">
                <Field label="Severity" required error={errors.severity} hint={`AI suggested: ${report.report.severitySuggestion}.`}>
                  {(a11y) => <Select options={SEVERITY_OPTIONS} placeholder="Choose severity" {...a11y} {...text('severity')} />}
                </Field>
                <Field label="Priority" required error={errors.priority} hint="Set by the reviewer, not by the AI.">
                  {(a11y) => <Select options={PRIORITY_OPTIONS} placeholder="Choose priority" {...a11y} {...text('priority')} />}
                </Field>
              </div>
            </section>

            <section className="ai-section">
              <ListSection
                id="steps-legend"
                title="Reproduction steps"
                required
                subtitle="Suggested by the AI from the evidence. Check each step before approving."
                error={errors.reproductionSteps}
                onAdd={() => steps.add('')}
                addLabel="Add step"
                canAdd={steps.items.length < LIMITS.maxSteps}
              >
                <ol className="edit-rows">
                  {steps.items.map((step, i) => (
                    <li key={i} className="edit-row">
                      <span className="row-number" aria-hidden="true">{i + 1}.</span>
                      <div className="row-fields">
                        <input
                          type="text"
                          className="input"
                          aria-label={`Step ${i + 1}`}
                          value={step}
                          onChange={(event) => steps.set(i, event.target.value)}
                          aria-invalid={Boolean(errors[`reproductionSteps[${i}]`]) || undefined}
                        />
                        <FieldError message={errors[`reproductionSteps[${i}]`]} />
                      </div>
                      <RowActions index={i} count={steps.items.length} name="step" onMove={steps.move} onRemove={steps.remove} />
                    </li>
                  ))}
                </ol>
              </ListSection>
            </section>

            <section className="ai-section">
              <div className="field-row">
                <Field label="Expected result" required error={errors.expectedResult}>
                  {(a11y) => <textarea className="input" rows={3} {...a11y} {...text('expectedResult')} />}
                </Field>
                <Field label="Actual result" required error={errors.actualResult}>
                  {(a11y) => <textarea className="input" rows={3} {...a11y} {...text('actualResult')} />}
                </Field>
              </div>
            </section>

            <section className="ai-section">
              <ListSection
                id="evidence-legend"
                title="Observed evidence"
                required
                subtitle="Facts present in the captured evidence, with where each comes from."
                error={errors.observedEvidence}
                onAdd={() => facts.add({ fact: '', source: 'reviewer' })}
                addLabel="Add evidence"
                canAdd={facts.items.length < LIMITS.maxFacts}
              >
                <ul className="edit-rows">
                  {facts.items.map((item, i) => (
                    <li key={i} className="edit-row">
                      <div className="row-fields row-fields-split">
                        <textarea
                          className="input"
                          rows={2}
                          aria-label={`Evidence ${i + 1}`}
                          value={item.fact}
                          onChange={(event) => facts.set(i, { ...item, fact: event.target.value })}
                          aria-invalid={Boolean(errors[`observedEvidence[${i}].fact`]) || undefined}
                        />
                        <Select
                          options={FACT_SOURCE_OPTIONS}
                          aria-label={`Evidence ${i + 1} source`}
                          value={item.source}
                          onChange={(event) => facts.set(i, { ...item, source: event.target.value })}
                        />
                        <FieldError message={errors[`observedEvidence[${i}].fact`]} />
                      </div>
                      <RowActions index={i} count={facts.items.length} name="evidence" onMove={facts.move} onRemove={facts.remove} />
                    </li>
                  ))}
                </ul>
              </ListSection>
            </section>

            <section className="ai-section">
              <ListSection
                id="causes-legend"
                title="Possible causes"
                subtitle="AI hypotheses, not confirmed root causes. Optional."
                onAdd={() => causes.add({ hypothesis: '', confidence: 'low', basedOn: '' })}
                addLabel="Add possible cause"
                canAdd={causes.items.length < LIMITS.maxCauses}
              >
                <ol className="edit-rows">
                  {causes.items.map((cause, i) => (
                    <li key={i} className="edit-row">
                      <span className="row-number" aria-hidden="true">{i + 1}.</span>
                      <div className="row-fields row-fields-split">
                        <textarea
                          className="input"
                          rows={2}
                          aria-label={`Cause ${i + 1} hypothesis`}
                          value={cause.hypothesis}
                          onChange={(event) => causes.set(i, { ...cause, hypothesis: event.target.value })}
                          aria-invalid={Boolean(errors[`possibleCauses[${i}].hypothesis`]) || undefined}
                        />
                        <Select
                          options={CONFIDENCE_OPTIONS}
                          aria-label={`Cause ${i + 1} confidence`}
                          value={cause.confidence}
                          onChange={(event) => causes.set(i, { ...cause, confidence: event.target.value })}
                        />
                        <input
                          type="text"
                          className="input row-wide"
                          aria-label={`Cause ${i + 1} based on`}
                          placeholder="Based on which evidence?"
                          value={cause.basedOn}
                          onChange={(event) => causes.set(i, { ...cause, basedOn: event.target.value })}
                        />
                        <FieldError message={errors[`possibleCauses[${i}].hypothesis`] || errors[`possibleCauses[${i}].basedOn`]} />
                      </div>
                      <RowActions index={i} count={causes.items.length} name="cause" onMove={causes.move} onRemove={causes.remove} />
                    </li>
                  ))}
                </ol>
              </ListSection>
            </section>
          </fieldset>
        </form>

        <aside className="ai-side" aria-label="Review status">
          <section className="ai-side-card" aria-labelledby="checklist-heading">
            <h3 id="checklist-heading">Ready to approve?</h3>
            <ApprovalChecklist readiness={readiness} />
            {!approved && approveBlocker && (
              <p id="approve-blocker" className="muted small" data-testid="approve-blocker">
                {approveBlocker}
              </p>
            )}
          </section>

          <OriginalDraft report={report} />
        </aside>
      </div>

      <ConfirmDialog
        open={confirmOpen}
        title="Approve this report?"
        confirmLabel="Approve report"
        confirmVariant="primary"
        busyLabel="Approving…"
        busy={action.busy === 'approve'}
        error={confirmOpen && action.error ? action.error.message : ''}
        onConfirm={confirmApprove}
        onCancel={() => {
          setConfirmOpen(false);
          editor.clearMessage();
        }}
      >
        <p>
          You confirm that you checked <strong>{form.title}</strong> against the captured evidence. Approved reports are
          read-only and can be exported as PDF or JSON.
        </p>
      </ConfirmDialog>
    </div>
  );
}

export default ReportEditor;
