// Instant Replay controller (service worker side).
//
// The popup starts recording (it must: tab capture needs the tester's click on the BugSnap AI
// icon). This controller keeps the state, owns the offscreen recorder document, pauses on
// excluded sites, stops when the tab closes, and hands a clip to a bug capture. The service
// worker itself never holds video: it may be stopped by the browser at any time.
import { SETTINGS_KEY, normalizeSettings, isExcludedUrl } from '../shared/replay/settings.js';

const STATE_KEY = 'instantReplayState';
// In chrome.storage.local so the page guard (a content script) can read it; holds no page data.
export const ACTIVE_FLAG_KEY = 'instantReplayActive';
const OFFSCREEN_URL = 'offscreen/recorder.html';
const OFFSCREEN_TIMEOUT_MS = 10_000;
const SNAPSHOT_TIMEOUT_MS = 25_000;

const OFF = Object.freeze({
  status: 'off', // off | recording | paused | stopped | failed
  tab: null,
  durationSeconds: 30,
  profile: 'standard',
  startedAt: null,
  pausedBy: null, // user | excluded
  message: '',
  captures: 0,
  video: null,
});

const ACTIVE = ['recording', 'paused'];

export const MESSAGES = {
  permission: 'Recording permission was not granted.',
  tabClosed: 'Screen recording stopped because the tab closed.',
  restarted: 'Instant Replay stopped because the extension was restarted or the browser suspended it. Enable it again to keep recording.',
  excluded: 'Paused: this site is in your excluded list, so it is not recorded.',
};

async function getState() {
  const stored = await chrome.storage.session.get(STATE_KEY);
  return { ...OFF, ...(stored[STATE_KEY] || {}) };
}

async function updateBadge(state) {
  const badge = state.status === 'recording' ? ['REC', '#d93025'] : state.status === 'paused' ? ['II', '#5f6368'] : ['', '#5f6368'];
  await chrome.action.setBadgeText({ text: badge[0] }).catch(() => {});
  await chrome.action.setBadgeBackgroundColor({ color: badge[1] }).catch(() => {});
  await chrome.action.setTitle({ title: state.status === 'recording' ? 'BugSnap AI: Instant Replay is recording this tab' : 'BugSnap AI' }).catch(() => {});
}

async function setState(patch) {
  const next = { ...(await getState()), ...patch };
  await chrome.storage.session.set({ [STATE_KEY]: next });
  if (ACTIVE.includes(next.status)) await chrome.storage.local.set({ [ACTIVE_FLAG_KEY]: true });
  else await chrome.storage.local.remove(ACTIVE_FLAG_KEY);
  await updateBadge(next);
  return next;
}

async function hasOffscreen() {
  if (chrome.runtime.getContexts) {
    const contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [chrome.runtime.getURL(OFFSCREEN_URL)] });
    return contexts.length > 0;
  }
  return chrome.offscreen.hasDocument();
}

async function ensureOffscreen() {
  if (await hasOffscreen()) return;
  await chrome.offscreen.createDocument({
    url: OFFSCREEN_URL,
    reasons: ['USER_MEDIA'],
    justification: 'Records the tab the tester chose, so the last seconds before a bug can be attached to the bug report.',
  });
}

async function closeOffscreen() {
  if (await hasOffscreen()) await chrome.offscreen.closeDocument().catch(() => {});
}

async function sendOffscreen(type, payload = {}, timeoutMs = OFFSCREEN_TIMEOUT_MS) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('the recorder did not answer in time')), timeoutMs);
  });
  try {
    const response = await Promise.race([chrome.runtime.sendMessage({ target: 'offscreen', type, ...payload }), timeout]);
    if (!response) throw new Error('the recorder is not running');
    if (!response.ok) {
      const error = new Error(response.error);
      error.name = response.name;
      throw error;
    }
    return response.result;
  } finally {
    clearTimeout(timer);
  }
}

async function readSettings() {
  const stored = await chrome.storage.local.get(SETTINGS_KEY);
  return normalizeSettings(stored[SETTINGS_KEY]);
}

/** A recording left "on" by an extension that was reloaded, or a browser that suspended it. */
async function reconcile() {
  const [state, flag] = await Promise.all([getState(), chrome.storage.local.get(ACTIVE_FLAG_KEY)]);
  const believedActive = ACTIVE.includes(state.status) || flag[ACTIVE_FLAG_KEY];
  if (believedActive && !(await hasOffscreen())) {
    console.warn('[BugSnap AI] Instant Replay recorder is gone; marking the recording as stopped.');
    return setState({ status: 'failed', message: MESSAGES.restarted, pausedBy: null });
  }
  return state;
}

function describeStartError(error) {
  const text = `${error?.name || ''} ${error?.message || ''}`;
  if (/NotAllowed|Permission|invoked|denied/i.test(text)) return MESSAGES.permission;
  if (/active stream/i.test(text)) return 'This tab is already being recorded by another program or extension.';
  return `Instant Replay could not start: ${error?.message || 'unknown error'}.`;
}

async function start({ streamId, tab }) {
  if (typeof streamId !== 'string' || !streamId || !tab || !Number.isInteger(tab.id)) throw new Error('Invalid start request.');
  const settings = await readSettings();
  if (isExcludedUrl(tab.url, settings.excludedDomains)) throw new Error('This site is in your excluded list, so Instant Replay does not record it.');
  await stopRecording({ status: 'off' });
  try {
    await ensureOffscreen();
    const video = await sendOffscreen('replay:start', { streamId, settings });
    console.log(`[BugSnap AI] Instant Replay started: tab ${tab.id}, ${settings.durationSeconds} s, ${video.mimeType}, ${video.width}×${video.height}`);
    return setState({
      status: 'recording',
      tab: { id: tab.id, title: String(tab.title || '').slice(0, 300), url: String(tab.url || '').slice(0, 2000) },
      durationSeconds: settings.durationSeconds,
      profile: settings.profile,
      startedAt: new Date().toISOString(),
      pausedBy: null,
      message: '',
      captures: 0,
      video,
    });
  } catch (error) {
    console.error('[BugSnap AI] Instant Replay could not start:', error);
    await closeOffscreen();
    await setState({ ...OFF, status: 'failed', message: describeStartError(error) });
    throw new Error(describeStartError(error));
  }
}

async function pause(by = 'user') {
  const state = await getState();
  if (state.status !== 'recording') return state;
  await sendOffscreen('replay:pause');
  return setState({ status: 'paused', pausedBy: by, message: by === 'excluded' ? MESSAGES.excluded : '' });
}

async function resume() {
  const state = await getState();
  if (state.status !== 'paused') return state;
  const settings = await readSettings();
  if (isExcludedUrl(state.tab?.url, settings.excludedDomains)) throw new Error('This page is on an excluded site. Leave it to resume recording.');
  await sendOffscreen('replay:resume');
  return setState({ status: 'recording', pausedBy: null, message: '' });
}

/** Stops recording and discards everything buffered (the offscreen document is closed). */
async function stopRecording({ status = 'stopped', message = '' } = {}) {
  if (await hasOffscreen()) {
    await sendOffscreen('replay:stop').catch(() => {});
    await closeOffscreen();
  }
  const state = await getState();
  if (state.status === 'off' && status === 'off') return state;
  return setState({ status, message, pausedBy: null });
}

async function status() {
  const state = await reconcile();
  let buffer = null;
  if (ACTIVE.includes(state.status)) buffer = await sendOffscreen('replay:stats').catch(() => null);
  return { ...state, buffer };
}

/**
 * The clip for a bug capture of `tabId`. Never throws: a failure is described in the result
 * so the bug capture goes on with its screenshot.
 */
async function snapshot({ tabId }) {
  const state = await reconcile();
  if (!ACTIVE.includes(state.status)) {
    return state.status === 'failed' && state.message ? { status: 'failed', message: state.message } : { status: 'none' };
  }
  if (state.tab?.id !== tabId) {
    return { status: 'other-tab', message: `Instant Replay is recording another tab ("${state.tab?.title || 'untitled'}"), so no video was attached.` };
  }
  const clipId = crypto.randomUUID();
  try {
    const meta = await sendOffscreen('replay:snapshot', { clipId }, SNAPSHOT_TIMEOUT_MS);
    await setState({ captures: state.captures + 1 });
    console.log(`[BugSnap AI] Instant Replay clip ${clipId}: ${meta.durationMs} ms, ${meta.sizeBytes} bytes`);
    return { status: 'attached', clipId, targetSeconds: state.durationSeconds, ...meta };
  } catch (error) {
    console.error('[BugSnap AI] Instant Replay clip failed:', error);
    return { status: 'failed', message: `Video could not be attached (${error.message}). You can still submit the bug with a screenshot.` };
  }
}

async function onPage({ url }, sender) {
  const state = await getState();
  if (!ACTIVE.includes(state.status) || sender.tab?.id !== state.tab?.id || typeof url !== 'string') return null;
  const settings = await readSettings();
  const excluded = isExcludedUrl(url, settings.excludedDomains);
  await setState({ tab: { ...state.tab, url: url.slice(0, 2000), title: String(sender.tab?.title || state.tab.title).slice(0, 300) } });
  if (excluded && state.status === 'recording') return pause('excluded');
  if (!excluded && state.status === 'paused' && state.pausedBy === 'excluded') return resume();
  return null;
}

async function onRecorderEvent({ event, message }) {
  const state = await getState();
  if (!ACTIVE.includes(state.status)) return;
  if (event === 'ended') {
    const tabExists = state.tab ? await chrome.tabs.get(state.tab.id).then(() => true, () => false) : false;
    await stopRecording({ status: 'stopped', message: tabExists ? message : MESSAGES.tabClosed });
  } else {
    await stopRecording({ status: 'failed', message: String(message || 'Screen recording failed.') });
  }
}

// One operation at a time, so state updates never interleave.
let queue = Promise.resolve();
function serial(fn) {
  const run = queue.then(fn);
  queue = run.catch(() => {});
  return run;
}

const handlers = {
  'replay:status': () => status(),
  'replay:start': (message) => start(message),
  'replay:pause': () => pause('user'),
  'replay:resume': () => resume(),
  'replay:stop': () => stopRecording({ status: 'stopped', message: 'Recording stopped. The buffered video was deleted.' }),
  'replay:snapshot': (message) => snapshot(message),
  'replay:page': (message, sender) => onPage(message, sender),
  'replay:event': (message) => onRecorderEvent(message),
};

export function registerInstantReplay() {
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.target !== 'background' || !handlers[message.type]) return false;
    // Only BugSnap AI's own pages may control recording; content scripts may only report a page.
    const fromExtensionPage = sender.id === chrome.runtime.id && Boolean(sender.url?.startsWith(chrome.runtime.getURL('')));
    if (message.type !== 'replay:page' && !fromExtensionPage) return false;
    serial(() => handlers[message.type](message, sender))
      .then((result) => sendResponse({ ok: true, result: result ?? null }))
      .catch((error) => sendResponse({ ok: false, error: error?.message || String(error) }));
    return true;
  });

  chrome.tabs.onRemoved.addListener((tabId) => {
    serial(async () => {
      const state = await getState();
      if (ACTIVE.includes(state.status) && state.tab?.id === tabId) await stopRecording({ status: 'stopped', message: MESSAGES.tabClosed });
    });
  });

  // URL changes are visible here only with host access to the page; the page guard covers the rest.
  chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (!changeInfo.url) return;
    serial(() => onPage({ url: changeInfo.url }, { tab }));
  });

  serial(() => reconcile()).catch((error) => console.error('[BugSnap AI] Instant Replay check failed:', error));
}
