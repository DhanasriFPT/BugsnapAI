// AI QA Agent → Defect Analysis: every recent test failure across runs, how it was classified and which
// BugSnap bug it belongs to. Analyses and bugs are made on the run page, on request.
import { Link, useSearchParams } from 'react-router-dom';
import { fetchQaFailures } from '../../services/qaAgentApi.js';
import { useApiLoad } from '../../hooks/useApiLoad.js';
import StatCard from '../../components/StatCard.jsx';
import StateMessage from '../../components/StateMessage.jsx';
import { CLASSIFICATION_LABELS, CLASSIFICATION_TONE, RESULT_STATUS_LABELS, outcomeTone } from '../../components/qa/qaLabels.js';
import { formatDateTime } from '../../utils/format.js';

function QaDefectsPage() {
  const [params, setParams] = useSearchParams();
  const classification = params.get('classification') || '';
  const { load, reload } = useApiLoad((signal) => fetchQaFailures(classification, signal), [classification]);
  const data = load.data;
  const value = (pick) => (data ? pick(data.summary) : '—');

  return (
    <div className="qa-page">
      <header className="page-header">
        <h1>Defect Analysis</h1>
        <p className="page-subtitle">
          Every recent test failure, its AI classification (not every failure is a bug) and the BugSnap bug it belongs to. Analyse failures and create bugs from the run page.
        </p>
      </header>

      <section className="stats-grid" aria-label="Failure statistics">
        <StatCard label="Failures" value={value((s) => s.failures)} hint="Latest 200 failed results" icon="alert" tone="draft" testId="qa-def-failures" />
        <StatCard label="Analysed" value={value((s) => s.analysed)} hint="AI failure analyses" icon="search" tone="analyzed" testId="qa-def-analysed" />
        <StatCard label="Product Defects" value={value((s) => s.productDefects)} hint="Classified by the analysis" icon="bug" tone="draft" testId="qa-def-product" />
        <StatCard label="Awaiting a Bug" value={value((s) => s.awaitingBug)} hint="Defect or unknown, no bug yet" icon="edit" tone="pending" testId="qa-def-awaiting" />
      </section>

      <section className="panel" aria-labelledby="qa-failures-heading">
        <div className="panel-header">
          <h2 id="qa-failures-heading">
            Failures {data && <span className="panel-count">{data.failures.length}</span>}
          </h2>
          <select className="select" aria-label="Filter by classification" value={classification} onChange={(e) => setParams(e.target.value ? { classification: e.target.value } : {})}>
            <option value="">All failures</option>
            <option value="not_analysed">Not analysed</option>
            {Object.entries(CLASSIFICATION_LABELS).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </div>
        {load.status === 'loading' && !data && <StateMessage type="loading" title="Loading failures…" />}
        {load.status === 'error' && (
          <StateMessage type="error" title="Could not load failures" action={<button type="button" className="btn btn-secondary" onClick={reload}>Try again</button>}>
            {load.error.message}
          </StateMessage>
        )}
        {data && data.failures.length === 0 && <StateMessage type="empty" title="No failures">No test failure matches.</StateMessage>}
        {data && data.failures.length > 0 && (
          <div className="table-scroll">
            <table className="captures-table qa-table" data-testid="failures-table">
              <thead>
                <tr>
                  <th scope="col">Test case</th>
                  <th scope="col">Run</th>
                  <th scope="col">Result</th>
                  <th scope="col">Failed at</th>
                  <th scope="col">Classification</th>
                  <th scope="col">Bug</th>
                  <th scope="col" className="col-captured">When</th>
                </tr>
              </thead>
              <tbody>
                {data.failures.map((f) => (
                  <tr key={f.resultId}>
                    <td>
                      {f.testCaseId ? <Link to={`/qa-agent/test-cases/${f.testCaseId}`}>{f.caseKey}</Link> : f.caseKey}
                      <div className="cell-muted">{f.title}</div>
                    </td>
                    <td>
                      <Link to={`/qa-agent/runs/${f.runId}`}>{f.runKey}</Link>
                    </td>
                    <td>
                      <span className={`pill ${outcomeTone(f.status)}`}>{RESULT_STATUS_LABELS[f.status]}</span>
                    </td>
                    <td className="cell-muted">
                      {f.failedStep || '—'}
                      {f.error && <div className="qa-small">{f.error}</div>}
                    </td>
                    <td>
                      {f.analysis ? (
                        <>
                          <span className={`pill ${CLASSIFICATION_TONE[f.analysis.classification]}`}>{CLASSIFICATION_LABELS[f.analysis.classification]}</span>
                          <div className="cell-muted qa-small">{f.analysis.confidence} confidence</div>
                        </>
                      ) : (
                        <span className="muted">Not analysed</span>
                      )}
                    </td>
                    <td>{f.defect ? <Link to={`/captures/${f.defect.captureId}`}>{f.defect.linkedExisting ? 'Linked bug' : 'Bug'}</Link> : <span className="muted">—</span>}</td>
                    <td className="cell-muted col-captured">{formatDateTime(f.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

export default QaDefectsPage;
