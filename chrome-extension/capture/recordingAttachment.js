// The Instant Replay clip on the capture page: preview and remove it before saving, upload it
// after the bug is saved, and say plainly whether that worked. A missing or failed recording
// never blocks saving the bug.
import { loadClip, deleteClip } from '../shared/replay/clipStore.js';
import { uploadRecording } from '../shared/apiClient.js';

const $ = (id) => document.getElementById(id);

const seconds = (ms) => `${Math.max(1, Math.round(ms / 1000))} s`;
const megabytes = (bytes) => `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

/**
 * @param {object | null} draftRecording - draft.recording from the popup
 */
export function createRecordingAttachment(draftRecording) {
  let clip = null;
  let objectUrl = null;
  let removed = false;
  let uploaded = false;

  function revoke() {
    const video = $('recording-preview');
    video.removeAttribute('src');
    video.load();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = null;
  }

  function showProblem(text) {
    $('recording-card').hidden = false;
    $('recording-attached').hidden = true;
    $('recording-problem').hidden = false;
    $('recording-problem').textContent = text;
  }

  async function render() {
    if (!draftRecording) return;
    if (draftRecording.status !== 'attached') {
      showProblem(draftRecording.message || 'No screen recording was attached.');
      return;
    }
    clip = await loadClip(draftRecording.clipId).catch(() => null);
    if (!clip) {
      showProblem('The screen recording is no longer available (it expired or was already used). The bug can still be saved with its screenshot.');
      return;
    }
    const { meta } = clip;
    objectUrl = URL.createObjectURL(clip.blob);
    const video = $('recording-preview');
    video.src = objectUrl;
    video.addEventListener('error', () => showProblem('This recording cannot be played, so it will not be uploaded. The bug can still be saved.'), { once: true });
    const target = draftRecording.targetSeconds;
    const coverage = meta.complete
      ? `the last ${seconds(meta.durationMs)} before the capture`
      : `${seconds(meta.durationMs)}: Instant Replay had not yet recorded ${target ? `${target} s` : 'the full duration'}`;
    $('recording-summary').textContent = `Video of ${coverage} · ${meta.width}×${meta.height} · ${megabytes(meta.sizeBytes)}`;
    $('recording-card').hidden = false;
    $('recording-attached').hidden = false;
    $('recording-remove-btn').addEventListener('click', remove);
  }

  async function remove() {
    removed = true;
    revoke();
    if (clip) await deleteClip(clip.clipId).catch(() => {});
    clip = null;
    $('recording-attached').hidden = true;
    $('recording-removed').hidden = false;
  }

  /** Whether a recording will be uploaded with the bug. */
  const willUpload = () => Boolean(clip) && !removed && !uploaded;

  function showUploadStatus(text, { failed = false } = {}) {
    $('ev-recording-section').hidden = false;
    $('ev-recording-status').textContent = text;
    $('ev-recording-status').classList.toggle('is-error', failed);
    $('ev-recording-retry-btn').hidden = !failed;
  }

  /** Uploads the clip for the saved bug; on failure offers Retry (the bug itself is saved). */
  async function upload(captureId) {
    if (!willUpload()) return;
    showUploadStatus('Uploading the screen recording…');
    $('ev-recording-retry-btn').onclick = () => upload(captureId);
    $('ev-recording-retry-btn').disabled = true;
    try {
      const saved = await uploadRecording(captureId, clip.blob, clip.meta);
      uploaded = true;
      await deleteClip(clip.clipId).catch(() => {});
      revoke();
      clip = null;
      showUploadStatus(`Recording saved successfully (${seconds(saved.durationMs)} of video).`);
    } catch (error) {
      console.error('[BugSnap AI] Recording upload failed:', error);
      showUploadStatus(`Video could not be attached: ${error.message} The bug was saved with its screenshot. You can retry the upload.`, { failed: true });
    } finally {
      $('ev-recording-retry-btn').disabled = false;
    }
  }

  /** Cancel: delete the clip from this browser. */
  async function discard() {
    revoke();
    if (clip) await deleteClip(clip.clipId).catch(() => {});
    clip = null;
  }

  return { render, upload, discard, willUpload };
}
