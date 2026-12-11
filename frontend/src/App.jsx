import { Navigate, Routes, Route, useLocation, useParams } from 'react-router-dom';
import { LEGACY_LIST_REDIRECTS } from './constants/navigation.js';
import Layout from './components/Layout.jsx';
import DashboardPage from './pages/DashboardPage.jsx';
import CaptureListPage from './pages/CaptureListPage.jsx';
import BugDetailsPage from './pages/BugDetailsPage.jsx';
import SettingsPage from './pages/SettingsPage.jsx';
import HelpPage from './pages/HelpPage.jsx';
import NotFoundPage from './pages/NotFoundPage.jsx';
import QualityAnalyticsPage from './pages/QualityAnalyticsPage.jsx';
import QaOverviewPage from './pages/qa/QaOverviewPage.jsx';
import QaFeaturesPage from './pages/qa/QaFeaturesPage.jsx';
import QaFeatureNewPage from './pages/qa/QaFeatureNewPage.jsx';
import QaFeatureDetailPage from './pages/qa/QaFeatureDetailPage.jsx';
import QaGeneratePage from './pages/qa/QaGeneratePage.jsx';
import QaTestCasesPage from './pages/qa/QaTestCasesPage.jsx';
import QaTestCaseDetailPage from './pages/qa/QaTestCaseDetailPage.jsx';
import QaAutomationPage from './pages/qa/QaAutomationPage.jsx';
import QaRunsPage from './pages/qa/QaRunsPage.jsx';
import QaRunDetailPage from './pages/qa/QaRunDetailPage.jsx';
import QaRunReportPage from './pages/qa/QaRunReportPage.jsx';
import QaHistoryPage from './pages/qa/QaHistoryPage.jsx';
import QaMonitorPage from './pages/qa/QaMonitorPage.jsx';
import QaDefectsPage from './pages/qa/QaDefectsPage.jsx';
import QaSettingsPage from './pages/qa/QaSettingsPage.jsx';
import QaCiPage from './pages/qa/QaCiPage.jsx';
import QaCiPipelinePage from './pages/qa/QaCiPipelinePage.jsx';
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
        {/* Quality Analytics: aggregate bug statistics, filters in the address. */}
        <Route path="/quality-analytics" element={<QualityAnalyticsPage />} />
        {/* AI QA Agent */}
        <Route path="/qa-agent" element={<QaOverviewPage />} />
        <Route path="/qa-agent/features" element={<QaFeaturesPage />} />
        <Route path="/qa-agent/features/new" element={<QaFeatureNewPage />} />
        <Route path="/qa-agent/features/:id" element={<QaFeatureDetailPage />} />
        <Route path="/qa-agent/generate" element={<QaGeneratePage />} />
        <Route path="/qa-agent/test-cases" element={<QaTestCasesPage />} />
        <Route path="/qa-agent/test-cases/:id" element={<QaTestCaseDetailPage />} />
        <Route path="/qa-agent/automation" element={<QaAutomationPage />} />
        <Route path="/qa-agent/runs" element={<QaRunsPage />} />
        <Route path="/qa-agent/runs/:id" element={<QaRunDetailPage />} />
        <Route path="/qa-agent/runs/:id/report" element={<QaRunReportPage />} />
        <Route path="/qa-agent/reports" element={<QaHistoryPage key="reports" mode="reports" />} />
        <Route path="/qa-agent/history" element={<QaHistoryPage key="history" mode="history" />} />
        <Route path="/qa-agent/monitor" element={<QaMonitorPage />} />
        <Route path="/qa-agent/defects" element={<QaDefectsPage />} />
        <Route path="/qa-agent/ci" element={<QaCiPage />} />
        <Route path="/qa-agent/ci/:id" element={<QaCiPipelinePage />} />
        <Route path="/qa-agent/settings" element={<QaSettingsPage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="/help" element={<HelpPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </Layout>
  );
}

export default App;
