import { Navigate, Routes, Route, useLocation, useParams } from 'react-router-dom';
import { LEGACY_LIST_REDIRECTS } from './constants/navigation.js';
import Layout from './components/Layout.jsx';
import DashboardPage from './pages/DashboardPage.jsx';
import CaptureListPage from './pages/CaptureListPage.jsx';
import BugDetailsPage from './pages/BugDetailsPage.jsx';
import SettingsPage from './pages/SettingsPage.jsx';
import HelpPage from './pages/HelpPage.jsx';
import NotFoundPage from './pages/NotFoundPage.jsx';
import { JIRA_ENABLED } from './constants/features.js';

// Former Bug details tabs → section of the one-page Bug details.
const LEGACY_SECTIONS = {
  analysis: 'report',
  report: 'report',
  export: 'export',
  flowpilot: 'flowpilot',
  // Atlassian Jira (hidden unless VITE_ENABLE_JIRA=true; the code is kept).
  ...(JIRA_ENABLED ? { jira: 'jira' } : {}),
};

function LegacyBugSection() {
  const { id, section } = useParams();
  const location = useLocation();
  if (!(section in LEGACY_SECTIONS)) return <NotFoundPage />;
  // Keeps the query (e.g. ?jira=connected after Connect Jira) and the list the bug was opened from.
  return (
    <Navigate
      to={{ pathname: `/captures/${id}`, search: location.search, hash: `#${LEGACY_SECTIONS[section]}` }}
      state={location.state}
      replace
    />
  );
}

function App() {
  return (
    <Layout>
      <Routes>
        <Route path="/" element={<DashboardPage />} />
        {/* Both list pages share one component; the key gives each its own state. */}
        <Route path="/bugs" element={<CaptureListPage key="bugs" page="bugs" />} />
        <Route path="/approved" element={<CaptureListPage key="approved" page="approved" />} />
        {/* Old list addresses (All Captures, Bug Reports, AI Analysis) still work. */}
        {Object.entries(LEGACY_LIST_REDIRECTS).map(([from, to]) => (
          <Route key={from} path={from} element={<Navigate to={to} replace />} />
        ))}
        {/* One page per bug. The old tab addresses open it at the matching section. */}
        <Route path="/captures/:id" element={<BugDetailsPage />} />
        <Route path="/captures/:id/:section" element={<LegacyBugSection />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="/help" element={<HelpPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </Layout>
  );
}

export default App;
