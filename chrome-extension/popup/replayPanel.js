// Popup "Screen recording" section: Instant Replay controls, status and options.
// Recording itself is started here because tab capture needs the tester's click on the
// BugSnap AI icon (activeTab); the service worker and offscreen recorder do the rest.
import { PROFILES, SETTINGS_KEY, normalizeSettings, parseExcludedDomains, isExcludedUrl, replayAvailability } from '../shared/replay/settings.js';
import { getPageAccess } from './urlUtils.js';

const STATUS_POLL_MS = 1000;
const STATUS_LABELS = { off: 'Off', recording: 'Recording', paused: 'Paused', stopped: 'Stopped', failed: 'Failed' };

const $ = (id) => document.getElementById(id);

export async function sendBackground(type, payload = {}) {
  const response = await chrome.runtime.sendMessage({ target: 'background', type, ...payload });
  if (!response) throw new Error('BugSnap AI did not answer. Reload the extension and try again.');
  if (!response.ok) throw new Error(response.error);
  return response.result;
}

function describeCaptureError(error) {
  const text = String(error?.message || error);
  if (/invoked|permission|denied|NotAllowed/i.test(text)) {
    return 'Recording permission was not granted. Click the BugSnap AI icon while you are on the page, then enable Instant Replay.';
  }
  if (/active stream/i.test(text)) return 'This tab is already being recorded by another program or extension.';
  if (/Chrome pages cannot be captured/i.test(text)) return 'Browser pages cannot be recorded.';
  return `Instant Replay could not start: ${text}`;
}

/**
 * @param {{ getActiveTab: () => chrome.tabs.Tab | null }} options
 * @returns {{ setTransient: (label: string | null) => void, refresh: () => Promise<void> }}
 */
export function initReplayPanel({ getActiveTab }) {
  const card = $('replay-card');
  const el = {
    status: $('replay-status'),
    active: $('replay-active'),
    activeText: $('replay-active-text'),
    tab: $('replay-tab'),
    tabTitle: $('replay-tab-title'),
    enable: $('replay-enable-btn'),
    pause: $('replay-pause-btn'),
    resume: $('replay-resume-btn'),
    stop: $('replay-stop-btn'),
    duration: $('replay-duration'),
    profile: $('replay-profile'),
    excluded: $('replay-excluded'),
    saveOptions: $('replay-save-options-btn'),
    optionsToggle: $('replay-options-btn'),
    options: $('replay-options'),
    privacy: $('replay-privacy'),
    message: $('replay-message'),
  };
  let state = { status: 'off' };
  let transient = null;
  let busy = false;
  let settings = normalizeSettings(null);

  for (const [key, profile] of Object.entries(PROFILES)) el.profile.append(new Option(profile.label, key));

  const availability = replayAvailability(chrome);

  function showMessage(text, isError = false) {
    el.message.textContent = text || '';
    el.message.classList.toggle('is-error', isError);
  }

  function render() {
    if (!availability.available) {
      // Nothing can be recorded: show why, and offer no recording controls.
      card.dataset.state = 'unavailable';
      el.status.textContent = availability.label;
      // Only the explanation is shown: the popup must stay within Chrome's 600 px.
      el.active.hidden = true;
      el.tab.hidden = true;
      el.enable.hidden = true;
      el.enable.disabled = true;
      for (const button of [el.pause, el.resume, el.stop]) button.hidden = true;
      el.optionsToggle.hidden = true;
      el.options.hidden = true;
      el.privacy.hidden = true;
      return;
    }
    const status = state.status || 'off';
    const active = status === 'recording' || status === 'paused';
    card.dataset.state = transient ? 'busy' : status;
    el.status.textContent = transient || STATUS_LABELS[status] || status;
    el.active.hidden = status !== 'recording';
    el.activeText.textContent = `Instant Replay Active - Last ${state.durationSeconds || settings.durationSeconds} Seconds`;
    el.tab.hidden = !active;
    if (active) {
      const buffered = state.buffer ? ` · ${Math.floor(state.buffer.bufferedMs / 1000)} s buffered` : '';
      el.tabTitle.textContent = `${state.tab?.title || state.tab?.url || 'Untitled tab'}${buffered}`;
      el.tab.title = state.tab?.url || '';
    }
    el.enable.hidden = active;
    el.pause.hidden = status !== 'recording';
    el.resume.hidden = status !== 'paused';
    el.stop.hidden = !active;
    const tab = getActiveTab();
    el.enable.disabled = busy || !tab || getPageAccess(tab.url).restricted;
    for (const button of [el.pause, el.resume, el.stop]) button.disabled = busy;
    // Options apply when recording starts.
    for (const input of [el.duration, el.profile]) input.disabled = active || busy;
    if (!busy && state.message && !el.message.dataset.local) showMessage(state.message, status === 'failed');
  }

  async function refresh() {
    try {
      state = await sendBackground('replay:status');
    } catch (error) {
      state = { status: 'failed', message: error.message };
    }
    render();
  }

  async function run(action, label) {
    busy = true;
    transient = label;
    delete el.message.dataset.local;
    showMessage('');
    render();
    try {
      await action();
    } catch (error) {
      console.error('[BugSnap AI] Instant Replay:', error);
      el.message.dataset.local = '1';
      showMessage(error.message, true);
    } finally {
      busy = false;
      transient = null;
      await refresh();
    }
  }

  el.enable.addEventListener('click', () =>
    run(async () => {
      const tab = getActiveTab();
      if (!tab) throw new Error('No page to record.');
      if (isExcludedUrl(tab.url, settings.excludedDomains)) throw new Error('This site is in your excluded list, so it is not recorded.');
      let streamId;
      try {
        streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
      } catch (error) {
        throw new Error(describeCaptureError(error));
      }
      await sendBackground('replay:start', { streamId, tab: { id: tab.id, title: tab.title, url: tab.url } });
    }, 'Starting…')
  );
  el.pause.addEventListener('click', () => run(() => sendBackground('replay:pause'), 'Pausing…'));
  el.resume.addEventListener('click', () => run(() => sendBackground('replay:resume'), 'Resuming…'));
  el.stop.addEventListener('click', () => run(() => sendBackground('replay:stop'), 'Stopping…'));

  el.optionsToggle.addEventListener('click', () => {
    const open = el.options.hidden;
    el.options.hidden = !open;
    el.optionsToggle.setAttribute('aria-expanded', String(open));
    if (open) el.duration.focus();
  });

  el.saveOptions.addEventListener('click', async () => {
    const { domains, invalid } = parseExcludedDomains(el.excluded.value);
    settings = normalizeSettings({ durationSeconds: Number(el.duration.value), profile: el.profile.value, excludedDomains: domains });
    await chrome.storage.local.set({ [SETTINGS_KEY]: settings });
    el.excluded.value = settings.excludedDomains.join('\n');
    el.message.dataset.local = '1';
    showMessage(invalid.length ? `Saved. Not valid site names, ignored: ${invalid.join(', ')}` : 'Recording options saved.', invalid.length > 0);
    render();
  });

  (async () => {
    const stored = await chrome.storage.local.get(SETTINGS_KEY);
    settings = normalizeSettings(stored[SETTINGS_KEY]);
    el.duration.value = String(settings.durationSeconds);
    el.profile.value = settings.profile;
    el.excluded.value = settings.excludedDomains.join('\n');
    if (!availability.available) {
      // An outdated service worker cannot answer recording messages: do not ask it.
      el.message.dataset.local = '1';
      showMessage(availability.message, true);
      render();
      return;
    }
    await refresh();
    setInterval(refresh, STATUS_POLL_MS);
  })();

  return {
    setTransient(label) {
      transient = label;
      render();
    },
    refresh,
    isActive: () => state.status === 'recording' || state.status === 'paused',
  };
}

