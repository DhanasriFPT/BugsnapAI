// Current build vs previous build: what changed between two runs of the same test cases.
import { Link } from 'react-router-dom';

const pct = (value) => (value === null || value === undefined ? 'N/A' : `${value}%`);
const change = (value) => (value === null || value === undefined ? 'N/A' : `${value > 0 ? '+' : ''}${value} pts`);
const buildLabel = (build) => (build?.commitSha ? `${build.version ? `v${build.version} · ` : ''}${build.commitSha.slice(0, 7)}` : 'build not recorded');

function CaseList({ title, items, testId, empty = 'None.' }) {
  return (
    <div className="qa-compare-block" data-testid={testId}>
      <h3 className="qa-subtitle">
        {title} <span className="panel-count">{items.length}</span>
      </h3>
      {items.length === 0 ? (
        <p className="muted qa-small">{empty}</p>
      ) : (
        <ul className="qa-evidence-list">
          {items.map((item) => (
            <li key={item.caseKey || item.captureId}>
              {item.testCaseId ? <Link to={`/qa-agent/test-cases/${item.testCaseId}`}>{item.caseKey}</Link> : item.caseKey || ''}
              {item.title && `: ${item.title}`}
              {item.failureReason && <span className="muted qa-small"> — {item.failureReason}</span>}
              {item.from !== undefined && <span className="muted qa-small"> (version {item.from} → {item.to})</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default function RunComparison({ comparison }) {
  const { current, previous, coverage } = comparison;
  return (
    <div className="qa-comparison" data-testid="run-comparison">
      <p>
        <Link to={`/qa-agent/runs/${current.runId}`}>{current.executionId}</Link> ({buildLabel(current.build)}) compared with{' '}
        <Link to={`/qa-agent/runs/${previous.runId}`}>{previous.executionId}</Link> ({buildLabel(previous.build)})
        {comparison.sameBuild && <span className="muted"> — same commit</span>}.
      </p>
      <div className="table-scroll">
        <table className="qa-table" data-testid="comparison-metrics">
          <caption className="visually-hidden">Coverage change</caption>
          <thead>
            <tr>
              <th scope="col">Measure</th>
              <th scope="col">{previous.executionId}</th>
              <th scope="col">{current.executionId}</th>
              <th scope="col">Change</th>
            </tr>
          </thead>
          <tbody>
            {[
              ['Pass %', 'pass'],
              ['Execution coverage', 'execution'],
              ['Requirement coverage', 'requirements'],
              ['Automation coverage', 'automation'],
            ].map(([label, key]) => (
              <tr key={key}>
                <th scope="row">{label}</th>
                <td>{pct(coverage.previous[key])}</td>
                <td>{pct(coverage.current[key])}</td>
                <td>{change(coverage.change[key])}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="qa-compare-grid">
        <CaseList title="Newly failing" items={comparison.newlyFailing} testId="compare-newly-failing" />
        <CaseList title="Possible regressions" items={comparison.regressions} testId="compare-regressions" empty="None: no test case of the same version went from passing to failing." />
        <CaseList title="Fixed (failing → passing)" items={comparison.fixed} testId="compare-fixed" />
        <CaseList title="Persistent failures" items={comparison.persistent} testId="compare-persistent" />
        <CaseList
          title="New bugs"
          items={comparison.newDefects.map((d) => ({ captureId: d.captureId, caseKey: d.caseKeys?.join(', ') || '', title: d.title }))}
          testId="compare-new-defects"
        />
        <CaseList title="Test cases changed between runs" items={comparison.changedTests} testId="compare-changed" />
        <CaseList title="Added to the run" items={comparison.added} testId="compare-added" />
        <CaseList title="Not in this run any more" items={comparison.removed} testId="compare-removed" />
      </div>
    </div>
  );
}
