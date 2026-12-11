// Bug page section "Module and reproduction": the data behind Quality Analytics' module chart and
// reproduction success rate. Only what QA enters is stored; nothing is inferred.
import { useEffect, useId, useState } from 'react';
import { fetchModules, fetchReproductions, createReproduction, updateReproduction, deleteReproduction, updateCaptureModule } from '../services/analyticsApi.js';
import { formatDateTime } from '../utils/format.js';
import ConfirmDialog from './ConfirmDialog.jsx';
import Icon from './Icon.jsx';

export const OUTCOMES = [
  { value: 'success', label: 'Reproduced', hint: 'The bug happened again' },
  { value: 'failed', label: 'Not reproduced', hint: 'Followed the steps; the bug did not happen' },
  { value: 'in_progress', label: 'In progress', hint: 'Not counted in the success rate yet' },
  { value: 'inconclusive', label: 'Inconclusive', hint: 'Not counted in the success rate' },
];
const OUTCOME_LABEL = Object.fromEntries(OUTCOMES.map((o) => [o.value, o.label]));
const METHOD_LABEL = { manual: 'Manual', automated: 'Automated' };

/** "2026-12-11T09:30" in local time, for <input type="datetime-local">. */
function localNow() {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
}

function ModuleField({ captureId, module, onSaved }) {
  const id = useId();
  const [value, setValue] = useState(module ?? '');
  const [known, setKnown] = useState([]);
  const [state, setState] = useState({ busy: false, error: '', saved: false });

  useEffect(() => {
    const controller = new AbortController();
    fetchModules(controller.signal).then(setKnown).catch(() => {});
    return () => controller.abort();
  }, []);

  const dirty = value.trim() !== (module ?? '');

  async function save(event) {
    event.preventDefault();
    setState({ busy: true, error: '', saved: false });
    try {
      const updated = await updateCaptureModule(captureId, value.trim() === '' ? null : value.trim());
      onSaved(updated.module);
      setValue(updated.module ?? '');
      setState({ busy: false, error: '', saved: true });
    } catch (error) {
      setState({ busy: false, error: error.details?.[0]?.message || error.message, saved: false });
    }
  }

  return (
    <form className="triage-module" onSubmit={save}>
      <div className="field">
        <label className="field-label" htmlFor={`${id}-module`}>
          Module
        </label>
        <div className="triage-inline">
          <input
            id={`${id}-module`}
            className="input"
            list={`${id}-modules`}
            maxLength={100}
            placeholder="Unassigned (e.g. Checkout, Login)"
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
              setState((s) => ({ ...s, saved: false }));
            }}
            aria-invalid={Boolean(state.error) || undefined}
          />
          <datalist id={`${id}-modules`}>
            {known.map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>
          <button type="submit" className="btn btn-secondary" disabled={!dirty || state.busy}>
            {state.busy ? 'Saving…' : 'Save module'}
          </button>
        </div>
        <p className="field-hint">The application area this bug belongs to. Leave empty for “Unassigned”.</p>
        {state.error && (
          <p className="field-error" role="alert">
            {state.error}
          </p>
        )}
        {state.saved && (
          <p className="field-hint triage-saved" role="status">
            <Icon name="check" size={14} /> Module saved.
          </p>
        )}
      </div>
    </form>
  );
}

function ReproductionAttempts({ captureId }) {
  const id = useId();
  const [load, setLoad] = useState({ status: 'loading', attempts: [], error: '' });
  const emptyForm = () => ({ outcome: 'success', method: 'manual', attemptedBy: '', attemptedAt: localNow(), notes: '' });
  const [form, setForm] = useState(emptyForm);
  const [submit, setSubmit] = useState({ busy: false, error: '' });
  const [pendingDelete, setPendingDelete] = useState(null);
  const [deleteState, setDeleteState] = useState({ busy: false, error: '' });

  useEffect(() => {
    const controller = new AbortController();
    fetchReproductions(captureId, controller.signal)
      .then((attempts) => setLoad({ status: 'ready', attempts, error: '' }))
      .catch((error) => {
        if (error.name !== 'AbortError') setLoad({ status: 'error', attempts: [], error: error.message });
      });
    return () => controller.abort();
  }, [captureId]);

  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));

  async function record(event) {
    event.preventDefault();
    setSubmit({ busy: true, error: '' });
    try {
      const created = await createReproduction(captureId, {
        outcome: form.outcome,
        method: form.method,
        attemptedBy: form.attemptedBy,
        notes: form.notes,
        attemptedAt: form.attemptedAt ? new Date(form.attemptedAt).toISOString() : undefined,
      });
      setLoad((l) => ({ ...l, attempts: [created, ...l.attempts].sort((a, b) => b.attemptedAt.localeCompare(a.attemptedAt)) }));
      setForm(emptyForm());
      setSubmit({ busy: false, error: '' });
    } catch (error) {
      setSubmit({ busy: false, error: error.details?.map((d) => d.message).join(' ') || error.message });
    }
  }

  async function changeOutcome(attempt, outcome) {
    try {
      const updated = await updateReproduction(captureId, attempt.id, { outcome });
      setLoad((l) => ({ ...l, attempts: l.attempts.map((a) => (a.id === updated.id ? updated : a)) }));
    } catch (error) {
      setSubmit({ busy: false, error: `Could not change the outcome: ${error.message}` });
    }
  }

  async function confirmDelete() {
    setDeleteState({ busy: true, error: '' });
    try {
      await deleteReproduction(captureId, pendingDelete.id);
      setLoad((l) => ({ ...l, attempts: l.attempts.filter((a) => a.id !== pendingDelete.id) }));
      setPendingDelete(null);
      setDeleteState({ busy: false, error: '' });
    } catch (error) {
      setDeleteState({ busy: false, error: error.message });
    }
  }

  const completed = load.attempts.filter((a) => a.outcome === 'success' || a.outcome === 'failed');
  const reproduced = completed.filter((a) => a.outcome === 'success').length;

  return (
    <div className="triage-repro" data-testid="reproduction-panel">
      <h3 className="triage-heading">Reproduction attempts</h3>
      <p className="field-hint">
        {completed.length > 0
          ? `Reproduced in ${reproduced} of ${completed.length} completed attempts.`
          : 'No completed attempt yet. Record each time someone tries to reproduce this bug.'}
      </p>

      {load.status === 'loading' && <p className="muted qa-small">Loading attempts…</p>}
      {load.status === 'error' && (
        <p className="field-error" role="alert">
          Could not load reproduction attempts: {load.error}
        </p>
      )}
      {load.attempts.length > 0 && (
        <ul className="triage-attempts" aria-label="Recorded attempts">
          {load.attempts.map((a) => (
            <li key={a.id} data-testid="reproduction-attempt">
              <div className="triage-attempt-main">
                <span className={`repro-badge repro-${a.outcome}`}>{OUTCOME_LABEL[a.outcome] ?? a.outcome}</span>
                <span className="muted qa-small">
                  {METHOD_LABEL[a.method] ?? a.method} · <time dateTime={a.attemptedAt}>{formatDateTime(a.attemptedAt)}</time>
                  {a.attemptedBy && ` · ${a.attemptedBy}`}
                </span>
              </div>
              {a.notes && <p className="triage-notes">{a.notes}</p>}
              <div className="triage-attempt-actions">
                <label className="visually-hidden" htmlFor={`${id}-${a.id}`}>
                  Change outcome
                </label>
                <select id={`${id}-${a.id}`} className="select select-small" value={a.outcome} onChange={(e) => changeOutcome(a, e.target.value)}>
                  {OUTCOMES.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
                <button type="button" className="btn btn-small btn-icon btn-ghost-danger" aria-label="Delete this attempt" title="Delete" onClick={() => setPendingDelete(a)}>
                  <Icon name="trash" size={14} />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <form className="triage-form" onSubmit={record} aria-label="Record a reproduction attempt">
        <div className="field-row">
          <div className="field">
            <label className="field-label" htmlFor={`${id}-outcome`}>
              Outcome
            </label>
            <select id={`${id}-outcome`} className="select" value={form.outcome} onChange={set('outcome')}>
              {OUTCOMES.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label} — {o.hint}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label className="field-label" htmlFor={`${id}-method`}>
              Method
            </label>
            <select id={`${id}-method`} className="select" value={form.method} onChange={set('method')}>
              <option value="manual">Manual</option>
              <option value="automated">Automated</option>
            </select>
          </div>
        </div>
        <div className="field-row">
          <div className="field">
            <label className="field-label" htmlFor={`${id}-by`}>
              Attempted by <span className="muted">(optional)</span>
            </label>
            <input id={`${id}-by`} className="input" maxLength={100} value={form.attemptedBy} onChange={set('attemptedBy')} />
          </div>
          <div className="field">
            <label className="field-label" htmlFor={`${id}-at`}>
              When
            </label>
            <input id={`${id}-at`} type="datetime-local" className="input" max={localNow()} value={form.attemptedAt} onChange={set('attemptedAt')} />
          </div>
        </div>
        <div className="field">
          <label className="field-label" htmlFor={`${id}-notes`}>
            Notes <span className="muted">(optional)</span>
          </label>
          <textarea id={`${id}-notes`} className="input" rows={2} maxLength={2000} value={form.notes} onChange={set('notes')} />
        </div>
        {submit.error && (
          <p className="field-error" role="alert">
            {submit.error}
          </p>
        )}
        <button type="submit" className="btn btn-primary" disabled={submit.busy}>
          {submit.busy ? 'Recording…' : 'Record attempt'}
        </button>
      </form>

      <ConfirmDialog
        open={pendingDelete !== null}
        title="Delete this reproduction attempt?"
        confirmLabel="Delete"
        busy={deleteState.busy}
        error={deleteState.error}
        onConfirm={confirmDelete}
        onCancel={() => {
          setPendingDelete(null);
          setDeleteState({ busy: false, error: '' });
        }}
      >
        Only delete an attempt that was recorded by mistake. It is removed from Quality Analytics.
      </ConfirmDialog>
    </div>
  );
}

export default function BugTriagePanel({ capture, onModuleSaved }) {
  return (
    <section id="triage" className="bug-section" aria-labelledby="triage-heading" data-testid="triage-panel">
      <h2 id="triage-heading" className="bug-section-title">
        Module and reproduction
      </h2>
      <div className="triage-card">
        <ModuleField captureId={capture.id} module={capture.module} onSaved={onModuleSaved} />
        <ReproductionAttempts captureId={capture.id} />
      </div>
    </section>
  );
}
