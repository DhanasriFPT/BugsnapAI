// Runs inside the web page's own JavaScript world ("MAIN" world) from the very
// start of page load, so it sees the page's real runtime errors.
//
// What it collects: uncaught errors and unhandled promise rejections.
// What it does NOT collect: console.log/warn/error calls, network failures,
// failed image/script loads, errors inside iframes, form values, cookies, storage.
//
// It cannot call Chrome APIs, so it hands each error to error-bridge.js
// (an isolated content script) through a DOM event carrying a JSON string.
(() => {
  const EVENT_NAME = 'bugsnap-ai:js-error';
  const MAX_MESSAGE_LENGTH = 2000;
  const MAX_STACK_LENGTH = 5000;

  const truncate = (text, max) => (text.length > max ? `${text.slice(0, max)}…` : text);

  function safeString(value) {
    try {
      if (typeof value === 'string') return value;
      const json = JSON.stringify(value);
      return json === undefined ? String(value) : json;
    } catch {
      try {
        return String(value);
      } catch {
        return '[value could not be converted to text]';
      }
    }
  }

  function describe(value) {
    if (value instanceof Error) {
      return { message: `${value.name}: ${value.message}`, stack: value.stack || '' };
    }
    return { message: safeString(value), stack: '' };
  }

  function send(entry) {
    document.dispatchEvent(new CustomEvent(EVENT_NAME, { detail: JSON.stringify(entry) }));
  }

  window.addEventListener('error', (event) => {
    const details = event.error != null ? describe(event.error) : { message: '', stack: '' };
    send({
      type: 'error',
      message: truncate(event.message || details.message || 'Unknown error', MAX_MESSAGE_LENGTH),
      source: event.filename || '',
      line: event.lineno || 0,
      column: event.colno || 0,
      stack: truncate(details.stack, MAX_STACK_LENGTH),
      timestamp: new Date().toISOString(),
    });
  });

  window.addEventListener('unhandledrejection', (event) => {
    const details = describe(event.reason);
    send({
      type: 'unhandledrejection',
      message: truncate(`Unhandled promise rejection: ${details.message}`, MAX_MESSAGE_LENGTH),
      source: '',
      line: 0,
      column: 0,
      stack: truncate(details.stack, MAX_STACK_LENGTH),
      timestamp: new Date().toISOString(),
    });
  });
})();
