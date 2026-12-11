// What the agent did after each local git commit (GET /api/qa-agent/commit-triggers). The post-commit
// hook sends the commit; the backend runs the related test cases that are already approved and
// automated. Refreshes every few seconds while a commit is still being processed.
import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { fetchQaCommitTriggers } from '../../services/qaAgentApi.js';
import { useApiLoad } from '../../hooks/useApiLoad.js';
import StateMessage from '../StateMessage.jsx';
import {
  ACTIVE_COMMIT_TRIGGER_STATUSES,
  agentJobStatusLabel,
  agentJobStatusTone,
  COMMIT_TRIGGER_STATUS_LABELS,
  RUN_STATUS_LABELS,
  outcomeTone,
} from './qaLabels.js';
import { formatDateTime } from '../../utils/format.js';

const REFRESH_MS = 5000;
const SHOWN = 10;

function triggerTone(trigger) {
  if (trigger.status === 'completed') return outcomeTone(trigger.run?.status);
  if (trigger.status === 'failed') return 'pill-bad';
  if (ACTIVE_COMMIT_TRIGGER_STATUSES.includes(trigger.status)) return 'pill-warn';
  return '';
}

function CommitTriggers() {
  const { load, reload } = useApiLoad((signal) => fetchQaCommitTriggers(signal), []);
  const triggers = load.data?.triggers ?? [];
  // Refresh while a commit is processed or its agent run is still generating test cases.
  const active = triggers.some((t) => ACTIVE_COMMIT_TRIGGER_STATUSES.includes(t.status) || t.agentJob?.status === 'running');

  useEffect(() => {
    if (!active) return undefined;
    const timer = setTimeout(reload, REFRESH_MS);
    return () => clearTimeout(timer);
  }, [active, load.data, reload]);

  return (
    <section className="panel" aria-labelledby="qa-commit-triggers-heading" data-testid="commit-triggers">
      <div className="panel-header">
        <h2 id="qa-commit-triggers-heading">
          After each commit
          {load.data && <span className="panel-count">{triggers.length}</span>}
        </h2>
        {load.data?.enabled && (
          <span
            className={`pill ${load.data.autonomous ? 'pill-warn' : ''}`}
            data-testid="commit-trigger-mode"
            title={
              load.data.autonomous
                ? 'QA_AGENT_AUTONOMOUS=true: requirements may be inferred by the AI, and the agent approves its own test cases and creates bugs, without a person.'
                : 'QA_AGENT_AUTONOMOUS=false: generated test cases wait for a person.'
            }
          >
            {load.data.autonomous ? 'Fully automatic' : 'With approvals'}
          </span>
        )}
      </div>

      {load.status === 'error' && !load.data && (
        <StateMessage type="error" title="Could not load commit triggers">
          {load.error.message}
        </StateMessage>
      )}
      {load.status === 'loading' && !load.data && <StateMessage type="loading" title="Loading commit triggers…" />}

      {load.data && !load.data.enabled && (
        <div className="notice qa-repo-line">Commit triggers are turned off in this backend (QA_COMMIT_TRIGGER_ENABLED=false).</div>
      )}

      {load.data && triggers.length === 0 && (
        <StateMessage type="empty" title="No commits received yet">
          Install the git hook with <code>npm run qa:hook:install</code>. After each commit, the related test cases that are
          already approved and automated run on the QA instance, and the agent tests the commit itself: requirements
          from its <code>Acceptance:</code> section (or, in fully automatic mode, inferred by the AI), then test cases,
          automation, a run, bugs and a report.
        </StateMessage>
      )}

      {triggers.length > 0 && (
        <div className="table-scroll">
          <table className="captures-table" data-testid="commit-trigger-table">
            <caption className="visually-hidden">Commits sent by the git hook, newest first</caption>
            <thead>
              <tr>
                <th scope="col">Commit</th>
                <th scope="col">Status</th>
                <th scope="col">Related</th>
                <th scope="col">Result</th>
                <th scope="col">New test cases</th>
                <th scope="col" className="col-captured">Received</th>
              </tr>
            </thead>
            <tbody>
              {triggers.slice(0, SHOWN).map((trigger) => (
                <tr key={trigger.id} data-testid="commit-trigger-row">
                  <td className="qa-trigger-commit">
                    {trigger.feature ? (
                      <Link to={`/qa-agent/features/${trigger.feature.id}`} className="cell-title">
                        {trigger.subject || '(no message)'}
                      </Link>
                    ) : (
                      <span className="cell-title">{trigger.subject || '(no message)'}</span>
                    )}
                    <span className="cell-id">
                      {trigger.triggerKey} · <code>{trigger.shortSha}</code>
                      {trigger.branch && ` · ${trigger.branch}`}
                    </span>
                  </td>
                  <td>
                    <span className={`pill ${triggerTone(trigger)}`} data-testid="commit-trigger-status">
                      {COMMIT_TRIGGER_STATUS_LABELS[trigger.status] ?? trigger.status}
                    </span>
                  </td>
                  <td className="cell-muted">
                    <span title={trigger.matchedFeatures.map((f) => `${f.featureKey}: ${f.reasons.join('; ')}`).join('\n') || undefined}>
                      {trigger.matchedFeatures.length} feature{trigger.matchedFeatures.length === 1 ? '' : 's'}
                    </span>
                    {' · '}
                    {trigger.testCases.length} run
                    {trigger.leftOut.length > 0 && (
                      <span title={trigger.leftOut.map((c) => `${c.caseKey}: ${c.reason}`).join('\n')}>
                        {' · '}
                        {trigger.leftOut.length} left out
                      </span>
                    )}
                  </td>
                  <td className="cell-muted qa-trigger-result">
                    {trigger.run && (
                      <>
                        <Link to={`/qa-agent/runs/${trigger.run.id}`}>{trigger.run.runKey}</Link>{' '}
                        <span className={`pill ${outcomeTone(trigger.run.status)}`}>{RUN_STATUS_LABELS[trigger.run.status] ?? trigger.run.status}</span>
                        <br />
                      </>
                    )}
                    {trigger.message}
                  </td>
                  <td className="cell-muted qa-trigger-agent" data-testid="commit-trigger-agent">
                    {trigger.agentJob && (
                      <>
                        <Link to={`/qa-agent/monitor?job=${trigger.agentJob.id}`}>{trigger.agentJob.jobKey}</Link>{' '}
                        <span className={`pill ${agentJobStatusTone(trigger.agentJob)}`}>{agentJobStatusLabel(trigger.agentJob)}</span>
                        {trigger.agentJob.aiQuotaResumeAt && (
                          <span className="qa-small" data-testid="commit-trigger-ai-quota">
                            {' '}
                            resumes by itself at {formatDateTime(trigger.agentJob.aiQuotaResumeAt)}
                          </span>
                        )}
                        <br />
                      </>
                    )}
                    {trigger.agentNote || (!trigger.agentJob && '—')}
                  </td>
                  <td className="cell-muted col-captured">{formatDateTime(trigger.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export default CommitTriggers;
