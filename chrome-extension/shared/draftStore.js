// Passes a capture (screenshot + page info) from the popup to the capture page.
//
// chrome.storage.session keeps data in memory only (never written to disk),
// is cleared when the browser closes, and is NOT readable by content scripts
// or web pages. That makes it a safe hand-over point for the screenshot.
const KEY_PREFIX = 'captureDraft:';
const MAX_DRAFT_AGE_MS = 60 * 60 * 1000; // drafts older than 1 hour are discarded
const DRAFT_ID_PATTERN = /^[0-9a-f-]{36}$/;

const keyFor = (draftId) => `${KEY_PREFIX}${draftId}`;

async function removeExpiredDrafts() {
  const all = await chrome.storage.session.get(null);
  const now = Date.now();
  const expiredKeys = Object.entries(all)
    .filter(([key, draft]) => key.startsWith(KEY_PREFIX) && now - Date.parse(draft?.createdAt) > MAX_DRAFT_AGE_MS)
    .map(([key]) => key);
  if (expiredKeys.length > 0) await chrome.storage.session.remove(expiredKeys);
}

export async function saveDraft(draft) {
  await removeExpiredDrafts();
  await chrome.storage.session.set({ [keyFor(draft.draftId)]: draft });
}

/** @returns {Promise<object | null>} */
export async function loadDraft(draftId) {
  if (!DRAFT_ID_PATTERN.test(draftId || '')) return null;
  const key = keyFor(draftId);
  const result = await chrome.storage.session.get(key);
  return result[key] ?? null;
}

export async function deleteDraft(draftId) {
  if (!DRAFT_ID_PATTERN.test(draftId || '')) return;
  await chrome.storage.session.remove(keyFor(draftId));
}
