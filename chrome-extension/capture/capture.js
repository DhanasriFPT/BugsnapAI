// Capture page logic.
//   ?draft=<id>   → Screen 2: Report Bug form for a capture taken by the popup
//   ?capture=<id> → Screen 3: Evidence preview of a capture saved on the backend
import { loadDraft, deleteDraft } from '../shared/draftStore.js';
import { saveCapture, getCapture, toApiUrl, ApiError } from '../shared/apiClient.js';
import { getEnvironmentInfo } from '../shared/environment.js';
import { validateBugForm } from './formValidation.js';
import { buildSuggestions } from './suggestions.js';
import { createRecordingAttachment } from './recordingAttachment.js';

const params = new URLSearchParams(window.location.search);
const draftId = params.get('draft');
const savedCaptureId = params.get('capture');

const $ = (id) => document.getElementById(id);

// Form field name → input element id.
const FIELD_INPUTS = {
  title: 'bug-title',
  description: 'bug-description',
  expectedResult: 'expected-result',
  actualResult: 'actual-result',
};

const ERROR_PREVIEW_LIMIT = 5;

let draft = null;
let environment = null;
let originalTabId = null;
let isSaving = false;
// Instant Replay video for this draft (preview, remove, upload after save).
let recordingAttachment = null;

// ---------- Helpers ----------

function showView(name) {
  for (const view of document.querySelectorAll('.view')) {
    view.hidden = view.id !== `view-${name}`;
  }
}

function showErrorView(message) {
  $('error-message').textContent = message;
  showView('error');
}

function setTime(element, isoString) {
  const date = new Date(isoString);
  element.dateTime = isoString;
  element.textContent = Number.isNaN(date.getTime())
    ? 'Unknown time'
    : new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' }).format(date);
}

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

function describeLanguage(code) {
  try {
    const name = new Intl.DisplayNames([navigator.language || 'en'], { type: 'language' }).of(code);
    return name && name !== code ? `${name} (${code})` : code;
  } catch {
    return code;
  }
}

async function closeThisTab() {
  // Return the user to the page they were reporting, if it is still open.
  if (originalTabId) {
    await chrome.tabs.update(originalTabId, { active: true }).catch(() => {});
  }
  const currentTab = await chrome.tabs.getCurrent();
  if (currentTab) await chrome.tabs.remove(currentTab.id);
  else window.close();
}

// ---------- Screen 2: Report Bug form ----------

function renderErrorPreview() {
  const { status, note, items, droppedCount } = draft.jsErrors;
  const checkbox = $('include-errors');
  const summary = $('errors-summary');
  const list = $('errors-preview');
  list.replaceChildren();

  if (status !== 'collected') {
    checkbox.checked = false;
    checkbox.disabled = true;
    summary.textContent = note;
    return;
  }

  if (items.length === 0) {
    summary.textContent = 'No JavaScript errors were detected on this page.';
    return;
  }

  const dropped = droppedCount > 0 ? ` (${droppedCount} more were not kept)` : '';
  summary.textContent = `${plural(items.length, 'JavaScript error')} collected on this page${dropped}.`;

  for (const item of items.slice(0, ERROR_PREVIEW_LIMIT)) {
    const li = document.createElement('li');
    li.textContent = item.message;
    list.append(li);
  }
  if (items.length > ERROR_PREVIEW_LIMIT) {
    const more = document.createElement('li');
    more.className = 'more';
    more.textContent = `+ ${items.length - ERROR_PREVIEW_LIMIT} more`;
    list.append(more);
  }
}

const NOT_AVAILABLE = 'Not available';

// Sets a read-only value; empty values are shown as "Not available", never guessed.
function setInfo(element, value) {
  element.textContent = value || NOT_AVAILABLE;
  element.classList.toggle('is-missing', !value);
  if (value) element.title = value;
}

function setCaptureTime(element, isoString) {
  const date = new Date(isoString);
  element.dateTime = isoString;
  element.textContent = Number.isNaN(date.getTime())
    ? NOT_AVAILABLE
    : new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'long' }).format(date);
}

/** "Captured Page Information": what the original tab looked like at capture time. */
function renderPageInfo() {
  const env = environment || {};
  const notes = [];
  const pageNotes = draft.pageNotes || {};

  setInfo($('info-page-title'), draft.page.title);
  setInfo($('info-page-url'), draft.page.url);
  setInfo($('info-browser'), env.browserName && env.browserName !== 'Unknown browser' ? [env.browserName, env.browserVersion].filter(Boolean).join(' ') : '');
  setInfo($('info-os'), env.os && env.os !== 'Unknown' ? [env.os, env.osVersion].filter(Boolean).join(' ') : '');
  setCaptureTime($('info-captured-at'), draft.capturedAt);

  const screenshotInfo = $('info-screenshot');
  const kind = draft.screenshot.startsWith('data:image/jpeg') ? 'JPEG' : 'PNG';
  setInfo(screenshotInfo, `${kind} of the visible part of this page`);
  const preview = $('screenshot-preview');
  const describeSize = () => {
    if (preview.naturalWidth) setInfo(screenshotInfo, `${kind}, ${preview.naturalWidth} × ${preview.naturalHeight} px, visible part of this page`);
  };
  preview.addEventListener('load', describeSize, { once: true });
  if (preview.complete) describeSize();

  if (pageNotes.titleMissing) notes.push('This page has no title, so none was recorded.');
  if (pageNotes.urlRedactions > 0) {
    notes.push(
      `${plural(pageNotes.urlRedactions, 'sensitive value')} (such as a token, password or session ID) ` +
        `${pageNotes.urlRedactions === 1 ? 'was' : 'were'} replaced with REDACTED in the URL.`
    );
  }
  if (pageNotes.urlShortened) notes.push('The URL was longer than 2,048 characters, so its query string or fragment was removed.');
  if (!env.browserName || env.browserName === 'Unknown browser') notes.push('Browser information could not be read from Chrome.');

  const list = $('page-info-notes');
  list.replaceChildren(...notes.map((text) => Object.assign(document.createElement('li'), { textContent: text })));
  list.hidden = notes.length === 0;
}

// The suggestion currently offered for each field (to know whether the tester changed it).
let suggestions = {};

const NOT_SUGGESTED = {
  expectedResult: 'Not suggested: nothing in the captured evidence says what should have happened. Please describe it.',
  actualResult: 'Not suggested: no JavaScript errors were recorded, so please describe what happened.',
};

function updateSuggestionHint(field) {
  const input = $(FIELD_INPUTS[field]);
  const hint = $(`${FIELD_INPUTS[field]}-suggestion`);
  if (suggestions[field] && input.value === suggestions[field]) {
    hint.textContent = 'Suggested from the captured evidence. Review and edit it before saving.';
    hint.hidden = false;
  } else if (!suggestions[field] && !input.value && NOT_SUGGESTED[field]) {
    hint.textContent = NOT_SUGGESTED[field];
    hint.hidden = false;
  } else {
    hint.hidden = true; // the tester's own text
  }
}

/**
 * Fills the four fields with text built only from the captured evidence.
 * A field the tester has already changed is never overwritten.
 */
function applySuggestions() {
  const next = buildSuggestions({
    page: draft.page,
    capturedAtText: $('info-captured-at').textContent,
    environment,
    jsErrors: draft.jsErrors,
    includeErrors: $('include-errors').checked,
  });
  for (const [field, inputId] of Object.entries(FIELD_INPUTS)) {
    const input = $(inputId);
    if (input.value === (suggestions[field] ?? '')) input.value = next[field];
  }
  suggestions = next;
  for (const field of Object.keys(FIELD_INPUTS)) updateSuggestionHint(field);
}

function renderForm() {
  $('screenshot-preview').src = draft.screenshot;
  setTime($('form-captured-at'), draft.capturedAt);
  renderPageInfo();
  renderErrorPreview();
  applySuggestions();
  recordingAttachment = createRecordingAttachment(draft.recording ?? null);
  recordingAttachment.render().catch((error) => console.error('[BugSnap AI] Recording preview failed:', error));
  showView('form');
  $('bug-title').focus();
}

function readFormValues() {
  return Object.fromEntries(
    Object.entries(FIELD_INPUTS).map(([field, inputId]) => [field, $(inputId).value.trim()])
  );
}

function showFieldErrors(errors) {
  for (const [field, inputId] of Object.entries(FIELD_INPUTS)) {
    const input = $(inputId);
    const message = errors[field] || '';
    $(`${inputId}-error`).textContent = message;
    if (message) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
  }
}

function setFormMessage(text) {
  $('form-message').textContent = text;
}

function setSaving(saving) {
  isSaving = saving;
  $('save-btn').disabled = saving;
  $('save-btn').textContent = saving ? 'Saving…' : 'Capture and Save';
  $('cancel-btn').disabled = saving;
}

function buildPayload(values, includeErrors) {
  const { status, note, droppedCount, items } = draft.jsErrors;
  return {
    ...values,
    page: draft.page,
    capturedAt: draft.capturedAt,
    screenshot: draft.screenshot,
    environment,
    jsErrors: includeErrors ? { included: true, status, note, droppedCount, items } : { included: false },
  };
}

async function handleSubmit(event) {
  event.preventDefault();
  if (isSaving) return;

  const values = readFormValues();
  const errors = validateBugForm(values);
  showFieldErrors(errors);

  const firstInvalidField = Object.keys(FIELD_INPUTS).find((field) => errors[field]);
  if (firstInvalidField) {
    setFormMessage('Please fix the highlighted fields.');
    $(FIELD_INPUTS[firstInvalidField]).focus();
    return;
  }

  setFormMessage('');
  setSaving(true);
  try {
    const saved = await saveCapture(buildPayload(values, $('include-errors').checked));
    await deleteDraft(draftId).catch(() => {});
    // Reloading the page now shows the saved evidence instead of an expired draft.
    window.history.replaceState(null, '', `?capture=${saved.id}`);
    renderEvidence(saved);
    // The bug is saved; the video follows. A failed upload is shown with Retry and never undoes the save.
    recordingAttachment?.upload(saved.id);
  } catch (error) {
    console.error('[BugSnap AI] Save failed:', error);
    if (error instanceof ApiError && error.details.length > 0) {
      const fieldErrors = Object.fromEntries(
        error.details.filter((d) => FIELD_INPUTS[d.field]).map((d) => [d.field, d.message])
      );
      showFieldErrors(fieldErrors);
      const otherMessages = error.details.filter((d) => !FIELD_INPUTS[d.field]).map((d) => d.message);
      setFormMessage([error.message, ...otherMessages].join(' '));
    } else {
      setFormMessage(error.message || 'Could not save the bug. Please try again.');
    }
  } finally {
    setSaving(false);
  }
}

async function handleCancel() {
  if (isSaving) return;
  await deleteDraft(draftId).catch(() => {});
  await recordingAttachment?.discard();
  await closeThisTab();
}

// ---------- Screen 3: Evidence preview ----------

function addPair(container, label, value) {
  if (!value) return;
  const pair = document.createElement('span');
  pair.className = 'pair';
  const labelEl = document.createElement('span');
  labelEl.className = 'pair-label';
  labelEl.textContent = label;
  const valueEl = document.createElement('span');
  valueEl.className = 'pair-value';
  valueEl.textContent = value;
  pair.append(labelEl, valueEl);
  container.append(pair);
}

function renderEnvironment(env = {}) {
  const container = $('ev-environment');
  container.replaceChildren();
  const size = (s) => (s ? `${s.width} × ${s.height}` : '');

  addPair(container, 'Browser', [env.browserName, env.browserVersion].filter(Boolean).join(' '));
  addPair(container, 'Operating system', [env.os, env.osVersion].filter(Boolean).join(' '));
  addPair(container, 'Language', env.language ? describeLanguage(env.language) : '');
  addPair(container, 'Timezone', env.timezone);
  addPair(container, 'Viewport', size(env.viewport));
  addPair(container, 'Screen', env.screen ? `${size(env.screen)} @${env.devicePixelRatio ?? 1}x` : '');

  if (!container.children.length) container.textContent = 'No environment information was recorded.';
}

function describeErrorStatus(jsErrors) {
  if (!jsErrors.included) return 'JavaScript errors were not included in this report.';
  if (jsErrors.status === 'unavailable') return jsErrors.note || 'JavaScript errors could not be collected.';
  if (jsErrors.items.length === 0) return 'No JavaScript errors were detected on the page.';
  const dropped = jsErrors.droppedCount > 0 ? ` ${jsErrors.droppedCount} more were not kept.` : '';
  return `${plural(jsErrors.items.length, 'JavaScript error')} collected.${dropped}`;
}

function renderConsole(jsErrors) {
  const list = $('ev-console');
  list.replaceChildren();
  $('ev-console-status').textContent = describeErrorStatus(jsErrors);

  const count = jsErrors.items.length;
  const badge = $('console-count');
  badge.textContent = String(count);
  badge.classList.toggle('has-errors', count > 0);

  for (const item of jsErrors.items) {
    const li = document.createElement('li');
    li.className = 'console-entry';

    const type = document.createElement('span');
    type.className = 'console-entry-type';
    type.textContent = item.type === 'unhandledrejection' ? 'Unhandled rejection' : 'Error';

    const message = document.createElement('p');
    message.className = 'console-entry-message';
    message.textContent = item.message;

    const meta = document.createElement('p');
    meta.className = 'console-entry-meta';
    const location = item.source ? `${item.source}:${item.line}:${item.column}` : '';
    const time = item.timestamp ? new Date(item.timestamp).toLocaleTimeString() : '';
    meta.textContent = [location, time].filter(Boolean).join(' · ');

    li.append(type, message);
    if (meta.textContent) li.append(meta);

    if (item.stack) {
      const details = document.createElement('details');
      const summary = document.createElement('summary');
      summary.textContent = 'Stack trace';
      const pre = document.createElement('pre');
      pre.textContent = item.stack;
      details.append(summary, pre);
      li.append(details);
    }
    list.append(li);
  }
}

function renderOptionalSection(sectionId, textId, value) {
  $(sectionId).hidden = !value;
  $(textId).textContent = value || '';
}

function renderEvidence(capture) {
  document.title = `${capture.title} – BugSnap AI`;
  $('evidence-title').textContent = capture.title;
  $('evidence-title').title = capture.title;
  setTime($('evidence-captured-at'), capture.capturedAt);
  $('evidence-id').textContent = capture.id;

  const screenshot = $('evidence-screenshot');
  screenshot.addEventListener('load', () => {
    $('ev-screenshot-size').textContent = `${screenshot.naturalWidth} × ${screenshot.naturalHeight}`;
  });
  screenshot.addEventListener('error', () => {
    screenshot.hidden = true;
    $('evidence-screenshot-error').hidden = false;
  });
  screenshot.src = toApiUrl(capture.screenshot.url);

  $('ev-description').textContent = capture.description;
  renderOptionalSection('ev-expected-section', 'ev-expected', capture.expectedResult);
  renderOptionalSection('ev-actual-section', 'ev-actual', capture.actualResult);
  $('ev-errors-summary').textContent = describeErrorStatus(capture.jsErrors);
  renderEnvironment(capture.environment);
  renderConsole(capture.jsErrors);

  const link = $('ev-page-link');
  link.href = capture.page.url; // validated as http(s) by the backend
  link.textContent = capture.page.url;
  $('ev-page-title').textContent = capture.page.title;

  $('copy-id-btn').onclick = () => copyCaptureId(capture.id);
  showView('evidence');
}

async function copyCaptureId(id) {
  const button = $('copy-id-btn');
  try {
    await navigator.clipboard.writeText(id);
    button.textContent = 'Copied!';
  } catch {
    button.textContent = 'Copy failed';
  }
  setTimeout(() => {
    button.textContent = 'Copy capture ID';
  }, 2000);
}

function selectTab(tab) {
  for (const other of document.querySelectorAll('[role="tab"]')) {
    const selected = other === tab;
    other.setAttribute('aria-selected', String(selected));
    other.tabIndex = selected ? 0 : -1;
    $(other.getAttribute('aria-controls')).hidden = !selected;
  }
  tab.focus();
}

function setUpTabs() {
  const tabs = [...document.querySelectorAll('[role="tab"]')];
  for (const tab of tabs) {
    tab.addEventListener('click', () => selectTab(tab));
    tab.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
      const step = event.key === 'ArrowRight' ? 1 : -1;
      selectTab(tabs[(tabs.indexOf(tab) + step + tabs.length) % tabs.length]);
    });
  }
}

// ---------- Start ----------

async function init() {
  $('bug-form').addEventListener('submit', handleSubmit);
  // Unticking "Include JavaScript errors" also removes them from untouched suggestions.
  $('include-errors').addEventListener('change', () => {
    if (draft) applySuggestions();
  });
  for (const field of Object.keys(FIELD_INPUTS)) {
    $(FIELD_INPUTS[field]).addEventListener('input', () => updateSuggestionHint(field));
  }
  $('cancel-btn').addEventListener('click', handleCancel);
  $('done-btn').addEventListener('click', closeThisTab);
  $('error-close-btn').addEventListener('click', closeThisTab);
  setUpTabs();

  try {
    if (savedCaptureId) {
      renderEvidence(await getCapture(savedCaptureId));
      return;
    }

    draft = await loadDraft(draftId);
    if (!draft) {
      showErrorView(
        'This capture is no longer available. It may already have been saved or cancelled, or it ' +
          'expired. Open BugSnap AI on the page and click Capture Bug again.'
      );
      return;
    }

    if (!draft.page?.url || !draft.screenshot || !draft.capturedAt) {
      showErrorView('This capture is incomplete (the page address, screenshot or time is missing). Open BugSnap AI on the page and click Capture Bug again.');
      return;
    }

    originalTabId = draft.tab?.id ?? null;
    // Browser information is recorded at capture time; older drafts read it here instead.
    environment = draft.environment;
    if (!environment) {
      const viewport =
        draft.tab?.width && draft.tab?.height ? { width: draft.tab.width, height: draft.tab.height } : null;
      environment = await getEnvironmentInfo({ viewport }).catch(() => null);
    }
    renderForm();
  } catch (error) {
    console.error('[BugSnap AI] Could not load capture:', error);
    showErrorView(error.message || 'Something went wrong while loading the capture.');
  }
}

init();
