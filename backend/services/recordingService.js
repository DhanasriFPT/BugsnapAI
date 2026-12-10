// Instant Replay recordings attached to captures: upload, read, stream, delete and retention.
//
// The extension uploads a clip only after the tester saved the bug. Each upload is checked
// before anything is stored: size, type, and the WebM structure itself (utils/webm.js). The
// video is written to uploads/recordings and only then recorded in the database; if the
// database insert fails, the file is removed again.
import { randomUUID } from 'node:crypto';
import config from '../config/env.js';
import { recordingRepository, recordingStore } from '../repositories/index.js';
import { getCapture } from './captureService.js';
import { inspectWebm } from '../utils/webm.js';
import { AppError, NotFoundError, ValidationError } from '../utils/errors.js';

const MAX_DURATION_MS = 10 * 60 * 1000;
const DIMENSION_LIMIT = 10_000;
const RETENTION_CHECK_MS = 6 * 60 * 60 * 1000;

const notFound = (captureId) => new NotFoundError(`Capture ${captureId} has no screen recording.`);

function optionalTimestamp(value, field, errors) {
  if (value === undefined || value === '') return null;
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime()) || String(value).length > 40) {
    errors.push({ field, message: 'Must be an ISO 8601 date and time.' });
    return null;
  }
  return date.toISOString();
}

function optionalDimension(value, field, errors) {
  if (value === undefined || value === '') return null;
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1 || number > DIMENSION_LIMIT) {
    errors.push({ field, message: `Must be a whole number from 1 to ${DIMENSION_LIMIT}.` });
    return null;
  }
  return number;
}

/**
 * @param {string} captureId
 * @param {{ body: unknown, contentType: string|undefined, headers: Record<string, string|undefined> }} upload
 */
export async function uploadRecording(captureId, { body, contentType, headers }) {
  await getCapture(captureId); // 400 for a bad ID, 404 for an unknown capture
  if (!/^video\/webm(\s*;.*)?$/i.test(contentType || '')) {
    throw new AppError(415, 'Screen recordings must be uploaded as video/webm.', undefined, { code: 'RECORDING_TYPE_NOT_SUPPORTED' });
  }
  if (!Buffer.isBuffer(body) || body.length === 0) {
    throw new AppError(400, 'The screen recording is empty.', undefined, { code: 'RECORDING_EMPTY' });
  }
  if (body.length > config.maxRecordingBytes) {
    throw new AppError(413, `The screen recording is too large. Recordings must be smaller than ${config.maxRecordingMb} MB.`, undefined, { code: 'RECORDING_TOO_LARGE' });
  }

  const errors = [];
  const declaredMs = Number(headers['x-recording-duration-ms']);
  const recordedFrom = optionalTimestamp(headers['x-recording-started-at'], 'recordedFrom', errors);
  const recordedUntil = optionalTimestamp(headers['x-recording-ended-at'], 'recordedUntil', errors);
  const declaredWidth = optionalDimension(headers['x-recording-width'], 'width', errors);
  const declaredHeight = optionalDimension(headers['x-recording-height'], 'height', errors);
  if (recordedFrom && recordedUntil && recordedFrom > recordedUntil) errors.push({ field: 'recordedFrom', message: 'Must not be after recordedUntil.' });

  const media = inspectWebm(body);
  if (!media.ok) {
    throw new AppError(422, `The upload is not a valid screen recording: ${media.reason}.`, undefined, { code: 'RECORDING_INVALID' });
  }
  // The duration written in the file wins; the declared one is used only when the file has none.
  const durationMs = media.durationMs ?? (Number.isInteger(declaredMs) ? declaredMs : NaN);
  if (!Number.isInteger(durationMs) || durationMs < 1 || durationMs > MAX_DURATION_MS) {
    errors.push({ field: 'durationMs', message: 'X-Recording-Duration-Ms must be a whole number of milliseconds from 1 to 600000.' });
  }
  if (errors.length) throw new ValidationError(errors);

  if (await recordingRepository.findByCaptureId(captureId)) {
    throw new AppError(409, 'This bug already has a screen recording. Delete it first to attach another one.', undefined, { code: 'RECORDING_EXISTS' });
  }

  const id = randomUUID();
  const { fileName, sizeBytes } = await recordingStore.save(id, body);
  try {
    const recording = await recordingRepository.create({
      id,
      captureId,
      fileName,
      mimeType: 'video/webm',
      sizeBytes,
      durationMs,
      width: media.width ?? declaredWidth,
      height: media.height ?? declaredHeight,
      codec: media.codec,
      recordedFrom,
      recordedUntil,
      createdBy: 'BugSnap AI extension',
    });
    console.log(`[BugSnap AI] Screen recording ${id} saved for capture ${captureId}: ${sizeBytes} bytes, ${durationMs} ms, ${media.codec}.`);
    return recording;
  } catch (error) {
    await recordingStore.remove(fileName).catch(() => {});
    throw error;
  }
}

/** @returns {Promise<object | null>} the capture's recording metadata, or null */
export async function findRecording(captureId) {
  return recordingRepository.findByCaptureId(captureId);
}

export async function getRecording(captureId) {
  await getCapture(captureId);
  const recording = await recordingRepository.findByCaptureId(captureId);
  if (!recording) throw notFound(captureId);
  return recording;
}

export async function getRecordingFile(captureId) {
  const recording = await getRecording(captureId);
  recordingStore.resolvePath(recording.fileName); // validates the stored name
  return { directory: recordingStore.directory, recording };
}

export async function deleteRecording(captureId) {
  await getCapture(captureId);
  const fileName = await recordingRepository.deleteByCaptureId(captureId);
  if (!fileName) throw notFound(captureId);
  await removeFile(fileName, captureId);
}

async function removeFile(fileName, captureId) {
  await recordingStore.remove(fileName).catch((error) => {
    console.error(`[BugSnap AI] Could not delete the recording file of capture ${captureId}: ${error.code || error.message}`);
  });
}

/**
 * Retention policy: deletes recordings older than RECORDING_RETENTION_DAYS (the bug stays).
 * @returns {Promise<number>} how many were deleted
 */
export async function purgeExpiredRecordings(now = new Date()) {
  if (!config.recordingRetentionDays) return 0;
  const before = new Date(now.getTime() - config.recordingRetentionDays * 24 * 60 * 60 * 1000);
  const expired = await recordingRepository.listCreatedBefore(before);
  for (const recording of expired) {
    await recordingRepository.deleteByCaptureId(recording.captureId);
    await removeFile(recording.fileName, recording.captureId);
  }
  if (expired.length) console.log(`[BugSnap AI] Deleted ${expired.length} screen recording(s) older than ${config.recordingRetentionDays} days.`);
  return expired.length;
}

/** Runs the retention policy now and every few hours (only when it is switched on). */
export function scheduleRecordingRetention() {
  if (!config.recordingRetentionDays) return null;
  const runPurge = () => purgeExpiredRecordings().catch((error) => console.error('[BugSnap AI] Recording retention failed:', error.message));
  runPurge();
  const timer = setInterval(runPurge, RETENTION_CHECK_MS);
  timer.unref?.();
  return timer;
}
