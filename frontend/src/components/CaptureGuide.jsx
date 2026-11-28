// "How to Capture a Bug": bugs are captured by the Chrome extension on the page where the bug
// happens. The dashboard cannot capture a browser page itself, so it only explains the steps.
import Icon from './Icon.jsx';

export const CAPTURE_STEPS = [
  'Open the webpage where the bug occurs.',
  'Click the BugSnap AI Chrome extension.',
  'Click Capture and Save.',
  'Open the BugSnap AI dashboard.',
  'Find the captured bug under All Bugs.',
];

function CaptureGuide({ id, onClose }) {
  return (
    <section id={id} className="panel capture-guide" aria-labelledby={`${id}-heading`}>
      <div className="panel-header">
        <h2 id={`${id}-heading`}>How to Capture a Bug</h2>
        {onClose && (
          <button type="button" className="btn btn-small btn-secondary" onClick={onClose}>
            Close
          </button>
        )}
      </div>
      <ol className="capture-steps">
        {CAPTURE_STEPS.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      <p className="capture-guide-note">
        <Icon name="camera" size={16} />
        The extension takes the screenshot and records the page URL, title, time and browser details for you. You only
        type a bug title and description; expected and actual results are optional.
      </p>
    </section>
  );
}

export default CaptureGuide;
