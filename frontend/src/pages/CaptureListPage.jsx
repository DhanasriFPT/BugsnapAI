// All Bugs and Approved Reports: the same bug table (see constants/navigation.js).
// All Bugs keeps its status filter in the address (?status=new), so links and bookmarks work.
import { useSearchParams } from 'react-router-dom';
import { useCaptures } from '../hooks/useCaptures.js';
import { LIST_PAGES, STATUS_FILTERS } from '../constants/navigation.js';
import CaptureList from '../components/CaptureList.jsx';

function CaptureListPage({ page }) {
  const config = LIST_PAGES[page];
  const { load, reload, remove } = useCaptures();
  const [params, setParams] = useSearchParams();
  const requested = params.get('status');
  const statusFilter = config.filters && STATUS_FILTERS.includes(requested) ? requested : 'all';

  function changeFilter(value) {
    setParams(value === 'all' ? {} : { status: value }, { replace: true });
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
      />
    </div>
  );
}

export default CaptureListPage;
