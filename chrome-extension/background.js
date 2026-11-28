// Background service worker (Manifest V3).
// It runs in the background, independent of any open popup or tab.
// Future milestones will handle screenshot capture and messaging here.

chrome.runtime.onInstalled.addListener((details) => {
  console.log(`[BugSnap AI] Extension ${details.reason}. Version ${chrome.runtime.getManifest().version}`);
});
