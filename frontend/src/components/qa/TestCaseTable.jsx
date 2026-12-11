// Table of test cases with optional row selection (for bulk approve / regenerate / delete).
import { Link } from 'react-router-dom';
import { SCENARIO_TYPE_LABELS, TEST_TYPE_LABELS, FEASIBILITY_LABELS } from './qaLabels.js';
import { AgentApprovedBadge, CaseStatusBadge, DestructiveBadge, PriorityBadge, ReviewBadge } from './TestCaseBadges.jsx';

/**
 * @param {object[]} props.testCases
 * @param {Set<string>} [props.selected] ids; omit to hide the checkboxes
 * @param {(ids: string[], checked: boolean) => void} [props.onSelect]
 * @param {boolean} [props.showFeature]
 */
function TestCaseTable({ testCases, selected, onSelect, showFeature = true }) {
  const selectable = Boolean(selected && onSelect);
  const allSelected = selectable && testCases.length > 0 && testCases.every((c) => selected.has(c.id));

  return (
    <div className="table-scroll">
      <table className="captures-table qa-table" data-testid="test-case-table">
        <caption className="visually-hidden">Test cases</caption>
        <thead>
          <tr>
            {selectable && (
              <th scope="col" className="qa-select-col">
                <input
                  type="checkbox"
                  aria-label="Select all test cases"
                  checked={allSelected}
                  onChange={(e) => onSelect(testCases.map((c) => c.id), e.target.checked)}
                />
              </th>
            )}
            <th scope="col">Test case</th>
            {showFeature && <th scope="col">Feature</th>}
            <th scope="col">Scenario</th>
            <th scope="col">Priority</th>
            <th scope="col">Type</th>
            <th scope="col">Automation</th>
            <th scope="col">Status</th>
          </tr>
        </thead>
        <tbody>
          {testCases.map((testCase) => (
            <tr key={testCase.id} className={selectable && selected.has(testCase.id) ? 'row-selected' : undefined}>
              {selectable && (
                <td className="qa-select-col">
                  <input
                    type="checkbox"
                    aria-label={`Select ${testCase.caseKey}`}
                    checked={selected.has(testCase.id)}
                    onChange={(e) => onSelect([testCase.id], e.target.checked)}
                  />
                </td>
              )}
              <td>
                <Link to={`/qa-agent/test-cases/${testCase.id}`} className="cell-title">
                  {testCase.title}
                </Link>
                <span className="cell-id">{testCase.caseKey}</span>
                <span className="qa-badges">
                  <ReviewBadge testCase={testCase} />
                  <AgentApprovedBadge testCase={testCase} />
                  <DestructiveBadge testCase={testCase} />
                </span>
              </td>
              {showFeature && (
                <td className="cell-muted">
                  <Link to={`/qa-agent/features/${testCase.feature.id}`}>{testCase.feature.featureKey}</Link>
                </td>
              )}
              <td className="cell-muted">{SCENARIO_TYPE_LABELS[testCase.scenarioType] ?? testCase.scenarioType}</td>
              <td>
                <PriorityBadge priority={testCase.priority} />
              </td>
              <td className="cell-muted">{TEST_TYPE_LABELS[testCase.testType] ?? testCase.testType}</td>
              <td className="cell-muted">{FEASIBILITY_LABELS[testCase.automationFeasibility]}</td>
              <td>
                <CaseStatusBadge status={testCase.status} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default TestCaseTable;
