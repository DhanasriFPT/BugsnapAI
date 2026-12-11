// Quality Analytics: manager-level view of the bugs in BugSnap AI.
//
// One request (GET /api/analytics/quality) returns every number on the page, computed in the
// database from the same filtered bug population, so cards, charts and exports always agree.
// The applied filters live in the address (?range=30d&module=Checkout …): links, the browser's
// Back/Forward buttons and drill-downs keep them. A new request cancels the previous one.
import { useCallback, useEffect, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useApiLoad } from '../hooks/useApiLoad.js';
import { fetchQualityAnalytics, qualityExportUrl } from '../services/analyticsApi.js';
import { DEFAULT_RANGE, FILTER_KEYS, NONE, RANGE_OPTIONS, browserTimezone, bugListLink, formatPercent, rememberAnalyticsSearch } from '../constants/analytics.js';
import AnalyticsFilterBar, { normalize } from '../components/analytics/AnalyticsFilterBar.jsx';
import {
  AnalyticsEmptyState,
  AnalyticsLoadingSkeleton,
  BugStatusDistributionChart,
  BugsByModuleChart,
  QualityInsights,
  ReproductionSuccessChart,
  SeverityDistributionChart,
  SummaryMetricCard,
  WeeklyBugTrendChart,
} from '../components/analytics/AnalyticsCharts.jsx';
import StateMessage from '../components/StateMessage.jsx';
import Icon from '../components/Icon.jsx';

const TIMEZONE = browserTimezone();
const todayIn = (tz) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

function periodDelta(summary, period) {
  if (summary.previousPeriodTotal === null) return null;
  const days = period.from && period.to ? Math.round((Date.parse(period.to) - Date.parse(period.from)) / 86_400_000) + 1 : null;
  const span = days ? `previous ${days} days` : 'previous period';
  if (summary.previousPeriodTotal === 0) {
    return { direction: summary.totalBugs > 0 ? 'up' : 'flat', text: summary.totalBugs > 0 ? `none in the ${span}` : `same as the ${span} (0)` };
  }
  const change = summary.changePercent;
  if (change === 0) return { direction: 'flat', text: `no change vs the ${span}` };
  return { direction: change > 0 ? 'up' : 'down', text: `${change > 0 ? '+' : '−'}${formatPercent(Math.abs(change))} vs ${span} (${summary.previousPeriodTotal})` };
}

function describeFilters(report) {
  const f = report.filters;
  const parts = [];
  if (f.project) parts.push(`project ${f.project}`);
  if (f.module) parts.push(f.module === NONE ? 'unassigned module' : `module ${f.module}`);
  if (f.severity) parts.push(f.severity === NONE ? 'no severity yet' : `${f.severity} severity`);
  if (f.status) parts.push(`status ${f.status}`);
  if (f.method) parts.push(`${f.method} reproduction`);
  return parts;
}

export default function QualityAnalyticsPage() {
  const [params, setParams] = useSearchParams();

  // Applied filters (from the address), always with every key.
  const applied = useMemo(() => normalize(Object.fromEntries(FILTER_KEYS.map((k) => [k, params.get(k) ?? '']))), [params]);
  const apiQuery = useMemo(() => {
    const q = new URLSearchParams();
    for (const [key, value] of Object.entries(applied)) if (value) q.set(key, value);
    q.set('tz', TIMEZONE);
    return q;
  }, [applied]);
  const queryKey = apiQuery.toString();

  const search = params.toString();
  useEffect(() => rememberAnalyticsSearch(search ? `?${search}` : ''), [search]);

  const { load, reload } = useApiLoad((signal) => fetchQualityAnalytics(apiQuery, signal), [queryKey]);
  const report = load.data;
  const busy = load.status === 'loading';

  const apply = useCallback(
    (values) => {
      const next = new URLSearchParams();
      for (const [key, value] of Object.entries(values)) {
        if (value && !(key === 'range' && value === DEFAULT_RANGE)) next.set(key, value);
      }
      // A new entry in the history, so Back returns to the previous filters.
      setParams(next);
    },
    [setParams]
  );
  const reset = useCallback(() => setParams(new URLSearchParams()), [setParams]);
  // Anything other than the default view (so the empty state can offer "Reset filters").
  const isFiltered = ['project', 'module', 'severity', 'status', 'method'].some((k) => applied[k]) || applied.range !== DEFAULT_RANGE;

  const rangeLabel = RANGE_OPTIONS.find((o) => o.value === applied.range)?.label ?? '';

  function renderBody() {
    if (load.status === 'error') {
      return (
        <StateMessage
          type="error"
          title="Could not load quality analytics"
          action={
            <button type="button" className="btn btn-secondary" onClick={reload}>
              Try again
            </button>
          }
        >
          {load.error.message}
        </StateMessage>
      );
    }
    if (!report) return <AnalyticsLoadingSkeleton />;

    const s = report.summary;
    const filterParts = describeFilters(report);
    const empty = s.totalBugs === 0 && report.reproduction.totalAttempts === 0;
    return (
      <div className={`qan-body${busy ? ' is-refreshing' : ''}`} aria-busy={busy || undefined}>
        <p className="qan-period" data-testid="analytics-period">
          <Icon name="list" size={14} />
          <span>
            <strong>{report.period.label}</strong>
            {report.period.from && ` · ${report.period.from} to ${report.period.to}`}
            {filterParts.length > 0 && ` · ${filterParts.join(' · ')}`}
            <span className="muted"> · generated {new Date(report.generatedAt).toLocaleString()}</span>
          </span>
        </p>

        {empty && <AnalyticsEmptyState filtered={isFiltered} onReset={reset} />}

        <section className="qan-kpis" aria-label="Summary">
          <SummaryMetricCard
            label="Total Bugs"
            value={s.totalBugs}
            hint={report.period.from ? 'Created in the period' : 'All time'}
            delta={periodDelta(s, report.period)}
            icon="bug"
            tone="total"
            to={bugListLink(report)}
            testId="kpi-total"
          />
          <SummaryMetricCard label="Open Bugs" value={s.openBugs} hint="Not yet approved by QA" icon="alert" tone="pending" to={bugListLink(report, { status: 'open' })} testId="kpi-open" />
          <SummaryMetricCard
            label="Critical Bugs"
            value={s.criticalBugs}
            hint={`${s.criticalOpen} not yet approved`}
            icon="alert"
            tone="draft"
            to={bugListLink(report, { severity: 'critical' })}
            testId="kpi-critical"
          />
          <SummaryMetricCard
            label="Approved Bugs"
            value={s.approvedBugs}
            hint="Report approved by QA (BugSnap does not track fixes)"
            icon="checkCircle"
            tone="approved"
            to={bugListLink(report, { status: 'approved' })}
            testId="kpi-approved"
          />
          <SummaryMetricCard
            label="Reproduction Success"
            value={s.reproductionSuccessRate === null ? '—' : formatPercent(s.reproductionSuccessRate)}
            hint={report.reproduction.completed > 0 ? `${report.reproduction.successful} of ${report.reproduction.completed} completed attempts` : 'No reproduction attempts recorded'}
            icon="checkCircle"
            tone="analyzed"
            testId="kpi-repro"
          />
          <SummaryMetricCard
            label="New Bugs This Week"
            value={s.newThisWeek}
            hint={`Since Monday ${s.currentWeekStart}`}
            icon="plus"
            tone="total"
            to={bugListLink(report, { createdFrom: s.currentWeekStartInstant, createdTo: null })}
            testId="kpi-week"
          />
        </section>

        <div className="viz-grid qan-analytics-grid">
          <BugsByModuleChart report={report} />
          <SeverityDistributionChart report={report} />
          <BugStatusDistributionChart report={report} />
          <ReproductionSuccessChart report={report} />
          <WeeklyBugTrendChart report={report} />
          <QualityInsights insights={report.insights} />
        </div>

        <details className="qan-definitions panel">
          <summary>How these numbers are calculated</summary>
          <dl>
            {Object.entries(report.definitions).map(([key, text]) => (
              <div key={key}>
                <dt>{key.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase())}</dt>
                <dd>{text}</dd>
              </div>
            ))}
          </dl>
        </details>
      </div>
    );
  }

  return (
    <div className="quality-analytics">
      <header className="page-header page-header-row">
        <div>
          <h1>Quality Analytics</h1>
          <p className="page-subtitle">Bugs by module, severity, week and status, and how reliably bugs reproduce. {rangeLabel && `Showing: ${rangeLabel}.`}</p>
        </div>
        <div className="qan-export-actions">
          <a className="btn btn-secondary" href={qualityExportUrl('csv', apiQuery)} download data-testid="export-csv">
            <Icon name="download" size={16} /> Export CSV
          </a>
          <a className="btn btn-primary" href={qualityExportUrl('pdf', apiQuery)} download data-testid="export-pdf">
            <Icon name="fileText" size={16} /> Export PDF
          </a>
        </div>
      </header>

      {/* Re-created when the address changes (Back/Forward, Reset), so the draft follows the applied filters. */}
      <AnalyticsFilterBar
        key={queryKey}
        applied={applied}
        options={report?.options ?? null}
        onApply={apply}
        onReset={reset}
        onRefresh={reload}
        busy={busy}
        timezone={TIMEZONE}
        today={todayIn(TIMEZONE)}
      />
      {busy && report && (
        <p className="visually-hidden" role="status">
          Updating the dashboard…
        </p>
      )}
      {renderBody()}
    </div>
  );
}
