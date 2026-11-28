// Isolated content script: keeps the errors reported by error-collector.js in
// memory and gives them to the popup when it asks. Nothing is stored or sent
// anywhere unless the user captures a bug.
(() => {
  const EVENT_NAME = 'bugsnap-ai:js-error';
  const MAX_ERRORS = 50; // keep the first errors; later ones are usually side effects

  const errors = [];
  let droppedCount = 0;

  document.addEventListener(EVENT_NAME, (event) => {
    if (typeof event.detail !== 'string') return;
    let entry;
    try {
      entry = JSON.parse(event.detail);
    } catch {
      return;
    }
    if (errors.length >= MAX_ERRORS) {
      droppedCount += 1;
      return;
    }
    errors.push(entry);
  });

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.type !== 'BUGSNAP_GET_JS_ERRORS') return false;
    sendResponse({ errors: [...errors], droppedCount });
    return false;
  });
})();
