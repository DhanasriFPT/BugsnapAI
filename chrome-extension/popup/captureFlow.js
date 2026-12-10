// Step 1 of a bug capture, run from the popup while it is still open:
//   1. re-read the original tab (URL, title) and check it is still the visible tab,
//   2. screenshot the visible tab, then check the page did not change meanwhile,
//   3. ask the page's content script for the JavaScript errors it recorded, and read
//      the browser/OS information,
//   4. store everything as a draft (chrome.storage.session),
//   5. open the capture form in a new extension tab, which reads the draft.
import { saveDraft } from '../shared/draftStore.js';
import { buildPageInfo } from '../shared/pageMetadata.js';
import { getEnvironmentInfo } from '../shared/environment.js';
import { getPageAccess } from './urlUtils.js';
import { replayAvailability } from '../shared/replay/settings.js';

// chrome.storage.session holds 10 MB in total. Large PNGs fall back to JPEG.
const MAX_PNG_DATA_URL_LENGTH = 6 * 1024 * 1024;
const JPEG_QUALITY = 85;

export class CaptureError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CaptureError';
  }
}

async function captureScreenshot(windowId) {
  try {
    const png = await chrome.tabs.captureVisibleTab(windowId, { format: 'png' });
    if (png.length <= MAX_PNG_DATA_URL_LENGTH) return png;
    return await chrome.tabs.captureVisibleTab(windowId, { format: 'jpeg', quality: JPEG_QUALITY });
  } catch (error) {
    console.error('[BugSnap AI] Screenshot failed:', error);
    const reason = String(error?.message || '');
    if (/permission|activeTab|all_urls/i.test(reason)) {
      throw new CaptureError(
        'Could not capture a screenshot: Chrome did not give BugSnap AI access to this page. ' +
          'Click the BugSnap AI icon in the toolbar while on the page, then try again.'
      );
    }
    throw new CaptureError(`Could not capture a screenshot: ${reason || 'unknown error'}. Please try again.`);
  }
}

const UNAVAILABLE_NOTE =
  'JavaScript error collection was not active on this page. This happens when the page was ' +
  'opened before BugSnap AI was installed or reloaded. Reload the page, reproduce the bug, ' +
  'and capture again to include errors.';

async function collectJsErrors(tabId) {
  try {
    const response = await chrome.tabs.sendMessage(tabId, { type: 'BUGSNAP_GET_JS_ERRORS' });
    if (!response || !Array.isArray(response.errors)) throw new Error('Unexpected response');
    return {
      status: 'collected',
      note: '',
      droppedCount: response.droppedCount || 0,
      items: response.errors,
    };
  } catch {
    // No content script in the page ("Receiving end does not exist").
    return { status: 'unavailable', note: UNAVAILABLE_NOTE, droppedCount: 0, items: [] };
  }
}

/**
 * The tab as it is NOW (the page may have navigated or changed its title since the
 * popup opened). It must still be the visible tab of its window, because the
 * screenshot is always taken of the visible tab.
 */
async function readCurrentTab(tabId) {
  let tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch {
    throw new CaptureError('The page you wanted to capture was closed. Open it again and click Capture Bug.');
  }
  if (!tab.active) {
    throw new CaptureError(
      'The page you wanted to capture is no longer the visible tab, so the screenshot would show a different page. ' +
        'Switch back to it and click Capture Bug again.'
    );
  }
  const access = getPageAccess(tab.url);
  if (access.restricted) throw new CaptureError(access.reason);
  return tab;
}

async function readEnvironment(tab) {
  try {
    const viewport = tab.width && tab.height ? { width: tab.width, height: tab.height } : null;
    return await getEnvironmentInfo({ viewport });
  } catch (error) {
    console.error('[BugSnap AI] Could not read browser information:', error);
    return null; // the capture page tries again and explains if it is still missing
  }
}

const REPLAY_TIMEOUT_MS = 30_000;

/**
 * The Instant Replay clip of this tab, when recording is on. Never throws: a failed or missing
 * recording must not stop the bug capture (the screenshot and form still work).
 * @returns {Promise<object | null>} draft.recording
 */
async function requestReplayClip(tabId, onRecordingStage) {
  // Instant Replay cannot be running (e.g. Chrome still runs the old extension version): the
  // capture works exactly as without it, with no video message.
  if (!replayAvailability(chrome).available) return null;
  let timer;
  try {
    onRecordingStage?.('Saving');
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => resolve({ ok: true, result: { status: 'failed', message: 'Video could not be attached (saving took too long). You can still submit the bug with a screenshot.' } }), REPLAY_TIMEOUT_MS);
    });
    const response = await Promise.race([chrome.runtime.sendMessage({ target: 'background', type: 'replay:snapshot', tabId }), timeout]);
    const result = response?.ok ? response.result : { status: 'failed', message: `Video could not be attached (${response?.error || 'no answer'}). You can still submit the bug with a screenshot.` };
    return result && result.status !== 'none' ? result : null;
  } catch (error) {
    console.error('[BugSnap AI] Instant Replay clip request failed:', error);
    return { status: 'failed', message: 'Video could not be attached. You can still submit the bug with a screenshot.' };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * @param {chrome.tabs.Tab} popupTab - The tab the popup was opened on.
 * @param {{ onRecordingStage?: (label: string | null) => void }} [options]
 */
export async function startCapture(popupTab, { onRecordingStage } = {}) {
  const tab = await readCurrentTab(popupTab.id);
  let pageInfo;
  try {
    pageInfo = buildPageInfo(tab);
  } catch (error) {
    throw new CaptureError(error.message);
  }

  const capturedAt = new Date().toISOString();
  const screenshot = await captureScreenshot(tab.windowId);

  // The screenshot must show the page whose details we recorded.
  const after = await chrome.tabs.get(tab.id).catch(() => null);
  if (!after || !after.active || after.url !== tab.url) {
    throw new CaptureError('The page changed while the screenshot was being taken. Wait until it has finished, then click Capture Bug again.');
  }

  const [jsErrors, environment] = await Promise.all([collectJsErrors(tab.id), readEnvironment(tab)]);
  // After the screenshot: the last seconds of video, if Instant Replay is recording this tab.
  const recording = await requestReplayClip(tab.id, onRecordingStage);

  const draft = {
    draftId: crypto.randomUUID(),
    createdAt: capturedAt,
    capturedAt,
    // Original tab information, recorded at the moment of the screenshot, before the capture page opens.
    page: pageInfo.page,
    pageNotes: pageInfo.notes,
    environment,
    tab: { id: tab.id, windowId: tab.windowId, width: tab.width, height: tab.height },
    screenshot,
    jsErrors,
    // { status: 'attached', clipId, durationMs, ... } | { status: 'failed' | 'other-tab', message } | null
    recording,
  };

  try {
    await saveDraft(draft);
  } catch (error) {
    console.error('[BugSnap AI] Could not store capture draft:', error);
    throw new CaptureError('The screenshot is too large to process. Try a smaller browser window.');
  }

  await chrome.tabs.create({
    url: chrome.runtime.getURL(`capture/capture.html?draft=${draft.draftId}`),
    index: tab.index + 1,
    openerTabId: tab.id,
  });
}
