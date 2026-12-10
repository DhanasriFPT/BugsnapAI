// Background service worker (Manifest V3).
// It runs in the background, independent of any open popup or tab, and may be stopped by the
// browser when idle. It coordinates Instant Replay; the video itself is recorded in an
// offscreen document (offscreen/recorder.html), never here.
import { registerInstantReplay } from './background/instantReplay.js';

chrome.runtime.onInstalled.addListener((details) => {
  console.log(`[BugSnap AI] Extension ${details.reason}. Version ${chrome.runtime.getManifest().version}`);
});

registerInstantReplay();
