// The AI's requirement analysis of a feature (from its latest successful generation run).
import { SCENARIO_TYPE_LABELS } from './qaLabels.js';
import { formatDateTime } from '../../utils/format.js';

const SECTIONS = [
  ['businessRules', 'Business rules'],
  ['validationRules', 'Validation rules'],
  ['apiBehaviour', 'API behaviour'],
  ['uiBehaviour', 'User interface behaviour'],
  ['suggestedEdgeCases', 'Edge cases and risks'],
];

function RequirementAnalysis({ run }) {
  const { analysis, scenarios } = run;
  return (
    <div className="qa-analysis" data-testid="requirement-analysis">
      <p className="qa-analysis-summary">{analysis.summary}</p>
      <p className="muted qa-small">
        AI draft from {formatDateTime(run.finishedAt || run.startedAt)} · {run.model} · prompt {run.promptVersion}. Check it against the requirements.
      </p>

      {analysis.openQuestions.length > 0 && (
        <div className="notice-block notice-block-warn" data-testid="open-questions">
          <p className="notice-block-title">Questions the requirements do not answer</p>
          <ul>
            {analysis.openQuestions.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="qa-analysis-grid">
        {SECTIONS.filter(([key]) => analysis[key].length > 0).map(([key, label]) => (
          <section key={key} className="qa-subsection">
            <h3 className="qa-subheading">{label}</h3>
            <ul className="qa-plain-list">
              {analysis[key].map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </section>
        ))}
      </div>

      {scenarios.length > 0 && (
        <details className="qa-collapsible" data-testid="scenarios">
          <summary>
            {scenarios.length} test scenario{scenarios.length === 1 ? '' : 's'}
          </summary>
          <ul className="qa-plain-list">
            {scenarios.map((scenario) => (
              <li key={scenario.ref}>
                <span className="qa-criterion-id">{scenario.ref}</span> <span className="pill">{SCENARIO_TYPE_LABELS[scenario.type] ?? scenario.type}</span>{' '}
                {scenario.title}
                {scenario.traceTo.length > 0 && <span className="muted"> → {scenario.traceTo.join(', ')}</span>}
                {scenario.requiresReview && <span className="tab-badge tab-badge-warn qa-inline-badge">Needs review</span>}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

export default RequirementAnalysis;
