// Screen 7 state: the editable copy of the newest report, plus save / approve / reopen.
//
// Lives in BugDetailsPage (not in the editor component), so unsaved edits survive
// switching between the Evidence / AI Analysis / Report / Export tabs.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { approveReport, reopenReport, saveReport } from '../services/api.js';
import { checkApprovalReadiness, checkSaveProblems, formFromReport } from '../constants/reportRules.js';

const EMPTY_ACTION = { busy: '', error: null, notice: '' };

// "observedEvidence[2].fact" → keeps the server's field names as error keys.
function serverFieldErrors(error) {
  return Object.fromEntries((error.details || []).map((detail) => [detail.field, detail.message]));
}

/**
 * @param {{ report: object | null, replaceReport: (r: object) => void }} analysis
 * @param {(status: string) => void} onCaptureStatus - keeps the page header's capture status in sync
 */
export function useReportEditor(captureId, analysis, onCaptureStatus) {
  const { report, replaceReport } = analysis;
  const [form, setForm] = useState(() => (report ? formFromReport(report) : null));
  const [fieldErrors, setFieldErrors] = useState({});
  const [action, setAction] = useState(EMPTY_ACTION);
  const busyRef = useRef(false);

  // A different report or a new revision (loaded, re-analyzed, saved, approved): start from it.
  const reportKey = report ? `${report.id}:${report.revision}` : '';
  const baseline = useMemo(() => (report ? JSON.stringify(formFromReport(report)) : ''), [reportKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    setForm(report ? formFromReport(report) : null);
    setFieldErrors({});
  }, [reportKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const dirty = Boolean(form) && JSON.stringify(form) !== baseline;

  // Warn before closing or reloading the tab with unsaved edits.
  useEffect(() => {
    if (!dirty) return undefined;
    const warn = (event) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const update = useCallback((changes) => {
    setForm((previous) => ({ ...previous, ...changes }));
    setAction((previous) => (previous.notice ? { ...previous, notice: '' } : previous));
  }, []);

  const discard = useCallback(() => {
    if (report) setForm(formFromReport(report));
    setFieldErrors({});
    setAction(EMPTY_ACTION);
  }, [report]);

  async function run(kind, work, notice) {
    if (busyRef.current) return false; // ignore double clicks
    busyRef.current = true;
    setAction({ busy: kind, error: null, notice: '' });
    try {
      const updated = await work();
      replaceReport(updated);
      setAction({ busy: '', error: null, notice });
      return true;
    } catch (error) {
      if (error.status === 400 || error.status === 422) setFieldErrors(serverFieldErrors(error));
      setAction({ busy: '', error, notice: '' });
      return false;
    } finally {
      busyRef.current = false;
    }
  }

  const save = () => {
    const problems = checkSaveProblems(form);
    setFieldErrors(problems);
    if (Object.keys(problems).length > 0) {
      setAction({ busy: '', error: { message: 'Fix the highlighted fields, then save again.' }, notice: '' });
      return Promise.resolve(false);
    }
    return run('save', () => saveReport(captureId, { revision: report.revision, report: form }), 'Changes saved. The report is now Reviewed.');
  };

  const approve = async () => {
    const ok = await run('approve', () => approveReport(captureId, report.revision), 'Report approved. It is now read-only and ready to export.');
    if (ok) onCaptureStatus('approved');
    return ok;
  };

  const reopen = async () => {
    const ok = await run('reopen', () => reopenReport(captureId, report.revision), 'Report reopened for editing.');
    if (ok) onCaptureStatus('analyzed');
    return ok;
  };

  const readiness = form ? checkApprovalReadiness(form) : [];
  const missing = readiness.filter((item) => !item.ok);
  let approveBlocker = '';
  if (dirty) approveBlocker = 'Save your changes before approving.';
  else if (report?.status === 'draft') approveBlocker = 'Review and save the AI draft before approving.';
  else if (missing.length > 0) approveBlocker = 'Complete the checklist before approving.';

  return {
    form,
    update,
    dirty,
    discard,
    fieldErrors,
    action,
    save,
    approve,
    reopen,
    readiness,
    approveBlocker,
    clearMessage: () => setAction(EMPTY_ACTION),
  };
}
