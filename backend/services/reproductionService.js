// Recording attempts to reproduce a bug. Only real attempts are stored: nothing is created
// automatically and nothing is back-filled for older bugs.
import { captureRepository, reproductionRepository } from '../repositories/index.js';
import { validateReproductionAttempt } from '../validators/reproductionValidator.js';
import { AppError, NotFoundError } from '../utils/errors.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

async function assertCapture(captureId) {
  if (!UUID_PATTERN.test(captureId)) throw new AppError(400, 'Invalid capture ID.');
  if (!(await captureRepository.findById(captureId))) throw new NotFoundError(`Capture ${captureId} was not found.`);
}

function assertAttemptId(id) {
  if (!UUID_PATTERN.test(id)) throw new AppError(400, 'Invalid reproduction attempt ID.');
}

export async function listAttempts(captureId) {
  await assertCapture(captureId);
  return reproductionRepository.listByCapture(captureId);
}

export async function recordAttempt(captureId, body) {
  await assertCapture(captureId);
  return reproductionRepository.create(captureId, validateReproductionAttempt(body));
}

export async function updateAttempt(captureId, attemptId, body) {
  await assertCapture(captureId);
  assertAttemptId(attemptId);
  const updated = await reproductionRepository.update(captureId, attemptId, validateReproductionAttempt(body, { partial: true }));
  if (!updated) throw new NotFoundError(`Reproduction attempt ${attemptId} was not found.`);
  return updated;
}

export async function deleteAttempt(captureId, attemptId) {
  await assertCapture(captureId);
  assertAttemptId(attemptId);
  if (!(await reproductionRepository.delete(captureId, attemptId))) {
    throw new NotFoundError(`Reproduction attempt ${attemptId} was not found.`);
  }
}
