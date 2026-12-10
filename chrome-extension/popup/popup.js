// Popup logic: shows the active tab's title/URL, starts a bug capture,
// opens the dashboard, and handles restricted, loading and unavailable pages.
// Settings is still a placeholder.
import { DASHBOARD_URL } from '../shared/config.js';
import { getPageAccess } from './urlUtils.js';
import { startCapture } from './captureFlow.js';
import { initReplayPanel } from './replayPanel.js';

// How long to wait for a loading page before giving up on auto-refreshing.
const PAGE_LOAD_TIMEOUT_MS = 15_000;
// How often to re-check a loading tab.
const TAB_STATUS_POLL_MS = 500;
// How long to wait for the dashboard server to answer.
const DASHBOARD_CHECK_TIMEOUT_MS = 2_000;

const elements = {
  pageCard: document.getElementById('page-card'),
  pageTitle: document.getElementById('page-title'),
  pageUrl: document.getElementById('page-url'),
  notice: document.getElementById('restricted-notice'),
  captureButton: document.getElementById('capture-bug-btn'),
  dashboardButton: document.getElementById('open-dashboard-btn'),
  settingsButton: document.getElementById('settings-btn'),
  message: document.getElementById('popup-message'),
  version: document.getElementById('app-version'),
};

// The manifest Chrome is *actually running*. If manifest.json was edited but the
// extension was not reloaded in chrome://extensions, this is still the old one.
const runningManifest = chrome.runtime.getManifest();
const hasTabAccessPermission = (runningManifest.permissions || []).some(
  (permission) => permission === 'activeTab' || permission === 'tabs'
);

// The tab the popup was opened on.
let activeTab = null;
// Screen recording (Instant Replay) section.
let replayPanel = null;

// ---------- Rendering helpers ----------

function showMessage(text, { isError = false } = {}) {
  elements.message.textContent = text;
  elements.message.classList.toggle('is-error', isError);
}

/** @param {'info' | 'warning' | 'error'} type */
function showNotice(text, type) {
  elements.notice.textContent = text;
  elements.notice.className = `notice notice-${type}`;
  elements.notice.dataset.type = type;
  elements.notice.hidden = false;
}

function hideNotice() {
  elements.notice.hidden = true;
  elements.notice.textContent = '';
  delete elements.notice.dataset.type;
}

// Uses textContent (never innerHTML) so page titles can't inject HTML into the popup.
function renderPageDetails(tab) {
  const title = tab.title?.trim() || (tab.url ? 'Untitled page' : 'Title not available');
  const url = tab.url || 'URL not available';

  elements.pageTitle.textContent = title;
  elements.pageTitle.title = title;
  elements.pageUrl.textContent = url;
  elements.pageUrl.title = url;
}

function renderTab(tab) {
  renderPageDetails(tab);

  // 1. Chrome is still running an older manifest without the tab permission.
  if (!tab.url && !hasTabAccessPermission) {
    elements.captureButton.disabled = true;
    showNotice(
      'BugSnap AI is missing permission to read the current tab. ' +
        'Open chrome://extensions and click the Reload button on BugSnap AI.',
      'error'
    );
    return;
  }

  // 2. The page has not finished loading yet.
  if (tab.status === 'loading') {
    elements.captureButton.disabled = true;
    showNotice('This page is still loading. The details will update when it finishes.', 'info');
    return;
  }

  // 3. Protected or unsupported page.
  const access = getPageAccess(tab.url);
  elements.captureButton.disabled = access.restricted;
  if (access.restricted) {
    showNotice(access.reason, 'warning');
  } else {
    hideNotice();
  }
}

function renderError(text) {
  elements.pageTitle.textContent = 'Page not detected';
  elements.pageUrl.textContent = '—';
  elements.captureButton.disabled = true;
  showNotice(text, 'error');
}

// ---------- Tab detection ----------

// Re-checks a loading tab until it finishes, or gives up after a timeout.
// Polling is used instead of chrome.tabs.onUpdated because that event is not
// reliably delivered to extension pages, and it can be missed if the page
// finishes loading right before the listener is attached.
function refreshWhenTabFinishesLoading(tabId) {
  const startedAt = Date.now();

  const intervalId = setInterval(async () => {
    try {
      const tab = await chrome.tabs.get(tabId);
      if (tab.status !== 'loading') {
        clearInterval(intervalId);
        activeTab = tab;
        renderTab(tab);
      } else if (Date.now() - startedAt > PAGE_LOAD_TIMEOUT_MS) {
        clearInterval(intervalId);
        showNotice(
          'This page is taking a long time to load. Reopen BugSnap AI when it has finished loading.',
          'info'
        );
      }
    } catch {
      clearInterval(intervalId);
      activeTab = null;
      renderError('The tab was closed. Please reopen BugSnap AI on the page you want to report.');
    }
  }, TAB_STATUS_POLL_MS);
}

async function detectActiveTab() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab) {
      renderError('No active tab found. Click on a browser tab and open BugSnap AI again.');
      return;
    }
    activeTab = tab;
    renderTab(tab);

    if (tab.status === 'loading') {
      refreshWhenTabFinishesLoading(tab.id);
    }
  } catch (error) {
    console.error('[BugSnap AI] Failed to detect active tab:', error);
    renderError('Could not read the current tab. Please close and reopen the popup.');
  } finally {
    elements.pageCard.setAttribute('aria-busy', 'false');
  }
}

// ---------- Button handlers ----------

async function handleCaptureClick() {
  if (!activeTab || getPageAccess(activeTab.url).restricted) return;

  const button = elements.captureButton;
  button.disabled = true;
  button.textContent = 'Capturing…';
  showMessage('');

  try {
    await startCapture(activeTab, { onRecordingStage: (label) => replayPanel?.setTransient(label) });
    // The capture form is open in a new tab; the popup is no longer needed.
    window.close();
  } catch (error) {
    console.error('[BugSnap AI] Capture failed:', error);
    showMessage(error.message || 'Capture failed. Please try again.', { isError: true });
  } finally {
    button.disabled = false;
    button.textContent = 'Capture Bug';
    replayPanel?.setTransient(null);
  }
}

// "no-cors" lets us check that the server answers without needing host
// permissions. The response is unreadable (opaque), which is fine: we only
// need to know whether the connection succeeded. No cookies are sent.
async function isDashboardReachable() {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), DASHBOARD_CHECK_TIMEOUT_MS);
  try {
    await fetch(DASHBOARD_URL, {
      mode: 'no-cors',
      credentials: 'omit',
      cache: 'no-store',
      signal: controller.signal,
    });
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timeoutId);
  }
}

async function handleOpenDashboardClick() {
  const button = elements.dashboardButton;
  button.disabled = true;
  button.textContent = 'Opening…';
  showMessage('');

  try {
    if (!(await isDashboardReachable())) {
      showMessage(
        `The dashboard is not running at ${DASHBOARD_URL}. ` +
          'Start it with "npm run dev:frontend" and try again.',
        { isError: true }
      );
      return;
    }
    await chrome.tabs.create({ url: DASHBOARD_URL });
    window.close();
  } catch (error) {
    console.error('[BugSnap AI] Failed to open dashboard:', error);
    showMessage('Could not open the dashboard. Please try again.', { isError: true });
  } finally {
    button.disabled = false;
    button.textContent = 'Open Dashboard';
  }
}

function handleSettingsClick() {
  showMessage('Settings are coming in a future milestone.');
}

// ---------- Start ----------

function init() {
  elements.version.textContent = runningManifest.version;

  elements.captureButton.addEventListener('click', handleCaptureClick);
  elements.dashboardButton.addEventListener('click', handleOpenDashboardClick);
  elements.settingsButton.addEventListener('click', handleSettingsClick);
  replayPanel = initReplayPanel({ getActiveTab: () => activeTab });

  detectActiveTab();
}

init();
