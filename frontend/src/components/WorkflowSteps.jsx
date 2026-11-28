// The four steps of a bug, with where this bug is now:
//   1 Capture Bug · 2 Generate AI Report · 3 Review and Approve · 4 Export or Create FlowPilot Bug
import Icon from './Icon.jsx';

export const WORKFLOW_STEPS = ['Capture Bug', 'Generate AI Report', 'Review and Approve', 'Export or Create FlowPilot Bug'];

/** Index of the current step (0-based) for a bug status from constants/statuses.js. */
export function currentStepOf(bugStatus) {
  if (bugStatus === 'new') return 1;
  if (bugStatus === 'approved') return 3;
  return 2; // AI draft or Reviewed
}

function WorkflowSteps({ bugStatus }) {
  const current = currentStepOf(bugStatus);
  return (
    <ol className="workflow-steps" aria-label="Bug workflow">
      {WORKFLOW_STEPS.map((label, index) => {
        const state = index < current ? 'done' : index === current ? 'current' : 'todo';
        return (
          <li key={label} className={`workflow-step step-${state}`} aria-current={state === 'current' ? 'step' : undefined}>
            <span className="workflow-step-marker" aria-hidden="true">
              {state === 'done' ? <Icon name="check" size={14} /> : index + 1}
            </span>
            <span className="workflow-step-label">{label}</span>
            <span className="visually-hidden">{state === 'done' ? '(done)' : state === 'current' ? '(current step)' : '(not yet)'}</span>
          </li>
        );
      })}
    </ol>
  );
}

export default WorkflowSteps;
