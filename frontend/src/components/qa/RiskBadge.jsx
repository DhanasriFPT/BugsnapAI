import { RISK_LABELS } from './qaLabels.js';

/** Risk level badge; reuses the severity colours (low green → critical red). */
function RiskBadge({ level }) {
  return (
    <span className={`severity severity-${level}`} data-testid="risk-badge">
      {RISK_LABELS[level] ?? level}
    </span>
  );
}

export default RiskBadge;
