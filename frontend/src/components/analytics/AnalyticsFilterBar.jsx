// Filters for Quality Analytics. Changes are a DRAFT until "Apply filters", so the dashboard makes
// one request per decision (not one per keystroke). Applied filters live in the address bar.
import { useId, useState } from 'react';
import Icon from '../Icon.jsx';
import { DEFAULT_RANGE, NONE, RANGE_OPTIONS, STATUS_FILTER_OPTIONS } from '../../constants/analytics.js';

/**
 * @param {object} props
 * @param {Record<string, string>} props.applied - filters from the address
 * @param {{ projects: {value: string, count: number}[], modules: string[], methods: string[], severities: {value, label}[] } | null} props.options
 * @param {(values: Record<string, string>) => void} props.onApply
 * @param {() => void} props.onReset
 * @param {() => void} props.onRefresh
 * @param {boolean} props.busy
 * @param {string} props.timezone
 * @param {string} props.today - YYYY-MM-DD in the reporting timezone (max for date inputs)
 */
export default function AnalyticsFilterBar({ applied, options, onApply, onReset, onRefresh, busy, timezone, today }) {
  const id = useId();
  const [draft, setDraft] = useState(applied);
  const set = (key) => (event) => setDraft((d) => ({ ...d, [key]: event.target.value }));

  const custom = draft.range === 'custom';
  let rangeError = '';
  if (custom) {
    if (!draft.from || !draft.to) rangeError = 'Choose a start and an end date.';
    else if (draft.from > draft.to) rangeError = 'The end date must be on or after the start date.';
    else if (today && draft.from > today) rangeError = 'The start date cannot be in the future.';
  }
  const changed = JSON.stringify(normalize(draft)) !== JSON.stringify(normalize(applied));

  function submit(event) {
    event.preventDefault();
    if (rangeError) return;
    onApply(normalize(draft));
  }

  const projects = options?.projects ?? [];
  const modules = options?.modules ?? [];
  const methods = options?.methods ?? [];
  // A value applied from the address that is not in the options any more stays selectable.
  const withCurrent = (list, value) => (value && value !== NONE && !list.includes(value) ? [...list, value] : list);

  return (
    <form className="qan-filterbar" onSubmit={submit} aria-label="Dashboard filters" data-testid="analytics-filters">
      <div className="qan-filter">
        <label htmlFor={`${id}-range`}>Date range</label>
        <select id={`${id}-range`} className="select" value={draft.range} onChange={set('range')}>
          {RANGE_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </div>
      {custom && (
        <>
          <div className="qan-filter">
            <label htmlFor={`${id}-from`}>From</label>
            <input id={`${id}-from`} type="date" className="input" value={draft.from} max={today} onChange={set('from')} aria-invalid={Boolean(rangeError) || undefined} aria-describedby={rangeError ? `${id}-range-error` : undefined} />
          </div>
          <div className="qan-filter">
            <label htmlFor={`${id}-to`}>To</label>
            <input id={`${id}-to`} type="date" className="input" value={draft.to} min={draft.from || undefined} onChange={set('to')} aria-invalid={Boolean(rangeError) || undefined} aria-describedby={rangeError ? `${id}-range-error` : undefined} />
          </div>
        </>
      )}
      <div className="qan-filter">
        <label htmlFor={`${id}-project`}>Project (website)</label>
        <select id={`${id}-project`} className="select" value={draft.project} onChange={set('project')}>
          <option value="">All projects</option>
          {withCurrent(projects.map((p) => p.value), draft.project).map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>
      </div>
      <div className="qan-filter">
        <label htmlFor={`${id}-module`}>Module</label>
        <select id={`${id}-module`} className="select" value={draft.module} onChange={set('module')}>
          <option value="">All modules</option>
          <option value={NONE}>Unassigned</option>
          {withCurrent(modules, draft.module).map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
      </div>
      <div className="qan-filter">
        <label htmlFor={`${id}-severity`}>Severity</label>
        <select id={`${id}-severity`} className="select" value={draft.severity} onChange={set('severity')}>
          <option value="">All severities</option>
          {(options?.severities ?? []).map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
          <option value={NONE}>Not assessed</option>
        </select>
      </div>
      <div className="qan-filter">
        <label htmlFor={`${id}-status`}>Status</label>
        <select id={`${id}-status`} className="select" value={draft.status} onChange={set('status')}>
          <option value="">All statuses</option>
          {STATUS_FILTER_OPTIONS.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </select>
      </div>
      {/* Only offered once reproduction attempts with a method exist (filters follow the real data). */}
      {(methods.length > 0 || draft.method) && (
        <div className="qan-filter">
          <label htmlFor={`${id}-method`}>Reproduction method</label>
          <select id={`${id}-method`} className="select" value={draft.method} onChange={set('method')}>
            <option value="">All methods</option>
            {withCurrent(methods, draft.method).map((m) => (
              <option key={m} value={m}>
                {m === 'manual' ? 'Manual' : m === 'automated' ? 'Automated' : m}
              </option>
            ))}
          </select>
        </div>
      )}
      <div className="qan-filter-actions">
        <button type="submit" className="btn btn-primary" disabled={Boolean(rangeError) || busy || !changed}>
          Apply filters
        </button>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => {
            setDraft(normalize({}));
            onReset();
          }}
        >
          Reset filters
        </button>
        <button type="button" className="btn btn-secondary" onClick={onRefresh} disabled={busy} aria-label="Refresh dashboard">
          <Icon name="refresh" size={14} />
          Refresh
        </button>
      </div>
      {rangeError && (
        <p id={`${id}-range-error`} className="field-error qan-filter-error" role="alert">
          {rangeError}
        </p>
      )}
      <p className="qan-filter-tz muted">
        Dates and weeks in <strong>{timezone}</strong> · ISO weeks, Monday to Sunday
      </p>
    </form>
  );
}

/** Same shape for every comparison/apply: every key present, empty string = not set. */
export function normalize(values) {
  const v = {
    range: values.range || DEFAULT_RANGE,
    from: values.from || '',
    to: values.to || '',
    project: values.project || '',
    module: values.module || '',
    severity: values.severity || '',
    status: values.status || '',
    method: values.method || '',
  };
  if (v.range !== 'custom') {
    v.from = '';
    v.to = '';
  }
  return v;
}
