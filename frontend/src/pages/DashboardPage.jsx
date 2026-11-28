// Dashboard: three counts, how to capture a bug, and the most recent bugs. Real data only.
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useCaptures } from '../hooks/useCaptures.js';
import { countBugs } from '../constants/statuses.js';
import StatCard from '../components/StatCard.jsx';
import CaptureList from '../components/CaptureList.jsx';
import CaptureGuide from '../components/CaptureGuide.jsx';
import Icon from '../components/Icon.jsx';

const RECENT_LIMIT = 8;

function DashboardPage() {
  const { load, reload, remove } = useCaptures();
  const counts = useMemo(() => countBugs(load.captures), [load.captures]);
  const statValue = (value) => (load.status === 'ready' ? value : '—');
  const [guideOpen, setGuideOpen] = useState(false);

  return (
    <div className="dashboard">
      <header className="page-header page-header-row">
        <div>
          <h1>Dashboard</h1>
          <p className="page-subtitle">Capture a bug, generate its AI report, review and approve it, then export it.</p>
        </div>
        {/* The extension captures pages; this page only explains how (it cannot capture by itself). */}
        <button
          type="button"
          className="btn btn-primary"
          aria-expanded={guideOpen}
          aria-controls="capture-guide"
          onClick={() => setGuideOpen((open) => !open)}
        >
          <Icon name="help" size={16} />
          How to Capture a Bug
        </button>
      </header>

      {guideOpen && <CaptureGuide id="capture-guide" onClose={() => setGuideOpen(false)} />}

      <section className="stats-grid" aria-label="Bug statistics">
        <StatCard
          label="Total Bugs"
          value={statValue(counts.total)}
          hint="Every captured bug"
          icon="bug"
          tone="total"
          to="/bugs"
        />
        <StatCard
          label="Pending Review"
          value={statValue(counts.pendingReview)}
          hint="AI draft or reviewed, waiting for QA approval"
          icon="edit"
          tone="pending"
          to="/bugs?status=pending"
        />
        <StatCard
          label="Approved Reports"
          value={statValue(counts.approved)}
          hint="Approved by QA"
          icon="check"
          tone="approved"
          to="/approved"
        />
      </section>

      <CaptureList
        load={load}
        onRetry={reload}
        onRemoved={remove}
        heading="Recent bugs"
        filters={['all', 'new', 'pending', 'approved']}
        limit={RECENT_LIMIT}
        from="/"
        footer={
          counts.total > 0 && (
            <p className="panel-footer">
              <Link to="/bugs" className="link-arrow">
                View all bugs <Icon name="arrowRight" size={14} />
              </Link>
            </p>
          )
        }
        empty={{
          title: 'No bugs captured yet',
          text: 'Use "How to Capture a Bug" above to capture your first bug with the BugSnap AI extension.',
        }}
      />
    </div>
  );
}

export default DashboardPage;
