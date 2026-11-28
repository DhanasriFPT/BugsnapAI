import { getStatusLabel } from '../constants/statuses.js';

function StatusBadge({ status }) {
  return <span className={`status-badge status-${status}`}>{getStatusLabel(status)}</span>;
}

export default StatusBadge;
