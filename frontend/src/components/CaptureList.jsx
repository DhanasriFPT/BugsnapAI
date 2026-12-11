// The bug table used by the Dashboard (recent bugs), All Bugs and Approved Reports: search,
// status filter chips, loading/empty/error states, a row per bug, and delete with confirmation.
// Data comes from GET /api/captures (each row carries its latest report's status and severity).
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { deleteCapture } from '../services/api.js';
import { BUG_STATUSES, SEVERITY_LABELS, bugStatusOf, matchesStatusFilter } from '../constants/statuses.js';
import { formatDateTime, hostnameOf } from '../utils/format.js';
import { analyticsReturnPath } from '../constants/analytics.js';
import StatusBadge from './StatusBadge.jsx';
import StateMessage from './StateMessage.jsx';
import ConfirmDialog from './ConfirmDialog.jsx';
import Icon from './Icon.jsx';

const FILTER_LABELS = {
  all: 'All',
  pending: 'Pending review',
  open: 'Open (not approved)',
  ...Object.fromEntries(BUG_STATUSES.map((status) => [status.value, status.label])),
};

export function SeverityBadge({ severity }) {
  if (!severity) {
    return (
      <span className="cell-muted" title="No AI report yet">
        —<span className="visually-hidden">Not set</span>
      </span>
    );
  }
  return <span className={`severity severity-${severity}`}>{SEVERITY_LABELS[severity] ?? severity}</span>;
}

/**
 * @param {object} props
 * @param {{ status: 'loading'|'ready'|'error', captures: object[], error: string }} props.load
 * @param {() => void} props.onRetry
 * @param {(id: string) => void} props.onRemoved - a bug was deleted
 * @param {string} props.heading
 * @param {string[] | null} [props.statuses] - bug statuses this list shows (null = all)
 * @param {string[] | null} [props.filters] - status filter chips to offer (null = none)
 * @param {string} [props.statusFilter] - controlled filter value (e.g. from the URL)
 * @param {(value: string) => void} [props.onStatusFilterChange]
 * @param {number} [props.limit] - show at most this many rows (newest first)
 * @param {import('react').ReactNode} [props.footer] - shown under the table, e.g. "View all bugs"
 * @param {string} props.from - path of this list (the sidebar highlights it on the details page)
 * @param {{ title: string, text: string }} props.empty - shown when the list has no bugs at all
 * @param {{ labels: string[], fromAnalytics: boolean, matches: (capture: object) => boolean } | null} [props.drilldown]
 *   extra filters opened from Quality Analytics (module, severity, project, period)
 * @param {() => void} [props.onClearDrilldown]
 */
function CaptureList({
  load,
  onRetry,
  onRemoved,
  heading,
  statuses = null,
  filters = null,
  statusFilter: controlledFilter,
  onStatusFilterChange,
  limit,
  footer = null,
  from,
  empty,
  drilldown = null,
  onClearDrilldown,
}) {
  const [search, setSearch] = useState('');
  const [ownFilter, setOwnFilter] = useState('all');
  const statusFilter = controlledFilter ?? ownFilter;
  const setStatusFilter = onStatusFilterChange ?? setOwnFilter;
  const [pendingDelete, setPendingDelete] = useState(null);
  const [deleteState, setDeleteState] = useState({ busy: false, error: '' });
  const [notice, setNotice] = useState('');

  const captures = useMemo(
    () => (statuses ? load.captures.filter((capture) => statuses.includes(bugStatusOf(capture))) : load.captures),
    [load.captures, statuses]
  );

  const filteredCaptures = useMemo(() => {
    const query = search.trim().toLowerCase();
    return captures.filter(
      (capture) =>
        matchesStatusFilter(capture, statusFilter) &&
        (!drilldown || drilldown.matches(capture)) &&
        (query === '' || capture.title.toLowerCase().includes(query))
    );
  }, [captures, search, statusFilter, drilldown]);

  const shownCaptures = limit ? filteredCaptures.slice(0, limit) : filteredCaptures;
  const isFiltering = search.trim() !== '' || statusFilter !== 'all' || Boolean(drilldown);
  // A filter asked for by the URL (e.g. "Pending review") gets its own chip so it can be seen and cleared.
  const chips = filters && !filters.includes(statusFilter) ? [...filters, statusFilter] : filters;

  function clearFilters() {
    setSearch('');
    // One address change for both, so neither overwrites the other.
    if (drilldown && onClearDrilldown) onClearDrilldown({ status: true });
    else setStatusFilter('all');
  }

  function openDeleteDialog(capture) {
    setNotice('');
    setDeleteState({ busy: false, error: '' });
    setPendingDelete(capture);
  }

  async function confirmDelete() {
    const capture = pendingDelete;
    setDeleteState({ busy: true, error: '' });
    try {
      await deleteCapture(capture.id);
      onRemoved(capture.id);
      setNotice(`Deleted "${capture.title}".`);
      setPendingDelete(null);
      setDeleteState({ busy: false, error: '' });
    } catch (error) {
      if (error.status === 404) {
        // Someone else already deleted it: the goal is reached.
        onRemoved(capture.id);
        setNotice(`"${capture.title}" was already deleted.`);
        setPendingDelete(null);
        setDeleteState({ busy: false, error: '' });
        return;
      }
      setDeleteState({ busy: false, error: `Could not delete the bug: ${error.message}` });
    }
  }

  function renderCaptures() {
    if (load.status === 'loading') {
      return <StateMessage type="loading" title="Loading bugs…" />;
    }
    if (load.status === 'error') {
      return (
        <StateMessage
          type="error"
          title="Could not load bugs"
          action={
            <button type="button" className="btn btn-secondary" onClick={onRetry}>
              Try again
            </button>
          }
        >
          {load.error}
        </StateMessage>
      );
    }
    if (captures.length === 0) {
      return (
        <StateMessage type="empty" title={empty.title}>
          {empty.text}
        </StateMessage>
      );
    }
    if (filteredCaptures.length === 0) {
      return (
        <StateMessage
          type="info"
          title="No bugs match your filters"
          action={
            <button type="button" className="btn btn-secondary" onClick={clearFilters}>
              Clear filters
            </button>
          }
        >
          Try a different title or status.
        </StateMessage>
      );
    }

    return (
      <div className="table-scroll">
        <table className="captures-table">
          <caption className="visually-hidden">{heading}, newest first</caption>
          <thead>
            <tr>
              <th scope="col">Bug</th>
              <th scope="col">Status</th>
              <th scope="col">Severity</th>
              <th scope="col" className="col-captured">Captured</th>
              <th scope="col">
                <span className="visually-hidden">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {shownCaptures.map((capture) => (
              <tr key={capture.id} data-testid="capture-row">
                <td>
                  <Link to={`/captures/${capture.id}`} state={{ from }} className="cell-title">
                    {capture.title}
                  </Link>
                  <span className="cell-sub" title={capture.page.url}>
                    {hostnameOf(capture.page.url)}
                  </span>
                </td>
                <td>
                  <StatusBadge status={bugStatusOf(capture)} />
                </td>
                <td>
                  <SeverityBadge severity={capture.report?.severity} />
                </td>
                <td className="cell-muted col-captured">
                  <time dateTime={capture.capturedAt}>{formatDateTime(capture.capturedAt)}</time>
                </td>
                <td className="cell-actions">
                  <Link
                    to={`/captures/${capture.id}`}
                    state={{ from }}
                    className="btn btn-small btn-secondary"
                    aria-label={`View: ${capture.title}`}
                  >
                    View
                  </Link>
                  <button
                    type="button"
                    className="btn btn-small btn-icon btn-ghost-danger"
                    aria-label={`Delete: ${capture.title}`}
                    title="Delete"
                    onClick={() => openDeleteDialog(capture)}
                  >
                    <Icon name="trash" size={16} />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  const headingId = `${from.replace(/\W/g, '') || 'dashboard'}-list-heading`;
  const ready = load.status === 'ready';

  return (
    <>
      {notice && (
        <p className="notice notice-success" role="status">
          <Icon name="check" size={16} />
          {notice}
        </p>
      )}

      <section className="panel" aria-labelledby={headingId}>
        <div className="panel-header">
          <h2 id={headingId}>
            {heading}
            {ready && captures.length > 0 && !limit && (
              <span className="panel-count">
                {isFiltering ? `${filteredCaptures.length} of ${captures.length}` : captures.length}
              </span>
            )}
          </h2>

          <div className="search-field">
            <Icon name="search" size={16} />
            <label htmlFor="capture-search" className="visually-hidden">
              Search by title
            </label>
            <input
              id="capture-search"
              type="search"
              placeholder="Search by title…"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              disabled={!ready}
            />
          </div>
        </div>

        {chips && (
          <div className="filter-chips" role="group" aria-label="Filter by status">
            {chips.map((value) => {
              const count = ready ? captures.filter((capture) => matchesStatusFilter(capture, value)).length : null;
              return (
                <button
                  key={value}
                  type="button"
                  className={`chip${statusFilter === value ? ' active' : ''}`}
                  aria-pressed={statusFilter === value}
                  onClick={() => setStatusFilter(value)}
                  disabled={!ready}
                >
                  {FILTER_LABELS[value] ?? value}
                  {count !== null && <span className="chip-count">{count}</span>}
                </button>
              );
            })}
          </div>
        )}

        {drilldown && (
          <div className="drilldown-bar" role="group" aria-label="Filters from Quality Analytics" data-testid="drilldown-bar">
            <span className="drilldown-title">
              <Icon name="chart" size={16} />
              {drilldown.fromAnalytics ? 'Opened from Quality Analytics:' : 'Also filtered by:'}
            </span>
            {drilldown.labels.map((label) => (
              <span key={label} className="drilldown-chip">
                {label}
              </span>
            ))}
            <span className="drilldown-actions">
              {drilldown.fromAnalytics && (
                <Link to={analyticsReturnPath()} className="link-arrow">
                  <Icon name="arrowLeft" size={14} /> Back to Quality Analytics
                </Link>
              )}
              <button type="button" className="btn btn-small btn-secondary" onClick={() => onClearDrilldown?.()}>
                Clear these filters
              </button>
            </span>
          </div>
        )}

        {renderCaptures()}
        {ready && footer}
      </section>

      <ConfirmDialog
        open={pendingDelete !== null}
        title="Delete this bug?"
        confirmLabel="Delete"
        busyLabel="Deleting…"
        busy={deleteState.busy}
        error={deleteState.error}
        onConfirm={confirmDelete}
        onCancel={() => setPendingDelete(null)}
      >
        <p>
          <strong>{pendingDelete?.title}</strong>, its screenshot and its report will be permanently deleted. This
          cannot be undone.
        </p>
      </ConfirmDialog>
    </>
  );
}

export default CaptureList;
