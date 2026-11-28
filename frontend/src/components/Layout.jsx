// Page shell: top header + dark navy side navigation + main content area.
// Navigation items and their count badges are defined in constants/navigation.js.
import { useRef } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { NAV_SECTIONS, activeNavPath } from '../constants/navigation.js';
import { useCaptureCounts } from '../hooks/useCaptureCounts.js';
import BackendStatus from './BackendStatus.jsx';
import Icon from './Icon.jsx';

function Layout({ children }) {
  const location = useLocation();
  const counts = useCaptureCounts(location.pathname);
  // A bug's details (and its tabs) stay under the list it was opened from.
  const lastListPath = useRef(null);
  const activePath = activeNavPath(location.pathname, location.state?.from ?? lastListPath.current);
  if (!location.pathname.startsWith('/captures/')) lastListPath.current = activePath;

  return (
    <div className="layout">
      <header className="layout-header">
        <span className="brand">
          <span className="brand-logo" aria-hidden="true">
            <Icon name="bug" />
          </span>
          <span className="brand-name">BugSnap AI</span>
        </span>
        <BackendStatus />
      </header>

      <div className="layout-body">
        <nav className="layout-nav" aria-label="Main navigation">
          {NAV_SECTIONS.map((section) => (
            <div key={section.heading} className="nav-group">
              <p className="nav-section" id={`nav-${section.heading.toLowerCase()}`}>
                {section.heading}
              </p>
              <ul aria-labelledby={`nav-${section.heading.toLowerCase()}`}>
                {section.items.map((item) => {
                  const isActive = item.path === activePath;
                  // Only real numbers: no badge while loading or when the backend is unreachable.
                  const count = counts && item.count ? item.count(counts) : null;
                  return (
                    <li key={item.path}>
                      <Link
                        to={item.path}
                        className={`nav-item${isActive ? ' active' : ''}`}
                        aria-current={isActive ? 'page' : undefined}
                        title={count === null ? item.label : `${item.label}: ${count} ${item.countLabel}`}
                      >
                        <Icon name={item.icon} />
                        <span className="nav-label">{item.label}</span>
                        {count !== null && (
                          <span className="nav-count" data-testid={`nav-count-${item.path.slice(1)}`} aria-label={`${count} ${item.countLabel}`}>
                            {count}
                          </span>
                        )}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>

        <main className="layout-main">{children}</main>
      </div>
    </div>
  );
}

export default Layout;
