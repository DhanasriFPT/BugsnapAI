// Bug details: ONE page for the whole workflow of a bug.
//   Header       title, status, severity, the four workflow steps
//   Main column  2 Generate AI Report  (no report yet)
//                2-3 AI analysis notes + the editable report, Save, Approve Report
//                4 Export (PDF/JSON) and Create FlowPilot Bug (approved reports only)
//                Module and reproduction attempts (feed Quality Analytics)
//   Side column  the evidence, always visible: screenshot, captured page and browser
//                details, what QA entered, JavaScript errors.
// Only the actions that fit the bug's status are shown. Everything comes from the backend API.
// Old tab addresses (/captures/:id/analysis, /report, /export, /flowpilot, /jira) open this
// page at the matching section (see LegacyBugSection in App.jsx).
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { useCaptureAnalysis } from '../hooks/useCaptureAnalysis.js';
import { useReportEditor } from '../hooks/useReportEditor.js';
import { AiNotes, GenerateReportCard } from '../components/AiAnalysisPanel.jsx';
import ReportEditor from '../components/ReportEditor.jsx';
import ExportPanel from '../components/ExportPanel.jsx';
import JiraPanel from '../components/JiraPanel.jsx';
import FlowPilotPanel from '../components/FlowPilotPanel.jsx';
import WorkflowSteps from '../components/WorkflowSteps.jsx';
import { SeverityBadge } from '../components/CaptureList.jsx';
import { JIRA_ENABLED } from '../constants/features.js';
import { bugStatusOf } from '../constants/statuses.js';
import { fetchCapture, toApiUrl } from '../services/api.js';
import { describeLanguage, formatDateTime, hostnameOf, plural } from '../utils/format.js';
import StatusBadge from '../components/StatusBadge.jsx';
import StateMessage from '../components/StateMessage.jsx';
import Icon from '../components/Icon.jsx';
import ScreenRecording from '../components/ScreenRecording.jsx';
import BugTriagePanel from '../components/BugTriagePanel.jsx';

const BACK_LINKS = { '/': 'Dashboard', '/bugs': 'All Bugs', '/approved': 'Approved Reports' };

function describeErrorStatus(jsErrors) {
  if (!jsErrors?.included) return 'JavaScript errors were not included in this capture.';
  if (jsErrors.status === 'unavailable') return jsErrors.note || 'JavaScript errors could not be collected.';
  if (jsErrors.items.length === 0) return 'No JavaScript errors were detected on the page.';
  const dropped = jsErrors.droppedCount > 0 ? ` ${jsErrors.droppedCount} more were not kept.` : '';
  return `${plural(jsErrors.items.length, 'JavaScript error')} collected.${dropped}`;
}

const sizeText = (size) => (size ? `${size.width} × ${size.height} px` : '');

function InfoRow({ label, children }) {
  if (!children) return null;
  return (
    <div className="info-row">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function JsErrorList({ items }) {
  return (
    <ul className="js-error-list">
      {items.map((item, index) => (
        <li key={index} className="js-error">
          <span className="js-error-type">{item.type === 'unhandledrejection' ? 'Unhandled rejection' : 'Error'}</span>
          <p className="js-error-message">{item.message}</p>
          <p className="js-error-meta">
            {[item.source && `${item.source}:${item.line}:${item.column}`, item.timestamp && formatDateTime(item.timestamp)]
              .filter(Boolean)
              .join(' · ')}
          </p>
          {item.stack && (
            <details>
              <summary>Stack trace</summary>
              <pre>{item.stack}</pre>
            </details>
          )}
        </li>
      ))}
    </ul>
  );
}

/** The captured evidence (never changed by the AI or the review). */
function EvidencePanel({ capture }) {
  const [screenshotFailed, setScreenshotFailed] = useState(false);
  const env = capture.environment || {};
  const screenshotUrl = toApiUrl(capture.screenshot.url);
  const errorCount = capture.jsErrors?.included ? capture.jsErrors.items?.length || 0 : 0;

  return (
    <aside className="bug-evidence" aria-labelledby="evidence-heading">
      <h2 id="evidence-heading" className="bug-section-title">
        Evidence
      </h2>

      <section className="evidence-block" aria-labelledby="screenshot-heading">
        <h3 id="screenshot-heading">Screenshot</h3>
        {screenshotFailed ? (
          <p className="notice notice-error" role="alert">
            The screenshot could not be loaded from the backend.
          </p>
        ) : (
          <a href={screenshotUrl} target="_blank" rel="noopener noreferrer" className="screenshot-frame">
            <img
              src={screenshotUrl}
              alt={`Screenshot of ${capture.page.title || capture.page.url}`}
              onError={() => setScreenshotFailed(true)}
            />
            <span className="screenshot-open">
              <Icon name="external" size={14} /> Open full size
            </span>
          </a>
        )}
      </section>

      <ScreenRecording captureId={capture.id} recording={capture.recording} />

      <section className="evidence-block" aria-labelledby="info-heading">
        <h3 id="info-heading">Captured automatically</h3>
        <dl className="info-list">
          <InfoRow label="Website URL">
            <a href={capture.page.url} target="_blank" rel="noopener noreferrer" className="break-all">
              {capture.page.url}
            </a>
          </InfoRow>
          <InfoRow label="Page title">{capture.page.title}</InfoRow>
          <InfoRow label="Captured at">{formatDateTime(capture.capturedAt)}</InfoRow>
          <InfoRow label="Browser">{[env.browserName, env.browserVersion].filter(Boolean).join(' ')}</InfoRow>
          <InfoRow label="Operating system">{[env.os, env.osVersion].filter(Boolean).join(' ')}</InfoRow>
          <InfoRow label="Viewport">{sizeText(env.viewport)}</InfoRow>
          <InfoRow label="Screen resolution">{env.screen ? `${sizeText(env.screen)} @${env.devicePixelRatio ?? 1}x` : ''}</InfoRow>
          <InfoRow label="Language">{describeLanguage(env.language)}</InfoRow>
          <InfoRow label="Timezone">{env.timezone}</InfoRow>
          <InfoRow label="Saved at">{formatDateTime(capture.createdAt)}</InfoRow>
          <InfoRow label="Capture ID">
            <code className="break-all" data-testid="capture-id">
              {capture.id}
            </code>
          </InfoRow>
        </dl>
      </section>

      <section className="evidence-block" aria-labelledby="entered-heading">
        <h3 id="entered-heading">Entered by QA</h3>
        <dl className="entered-list">
          <dt id="description-heading">Description</dt>
          <dd className="pre-wrap">{capture.description}</dd>
          <dt id="expected-heading">Expected result</dt>
          <dd className={`pre-wrap${capture.expectedResult ? '' : ' muted'}`}>{capture.expectedResult || 'Not provided'}</dd>
          <dt id="actual-heading">Actual result</dt>
          <dd className={`pre-wrap${capture.actualResult ? '' : ' muted'}`}>{capture.actualResult || 'Not provided'}</dd>
        </dl>
      </section>

      <section className="evidence-block" aria-labelledby="errors-heading">
        <h3 id="errors-heading">JavaScript errors</h3>
        <p className="small">{describeErrorStatus(capture.jsErrors)}</p>
        {errorCount > 0 && (
          <details className="js-errors-details">
            <summary>Show {plural(errorCount, 'error')}</summary>
            <JsErrorList items={capture.jsErrors.items} />
          </details>
        )}
      </section>
    </aside>
  );
}

function BugDetailsPage() {
  const { id } = useParams();
  const location = useLocation();
  const analysis = useCaptureAnalysis(id);
  const [load, setLoad] = useState({ status: 'loading', capture: null, error: '' });
  const [reloadKey, setReloadKey] = useState(0);

  // Approving / reopening the report also changes the capture's status.
  const setCaptureStatus = useCallback(
    (status) => setLoad((previous) => (previous.capture ? { ...previous, capture: { ...previous.capture, status } } : previous)),
    []
  );
  const editor = useReportEditor(id, analysis, setCaptureStatus);

  useEffect(() => {
    const controller = new AbortController();
    setLoad({ status: 'loading', capture: null, error: '' });

    fetchCapture(id, controller.signal)
      .then((capture) => setLoad({ status: 'ready', capture, error: '' }))
      .catch((error) => {
        if (error.name === 'AbortError') return;
        const notFound = error.status === 404 || error.status === 400;
        setLoad({ status: notFound ? 'not-found' : 'error', capture: null, error: error.message });
      });

    return () => controller.abort();
  }, [id, reloadKey]);

  // Opened at a section (#report, #export, #flowpilot): scroll there once the page has loaded.
  // (Wait for the report form too: it fills in a moment after the report arrives and moves what is below it.)
  const ready = load.status === 'ready' && analysis.status !== 'loading' && (!analysis.report || Boolean(editor.form));
  const scrolledTo = useRef('');
  useEffect(() => {
    const target = location.hash.slice(1);
    if (!ready || !target || scrolledTo.current === `${id}#${target}`) return;
    const element = document.getElementById(target);
    if (element) {
      scrolledTo.current = `${id}#${target}`;
      element.scrollIntoView({ block: 'start' });
    }
  }, [ready, location.hash, id, analysis.report]);

  // The list this bug was opened from. Remembered, because jumping within the page (#export)
  // is a plain browser navigation that does not carry the router state.
  const openedFrom = useRef({ id: null, from: null });
  if (location.state?.from in BACK_LINKS) openedFrom.current = { id, from: location.state.from };
  const from = openedFrom.current.id === id ? openedFrom.current.from : '/bugs';
  const backLink = (
    <Link to={from} className="back-link">
      <Icon name="arrowLeft" size={16} />
      Back to {BACK_LINKS[from]}
    </Link>
  );

  if (load.status === 'loading') {
    return (
      <div className="details">
        {backLink}
        <StateMessage type="loading" title="Loading bug details…" />
      </div>
    );
  }

  if (load.status === 'not-found') {
    return (
      <div className="details">
        {backLink}
        <StateMessage type="info" title="Bug not found">
          This bug does not exist or has been deleted.
        </StateMessage>
      </div>
    );
  }

  if (load.status === 'error') {
    return (
      <div className="details">
        {backLink}
        <StateMessage
          type="error"
          title="Could not load this bug"
          action={
            <button type="button" className="btn btn-secondary" onClick={() => setReloadKey((k) => k + 1)}>
              Try again
            </button>
          }
        >
          {load.error}
        </StateMessage>
      </div>
    );
  }

  const { capture } = load;
  const report = analysis.report;
  const bugStatus = bugStatusOf({ status: capture.status, report });
  const approved = report?.status === 'approved';
  // Changes when the report is created, approved, reopened or edited (the FlowPilot/Jira sections reload).
  const reportKey = `${report?.id}:${report?.status}:${report?.revision}`;

  // A successful analysis turns the capture into "analyzed" (also on the backend).
  async function analyzeAndMark() {
    if (await analysis.analyze()) setCaptureStatus('analyzed');
  }
  const analysisWithMark = { ...analysis, analyze: analyzeAndMark };

  function renderReportColumn() {
    if (analysis.status === 'loading') return <StateMessage type="loading" title="Loading report…" />;
    if (analysis.status === 'load-error') {
      return (
        <StateMessage
          type="error"
          title="Could not load the report"
          action={
            <button type="button" className="btn btn-secondary" onClick={analysis.reload}>
              Try again
            </button>
          }
        >
          {analysis.error?.message}
        </StateMessage>
      );
    }

    if (!report) {
      return (
        <section id="report" className="bug-section" aria-labelledby="generate-heading">
          <h2 id="generate-heading" className="bug-section-title">
            Generate AI Report
          </h2>
          <GenerateReportCard analysis={analysisWithMark} />
        </section>
      );
    }

    return (
      <>
        <section id="report" className="bug-section" aria-labelledby="report-editor-heading">
          <AiNotes analysis={analysisWithMark} editorDirty={editor.dirty} />
          <ReportEditor report={report} editor={editor} analysisStatus={analysis.status} />
        </section>

        <section id="export" className="bug-section" aria-labelledby="export-heading">
          <h2 id="export-heading" className="bug-section-title">
            Export or Create FlowPilot Bug
          </h2>
          {approved ? (
            <>
              <ExportPanel captureId={id} report={report} analysisStatus={analysis.status} />
              <div id="flowpilot" className="bug-subsection">
                <FlowPilotPanel captureId={id} reportKey={reportKey} />
              </div>
              {JIRA_ENABLED && (
                <div id="jira" className="bug-subsection">
                  <JiraPanel captureId={id} reportKey={reportKey} />
                </div>
              )}
            </>
          ) : (
            <>
              <p className="locked-note" data-testid="step4-locked">
                <Icon name="lock" size={16} /> Approve the report to download it as PDF or JSON or to create a FlowPilot Bug.
              </p>
              {/* A FlowPilot Bug created before the report was reopened stays visible. */}
              <div id="flowpilot" className="bug-subsection">
                <FlowPilotPanel captureId={id} reportKey={reportKey} onlyIfCreated />
              </div>
            </>
          )}
        </section>
      </>
    );
  }

  return (
    <div className="details bug-page">
      {backLink}

      <header className="bug-header">
        <div className="bug-header-meta">
          <StatusBadge status={bugStatus} />
          {report?.severity && (
            <span className="bug-header-severity">
              Severity <SeverityBadge severity={report.severity} />
            </span>
          )}
          {editor.dirty && <span className="tab-badge tab-badge-warn">Unsaved changes</span>}
        </div>
        <h1 className="details-title">{capture.title}</h1>
        <p className="details-reported">
          Captured <time dateTime={capture.capturedAt}>{formatDateTime(capture.capturedAt)}</time> on{' '}
          {hostnameOf(capture.page.url)}
        </p>
        <WorkflowSteps bugStatus={bugStatus} />
      </header>

      <div className="bug-layout">
        <div className="bug-main">
          {renderReportColumn()}
          {/* Quality Analytics data: module and reproduction attempts. */}
          <BugTriagePanel
            capture={capture}
            onModuleSaved={(module) => setLoad((previous) => ({ ...previous, capture: { ...previous.capture, module } }))}
          />
        </div>
        <EvidencePanel capture={capture} />
      </div>
    </div>
  );
}

export default BugDetailsPage;
