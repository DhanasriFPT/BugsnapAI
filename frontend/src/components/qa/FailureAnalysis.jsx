// Phase 4: for one failed result — the evidence the browser recorded, the AI failure analysis
// (on request) and creating a BugSnap bug from the failure (on request).
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { analyzeQaFailure, createQaDefect } from '../../services/qaAgentApi.js';
import { BUG_CLASSIFICATIONS, CLASSIFICATION_LABELS, CLASSIFICATION_TONE, EVIDENCE_SOURCE_LABELS } from './qaLabels.js';
import { formatDateTime } from '../../utils/format.js';

const describeError = (error) =>
  `${error.message}${error.details?.length ? ` ${error.details.map((d) => `${d.field}: ${d.message}`).join(' ')}` : ''}`;

export function RecordedEvidence({ result }) {
  const hasAny = result.pageUrl || result.consoleErrors.length > 0 || result.failedRequests.length > 0;
  if (!hasAny) return null;
  return (
    <div className="qa-evidence" data-testid="result-evidence">
      <h3 className="qa-subtitle">Recorded by the browser</h3>
      <dl className="meta-list">
        {result.pageUrl && (
          <>
            <dt>Page</dt>
            <dd>
              <code>{result.pageUrl}</code>
              {result.pageTitle && ` (${result.pageTitle})`}
            </dd>
          </>
        )}
        <dt>Browser errors</dt>
        <dd>
          {result.consoleErrors.length === 0 ? (
            'None'
          ) : (
            <ul className="qa-evidence-list" data-testid="console-errors">
              {result.consoleErrors.map((item, i) => (
                <li key={i}>
                  <span className="muted">[{item.type}]</span> {item.message}
                </li>
              ))}
            </ul>
          )}
        </dd>
        <dt>Failed requests</dt>
        <dd>
          {result.failedRequests.length === 0 ? (
            'None'
          ) : (
            <ul className="qa-evidence-list" data-testid="failed-requests">
              {result.failedRequests.map((item, i) => (
                <li key={i}>
                  <code>
                    {item.method} {item.url}
                  </code>{' '}
                  → {item.status || item.failure || 'failed'}
                </li>
              ))}
            </ul>
          )}
        </dd>
      </dl>
    </div>
  );
}

function AnalysisView({ analysis }) {
  return (
    <div className="qa-analysis" data-testid="failure-analysis">
      <div className="qa-analysis-head">
        <span className={`pill ${CLASSIFICATION_TONE[analysis.classification]}`} data-testid="analysis-classification">
          {CLASSIFICATION_LABELS[analysis.classification]}
        </span>
        <span className={`pill pill-confidence-${analysis.confidence}`}>{analysis.confidence} confidence</span>
        <span className="muted qa-small">
          AI analysis · {analysis.model} · {formatDateTime(analysis.createdAt)}
        </span>
      </div>
      <p className="qa-analysis-summary">{analysis.summary}</p>
      {analysis.signals.length > 0 && (
        <>
          <h4 className="qa-subtitle">Signals found by BugSnap</h4>
          <ul className="qa-evidence-list" data-testid="analysis-signals">
            {analysis.signals.map((signal) => (
              <li key={signal.code}>
                {signal.text} <span className="muted qa-small">(points to: {CLASSIFICATION_LABELS[signal.suggests]})</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {analysis.evidence.length > 0 && (
        <>
          <h4 className="qa-subtitle">Evidence</h4>
          <ul className="qa-evidence-list">
            {analysis.evidence.map((item, i) => (
              <li key={i}>
                <span className="muted">[{EVIDENCE_SOURCE_LABELS[item.source]}]</span> {item.fact}
              </li>
            ))}
          </ul>
        </>
      )}
      {analysis.causes.length > 0 && (
        <>
          <h4 className="qa-subtitle">Possible causes</h4>
          <ul className="qa-evidence-list">
            {analysis.causes.map((cause, i) => (
              <li key={i}>
                {cause.hypothesis}
                {cause.basedOn && <span className="muted"> — based on: {cause.basedOn}</span>}
              </li>
            ))}
          </ul>
        </>
      )}
      <h4 className="qa-subtitle">Recommended next step</h4>
      <p data-testid="analysis-recommendation">{analysis.recommendation}</p>
      <p className="muted qa-small">The AI can be wrong: check the evidence before acting on it.</p>
    </div>
  );
}

function DefectLink({ defect }) {
  return (
    <p className="notice notice-success" data-testid="result-defect">
      {defect.linkedExisting ? 'Same failure as an existing bug: linked to ' : 'BugSnap bug created: '}
      <Link to={`/captures/${defect.captureId}`}>open the bug</Link>
      {defect.captureStatus && <span className="muted"> ({defect.captureStatus.toLowerCase()})</span>}. Review it, then analyse, approve and export it as usual.
    </p>
  );
}

/** Analysis and defect actions for one failed result. `onChange(result)` updates the run page. */
export default function FailureAnalysis({ runId, result, onChange }) {
  const [analysing, setAnalysing] = useState({ busy: false, error: '' });
  const [defect, setDefect] = useState({ busy: false, error: '', confirm: false });
  const { analysis } = result;
  const needsOverride = analysis && !BUG_CLASSIFICATIONS.includes(analysis.classification);

  async function analyse() {
    setAnalysing({ busy: true, error: '' });
    try {
      const saved = await analyzeQaFailure(runId, result.id);
      onChange({ ...result, analysis: saved });
      setAnalysing({ busy: false, error: '' });
    } catch (error) {
      setAnalysing({ busy: false, error: describeError(error) });
    }
  }

  async function createBug(override) {
    setDefect({ busy: true, error: '', confirm: false });
    try {
      const outcome = await createQaDefect(runId, result.id, { override });
      onChange({ ...result, defect: outcome.defect });
      setDefect({ busy: false, error: '', confirm: false });
    } catch (error) {
      if (error.code === 'NOT_A_PRODUCT_DEFECT') setDefect({ busy: false, error: '', confirm: true });
      else setDefect({ busy: false, error: describeError(error), confirm: false });
    }
  }

  return (
    <div className="qa-failure" data-testid="failure-actions">
      {analysis && <AnalysisView analysis={analysis} />}
      {result.defect && <DefectLink defect={result.defect} />}
      <div className="qa-failure-actions">
        <button type="button" className="btn btn-small btn-secondary" onClick={analyse} disabled={analysing.busy}>
          {analysing.busy ? 'Analysing…' : analysis ? 'Analyse again' : 'Analyse failure'}
        </button>
        {!result.defect && result.testCaseId && (
          <button
            type="button"
            className="btn btn-small btn-primary"
            onClick={() => (needsOverride ? setDefect({ busy: false, error: '', confirm: true }) : createBug(false))}
            disabled={defect.busy}
          >
            {defect.busy ? 'Creating bug…' : 'Create BugSnap bug'}
          </button>
        )}
      </div>
      {analysing.busy && <p className="muted qa-small" role="status">The AI is reading the evidence of this failure…</p>}
      {analysing.error && <p className="notice notice-error" role="alert">{analysing.error}</p>}
      {defect.error && <p className="notice notice-error" role="alert">{defect.error}</p>}
      {defect.confirm && (
        <div className="notice-block notice-block-warn qa-confirm" role="alertdialog" aria-label="Confirm bug" data-testid="defect-confirm">
          <p>
            The analysis classified this failure as <strong>{CLASSIFICATION_LABELS[analysis?.classification] || 'not a product defect'}</strong>, so it may
            not be a bug in the application. Create a bug anyway?
          </p>
          <div className="qa-failure-actions">
            <button type="button" className="btn btn-small btn-primary" onClick={() => createBug(true)} disabled={defect.busy}>
              Create bug anyway
            </button>
            <button type="button" className="btn btn-small btn-secondary" onClick={() => setDefect({ busy: false, error: '', confirm: false })}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
