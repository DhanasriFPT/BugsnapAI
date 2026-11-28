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

/**
 * @param {chrome.tabs.Tab} popupTab - The tab the popup was opened on.
 */
export async function startCapture(popupTab) {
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
