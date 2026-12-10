// Table of QA Agent features (summaries from GET /api/qa-agent/features).
import { Link } from 'react-router-dom';
import StateMessage from '../StateMessage.jsx';
import Icon from '../Icon.jsx';
import RiskBadge from './RiskBadge.jsx';
import { SOURCE_LABELS } from './qaLabels.js';
import { formatDateTime } from '../../utils/format.js';

function FeatureTable({ status, features, heading, footer, children, filtered = false }) {
  return (
    <section className="panel" aria-labelledby="qa-features-heading">
      <div className="panel-header">
        <h2 id="qa-features-heading">
          {heading}
          {status === 'ready' && <span className="panel-count">{features.length}</span>}
        </h2>
      </div>
      {children}

      {status === 'loading' && <StateMessage type="loading" title="Loading features…" />}

      {status === 'ready' && features.length === 0 && filtered && (
        <StateMessage type="info" title="No features match your search" />
      )}

      {status === 'ready' && features.length === 0 && !filtered && (
        <StateMessage
          type="empty"
          title="No features yet"
          action={
            <Link to="/qa-agent/features/new" className="btn btn-primary">
              <Icon name="plus" size={16} /> New Feature
            </Link>
          }
        >
          Add a feature by hand, or detect one from a git commit, a branch comparison or uncommitted changes.
        </StateMessage>
      )}

      {status === 'ready' && features.length > 0 && (
        <div className="table-scroll">
          <table className="captures-table" data-testid="feature-table">
            <caption className="visually-hidden">{heading}, newest first</caption>
            <thead>
              <tr>
                <th scope="col">Feature</th>
                <th scope="col">Source</th>
                <th scope="col">Risk</th>
                <th scope="col">Changes</th>
                <th scope="col">Requirements</th>
                <th scope="col" className="col-captured">Created</th>
              </tr>
            </thead>
            <tbody>
              {features.map((feature) => (
                <tr key={feature.id}>
                  <td>
                    <Link to={`/qa-agent/features/${feature.id}`} className="cell-title">
                      {feature.name}
                    </Link>
                    <span className="cell-id">{feature.featureKey}</span>
                  </td>
                  <td className="cell-muted">{SOURCE_LABELS[feature.source] ?? feature.source}</td>
                  <td>
                    <RiskBadge level={feature.riskLevel} />
                  </td>
                  <td className="cell-muted">
                    {feature.changedFileCount} file{feature.changedFileCount === 1 ? '' : 's'}
                    {feature.relatedApiCount > 0 && ` · ${feature.relatedApiCount} API${feature.relatedApiCount === 1 ? '' : 's'}`}
                  </td>
                  <td>
                    {feature.missingRequirementCount > 0 ? (
                      <span className="tab-badge tab-badge-warn" title="Requirements need review">
                        {feature.missingRequirementCount} missing
                      </span>
                    ) : (
                      <span className="qa-ok">
                        <Icon name="check" size={14} /> {feature.acceptanceCriteriaCount} criteria
                      </span>
                    )}
                  </td>
                  <td className="cell-muted col-captured">{formatDateTime(feature.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {status === 'ready' && features.length > 0 && footer}
    </section>
  );
}

export default FeatureTable;
