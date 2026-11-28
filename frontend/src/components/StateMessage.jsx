// One component for loading, empty, no-results and error states,
// so every page shows them the same way.
import Icon from './Icon.jsx';

const ICONS = { loading: null, empty: 'camera', info: 'search', error: 'alert' };

function StateMessage({ type = 'info', title, children, action }) {
  const isError = type === 'error';
  return (
    <div
      className={`state-message state-${type}`}
      role={isError ? 'alert' : 'status'}
      aria-busy={type === 'loading' || undefined}
    >
      {type === 'loading' ? (
        <span className="spinner" aria-hidden="true" />
      ) : (
        <span className="state-icon">
          <Icon name={ICONS[type]} size={22} />
        </span>
      )}
      <p className="state-title">{title}</p>
      {children && <p className="state-text">{children}</p>}
      {action}
    </div>
  );
}

export default StateMessage;
