// FlowPilot (FDETracker) integration: connection status and "Create Bug in FlowPilot".
//
// Creating a Bug work item (POST /api/captures/:id/flowpilot), step by step:
//   1. The request must say { confirm: true }; nothing is sent automatically.
//   2. Only the newest report, APPROVED, at the revision the user reviewed.
//   3. The BugSnap AI account signs in; the target project (FLOWPILOT_PROJECT_KEY) must exist,
//      be ACTIVE and be owned by that account, which needs work_items:create.
//   4. Reserve the submission (one row per report, locked together with the report):
//        created          → 409, the existing work item is returned (no second item)
//        pending (fresh)  → 409, another submission is running
//        failed           → retry allowed
//        unknown / stale  → FlowPilot may already have it: look for its tracking label first
//   5. POST /api/work-items (type BUG); record created / failed / unknown.
//   6. Upload the screenshot when requested. A failed upload keeps the work item.
//
// Logging rule: IDs, keys, kinds and HTTP statuses only; never report text, passwords or tokens.
import fs from 'node:fs/promises';
import config from '../config/env.js';
import { withTransaction } from '../db/pool.js';
import { flowpilotRepository, reportRepository, screenshotStore } from '../repositories/index.js';
import { REPORT_STATUS } from '../constants/reportStatus.js';
import { AppError } from '../utils/errors.js';
import { buildReportDocument } from '../export/reportDocument.js';
import { FlowPilotError, flowPilotApi, getSession, missingFlowPilotSettings } from '../flowpilot/client.js';
import { buildFlowPilotDraft, buildWorkItemPayload, trackingLabelFor } from '../flowpilot/mapping.js';
import { validateFlowPilotSubmission } from '../validators/flowpilotValidator.js';
import { assertValidCaptureId, getApprovedReportWithCapture, getLatestReport } from './reportService.js';

// What the BugSnap AI account needs in FlowPilot, and nothing more.
export const REQUIRED_PERMISSIONS = [
  ['projects', 'view', 'find the BugSnap AI project'],
  ['work_items', 'view', 'check for an existing work item before retrying'],
  ['work_items', 'create', 'create Bug work items and upload screenshots'],
];
const ALLOWED_EXTRA = new Set(['dashboard:view']);
const hasPermission = (permissions, module, action) =>
  permissions.includes(`${module}:${action}`) || permissions.includes(`${module}:manage`);

const MAX_FLOWPILOT_ATTACHMENT_BYTES = 10 * 1024 * 1024; // FlowPilot's own limit
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// ---- errors ------------------------------------------------------------------------------------

function flowPilotErrorMessages() {
  return {
    'not-configured': [503, 'FLOWPILOT_NOT_CONFIGURED', 'FlowPilot is not set up on this BugSnap AI server. Add the FLOWPILOT_* settings to backend/.env and restart the backend.'],
    auth: [502, 'FLOWPILOT_AUTH_FAILED', 'FlowPilot rejected the BugSnap AI account. Check FLOWPILOT_EMAIL and FLOWPILOT_PASSWORD in backend/.env, and that the account is active in FlowPilot.'],
    forbidden: [403, 'FLOWPILOT_PERMISSION_DENIED', 'The BugSnap AI account does not have permission for this in FlowPilot.'],
    'not-found': [404, 'FLOWPILOT_NOT_FOUND', 'FlowPilot could not find this project or work item, or the BugSnap AI account cannot see it.'],
    conflict: [409, 'FLOWPILOT_CONFLICT', 'FlowPilot refused the request.'],
    validation: [422, 'FLOWPILOT_REJECTED', 'FlowPilot rejected the request. Check the fields below.'],
    'too-large': [422, 'FLOWPILOT_ATTACHMENT_TOO_LARGE', 'FlowPilot refused the file: it is too large.'],
    'unsupported-type': [422, 'FLOWPILOT_ATTACHMENT_TYPE', 'FlowPilot refused the file type.'],
    'rate-limit': [429, 'FLOWPILOT_RATE_LIMITED', 'FlowPilot is receiving too many requests. Please wait and try again.'],
    timeout: [504, 'FLOWPILOT_TIMEOUT', 'FlowPilot did not respond in time. Please try again.'],
    network: [502, 'FLOWPILOT_UNAVAILABLE', `FlowPilot cannot be reached at ${config.flowpilot.apiUrl}. Is it running?`],
    unavailable: [502, 'FLOWPILOT_UNAVAILABLE', 'FlowPilot is unavailable right now. Please try again later.'],
    'invalid-response': [502, 'FLOWPILOT_INVALID_RESPONSE', 'FlowPilot sent an answer BugSnap AI could not read. Please try again.'],
  };
}

/** FlowPilotError → AppError with a clear message (FlowPilot's own "detail" is added when useful). */
export function toFlowPilotAppError(error, action = 'FlowPilot request') {
  if (!(error instanceof FlowPilotError)) return error;
  const [status, code, message] = flowPilotErrorMessages()[error.kind] || flowPilotErrorMessages().unavailable;
  const withDetail = error.detail && ['forbidden', 'conflict', 'not-found', 'validation'].includes(error.kind) ? `${message} FlowPilot says: ${error.detail}` : message;
  return new AppError(status, withDetail, error.details.length ? error.details : undefined, {
    code,
    logMessage: `${action} failed: ${error.kind} (${error.message})`,
    retryAfterSeconds: error.retryAfterSeconds,
  });
}

// ---- connection status ------------------------------------------------------------------------------

const projectUrl = (id) => `${config.flowpilot.webUrl}/projects/${encodeURIComponent(id)}`;
const workItemUrl = (id) => `${config.flowpilot.webUrl}/work-items/${encodeURIComponent(id)}`;

/** The target project as the BugSnap AI account sees it (null if not found). */
async function findProject() {
  const projects = await flowPilotApi('/api/projects', { query: { limit: 100 } });
  if (!Array.isArray(projects)) throw new FlowPilotError('invalid-response', 'Project list is not a list');
  return projects.find((p) => String(p.key).toUpperCase() === config.flowpilot.projectKey) || null;
}

/**
 * Checks everything the integration needs. Never returns the email, password or token.
 * @returns {Promise<object>}
 */
export async function getStatus() {
  const base = { apiUrl: config.flowpilot.apiUrl, webUrl: config.flowpilot.webUrl, projectKey: config.flowpilot.projectKey };
  const missing = missingFlowPilotSettings();
  if (missing.length > 0) return { ...base, configured: false, status: 'not-configured', connected: false, missingSettings: missing };

  // The account's CURRENT role and permissions (an admin may have changed them since sign-in).
  let user;
  try {
    await getSession();
    user = await flowPilotApi('/api/auth/me');
    if (!user?.id) throw new FlowPilotError('invalid-response', '/api/auth/me without a user');
  } catch (error) {
    const appError = toFlowPilotAppError(error, 'FlowPilot sign-in');
    return { ...base, configured: true, status: 'error', connected: false, error: { code: appError.code, message: appError.message, httpStatus: appError.statusCode } };
  }

  const permissions = Array.isArray(user.permissions) ? user.permissions : [];
  const checks = [{ id: 'account', ok: true, label: 'Sign-in', message: `Signed in as ${user.name}${user.role_name ? ` (role: ${user.role_name})` : ''}.` }];

  const missingPermissions = REQUIRED_PERMISSIONS.filter(([module, action]) => !hasPermission(permissions, module, action));
  checks.push({
    id: 'permissions',
    ok: missingPermissions.length === 0,
    label: 'Permissions',
    message:
      missingPermissions.length === 0
        ? 'The account can view projects and create and view work items.'
        : `Missing: ${missingPermissions.map(([m, a, why]) => `${m}:${a} (to ${why})`).join('; ')}.`,
  });

  let project = null;
  try {
    project = hasPermission(permissions, 'projects', 'view') ? await findProject() : null;
  } catch (error) {
    const appError = toFlowPilotAppError(error, 'FlowPilot project lookup');
    return { ...base, configured: true, status: 'error', connected: false, error: { code: appError.code, message: appError.message, httpStatus: appError.statusCode } };
  }
  const ownsProject = project && (project.owner_id === user.id || hasPermission(permissions, 'work_items', 'manage'));
  checks.push({
    id: 'project',
    ok: Boolean(project && ownsProject && project.status === 'ACTIVE'),
    label: `Project ${config.flowpilot.projectKey}`,
    message: !project
      ? `No project with key ${config.flowpilot.projectKey} is visible to the BugSnap AI account. Create it in FlowPilot with this account as its owner.`
      : !ownsProject
        ? `"${project.name}" is owned by ${project.owner_name || 'another account'}. It must be owned by the BugSnap AI account to create work items in it.`
        : project.status !== 'ACTIVE'
          ? `"${project.name}" is inactive. FlowPilot accepts new work items only in active projects.`
          : `"${project.name}" is active and owned by this account.`,
  });

  // Least privilege: anything beyond what the integration needs is reported.
  const required = new Set(REQUIRED_PERMISSIONS.map(([m, a]) => `${m}:${a}`));
  const extraPermissions = permissions.filter((p) => !required.has(p) && !ALLOWED_EXTRA.has(p)).sort();

  const ready = checks.every((check) => check.ok);
  return {
    ...base,
    configured: true,
    status: ready ? 'connected' : 'needs-attention',
    connected: ready,
    account: { name: user.name, role: user.role_name || null },
    project: project ? { id: project.id, key: project.key, name: project.name, status: project.status, url: projectUrl(project.id) } : null,
    checks,
    extraPermissions,
  };
}

/** Throws a clear error unless the account and project are ready; returns { project }. */
async function requireReady() {
  const status = await getStatus();
  if (status.status === 'not-configured') {
    throw new AppError(503, flowPilotErrorMessages()['not-configured'][2], undefined, { code: 'FLOWPILOT_NOT_CONFIGURED' });
  }
  if (status.status === 'error') throw new AppError(status.error.httpStatus || 502, status.error.message, undefined, { code: status.error.code });
  if (!status.connected) {
    const failed = status.checks.filter((check) => !check.ok);
    throw new AppError(409, 'FlowPilot is not ready for BugSnap AI. See Settings → FlowPilot integration.', failed.map((c) => ({ field: c.id, message: c.message })), {
      code: 'FLOWPILOT_NOT_READY',
    });
  }
  return status;
}

// ---- report → FlowPilot draft --------------------------------------------------------------------------

function publicSubmission(submission) {
  if (!submission) return null;
  const { projectId, ...rest } = submission;
  return rest;
}

/** GET /api/captures/:id/flowpilot — the draft for the form, plus any existing work item. */
export async function getCaptureFlowPilot(captureId) {
  assertValidCaptureId(captureId);
  const report = await getLatestReport(captureId);
  const submissions = (await flowpilotRepository.listByCapture(captureId)).map(publicSubmission);
  const current = submissions.find((s) => s.reportId === report.id) || null;
  const base = {
    report: { id: report.id, version: report.version, status: report.status, revision: report.revision },
    submission: current,
    previousSubmissions: submissions.filter((s) => s !== current && s.status === 'created'),
  };
  if (report.status !== REPORT_STATUS.APPROVED) return { ...base, draft: null };

  const { capture } = await getApprovedReportWithCapture(captureId);
  const doc = buildReportDocument(report, capture);
  return {
    ...base,
    draft: {
      ...buildFlowPilotDraft(doc),
      trackingLabel: trackingLabelFor(report.id),
      screenshot: {
        mimeType: capture.screenshot.mimeType,
        sizeBytes: capture.screenshot.sizeBytes,
        attachable: ['image/png', 'image/jpeg'].includes(capture.screenshot.mimeType) && capture.screenshot.sizeBytes <= MAX_FLOWPILOT_ATTACHMENT_BYTES,
      },
    },
  };
}

// ---- submission --------------------------------------------------------------------------------------------

function readCreatedItem(body) {
  if (typeof body?.id !== 'string' || typeof body?.key !== 'string' || !/^[A-Z][A-Z0-9]*-\d+$/.test(body.key)) {
    throw new FlowPilotError('invalid-response', 'Create work item answer without id/key');
  }
  return { workItemId: body.id, workItemKey: body.key };
}

/** A work item created earlier for this report (found by its tracking label), or null. */
async function findTrackedItem(projectId, trackingLabel) {
  const items = await flowPilotApi('/api/work-items', { query: { project_id: projectId, limit: 100 } });
  const found = Array.isArray(items) ? items.find((item) => Array.isArray(item.labels) && item.labels.includes(trackingLabel)) : null;
  return found ? readCreatedItem(found) : null;
}

async function readScreenshot(capture) {
  const mime = capture.screenshot.mimeType;
  if (!['image/png', 'image/jpeg'].includes(mime)) return { skip: 'The screenshot type is not allowed (PNG or JPEG only).' };
  let buffer;
  try {
    buffer = await fs.readFile(screenshotStore.resolvePath(capture.screenshot.fileName));
  } catch {
    return { skip: 'The screenshot file is missing on the BugSnap AI server.' };
  }
  const valid =
    mime === 'image/png'
      ? buffer.subarray(0, 8).equals(PNG_MAGIC) && buffer.subarray(12, 16).toString('latin1') === 'IHDR'
      : buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff && buffer.at(-2) === 0xff && buffer.at(-1) === 0xd9;
  if (!valid) return { skip: 'The screenshot file is not a valid image.' };
  if (buffer.length > MAX_FLOWPILOT_ATTACHMENT_BYTES) return { skip: 'The screenshot is larger than FlowPilot\'s 10 MB attachment limit.' };
  return { buffer, mime, extension: mime === 'image/png' ? 'png' : 'jpg' };
}

async function attachScreenshot(workItemId, capture) {
  const file = await readScreenshot(capture);
  if (file.skip) return ['skipped', file.skip];
  const form = new FormData();
  form.append('file', new Blob([file.buffer], { type: file.mime }), `bugsnap-screenshot-${capture.id.split('-')[0]}.${file.extension}`);
  try {
    await flowPilotApi(`/api/work-items/${encodeURIComponent(workItemId)}/attachments`, { method: 'POST', formData: form });
    return ['attached', ''];
  } catch (error) {
    const appError = toFlowPilotAppError(error, `Attach screenshot to FlowPilot work item ${workItemId}`);
    console.error(`[BugSnap AI] Screenshot upload to FlowPilot failed: ${appError.logMessage || appError.message}`);
    return ['failed', appError.message];
  }
}

const notApprovedError = () =>
  new AppError(409, 'Only approved reports can be sent to FlowPilot. Review and approve the report first.', undefined, {
    code: 'REPORT_NOT_APPROVED',
  });
const conflictError = () =>
  new AppError(409, 'This report was changed somewhere else. Reload it before sending it to FlowPilot.', undefined, { code: 'REPORT_CONFLICT' });

async function reserve(captureId, input, { project, trackingLabel }) {
  return withTransaction(async (client) => {
    const report = await reportRepository.findLatestByCaptureForUpdate(client, captureId);
    if (!report || report.status !== REPORT_STATUS.APPROVED) throw notApprovedError();
    if (report.revision !== input.revision) throw conflictError();

    const existing = await flowpilotRepository.findByReportForUpdate(client, report.id);
    if (existing?.status === 'created') {
      throw new AppError(409, `This report was already sent to FlowPilot as ${existing.workItem.key}.`, undefined, {
        code: 'FLOWPILOT_ALREADY_SUBMITTED',
      });
    }
    if (existing?.status === 'pending' && !existing.stale) {
      throw new AppError(409, 'This report is being sent to FlowPilot right now. Please wait for it to finish.', undefined, {
        code: 'FLOWPILOT_SUBMISSION_IN_PROGRESS',
      });
    }
    const uncertain = existing?.status === 'unknown' || existing?.status === 'pending';
    const submission = await flowpilotRepository.reserve(client, {
      captureId,
      reportId: report.id,
      reportVersion: report.version,
      trackingLabel,
      projectId: project.id,
      projectKey: project.key,
      priority: input.priority,
    });
    return { submission, uncertain, previousProjectId: existing?.projectId };
  });
}

/** POST /api/captures/:id/flowpilot */
export async function submitBug(captureId, body) {
  assertValidCaptureId(captureId);
  const input = validateFlowPilotSubmission(body);

  const { report, capture } = await getApprovedReportWithCapture(captureId).catch((error) => {
    if (error.code === 'REPORT_NOT_APPROVED') throw notApprovedError();
    throw error;
  });
  if (report.revision !== input.revision) throw conflictError();

  const status = await requireReady();
  const project = status.project;
  const trackingLabel = trackingLabelFor(report.id);
  const { submission, uncertain, previousProjectId } = await reserve(captureId, input, { project, trackingLabel });

  const finishCreated = async ({ workItemId, workItemKey }, how) => {
    const created = await flowpilotRepository.markCreated(submission.id, { workItemId, workItemKey, workItemUrl: workItemUrl(workItemId) });
    console.log(`[BugSnap AI] Capture ${captureId} report v${report.version} ${how} FlowPilot work item ${workItemKey}.`);
    return created;
  };

  // An earlier attempt may have created the work item without us hearing back: look for it first.
  if (uncertain) {
    let found;
    try {
      found = await findTrackedItem(previousProjectId || project.id, trackingLabel);
    } catch (error) {
      await flowpilotRepository.markFailed(submission.id, 'unknown', { code: 'FLOWPILOT_CHECK_FAILED', message: 'Could not check FlowPilot for an earlier attempt.' });
      throw toFlowPilotAppError(error, 'Search FlowPilot for an earlier attempt');
    }
    if (found) return { ...publicSubmission(await finishCreated(found, 'linked to existing')), linkedExisting: true };
  }

  let created;
  try {
    const answer = await flowPilotApi('/api/work-items', {
      method: 'POST',
      json: buildWorkItemPayload({ projectId: project.id, ...input, trackingLabel }),
    });
    created = readCreatedItem(answer);
  } catch (error) {
    const appError = toFlowPilotAppError(error, `Create FlowPilot work item for capture ${captureId}`);
    const unknown = error instanceof FlowPilotError && error.outcomeUnknown;
    await flowpilotRepository
      .markFailed(submission.id, unknown ? 'unknown' : 'failed', { code: appError.code || 'FLOWPILOT_FAILED', message: appError.message })
      .catch(() => {});
    if (unknown) {
      throw new AppError(
        appError.statusCode,
        `${appError.message} FlowPilot may still have created the Bug; retrying is safe because BugSnap AI checks FlowPilot for it first.`,
        appError.details,
        { code: 'FLOWPILOT_RESULT_UNKNOWN', logMessage: appError.logMessage }
      );
    }
    throw appError;
  }

  let result = await finishCreated(created, 'created');
  if (input.attachScreenshot) {
    const [attachmentStatus, note] = await attachScreenshot(created.workItemId, capture);
    result = await flowpilotRepository.setAttachmentResult(submission.id, attachmentStatus, note);
  }
  return { ...publicSubmission(result), linkedExisting: false };
}

