// Review, approval and export of a capture's newest report.
//
// Rules:
//   - The original AI draft (reports.content) is never changed; edits go to reports.review.
//   - The captured evidence (captures table) is never changed by this service, except
//     the capture status (approved / analyzed) which follows the report.
//   - Every change sends the `revision` the user edited; a different current revision
//     means someone else changed the report first → 409, nothing is overwritten.
//   - Approval needs { confirm: true } and a complete, saved review.
//   - Approved reports are read-only until reopened, and are the only ones exported.
import { withTransaction } from '../db/pool.js';
import { captureRepository, reportRepository } from '../repositories/index.js';
import { CAPTURE_STATUS } from '../constants/captureStatus.js';
import { REPORT_STATUS } from '../constants/reportStatus.js';
import { validateReviewInput, checkApprovalReadiness } from '../validators/reportValidator.js';
import { AppError, NotFoundError } from '../utils/errors.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function assertValidCaptureId(id) {
  if (!UUID_PATTERN.test(id)) throw new AppError(400, 'Invalid capture ID.', undefined, { code: 'VALIDATION_FAILED' });
}

async function reportNotFound(captureId) {
  // Tell "no such capture" apart from "capture without report".
  if (!(await captureRepository.findById(captureId))) return new NotFoundError(`Capture ${captureId} was not found.`);
  return new AppError(404, 'This capture has not been analyzed yet.', undefined, { code: 'REPORT_NOT_FOUND' });
}

const approvedError = () =>
  new AppError(409, 'This report is approved and read-only. Reopen it to make changes.', undefined, { code: 'REPORT_APPROVED' });

function assertRevision(report, revision) {
  if (report.revision !== revision) {
    throw new AppError(
      409,
      'This report was changed somewhere else (for example in another tab). Reload it to see the latest version; your changes were not saved.',
      undefined,
      { code: 'REPORT_CONFLICT' }
    );
  }
}

/** Loads and locks the newest report inside a transaction, or throws 404. */
async function lockLatest(client, captureId) {
  const report = await reportRepository.findLatestByCaptureForUpdate(client, captureId);
  if (!report) throw await reportNotFound(captureId);
  return report;
}

/** @returns {Promise<object>} the newest report of the capture */
export async function getLatestReport(captureId) {
  assertValidCaptureId(captureId);
  const report = await reportRepository.findLatestByCapture(captureId);
  if (!report) throw await reportNotFound(captureId);
  return report;
}

/** PUT /api/captures/:id/report — saves the reviewer's edits; status becomes "reviewed". */
export async function saveReview(captureId, body) {
  assertValidCaptureId(captureId);
  const { revision, review } = validateReviewInput(body);

  return withTransaction(async (client) => {
    const report = await lockLatest(client, captureId);
    if (report.status === REPORT_STATUS.APPROVED) throw approvedError();
    assertRevision(report, revision);
    return reportRepository.saveReview(client, report.id, {
      review,
      severity: review.severity,
      priority: review.priority,
    });
  });
}

/** POST /api/captures/:id/report/approve — explicit approval of the saved review. */
export async function approveReport(captureId, body) {
  assertValidCaptureId(captureId);
  if (body?.confirm !== true) {
    throw new AppError(400, 'Approval must be confirmed explicitly ("confirm": true).', undefined, {
      code: 'APPROVAL_NOT_CONFIRMED',
    });
  }
  if (!Number.isInteger(body.revision)) {
    throw new AppError(400, 'Some fields are missing or invalid.', [{ field: 'revision', message: 'The report revision you reviewed is required.' }], {
      code: 'VALIDATION_FAILED',
    });
  }

  return withTransaction(async (client) => {
    const report = await lockLatest(client, captureId);
    if (report.status === REPORT_STATUS.APPROVED) throw approvedError();
    assertRevision(report, body.revision);

    const problems = checkApprovalReadiness(report.review);
    if (problems.length > 0) {
      throw new AppError(422, 'The report is not complete enough to approve.', problems, { code: 'REPORT_INCOMPLETE' });
    }
    const approved = await reportRepository.approve(client, report.id);
    await captureRepository.setStatus(client, captureId, CAPTURE_STATUS.APPROVED);
    return approved;
  });
}

/** POST /api/captures/:id/report/reopen — approved → reviewed, so it can be edited again. */
export async function reopenReport(captureId, body) {
  assertValidCaptureId(captureId);
  return withTransaction(async (client) => {
    const report = await lockLatest(client, captureId);
    if (report.status !== REPORT_STATUS.APPROVED) {
      throw new AppError(409, 'Only approved reports can be reopened.', undefined, { code: 'REPORT_NOT_APPROVED' });
    }
    if (Number.isInteger(body?.revision)) assertRevision(report, body.revision);
    const reopened = await reportRepository.reopen(client, report.id);
    await captureRepository.setStatus(client, captureId, CAPTURE_STATUS.ANALYZED);
    return reopened;
  });
}

/** The newest report, only if it is approved (exports). Also returns its capture. */
export async function getApprovedReportWithCapture(captureId) {
  const report = await getLatestReport(captureId);
  if (report.status !== REPORT_STATUS.APPROVED) {
    throw new AppError(409, 'Only approved reports can be exported. Review and approve the report first.', undefined, {
      code: 'REPORT_NOT_APPROVED',
    });
  }
  const capture = await captureRepository.findById(captureId);
  if (!capture) throw new NotFoundError(`Capture ${captureId} was not found.`);
  return { report, capture };
}
