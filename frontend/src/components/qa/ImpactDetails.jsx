// What a change affects, as detected from the repository: facts from the code, not requirements.
import { FILE_STATUS_LABELS } from './qaLabels.js';
import RiskBadge from './RiskBadge.jsx';

const MAX_FILES_SHOWN = 100;
const LIST_PREVIEW = 8;

/** A list of code items; past LIST_PREVIEW items the rest are behind "Show N more". */
function CodeList({ items, testId, render = (item) => <code>{item}</code> }) {
  const first = items.slice(0, LIST_PREVIEW);
  const rest = items.slice(LIST_PREVIEW);
  return (
    <div data-testid={testId}>
      <ul className="qa-plain-list qa-code-list">
        {first.map((item) => (
          <li key={typeof item === 'string' ? item : item.path}>{render(item)}</li>
        ))}
      </ul>
      {rest.length > 0 && (
        <details className="qa-collapsible">
          <summary>Show {rest.length} more</summary>
          <ul className="qa-plain-list qa-code-list">
            {rest.map((item) => (
              <li key={typeof item === 'string' ? item : item.path}>{render(item)}</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function Count({ children }) {
  return <span className="panel-count">{children}</span>;
}

function lines(file) {
  if (file.additions === null && file.deletions === null) return '—';
  return (
    <>
      <span className="qa-added">+{file.additions ?? 0}</span> <span className="qa-deleted">−{file.deletions ?? 0}</span>
    </>
  );
}

/**
 * @param {object} props.impact { changedFiles, impactedModules, relatedApis, uiPages, relatedTests, commits?,
 *                               risk: { level?, estimate?, reasons, setBy? } }
 */
function ImpactDetails({ impact, truncatedTotal }) {
  const changedModules = impact.impactedModules.filter((module) => module.kind === 'changed');
  const dependentModules = impact.impactedModules.filter((module) => module.kind === 'dependent');
  const files = impact.changedFiles.slice(0, MAX_FILES_SHOWN);

  return (
    <div className="qa-impact" data-testid="impact-details">
      {impact.commits?.length > 0 && (
        <section className="details-section">
          <h2>
            Commits <Count>{impact.commits.length}</Count>
          </h2>
          <ul className="qa-plain-list">
            {impact.commits.map((commit) => (
              <li key={commit.sha}>
                <code>{commit.shortSha}</code> {commit.subject}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="details-section">
        <h2>
          Changed files <Count>{truncatedTotal ?? impact.changedFiles.length}</Count>
        </h2>
        {impact.changedFiles.length === 0 ? (
          <p className="muted">No changed files: this feature was entered by hand.</p>
        ) : (
          <div className="table-scroll">
            <table className="captures-table qa-table" data-testid="changed-files">
              <caption className="visually-hidden">Changed files</caption>
              <thead>
                <tr>
                  <th scope="col">File</th>
                  <th scope="col">Change</th>
                  <th scope="col">Lines</th>
                </tr>
              </thead>
              <tbody>
                {files.map((file) => (
                  <tr key={file.path}>
                    <td>
                      <code className="qa-path">{file.path}</code>
                      {file.previousPath && <span className="cell-sub">from {file.previousPath}</span>}
                    </td>
                    <td>{FILE_STATUS_LABELS[file.status] ?? file.status}</td>
                    <td className="qa-nowrap">{lines(file)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {impact.changedFiles.length > MAX_FILES_SHOWN && (
              <p className="muted small">Showing the first {MAX_FILES_SHOWN} of {impact.changedFiles.length} files.</p>
            )}
          </div>
        )}
      </section>

      <section className="details-section">
        <h2>
          Impacted modules <Count>{impact.impactedModules.length}</Count>
        </h2>
        {impact.impactedModules.length === 0 ? (
          <p className="muted">None detected.</p>
        ) : (
          <>
            <ul className="qa-tags" aria-label="Changed modules">
              {changedModules.map((module) => (
                <li key={module.name} className="qa-tag qa-tag-changed">
                  {module.name}
                </li>
              ))}
            </ul>
            {dependentModules.length > 0 && (
              <details className="qa-collapsible">
                <summary>
                  {dependentModules.length} module{dependentModules.length === 1 ? '' : 's'} that use the changed code
                </summary>
                <ul className="qa-tags" aria-label="Dependent modules">
                  {dependentModules.map((module) => (
                    <li key={module.name} className="qa-tag">
                      {module.name}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </>
        )}
      </section>

      <div className="details-columns">
        <section className="details-section">
          <h2>
            Related APIs <Count>{impact.relatedApis.length}</Count>
          </h2>
          {impact.relatedApis.length === 0 ? (
            <p className="muted">No API endpoint uses the changed code.</p>
          ) : (
            <CodeList items={impact.relatedApis} testId="related-apis" />
          )}
          {impact.relatedApis.length > 0 && (
            <p className="muted small">Endpoints whose route or controller imports changed code (possibly affected).</p>
          )}
        </section>

        <section className="details-section">
          <h2>
            Dashboard pages <Count>{impact.uiPages.length}</Count>
          </h2>
          {impact.uiPages.length === 0 ? (
            <p className="muted">No dashboard page uses the changed code.</p>
          ) : (
            <ul className="qa-plain-list qa-code-list">
              {impact.uiPages.map((page) => (
                <li key={page.path}>
                  <code>{page.path}</code> <span className="muted">({page.component})</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <section className="details-section">
        <h2>
          Existing regression tests <Count>{impact.relatedTests.length}</Count>
        </h2>
        {impact.relatedTests.length === 0 ? (
          <p className="muted">No existing test covers the changed code.</p>
        ) : (
          <CodeList items={impact.relatedTests} testId="related-tests" />
        )}
      </section>

      <section className="details-section">
        <h2>Risk</h2>
        <p>
          {impact.risk.level ? <RiskBadge level={impact.risk.level} /> : null}{' '}
          {impact.risk.setBy === 'person' ? (
            <span className="muted">
              Set by a person{impact.risk.estimate ? ` (estimated: ${impact.risk.estimate})` : ''}.
            </span>
          ) : (
            <span className="muted">Estimated from the changed files. You can change it.</span>
          )}
        </p>
        <ul className="qa-plain-list" data-testid="risk-reasons">
          {impact.risk.reasons.map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
      </section>
    </div>
  );
}

export default ImpactDetails;
