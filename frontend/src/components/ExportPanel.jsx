// Step 4 of the bug workflow: download an approved report as PDF or JSON (bug details page).
// The backend builds both files from one sanitized document, so they always match.
import { useRef, useState } from 'react';
import { downloadReportExport } from '../services/api.js';
import StateMessage from './StateMessage.jsx';
import Icon from './Icon.jsx';

function formatSize(bytes) {
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`;
}

function ExportPanel({ captureId, report, analysisStatus }) {
  const [includeScreenshot, setIncludeScreenshot] = useState(false);
  const [state, setState] = useState({ busy: '', done: null, error: '' });
  const busyRef = useRef(false);

  if (analysisStatus === 'loading') return <StateMessage type="loading" title="Loading report…" />;

  if (!report || report.status !== 'approved') {
    return (
      <StateMessage type="info" title="Approve the report to export it">
        Only QA-approved reports can be exported.
      </StateMessage>
    );
  }


  async function download(format) {
    if (busyRef.current) return;
    busyRef.current = true;
    setState({ busy: format, done: null, error: '' });
    try {
      const result = await downloadReportExport(captureId, format, { includeScreenshot });
      setState({ busy: '', done: { ...result, format }, error: '' });
    } catch (error) {
      setState({ busy: '', done: null, error: error.message });
    } finally {
      busyRef.current = false;
    }
  }

  return (
    <div className="export">

      <section className="export-options" aria-labelledby="download-heading">
        <h3 id="download-heading">Download the approved report</h3>

        <div className="export-option">
          <span className="export-icon export-icon-pdf" aria-hidden="true">
            <Icon name="file" size={22} />
          </span>
          <div className="export-option-body">
            <p className="export-option-title">PDF report</p>
            <p className="muted small">Readable summary for sharing or printing, with the environment and JavaScript errors.</p>
            <label className="checkbox">
              <input type="checkbox" checked={includeScreenshot} onChange={(event) => setIncludeScreenshot(event.target.checked)} />
              Include screenshot
            </label>
            {includeScreenshot && (
              <p className="notice notice-warn small">
                <Icon name="alert" size={14} /> Screenshots are images and are not redacted. Check it shows no personal data.
              </p>
            )}
          </div>
          <button type="button" className="btn btn-primary" onClick={() => download('pdf')} disabled={Boolean(state.busy)}>
            <Icon name="download" size={16} /> {state.busy === 'pdf' ? 'Preparing…' : 'Export PDF'}
          </button>
        </div>

        <div className="export-option">
          <span className="export-icon export-icon-json" aria-hidden="true">
            <Icon name="code" size={22} />
          </span>
          <div className="export-option-body">
            <p className="export-option-title">JSON</p>
            <p className="muted small">Structured data for other tools: the report, evidence, traceability and what was redacted.</p>
          </div>
          <button type="button" className="btn btn-primary" onClick={() => download('json')} disabled={Boolean(state.busy)}>
            <Icon name="download" size={16} /> {state.busy === 'json' ? 'Preparing…' : 'Export JSON'}
          </button>
        </div>

        {state.done && (
          <p className="notice notice-success" role="status" data-testid="download-confirmation">
            <Icon name="check" size={14} /> Downloaded <strong>{state.done.fileName}</strong> ({formatSize(state.done.sizeBytes)}). Check
            your browser&apos;s downloads.
          </p>
        )}
        {state.error && (
          <p className="notice notice-error" role="alert">
            {state.error}
          </p>
        )}

        <p className="muted small export-sanitized">
          <Icon name="lock" size={14} /> Exports are sanitized: passwords, tokens, API keys, email addresses and card numbers are
          replaced with [REDACTED] labels. Internal file names and the full user agent are left out. The JSON file lists how
          many values were redacted.
        </p>
      </section>
    </div>
  );
}

export default ExportPanel;
