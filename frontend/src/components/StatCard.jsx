import { Link } from 'react-router-dom';
import Icon from './Icon.jsx';

/** A dashboard number. With `to`, the whole card links to the list it counts. */
function StatCard({ label, value, hint, icon, tone, to, testId }) {
  const content = (
    <>
      <div className="stat-card-top">
        <h2 className="stat-label">{label}</h2>
        <span className={`stat-icon tone-${tone}`}>
          <Icon name={icon} />
        </span>
      </div>
      <p className="stat-value" data-testid={testId || `stat-${tone}`}>
        {value}
      </p>
      <p className="stat-hint">{hint}</p>
    </>
  );
  return to ? (
    <Link to={to} className="stat-card stat-card-link" aria-label={`${label}: ${value}`}>
      {content}
    </Link>
  ) : (
    <article className="stat-card" aria-label={`${label}: ${value}`}>
      {content}
    </article>
  );
}

export default StatCard;
