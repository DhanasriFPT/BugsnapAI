// AI QA Agent overview: real numbers from the database and the repository. Nothing simulated.
import { Link } from 'react-router-dom';
import { fetchQaOverview } from '../../services/qaAgentApi.js';
import { useApiLoad } from '../../hooks/useApiLoad.js';
import StatCard from '../../components/StatCard.jsx';
import StateMessage from '../../components/StateMessage.jsx';
import Icon from '../../components/Icon.jsx';
import FeatureTable from '../../components/qa/FeatureTable.jsx';
import QualityDashboard from '../../components/qa/QualityDashboard.jsx';
import CommitTriggers from '../../components/qa/CommitTriggers.jsx';

function QaOverviewPage() {
  const { load, reload } = useApiLoad((signal) => fetchQaOverview(signal), []);
  const overview = load.data;
  const value = (pick) => (load.status === 'ready' ? pick(overview) : '—');

  return (
    <div className="qa-page">
      <header className="page-header page-header-row">
        <div>
          <h1>AI QA Agent</h1>
          <p className="page-subtitle">
            Detect new or changed features, then generate, run and report their tests. Every number here is real data.
          </p>
        </div>
        <Link to="/qa-agent/features/new" className="btn btn-primary">
          <Icon name="plus" size={16} />
          New Feature
        </Link>
      </header>

      {load.status === 'error' && (
        <StateMessage
          type="error"
          title="Could not load the QA Agent overview"
          action={
            <button type="button" className="btn btn-secondary" onClick={reload}>
              Try again
            </button>
          }
        >
          {load.error.message}
        </StateMessage>
      )}

      <section className="stats-grid" aria-label="Feature statistics">
        <StatCard label="Features" value={value((o) => o.features.total)} hint="Features under test" icon="code" tone="total" to="/qa-agent/features" testId="qa-stat-features" />
        <StatCard label="From Git" value={value((o) => o.features.fromGit)} hint="Detected from commits, branches or files" icon="link" tone="analyzed" testId="qa-stat-git" />
        <StatCard label="High Risk" value={value((o) => o.features.highRisk)} hint="High or critical risk level" icon="alert" tone="draft" testId="qa-stat-high-risk" />
        <StatCard label="Needs Review" value={value((o) => o.features.needsReview)} hint="Requirements missing" icon="edit" tone="pending" testId="qa-stat-needs-review" />
      </section>

      <section className="stats-grid" aria-label="Test case statistics">
        <StatCard label="Test Cases" value={value((o) => o.testCases.total)} hint="Generated or edited" icon="list" tone="total" to="/qa-agent/test-cases" testId="qa-stat-cases" />
        <StatCard label="Approved" value={value((o) => o.testCases.approved)} hint="Ready for automation" icon="checkCircle" tone="approved" testId="qa-stat-approved" />
        <StatCard label="Drafts" value={value((o) => o.testCases.draft)} hint="Waiting for review" icon="edit" tone="pending" testId="qa-stat-drafts" />
        <StatCard label="Cases Need Review" value={value((o) => o.testCases.needsReview)} hint="Untraceable or unclear" icon="alert" tone="draft" testId="qa-stat-cases-review" />
      </section>

      <section className="stats-grid" aria-label="Automation statistics">
        <StatCard label="Automated" value={value((o) => o.automation.scripts)} hint="Validated Playwright tests" icon="code" tone="analyzed" to="/qa-agent/automation" testId="qa-stat-scripts" />
        <StatCard label="Test Runs" value={value((o) => o.automation.runs)} hint="Against the QA instance" icon="list" tone="total" to="/qa-agent/runs" testId="qa-stat-runs" />
        <StatCard label="Passed Runs" value={value((o) => o.automation.passedRuns)} hint="Every test passed" icon="checkCircle" tone="approved" testId="qa-stat-passed-runs" />
        <StatCard label="Failed Runs" value={value((o) => o.automation.failedRuns)} hint="Failures or errors" icon="alert" tone="draft" testId="qa-stat-failed-runs" />
      </section>

      <section className="stats-grid" aria-label="Failure analysis statistics">
        <StatCard label="Failures Analysed" value={value((o) => o.defects.analyses)} hint="AI failure analyses" icon="search" tone="analyzed" testId="qa-stat-analyses" />
        <StatCard label="Product Defects" value={value((o) => o.defects.productDefects)} hint="Classified by the analysis" icon="alert" tone="draft" testId="qa-stat-product-defects" />
        <StatCard label="Bugs Created" value={value((o) => o.defects.defects)} hint="BugSnap bugs from failures" icon="bug" tone="total" to="/bugs" testId="qa-stat-defects" />
      </section>

      <QualityDashboard />

      <CommitTriggers />

      {load.status === 'ready' && (
        <section className="panel qa-repo-panel" aria-labelledby="qa-repo-heading">
          <div className="panel-header">
            <h2 id="qa-repo-heading">Repository</h2>
          </div>
          {overview.repository.available ? (
            <p className="qa-repo-line" data-testid="qa-repository">
              <Icon name="code" size={16} /> <strong>{overview.repository.repository}</strong> on branch{' '}
              <code>{overview.repository.currentBranch ?? '(detached)'}</code> ·{' '}
              {overview.repository.uncommittedChanges} uncommitted change{overview.repository.uncommittedChanges === 1 ? '' : 's'}
            </p>
          ) : (
            <div className="notice notice-error qa-repo-line" data-testid="qa-repository">
              Git detection is unavailable: {overview.repository.message} You can still enter features by hand.
            </div>
          )}
        </section>
      )}

      <FeatureTable
        status={load.status}
        features={overview?.recentFeatures ?? []}
        heading="Recent features"
        footer={
          overview?.features.total > 0 && (
            <p className="panel-footer">
              <Link to="/qa-agent/features" className="link-arrow">
                View all features <Icon name="arrowRight" size={14} />
              </Link>
            </p>
          )
        }
      />
    </div>
  );
}

export default QaOverviewPage;
