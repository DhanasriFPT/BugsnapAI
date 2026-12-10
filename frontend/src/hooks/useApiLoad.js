// Loads data once (and again on reload()), cancelling the request when the page closes.
import { useCallback, useEffect, useState } from 'react';

/**
 * @param {(signal: AbortSignal) => Promise<any>} fetcher
 * @param {Array} deps reload when these change
 * @returns {{ load: { status: 'loading'|'ready'|'error', data: any, error: Error|null }, reload: () => void, setData: (data: any) => void }}
 */
export function useApiLoad(fetcher, deps) {
  const [load, setLoad] = useState({ status: 'loading', data: null, error: null });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoad((previous) => ({ ...previous, status: 'loading', error: null }));
    fetcher(controller.signal)
      .then((data) => setLoad({ status: 'ready', data, error: null }))
      .catch((error) => {
        if (error.name !== 'AbortError') setLoad({ status: 'error', data: null, error });
      });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, attempt]);

  const reload = useCallback(() => setAttempt((n) => n + 1), []);
  const setData = useCallback((data) => setLoad({ status: 'ready', data, error: null }), []);
  return { load, reload, setData };
}
