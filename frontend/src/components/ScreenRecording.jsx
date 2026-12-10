// Instant Replay screen recording of a bug: the clip the BugSnap AI extension recorded in the
// seconds before the tester pressed Capture Bug. Shown in the evidence column of Bug details.
// The video streams from GET /api/captures/:id/recording/video (Range requests, so seeking works).
import { useRef, useState } from 'react';
import ConfirmDialog from './ConfirmDialog.jsx';
import Icon from './Icon.jsx';
import { deleteRecording, toApiUrl } from '../services/api.js';
import { formatDateTime } from '../utils/format.js';

const SPEEDS = [0.5, 1, 1.5, 2];

export function formatClipDuration(ms) {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = String(totalSeconds % 60).padStart(2, '0');
  return `${minutes}:${seconds}`;
}

const formatSize = (bytes) => (bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

function ScreenRecording({ captureId, recording: initialRecording }) {
  const videoRef = useRef(null);
  const [recording, setRecording] = useState(initialRecording || null);
  const [videoState, setVideoState] = useState('loading'); // loading | ready | error
  const [speed, setSpeed] = useState(1);
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [deletedNote, setDeletedNote] = useState('');

  if (!recording) {
    return (
      <section className="evidence-block" aria-labelledby="recording-heading" data-testid="screen-recording">
        <h3 id="recording-heading">Screen Recording</h3>
        <p className="small muted" data-testid="no-recording">
          {deletedNote || 'No screen recording attached.'}
        </p>
      </section>
    );
  }

  const videoUrl = toApiUrl(recording.url);
  const downloadUrl = toApiUrl(recording.downloadUrl);

  function seekBy(seconds) {
    const video = videoRef.current;
    if (!video) return;
    const end = Number.isFinite(video.duration) ? video.duration : recording.durationMs / 1000;
    video.currentTime = Math.min(Math.max(0, video.currentTime + seconds), end);
  }

  function changeSpeed(event) {
    const value = Number(event.target.value);
    setSpeed(value);
    if (videoRef.current) videoRef.current.playbackRate = value;
  }

  function openFullscreen() {
    videoRef.current?.requestFullscreen?.().catch(() => {});
  }

  async function confirmDelete() {
    setDeleting(true);
    setDeleteError('');
    try {
      await deleteRecording(captureId);
      setConfirming(false);
      setRecording(null);
      setDeletedNote('The screen recording was deleted.');
    } catch (error) {
      setDeleteError(error.message);
    } finally {
      setDeleting(false);
    }
  }

  return (
    <section className="evidence-block" aria-labelledby="recording-heading" data-testid="screen-recording">
      <h3 id="recording-heading">Screen Recording</h3>

      {videoState === 'error' ? (
        <p className="notice notice-error" role="alert" data-testid="recording-error">
          The screen recording could not be played. You can still try downloading it.
        </p>
      ) : (
        <div className="recording-frame">
          <video
            ref={videoRef}
            src={videoUrl}
            controls
            preload="metadata"
            playsInline
            data-testid="recording-video"
            aria-label="Screen recording of the bug"
            onLoadedMetadata={() => setVideoState('ready')}
            onError={() => setVideoState('error')}
          />
          {videoState === 'loading' && (
            <p className="recording-loading small" role="status">
              Loading video…
            </p>
          )}
        </div>
      )}

      {videoState !== 'error' && (
        <div className="recording-controls" role="group" aria-label="Playback controls">
          <button type="button" className="btn btn-secondary btn-small" onClick={() => seekBy(-5)} disabled={videoState !== 'ready'}>
            −5 s
          </button>
          <button type="button" className="btn btn-secondary btn-small" onClick={() => seekBy(5)} disabled={videoState !== 'ready'}>
            +5 s
          </button>
          <label className="recording-speed">
            <span>Speed</span>
            <select value={speed} onChange={changeSpeed} data-testid="recording-speed">
              {SPEEDS.map((value) => (
                <option key={value} value={value}>
                  {value}×
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="btn btn-secondary btn-small" onClick={openFullscreen} disabled={videoState !== 'ready'}>
            Fullscreen
          </button>
        </div>
      )}

      <dl className="info-list recording-info">
        <div className="info-row">
          <dt>Duration</dt>
          <dd data-testid="recording-duration">{formatClipDuration(recording.durationMs)}</dd>
        </div>
        {recording.recordedFrom && (
          <div className="info-row">
            <dt>Recorded</dt>
            <dd>
              {formatDateTime(recording.recordedFrom)}
              {recording.recordedUntil && ` – ${formatDateTime(recording.recordedUntil)}`}
            </dd>
          </div>
        )}
        <div className="info-row">
          <dt>Attached</dt>
          <dd>{formatDateTime(recording.createdAt)}</dd>
        </div>
        <div className="info-row">
          <dt>Status</dt>
          <dd data-testid="recording-status">{recording.processingStatus === 'ready' ? 'Ready' : recording.processingStatus}</dd>
        </div>
        <div className="info-row">
          <dt>Video</dt>
          <dd>
            {[recording.width && recording.height && `${recording.width} × ${recording.height}`, formatSize(recording.sizeBytes), 'WebM']
              .filter(Boolean)
              .join(' · ')}
          </dd>
        </div>
      </dl>

      <div className="recording-actions">
        <a className="btn btn-secondary btn-small" href={downloadUrl} download data-testid="recording-download">
          <Icon name="download" size={14} /> Download
        </a>
        <button type="button" className="btn btn-ghost-danger btn-small" onClick={() => setConfirming(true)} data-testid="recording-delete">
          <Icon name="trash" size={14} /> Delete recording
        </button>
      </div>

      <ConfirmDialog
        open={confirming}
        title="Delete screen recording?"
        confirmLabel="Delete recording"
        busyLabel="Deleting…"
        busy={deleting}
        error={deleteError}
        onConfirm={confirmDelete}
        onCancel={() => {
          setConfirming(false);
          setDeleteError('');
        }}
      >
        The video is removed permanently. The bug, its screenshot and its report are kept.
      </ConfirmDialog>
    </section>
  );
}

export default ScreenRecording;
