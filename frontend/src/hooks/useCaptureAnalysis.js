// Loads a capture's latest AI report and runs new analyses.
import { useCallback, useEffect, useRef, useState } from 'react';
import { analyzeCapture, fetchLatestReport } from '../services/api.js';

/**
 * @returns {{
 *   status: 'loading' | 'load-error' | 'none' | 'ready' | 'analyzing' | 'error',
 *   report: object | null,
 *   error: import('../services/api.js').ApiError | null,
 *   analyze: () => Promise<boolean>,
 *   reload: () => void,
 *   replaceReport: (report: object) => void,
 * }}
 */
export function useCaptureAnalysis(captureId) {
  const [state, setState] = useState({ status: 'loading', report: null, error: null });
  const [reloadKey, setReloadKey] = useState(0);
  const running = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    setState({ status: 'loading', report: null, error: null });
    fetchLatestReport(captureId, controller.signal)
      .then((report) => setState({ status: report ? 'ready' : 'none', report, error: null }))
      .catch((error) => {
        if (error.name === 'AbortError') return;
        // Loading the existing report failed (not an analysis failure).
        setState({ status: 'load-error', report: null, error });
      });
    return () => controller.abort();
  }, [captureId, reloadKey]);

  const analyze = useCallback(async () => {
    if (running.current) return false; // ignore double clicks
    running.current = true;
    setState((previous) => ({ ...previous, status: 'analyzing', error: null }));
    try {
      const report = await analyzeCapture(captureId);
      setState({ status: 'ready', report, error: null });
      return true;
    } catch (error) {
      // Keep showing the previous report (if any) under the error message.
      setState((previous) => ({ status: 'error', report: previous.report, error }));
      return false;
    } finally {
      running.current = false;
    }
  }, [captureId]);

  const reload = useCallback(() => setReloadKey((key) => key + 1), []);

  // After the report was saved, approved or reopened elsewhere on the page.
  const replaceReport = useCallback((report) => setState({ status: 'ready', report, error: null }), []);

  return { ...state, analyze, reload, replaceReport };
}
