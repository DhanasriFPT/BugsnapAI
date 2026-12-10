// HTTP layer for Instant Replay recordings of a capture.
import * as recordingService from '../services/recordingService.js';

const videoUrl = (captureId) => `/api/captures/${captureId}/recording/video`;

/** Recording metadata as the API returns it (the file name on disk is not exposed). */
export function toRecordingResponse(recording) {
  if (!recording) return null;
  const { fileName, ...rest } = recording; // eslint-disable-line no-unused-vars
  return { ...rest, url: videoUrl(recording.captureId), downloadUrl: `${videoUrl(recording.captureId)}?download=1` };
}

// POST /api/captures/:id/recording   (body: the WebM video, Content-Type: video/webm)
export async function uploadRecording(req, res) {
  const recording = await recordingService.uploadRecording(req.params.id, {
    body: req.body,
    contentType: req.get('content-type'),
    headers: req.headers,
  });
  res.status(201).location(`/api/captures/${req.params.id}/recording`).json(toRecordingResponse(recording));
}

// GET /api/captures/:id/recording
export async function getRecording(req, res) {
  res.set('Cache-Control', 'no-store');
  res.json(toRecordingResponse(await recordingService.getRecording(req.params.id)));
}

// GET /api/captures/:id/recording/video[?download=1]  — supports Range requests (seeking).
export async function streamRecording(req, res) {
  const { directory, recording } = await recordingService.getRecordingFile(req.params.id);
  res.set({
    'Content-Type': 'video/webm',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, max-age=3600',
  });
  if (req.query.download === '1') {
    res.attachment(`bugsnap-recording-${recording.captureId}.webm`);
  }
  res.sendFile(recording.fileName, { root: directory, acceptRanges: true });
}

// DELETE /api/captures/:id/recording
export async function deleteRecording(req, res) {
  await recordingService.deleteRecording(req.params.id);
  res.status(204).end();
}
