// All Bugs and Approved Reports: the same bug table (see constants/navigation.js).
// All Bugs keeps its status filter in the address (?status=new), so links and bookmarks work.
import { useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { DRILLDOWN_KEYS, describeDrilldown, matchesDrilldown, readDrilldown } from '../constants/bugFilters.js';
import { useCaptures } from '../hooks/useCaptures.js';
import { LIST_PAGES, STATUS_FILTERS } from '../constants/navigation.js';
import CaptureList from '../components/CaptureList.jsx';

function CaptureListPage({ page }) {
  const config = LIST_PAGES[page];
  const { load, reload, remove } = useCaptures();
  const [params, setParams] = useSearchParams();
  const requested = params.get('status');
  const statusFilter = config.filters && STATUS_FILTERS.includes(requested) ? requested : 'all';

  // Filters opened from Quality Analytics (module, severity, project, creation period).
  const drilldownValues = config.filters ? readDrilldown(params) : null;
  const drilldownKey = drilldownValues ? JSON.stringify(drilldownValues) : '';
  const drilldown = useMemo(() => {
    if (!drilldownKey) return null;
    const values = JSON.parse(drilldownKey);
    return {
      labels: describeDrilldown(values),
      fromAnalytics: params.get('source') === 'analytics',
      matches: (capture) => matchesDrilldown(capture, values),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drilldownKey]);

  // Changing the status keeps the other filters in the address.
  function changeFilter(value) {
    const next = new URLSearchParams(params);
    if (value === 'all') next.delete('status');
    else next.set('status', value);
    setParams(next, { replace: true });
  }

  function clearDrilldown({ status = false } = {}) {
    const next = new URLSearchParams(params);
    for (const key of [...DRILLDOWN_KEYS, 'source', ...(status ? ['status'] : [])]) next.delete(key);
    setParams(next, { replace: true });
  }

  return (
    <div className="list-page">
      <header className="page-header">
        <h1>{config.title}</h1>
        <p className="page-subtitle">{config.subtitle}</p>
      </header>

      <CaptureList
        // A new list (other page) starts with fresh search state.
        key={page}
        load={load}
        onRetry={reload}
        onRemoved={remove}
        heading={config.heading}
        statuses={config.statuses}
        filters={config.filters}
        statusFilter={statusFilter}
        onStatusFilterChange={changeFilter}
        from={config.path}
        empty={config.empty}
        drilldown={drilldown}
        onClearDrilldown={clearDrilldown}
      />
    </div>
  );
}

export default CaptureListPage;
