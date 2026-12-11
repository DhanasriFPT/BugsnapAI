// Quality Analytics charts. Dependency-free (HTML + SVG), like the QA dashboard charts.
//
// Every number comes from GET /api/analytics/quality. Every mark shows its values on hover AND on
// keyboard focus, every chart has "Show as table", and each clickable mark is a real link/button
// that opens All Bugs filtered to exactly the bugs it counts.
// Colour: one hue for single-measure charts; severity uses a validated red→green order; status
// uses a validated one-hue ordinal ramp. Text always uses text colours, never series colours.
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import Icon from '../Icon.jsx';
import { TableView, useTooltip } from '../qa/QaCharts.jsx';
import { NONE, SEVERITY_COLORS, STATUS_COLORS, bugListLink, formatPercent, formatShortDate } from '../../constants/analytics.js';

const SERIES_1 = 'var(--viz-series-1)';
const SERIES_2 = 'var(--viz-series-2)';
const NEUTRAL = '#94a3b8';
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function ChartCard({ title, subtitle, wide = false, testId, actions, children }) {
  return (
    <figure className={`viz-card qan-chart${wide ? ' viz-card-wide' : ''}`} data-testid={testId}>
      <div className="qan-chart-head">
        <div>
          <figcaption className="viz-title">{title}</figcaption>
          {subtitle && <p className="qan-chart-sub">{subtitle}</p>}
        </div>
        {actions}
      </div>
      {children}
    </figure>
  );
}

function ChartEmpty({ children }) {
  return (
    <p className="qan-chart-empty" role="status">
      <Icon name="chart" size={18} />
      {children}
    </p>
  );
}

// ---------------------------------------------------------------------------------------------
// KPI cards
// ---------------------------------------------------------------------------------------------

/** A headline number. With `to`, the card opens the bugs it counts. */
export function SummaryMetricCard({ label, value, hint, delta, icon, tone, to, testId }) {
  const content = (
    <>
      <div className="stat-card-top">
        <h2 className="stat-label">{label}</h2>
        <span className={`stat-icon tone-${tone}`}>
          <Icon name={icon} />
        </span>
      </div>
      <p className="stat-value" data-testid={testId}>
        {value}
      </p>
      {delta && (
        <p className="qan-delta" data-testid={`${testId}-delta`}>
          {delta.direction !== 'flat' && <Icon name={delta.direction === 'up' ? 'arrowUp' : 'arrowDown'} size={13} />}
          {delta.text}
        </p>
      )}
      <p className="stat-hint">{hint}</p>
    </>
  );
  const name = `${label}: ${value}${delta ? `, ${delta.text}` : ''}`;
  return to ? (
    <Link to={to} className="stat-card stat-card-link" aria-label={name}>
      {content}
    </Link>
  ) : (
    <article className="stat-card" aria-label={name}>
      {content}
    </article>
  );
}

// ---------------------------------------------------------------------------------------------
// Bugs per module: horizontal bars, sorted, Top 5 / 10 / All
// ---------------------------------------------------------------------------------------------

const TOP_OPTIONS = [
  { value: 5, label: 'Top 5' },
  { value: 10, label: 'Top 10' },
  { value: 0, label: 'All' },
];

export function BugsByModuleChart({ report }) {
  const [top, setTop] = useState(10);
  const { bind, node } = useTooltip();
  const total = report.summary.totalBugs;
  const assigned = report.byModule.filter((m) => m.module !== null);
  const unassigned = report.byModule.find((m) => m.module === null);
  const shown = top ? assigned.slice(0, top) : assigned;
  const hidden = assigned.slice(shown.length);
  const hiddenCount = hidden.reduce((sum, m) => sum + m.count, 0);
  // "High": clearly above the typical module (≥ 1.5 × the average of assigned modules, and at least 2).
  const average = assigned.length ? assigned.reduce((s, m) => s + m.count, 0) / assigned.length : 0;
  const isHigh = (m) => assigned.length > 1 && m.count >= Math.max(2, average * 1.5);
  const rows = [...shown, ...(unassigned ? [unassigned] : [])];
  const max = Math.max(1, ...report.byModule.map((m) => m.count));

  const selector = (
    <div className="qan-segmented" role="group" aria-label="Modules shown">
      {TOP_OPTIONS.map((o) => (
        <button key={o.value} type="button" className={top === o.value ? 'active' : ''} aria-pressed={top === o.value} onClick={() => setTop(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );

  return (
    <ChartCard title="Bugs by module" subtitle="Sorted by bug count. Select a module to open its bugs." wide testId="chart-module" actions={total > 0 && assigned.length > 5 ? selector : null}>
      {total === 0 ? (
        <ChartEmpty>No bugs match the selected filters.</ChartEmpty>
      ) : (
        <>
          <ul className="qan-hbars" aria-label="Bugs by module">
            {rows.map((m) => {
              const high = m.module !== null && isHigh(m);
              const tip = [
                { label: m.module === null ? 'Module' : 'Module', value: m.label },
                { label: 'Bugs', value: String(m.count) },
                { label: 'Share', value: formatPercent(m.percent) },
              ];
              return (
                <li key={m.value}>
                  <Link
                    to={bugListLink(report, { module: m.value })}
                    className={`qan-hbar-row${m.module === null ? ' is-unassigned' : ''}`}
                    data-testid="module-bar"
                    {...bind(tip)}
                    aria-label={`${m.label}: ${plural(m.count, 'bug')} (${formatPercent(m.percent)})${high ? ', high' : ''}. Open these bugs.`}
                  >
                    <span className="qan-hbar-label">
                      {m.label}
                      {high && <span className="qan-tag-high">High</span>}
                    </span>
                    <span className="qan-hbar-track">
                      <span
                        className="qan-hbar"
                        style={{ width: `${(m.count / max) * 100}%`, background: m.module === null ? NEUTRAL : SERIES_1, opacity: high || m.module === null || assigned.length < 2 ? 1 : 0.72 }}
                      />
                    </span>
                    <span className="qan-hbar-value">
                      <strong>{m.count}</strong> <span className="muted">{formatPercent(m.percent)}</span>
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
          {hidden.length > 0 && (
            <p className="qan-chart-note">
              {plural(hidden.length, 'more module')} with {plural(hiddenCount, 'bug')} not shown. Choose “All” to see every module.
            </p>
          )}
          {assigned.length === 0 && <p className="qan-chart-note">No bug has a module yet. Assign one on a bug’s page (Module and reproduction).</p>}
          <TableView
            caption="Bugs by module"
            columns={['Module', 'Bugs', 'Share']}
            rows={report.byModule.map((m) => [m.label, m.count, formatPercent(m.percent)])}
          />
        </>
      )}
      {node}
    </ChartCard>
  );
}

// ---------------------------------------------------------------------------------------------
// Donut (severity)
// ---------------------------------------------------------------------------------------------

function arcPath(cx, cy, r0, r1, a0, a1) {
  const p = (r, a) => [cx + r * Math.sin(a), cy - r * Math.cos(a)];
  const large = a1 - a0 > Math.PI ? 1 : 0;
  const [x0, y0] = p(r1, a0);
  const [x1, y1] = p(r1, a1);
  const [x2, y2] = p(r0, a1);
  const [x3, y3] = p(r0, a0);
  return `M${x0} ${y0}A${r1} ${r1} 0 ${large} 1 ${x1} ${y1}L${x2} ${y2}A${r0} ${r0} 0 ${large} 0 ${x3} ${y3}Z`;
}

export function SeverityDistributionChart({ report }) {
  const navigate = useNavigate();
  const { bind, node } = useTooltip();
  const total = report.summary.totalBugs;
  const rows = report.bySeverity;
  const colorOf = (row) => SEVERITY_COLORS[row.value] ?? NEUTRAL;
  let angle = 0;
  const segments = rows
    .filter((r) => r.count > 0)
    .map((r) => {
      const sweep = (r.count / total) * Math.PI * 2;
      const seg = { row: r, a0: angle, a1: angle + Math.min(sweep, Math.PI * 2 - 0.0001) };
      angle += sweep;
      return seg;
    });
  const tip = (r) => [
    { label: 'Severity', value: r.label, color: colorOf(r) },
    { label: 'Bug count', value: String(r.count) },
    { label: 'Percentage', value: formatPercent(r.percent) },
  ];

  return (
    <ChartCard title="Bugs by severity" subtitle="Severity of each bug’s latest report." testId="chart-severity">
      {total === 0 ? (
        <ChartEmpty>No bugs match the selected filters.</ChartEmpty>
      ) : (
        <>
          <div className="qan-donut-wrap">
            <svg viewBox="0 0 200 200" className="qan-donut" role="img" aria-label={`Severity distribution of ${plural(total, 'bug')}`}>
              {segments.map(({ row, a0, a1 }) => (
                <path
                  key={row.value}
                  d={arcPath(100, 100, 62, 92, a0, a1)}
                  fill={colorOf(row)}
                  stroke="var(--color-surface)"
                  strokeWidth={segments.length > 1 ? 2 : 0}
                  className="qan-donut-seg"
                  data-testid="severity-segment"
                  role="button"
                  {...bind(tip(row))}
                  aria-label={`${row.label}: ${plural(row.count, 'bug')}, ${formatPercent(row.percent)}. Open these bugs.`}
                  onClick={() => navigate(bugListLink(report, { severity: row.value }))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      navigate(bugListLink(report, { severity: row.value }));
                    }
                  }}
                />
              ))}
              <text x="100" y="96" textAnchor="middle" className="qan-donut-total" data-testid="severity-total">
                {total}
              </text>
              <text x="100" y="118" textAnchor="middle" className="qan-donut-caption">
                {total === 1 ? 'bug' : 'bugs'}
              </text>
            </svg>
            <ul className="qan-legend" aria-label="Severity legend">
              {rows.map((r) => (
                <li key={r.value}>
                  <Link to={bugListLink(report, { severity: r.value })} className="qan-legend-item" data-testid={`severity-legend-${r.value === NONE ? 'none' : r.value}`}>
                    <span className="qan-swatch" style={{ background: colorOf(r) }} aria-hidden="true" />
                    <span className="qan-legend-label">{r.label}</span>
                    <strong>{r.count}</strong>
                    <span className="muted">{formatPercent(r.percent)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
          <TableView caption="Bugs by severity" columns={['Severity', 'Bugs', 'Share']} rows={rows.map((r) => [r.label, r.count, formatPercent(r.percent)])} />
        </>
      )}
      {node}
    </ChartCard>
  );
}

// ---------------------------------------------------------------------------------------------
// Weekly trend: grouped columns (created vs approved), one shared axis
// ---------------------------------------------------------------------------------------------

function niceMax(value) {
  if (value <= 4) return Math.max(1, value);
  const magnitude = 10 ** Math.floor(Math.log10(value));
  for (const step of [1, 2, 2.5, 5, 10]) {
    if (step * magnitude >= value) return step * magnitude;
  }
  return value;
}

export function WeeklyBugTrendChart({ report }) {
  const { bind, node } = useTooltip();
  const weeks = report.weekly;
  const top = niceMax(Math.max(0, ...weeks.map((w) => Math.max(w.created, w.approved))));
  const anyData = weeks.some((w) => w.created > 0 || w.approved > 0);
  // Label every week when there is room; otherwise every 2nd/4th (the table and tooltips keep all).
  const labelEvery = weeks.length > 26 ? 4 : weeks.length > 13 ? 2 : 1;

  return (
    <ChartCard
      title="Weekly bug trend"
      subtitle={`Bugs created and bugs approved per ISO week (Monday–Sunday, ${report.timezone}). Select a week to open the bugs created in it.`}
      wide
      testId="chart-weekly"
    >
      {weeks.length === 0 ? (
        <ChartEmpty>No weeks in the selected period.</ChartEmpty>
      ) : (
        <>
          <ul className="qan-legend qan-legend-inline" aria-label="Series">
            <li>
              <span className="qan-swatch" style={{ background: SERIES_1 }} aria-hidden="true" /> Created
            </li>
            <li>
              <span className="qan-swatch" style={{ background: SERIES_2 }} aria-hidden="true" /> Approved (by approval date)
            </li>
          </ul>
          <div className="qan-columns" style={{ '--weeks': weeks.length }}>
            <div className="qan-columns-grid" aria-hidden="true">
              <span style={{ bottom: '100%' }}>{top}</span>
              <span style={{ bottom: '50%' }}>{Number.isInteger(top / 2) ? top / 2 : ''}</span>
              <span style={{ bottom: '0%' }}>0</span>
            </div>
            <ol className="qan-columns-plot" aria-label="Bugs per week">
              {weeks.map((w, i) => {
                const label = `${w.isoWeek}${w.partial ? ' (partial week)' : ''}`;
                return (
                  <li key={w.weekStart} className="qan-col-slot">
                    <Link
                      to={bugListLink(report, { createdFrom: w.startInstant, createdTo: w.endInstant })}
                      className="qan-col-hit"
                      data-testid="week-column"
                      {...bind([
                        { label: 'Week', value: `${label}, ${formatShortDate(w.weekStart)} – ${formatShortDate(w.weekEnd)}` },
                        { label: 'Created', value: String(w.created), color: SERIES_1 },
                        { label: 'Approved', value: String(w.approved), color: SERIES_2 },
                        ...(w.reproSuccess + w.reproFailed > 0
                          ? [{ label: 'Reproduction success', value: `${formatPercent(w.reproSuccessRate)} of ${w.reproSuccess + w.reproFailed}` }]
                          : []),
                      ])}
                      aria-label={`Week ${label} starting ${w.weekStart}: ${w.created} created, ${w.approved} approved. Open the bugs created this week.`}
                    >
                      <span className="qan-col-pair">
                        <span className="qan-col" style={{ height: `${(w.created / top) * 100}%`, background: SERIES_1 }} />
                        <span className="qan-col" style={{ height: `${(w.approved / top) * 100}%`, background: SERIES_2 }} />
                      </span>
                    </Link>
                    <span className="qan-col-label" aria-hidden="true">
                      {i % labelEvery === 0 ? formatShortDate(w.weekStart) : ''}
                      {w.partial && i % labelEvery === 0 ? '*' : ''}
                    </span>
                  </li>
                );
              })}
            </ol>
          </div>
          {!anyData && <p className="qan-chart-note">No bugs were created or approved in these weeks.</p>}
          {weeks.some((w) => w.partial) && <p className="qan-chart-note">* Partial week: only its days inside the reporting period are counted.</p>}
          <TableView
            caption="Weekly bug trend"
            columns={['ISO week', 'Week of', 'Created', 'Approved', 'Reproduction success']}
            rows={weeks.map((w) => [
              `${w.isoWeek}${w.partial ? ' *' : ''}`,
              w.weekStart,
              w.created,
              w.approved,
              w.reproSuccess + w.reproFailed > 0 ? `${w.reproSuccess} / ${w.reproSuccess + w.reproFailed}` : '—',
            ])}
          />
        </>
      )}
      {node}
    </ChartCard>
  );
}

// ---------------------------------------------------------------------------------------------
// Reproduction success: gauge + explicit denominator + bug-level metric
// ---------------------------------------------------------------------------------------------

function Gauge({ value }) {
  // Semicircle from 180° (left) to 0° (right).
  const r = 80;
  const cx = 100;
  const cy = 100;
  const point = (fraction) => {
    const a = Math.PI * (1 - fraction);
    return [cx + r * Math.cos(a), cy - r * Math.sin(a)];
  };
  const [sx, sy] = point(0);
  const [ex, ey] = point(1);
  const fraction = value === null ? 0 : Math.min(1, Math.max(0, value / 100));
  const [vx, vy] = point(fraction);
  return (
    <svg viewBox="0 0 200 116" className="qan-gauge" aria-hidden="true">
      <path d={`M${sx} ${sy}A${r} ${r} 0 0 1 ${ex} ${ey}`} fill="none" stroke="var(--viz-grid)" strokeWidth="14" strokeLinecap="round" />
      {value !== null && fraction > 0 && (
        <path d={`M${sx} ${sy}A${r} ${r} 0 0 1 ${vx} ${vy}`} fill="none" stroke={SERIES_1} strokeWidth="14" strokeLinecap="round" />
      )}
    </svg>
  );
}

export function ReproductionSuccessChart({ report }) {
  const r = report.reproduction;
  const hasCompleted = r.completed > 0;
  const methodLabel = { manual: 'Manual', automated: 'Automated' };
  const trend = report.weekly.filter((w) => w.reproSuccess + w.reproFailed > 0);

  return (
    <ChartCard title="Bug reproduction success" subtitle="Attempt level: successful ÷ completed attempts made in the period." testId="chart-reproduction">
      <div className="qan-gauge-wrap">
        <Gauge value={r.successRate} />
        <div className="qan-gauge-center">
          {hasCompleted ? (
            <>
              <strong className="qan-gauge-value" data-testid="repro-rate">
                {formatPercent(r.successRate)}
              </strong>
              <span className="muted">reproduction success rate</span>
            </>
          ) : (
            <strong className="qan-gauge-none" data-testid="repro-rate">
              No reproduction attempts recorded
            </strong>
          )}
        </div>
      </div>
      <dl className="qan-repro-stats">
        <div>
          <dt>Successful attempts</dt>
          <dd data-testid="repro-successful">{r.successful}</dd>
        </div>
        <div>
          <dt>Failed attempts</dt>
          <dd data-testid="repro-failed">{r.failed}</dd>
        </div>
        <div>
          <dt>Completed attempts (denominator)</dt>
          <dd data-testid="repro-completed">{r.completed}</dd>
        </div>
        <div>
          <dt>Excluded: in progress / inconclusive</dt>
          <dd>
            {r.inProgress} / {r.inconclusive}
          </dd>
        </div>
      </dl>
      <p className="qan-repro-bug-level" data-testid="repro-bug-level">
        <strong>Unique bugs successfully reproduced (bug level):</strong>{' '}
        {r.bugsWithCompletedAttempts > 0
          ? `${r.bugsReproduced} of ${plural(r.bugsWithCompletedAttempts, 'bug')} with a completed attempt (${formatPercent(r.bugReproductionRate)}).`
          : 'no bug has a completed attempt yet.'}{' '}
        {r.bugsNotAttempted > 0 && <span className="muted">{plural(r.bugsNotAttempted, 'bug')} in the period not attempted.</span>}
      </p>
      {r.byMethod.length > 1 && (
        <p className="qan-chart-note">
          By method:{' '}
          {r.byMethod.map((m) => `${methodLabel[m.method] ?? m.method} ${formatPercent(m.successRate)} of ${m.completed}`).join(' · ')}
        </p>
      )}
      {trend.length > 0 && (
        <TableView
          caption="Weekly reproduction trend"
          columns={['ISO week', 'Successful', 'Failed', 'Success rate']}
          rows={trend.map((w) => [w.isoWeek, w.reproSuccess, w.reproFailed, formatPercent(w.reproSuccessRate)])}
        />
      )}
    </ChartCard>
  );
}

// ---------------------------------------------------------------------------------------------
// Status distribution: one segmented bar (part-to-whole) + clickable legend
// ---------------------------------------------------------------------------------------------

export function BugStatusDistributionChart({ report }) {
  const { bind, node } = useTooltip();
  const total = report.summary.totalBugs;
  const rows = report.byStatus;
  return (
    <ChartCard title="Bug status distribution" subtitle="Workflow status: New → AI draft → Reviewed → Approved." testId="chart-status">
      {total === 0 ? (
        <ChartEmpty>No bugs match the selected filters.</ChartEmpty>
      ) : (
        <>
          <div className="qan-segbar" role="group" aria-label="Bug status distribution">
            {rows
              .filter((s) => s.count > 0)
              .map((s) => (
                <Link
                  key={s.status}
                  to={bugListLink(report, { status: s.status })}
                  className="qan-segbar-part"
                  style={{ flexGrow: s.count, background: STATUS_COLORS[s.status] }}
                  data-testid="status-segment"
                  {...bind([
                    { label: 'Status', value: s.label, color: STATUS_COLORS[s.status] },
                    { label: 'Bugs', value: String(s.count) },
                    { label: 'Share', value: formatPercent(s.percent) },
                  ])}
                  aria-label={`${s.label}: ${plural(s.count, 'bug')}, ${formatPercent(s.percent)}. Open these bugs.`}
                />
              ))}
          </div>
          <ul className="qan-legend" aria-label="Status legend">
            {rows.map((s) => (
              <li key={s.status}>
                <Link to={bugListLink(report, { status: s.status })} className="qan-legend-item" data-testid={`status-legend-${s.status}`}>
                  <span className="qan-swatch" style={{ background: STATUS_COLORS[s.status] }} aria-hidden="true" />
                  <span className="qan-legend-label">{s.label}</span>
                  <strong>{s.count}</strong>
                  <span className="muted">{formatPercent(s.percent)}</span>
                </Link>
              </li>
            ))}
          </ul>
          <TableView caption="Bug status distribution" columns={['Status', 'Bugs', 'Share']} rows={rows.map((s) => [s.label, s.count, formatPercent(s.percent)])} />
        </>
      )}
      {node}
    </ChartCard>
  );
}

// ---------------------------------------------------------------------------------------------
// Insights
// ---------------------------------------------------------------------------------------------

export function QualityInsights({ insights }) {
  const groups = [
    { kind: 'observation', title: 'Observations', icon: 'eye' },
    { kind: 'recommendation', title: 'Recommendations', icon: 'checkCircle' },
  ];
  return (
    <section className="viz-card viz-card-wide qan-insights" aria-labelledby="qan-insights-heading" data-testid="quality-insights">
      <h2 id="qan-insights-heading" className="viz-title">
        Quality insights
      </h2>
      <div className="qan-insight-cols">
        {groups.map((g) => {
          const items = insights.filter((i) => i.kind === g.kind);
          return (
            <div key={g.kind}>
              <h3 className="qan-insight-heading">
                <Icon name={g.icon} size={16} /> {g.title}
              </h3>
              {items.length === 0 ? (
                <p className="muted qa-small">None for the selected filters.</p>
              ) : (
                <ul className="qan-insight-list">
                  {items.map((i) => (
                    <li key={i.id} data-testid={`insight-${i.id}`}>
                      {i.text}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          );
        })}
      </div>
      <p className="qan-chart-note">
        Calculated from the numbers on this page, without AI. A change in reported bugs reflects reporting activity and does not by itself show a change in product quality.
      </p>
    </section>
  );
}

// ---------------------------------------------------------------------------------------------
// Loading / empty
// ---------------------------------------------------------------------------------------------

export function AnalyticsLoadingSkeleton() {
  return (
    <div className="qan-skeleton" aria-busy="true" role="status" aria-label="Loading quality analytics" data-testid="analytics-skeleton">
      <div className="qan-skeleton-cards">
        {Array.from({ length: 6 }, (_, i) => (
          <span key={i} className="qan-skel qan-skel-card" />
        ))}
      </div>
      <div className="qan-skeleton-charts">
        <span className="qan-skel qan-skel-wide" />
        <span className="qan-skel" />
        <span className="qan-skel" />
      </div>
    </div>
  );
}

export function AnalyticsEmptyState({ filtered, onReset }) {
  return (
    <div className="qan-empty-banner" role="status" data-testid="analytics-empty">
      <Icon name="chart" size={20} />
      <div>
        <p className="state-title">{filtered ? 'No bugs match these filters' : 'No bugs in this period yet'}</p>
        <p className="muted qa-small">
          {filtered
            ? 'Try a longer date range or clear some filters. All numbers below are zero for this selection.'
            : 'Capture a bug with the BugSnap AI extension; it appears here as soon as it is saved.'}
        </p>
      </div>
      {filtered && (
        <button type="button" className="btn btn-secondary btn-small" onClick={onReset}>
          Reset filters
        </button>
      )}
    </div>
  );
}
