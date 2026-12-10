// Hands a finished Instant Replay clip from the offscreen recorder to the capture form.
//
// Extension messages cannot carry video, so the clip is kept in the extension's own IndexedDB
// (readable only by BugSnap AI's extension pages, not by websites or content scripts). A clip
// is deleted when the bug is saved, the recording is removed, or the form is cancelled; clips
// older than one hour are deleted the next time any clip is stored or read.
const DB_NAME = 'bugsnap-instant-replay';
const STORE = 'clips';
export const CLIP_MAX_AGE_MS = 60 * 60 * 1000;
const CLIP_ID_PATTERN = /^[0-9a-f-]{36}$/;

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'clipId' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function withStore(mode, action) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE, mode);
      const result = action(transaction.objectStore(STORE));
      transaction.oncomplete = () => resolve(result?.result);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

export async function purgeExpiredClips(now = Date.now()) {
  const db = await openDb();
  try {
    await new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE, 'readwrite');
      const request = transaction.objectStore(STORE).openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        if (!(now - cursor.value.createdAt < CLIP_MAX_AGE_MS)) cursor.delete();
        cursor.continue();
      };
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

/** @param {{ clipId: string, blob: Blob, meta: object }} clip */
export async function saveClip(clip) {
  await purgeExpiredClips().catch(() => {});
  await withStore('readwrite', (store) => store.put({ ...clip, createdAt: Date.now() }));
}

/** @returns {Promise<{ clipId: string, blob: Blob, meta: object, createdAt: number } | null>} */
export async function loadClip(clipId) {
  if (!CLIP_ID_PATTERN.test(clipId || '')) return null;
  await purgeExpiredClips().catch(() => {});
  return (await withStore('readonly', (store) => store.get(clipId))) ?? null;
}

export async function deleteClip(clipId) {
  if (!CLIP_ID_PATTERN.test(clipId || '')) return;
  await withStore('readwrite', (store) => store.delete(clipId));
}

/** Number of stored clips (for tests and cleanup checks). */
export async function countClips() {
  return withStore('readonly', (store) => store.count());
}
