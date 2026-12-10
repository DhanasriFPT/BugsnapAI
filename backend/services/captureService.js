// Business logic for bug captures: validate, assign an ID, store, list, update, delete.
import { randomUUID } from 'node:crypto';
import { validateCaptureInput, validateCaptureUpdate } from '../validators/captureValidator.js';
import { captureRepository, screenshotStore, recordingRepository, recordingStore } from '../repositories/index.js';
import { CAPTURE_STATUS } from '../constants/captureStatus.js';
import { AppError, NotFoundError } from '../utils/errors.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function assertValidId(id) {
  if (!UUID_PATTERN.test(id)) throw new AppError(400, 'Invalid capture ID.');
}

const notFound = (id) => new NotFoundError(`Capture ${id} was not found.`);

export async function createCapture(input) {
  const { data, screenshot } = validateCaptureInput(input);

  // The server generates the ID, so clients can't choose or reuse one.
  const id = randomUUID();
  // Save the image first: if the database insert then fails, we remove it again.
  const { fileName, sizeBytes } = await screenshotStore.save(id, screenshot.buffer, screenshot.extension);

  try {
    return await captureRepository.create({
      id,
      status: CAPTURE_STATUS.DRAFT,
      ...data,
      screenshot: { fileName, mimeType: screenshot.mimeType, sizeBytes },
    });
  } catch (error) {
    // Don't leave an orphan screenshot behind if the metadata could not be saved.
    await screenshotStore.remove(fileName).catch(() => {});
    throw error;
  }
}

/** Capture summaries for the dashboard, newest first. */
export function listCaptures() {
  return captureRepository.listSummaries();
}

export async function getCapture(id) {
  assertValidId(id);
  const record = await captureRepository.findById(id);
  if (!record) throw notFound(id);
  return record;
}

export async function updateCapture(id, input) {
  assertValidId(id);
  const changes = validateCaptureUpdate(input);
  const record = await captureRepository.update(id, changes);
  if (!record) throw notFound(id);
  return record;
}

export async function deleteCapture(id) {
  assertValidId(id);
  // The recording row is deleted with the capture (ON DELETE CASCADE); its file is removed below.
  const recordingFile = (await recordingRepository.findByCaptureId(id))?.fileName ?? null;
  const fileName = await captureRepository.delete(id);
  if (!fileName) throw notFound(id);
  // The capture is already gone; a leftover image file should not fail the request.
  await screenshotStore.remove(fileName).catch((error) => {
    console.error(`[BugSnap AI] Could not delete screenshot for capture ${id}: ${error.code || error.message}`);
  });
  if (recordingFile) {
    await recordingStore.remove(recordingFile).catch((error) => {
      console.error(`[BugSnap AI] Could not delete the recording of capture ${id}: ${error.code || error.message}`);
    });
  }
}

export async function getScreenshotFile(id) {
  const record = await getCapture(id);
  // resolvePath validates the stored file name (throws on anything unsafe).
  screenshotStore.resolvePath(record.screenshot.fileName);
  return {
    directory: screenshotStore.directory,
    fileName: record.screenshot.fileName,
    mimeType: record.screenshot.mimeType,
  };
}
