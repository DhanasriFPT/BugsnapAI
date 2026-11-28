// Loads every capture summary from the backend (GET /api/captures).
import { useCallback, useEffect, useState } from 'react';
import { fetchCaptures } from '../services/api.js';

/**
 * @returns {{ load: { status: 'loading'|'ready'|'error', captures: object[], error: string },
 *             reload: () => void, remove: (id: string) => void }}
 */
export function useCaptures() {
  const [load, setLoad] = useState({ status: 'loading', captures: [], error: '' });
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoad((previous) => ({ ...previous, status: 'loading', error: '' }));

    fetchCaptures(controller.signal)
      .then((captures) => setLoad({ status: 'ready', captures, error: '' }))
      .catch((error) => {
        if (error.name === 'AbortError') return;
        setLoad({ status: 'error', captures: [], error: error.message });
      });

    return () => controller.abort();
  }, [reloadKey]);

  const reload = useCallback(() => setReloadKey((key) => key + 1), []);
  const remove = useCallback(
    (id) => setLoad((previous) => ({ ...previous, captures: previous.captures.filter((c) => c.id !== id) })),
    []
  );

  return { load, reload, remove };
}
