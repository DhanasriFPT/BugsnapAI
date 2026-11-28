// Shows whether the backend and its database are reachable (/api/health).
// This is a real request, not a mocked value.
import { useEffect, useState } from 'react';
import { fetchHealth } from '../services/api.js';

function BackendStatus() {
  const [state, setState] = useState({ status: 'checking', message: 'Checking backend…' });

  useEffect(() => {
    const controller = new AbortController();

    fetchHealth(controller.signal)
      .then((data) =>
        setState(
          data.database?.status === 'connected'
            ? { status: 'online', message: 'Backend online · Database connected' }
            : { status: 'degraded', message: 'Backend online · Database unavailable' }
        )
      )
      .catch((error) => {
        if (error.name === 'AbortError') return;
        setState({ status: 'offline', message: 'Backend offline' });
      });

    return () => controller.abort();
  }, []);

  return (
    <p className={`backend-status ${state.status}`} data-testid="backend-status">
      <span className="status-dot" aria-hidden="true" />
      {state.message}
    </p>
  );
}

export default BackendStatus;
