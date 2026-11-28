// Real capture counts for the sidebar badges (from GET /api/captures).
// Re-read when the page changes and whenever a capture changes status
// (the API client announces deletes, analyses, approvals and reopens).
// While loading, or if the backend can't be reached, there are no counts: no badge is shown.
import { useEffect, useState } from 'react';
import { CAPTURES_CHANGED_EVENT, fetchCaptures } from '../services/api.js';
import { countBugs } from '../constants/statuses.js';

export function useCaptureCounts(pathname) {
  const [counts, setCounts] = useState(null);
  const [changeKey, setChangeKey] = useState(0);

  useEffect(() => {
    const onChange = () => setChangeKey((key) => key + 1);
    window.addEventListener(CAPTURES_CHANGED_EVENT, onChange);
    return () => window.removeEventListener(CAPTURES_CHANGED_EVENT, onChange);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetchCaptures(controller.signal)
      .then((captures) => setCounts(countBugs(captures)))
      .catch((error) => {
        if (error.name !== 'AbortError') setCounts(null);
      });
    return () => controller.abort();
  }, [pathname, changeKey]);

  return counts;
}
