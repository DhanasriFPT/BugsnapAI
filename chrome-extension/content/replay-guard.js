// Instant Replay page guard (content script, top frame, document_start).
// While Instant Replay is on, tells BugSnap AI which page this tab now shows, so recording can
// pause on excluded sites before the page has drawn. It sends only the page address, and only
// while recording is on; it never reads page content.
chrome.storage.local
  .get('instantReplayActive')
  .then(({ instantReplayActive }) => {
    if (!instantReplayActive) return;
    return chrome.runtime.sendMessage({ target: 'background', type: 'replay:page', url: location.href });
  })
  .catch(() => {});
