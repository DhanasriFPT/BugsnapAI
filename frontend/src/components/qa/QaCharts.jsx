// Small, dependency-free charts for the QA dashboard (HTML + CSS).
//
// Colour: one hue for single-measure charts (row labels carry identity); categorical slots 1–3 of
// the validated palette for compositions and the run trend (blue, orange, aqua: all pairs pass the
// colour-vision checks; orange and aqua are below 3:1 against white, so every chart has visible
// labels or a legend AND a table view). Text always uses text colours, never the series colour.
// Every mark shows its values on hover and keyboard focus; the table view shows them without either.
import { useId, useState } from 'react';

export const SERIES = ['var(--viz-series-1)', 'var(--viz-series-2)', 'var(--viz-series-3)'];

const fmt = (value, unit) => (value === null || value === undefined ? 'N/A' : `${value}${unit || ''}`);

export function useTooltip() {
  const [tip, setTip] = useState(null);
  const bind = (lines) => ({
    onPointerEnter: (event) => setTip({ lines, x: event.clientX, y: event.clientY }),
    onPointerMove: (event) => setTip({ lines, x: event.clientX, y: event.clientY }),
    onPointerLeave: () => setTip(null),
    onFocus: (event) => {
      const box = event.currentTarget.getBoundingClientRect();
      setTip({ lines, x: box.left + box.width / 2, y: box.top });
    },
    onBlur: () => setTip(null),
    tabIndex: 0,
    'aria-label': lines.map((line) => `${line.label}: ${line.value}`).join(', '),
  });
  const node = tip && (
    <div className="viz-tooltip" role="tooltip" style={{ left: tip.x + 12, top: tip.y + 12 }}>
      {tip.lines.map((line, i) => (
        <div key={i} className="viz-tooltip-row">
          {line.color && <span className="viz-key-line" style={{ background: line.color }} aria-hidden="true" />}
          <strong>{line.value}</strong> <span>{line.label}</span>
        </div>
      ))}
    </div>
  );
  return { bind, node };
}

export function TableView({ caption, columns, rows }) {
  return (
    <details className="viz-table">
      <summary>Show as table</summary>
      <table className="qa-table">
        <caption className="visually-hidden">{caption}</caption>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c} scope="col">
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {row.map((cell, j) => (
                <td key={j}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}

function Legend({ items }) {
  return (
    <ul className="viz-legend">
      {items.map((item, i) => (
        <li key={item}>
          <span className="viz-swatch" style={{ background: SERIES[i] }} aria-hidden="true" />
          {item}
        </li>
      ))}
    </ul>
  );
}

/**
 * Horizontal bars, one measure. rows: [{ label, value, display?, details?: [{label, value}] }].
 * `max` fixes the scale (100 for percentages); otherwise the largest value.
 */
export function BarList({ title, rows, unit = '', max, empty = 'No data yet.', testId }) {
  const { bind, node } = useTooltip();
  const top = max ?? Math.max(1, ...rows.map((r) => r.value ?? 0));
  return (
    <figure className="viz-card" data-testid={testId}>
      <figcaption className="viz-title">{title}</figcaption>
      {rows.length === 0 ? (
        <p className="muted qa-small">{empty}</p>
      ) : (
        <ul className="viz-bars">
          {rows.map((row) => {
            const display = row.display ?? fmt(row.value, unit);
            return (
              <li key={row.label} className="viz-bar-row" {...bind([{ label: row.label, value: display }, ...(row.details || [])])}>
                <span className="viz-bar-label">{row.label}</span>
                <span className="viz-bar-track">
                  {row.value > 0 && <span className="viz-bar" style={{ width: `calc((100% - 56px) * ${Math.max(0.01, row.value / top)})`, background: SERIES[0] }} />}
                  <span className="viz-bar-value">{display}</span>
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {rows.length > 0 && (
        <TableView
          caption={title}
          columns={['Item', 'Value', ...(rows[0].details || []).map((d) => d.label)]}
          rows={rows.map((r) => [r.label, r.display ?? fmt(r.value, unit), ...(r.details || []).map((d) => d.value)])}
        />
      )}
      {node}
    </figure>
  );
}

/** One bar split into up to three parts. parts: [{ label, value }] */
export function StackedBar({ title, parts, testId }) {
  const { bind, node } = useTooltip();
  const total = parts.reduce((sum, p) => sum + p.value, 0);
  return (
    <figure className="viz-card" data-testid={testId}>
      <figcaption className="viz-title">{title}</figcaption>
      {total === 0 ? (
        <p className="muted qa-small">No data yet.</p>
      ) : (
        <>
          <div className="viz-stack" role="group" aria-label={title}>
            {parts.map((part, i) =>
              part.value > 0 ? (
                <span
                  key={part.label}
                  className="viz-stack-part"
                  style={{ flexGrow: part.value, background: SERIES[i] }}
                  {...bind([{ label: part.label, value: `${part.value} (${Math.round((part.value / total) * 100)}%)`, color: SERIES[i] }])}
                />
              ) : null
            )}
          </div>
          <ul className="viz-legend">
            {parts.map((part, i) => (
              <li key={part.label}>
                <span className="viz-swatch" style={{ background: SERIES[i] }} aria-hidden="true" />
                {part.label} <strong>{part.value}</strong>
              </li>
            ))}
          </ul>
          <TableView caption={title} columns={['Part', 'Count', 'Share']} rows={parts.map((p) => [p.label, p.value, `${Math.round((p.value / total) * 100)}%`])} />
        </>
      )}
      {node}
    </figure>
  );
}

/**
 * Stacked columns over time (oldest → newest). columns: [{ label, values: number[], details?: [{label, value}] }],
 * series: names of the values (≤ 3).
 */
export function StackedColumns({ title, series, columns, testId }) {
  const { bind, node } = useTooltip();
  const id = useId();
  const top = Math.max(1, ...columns.map((c) => c.values.reduce((a, b) => a + b, 0)));
  const last = columns.at(-1);
  return (
    <figure className="viz-card viz-card-wide" data-testid={testId} aria-labelledby={id}>
      <figcaption className="viz-title" id={id}>
        {title}
      </figcaption>
      {columns.length === 0 ? (
        <p className="muted qa-small">No finished runs yet.</p>
      ) : (
        <>
          <Legend items={series} />
          <div className="viz-columns">
            <span className="viz-axis-max qa-small muted">{top}</span>
            {columns.map((column) => {
              const sum = column.values.reduce((a, b) => a + b, 0);
              return (
                <div
                  key={column.label}
                  className="viz-column-slot"
                  {...bind([
                    { label: column.label, value: `${sum} tests` },
                    ...series.map((name, i) => ({ label: name, value: String(column.values[i]), color: SERIES[i] })),
                    ...(column.details || []),
                  ])}
                >
                  <div className="viz-column" style={{ height: `${(sum / top) * 100}%` }}>
                    {column.values.map((value, i) =>
                      value > 0 ? <span key={i} className="viz-column-part" style={{ flexGrow: value, background: SERIES[i] }} /> : null
                    )}
                  </div>
                  <span className="viz-column-label qa-small muted">{column.label}</span>
                </div>
              );
            })}
          </div>
          {last && (
            <p className="qa-small muted">
              Latest ({last.label}): {series.map((name, i) => `${last.values[i]} ${name.toLowerCase()}`).join(' · ')}
            </p>
          )}
          <TableView
            caption={title}
            columns={['Run', ...series, ...(columns[0].details || []).map((d) => d.label)]}
            rows={columns.map((c) => [c.label, ...c.values, ...(c.details || []).map((d) => d.value)])}
          />
        </>
      )}
      {node}
    </figure>
  );
}
