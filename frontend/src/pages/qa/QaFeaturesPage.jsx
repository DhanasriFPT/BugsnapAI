// AI QA Agent → New Features: every feature under test, newest first, with a search.
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { fetchQaFeatures } from '../../services/qaAgentApi.js';
import { useApiLoad } from '../../hooks/useApiLoad.js';
import StateMessage from '../../components/StateMessage.jsx';
import Icon from '../../components/Icon.jsx';
import FeatureTable from '../../components/qa/FeatureTable.jsx';

function QaFeaturesPage() {
  const { load, reload } = useApiLoad((signal) => fetchQaFeatures(signal), []);
  const [search, setSearch] = useState('');
  const features = useMemo(() => {
    const term = search.trim().toLowerCase();
    const all = load.data ?? [];
    return term ? all.filter((f) => `${f.featureKey} ${f.name}`.toLowerCase().includes(term)) : all;
  }, [load.data, search]);

  return (
    <div className="qa-page">
      <header className="page-header page-header-row">
        <div>
          <h1>New Features</h1>
          <p className="page-subtitle">
            Features the QA Agent tests: what changed, what it affects, its risk and the requirements still missing.
          </p>
        </div>
        <Link to="/qa-agent/features/new" className="btn btn-primary">
          <Icon name="plus" size={16} />
          New Feature
        </Link>
      </header>

      {load.status === 'error' ? (
        <StateMessage
          type="error"
          title="Could not load features"
          action={
            <button type="button" className="btn btn-secondary" onClick={reload}>
              Try again
            </button>
          }
        >
          {load.error.message}
        </StateMessage>
      ) : (
        <FeatureTable status={load.status} features={features} heading="Features" filtered={search.trim() !== ''}>
          {load.status === 'ready' && (load.data?.length ?? 0) > 0 && (
            <div className="toolbar">
              <label className="search-field">
                <Icon name="search" size={16} />
                <span className="visually-hidden">Search features</span>
                <input type="search" placeholder="Search by ID or name…" value={search} onChange={(e) => setSearch(e.target.value)} />
              </label>
            </div>
          )}
        </FeatureTable>
      )}
    </div>
  );
}

export default QaFeaturesPage;
