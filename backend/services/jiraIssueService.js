// Jira projects, issue types, field metadata and issue creation from an approved report.
//
// Submission (POST /api/captures/:id/jira), step by step:
//   1. Validate the request; it must say { confirm: true } (nothing is sent automatically).
//   2. The report must be approved, at the revision the user saw.
//   3. Fresh create metadata + permissions from Jira: the issue type must belong to the
//      project, required fields must be filled, the priority must be one the project has,
//      and the account must have CREATE_ISSUES in the project.
//   4. Reserve the submission (one row per report, locked with the report):
//        created          → 409, the existing issue is returned (no second issue)
//        pending (fresh)  → 409, another submission is running
//        failed           → retry allowed
//        unknown/stale    → Jira may already have the issue: search for its tracking label first
//   5. Create the issue; record the result (failed vs. unknown, so a retry can't duplicate).
//   6. Upload the screenshot when requested and permitted. A failed upload keeps the issue.
//
// Logging rule: IDs, keys, kinds and HTTP statuses only; never report text or tokens.
import fs from 'node:fs/promises';
import config from '../config/env.js';
import { withTransaction } from '../db/pool.js';
import { jiraRepository, reportRepository, screenshotStore } from '../repositories/index.js';
import { REPORT_STATUS } from '../constants/reportStatus.js';
import { AppError, ValidationError } from '../utils/errors.js';
import { buildReportDocument } from '../export/reportDocument.js';
import { jiraApi, getAccessToken } from '../jira/jiraClient.js';
import { JiraError } from '../jira/http.js';
import { toJiraAppError } from '../jira/errors.js';
import { buildIssueFields, buildJiraDraft, describeFields, suggestPriority, trackingLabelFor } from '../jira/fieldMapping.js';
import { assertIssueTypeId, assertProjectKey, validateSubmissionInput } from '../validators/jiraValidator.js';
import { assertValidCaptureId, getApprovedReportWithCapture, getLatestReport } from './reportService.js';

const ALLOWED_ATTACHMENT_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg' };
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);

async function callJira(action, work) {
  try {
    return await work();
  } catch (error) {
    throw toJiraAppError(error, action);
  }
}

// ---- projects, issue types, fields ---------------------------------------------------

/** Projects in which the connected account can CREATE issues (Jira's action=create filter). */
export async function listProjects({ query = '', startAt = 0 } = {}) {
  const start = Number.isInteger(Number(startAt)) && Number(startAt) >= 0 ? Number(startAt) : 0;
  const search = typeof query === 'string' ? query.trim().slice(0, 100) : '';
  const { body } = await callJira('List Jira projects', () =>
    jiraApi('/rest/api/3/project/search', { query: { action: 'create', maxResults: 50, startAt: start, query: search, orderBy: 'name' } })
  );
  const values = Array.isArray(body?.values) ? body.values : [];
  return {
    projects: values
      .filter((p) => typeof p?.key === 'string' && typeof p.id !== 'undefined')
      .map((p) => ({ id: String(p.id), key: p.key, name: String(p.name || p.key), avatarUrl: p.avatarUrls?.['24x24'] || null })),
    total: Number.isInteger(body?.total) ? body.total : values.length,
    isLast: body?.isLast !== false,
    startAt: start,
  };
}

/** Issue types that can be created in the project (sub-tasks need a parent issue, so they are left out). */
export async function listIssueTypes(projectKey) {
  assertProjectKey(projectKey);
  const { body } = await callJira('List Jira issue types', () =>
    jiraApi(`/rest/api/3/issue/createmeta/${encodeURIComponent(projectKey)}/issuetypes`, { query: { maxResults: 100 } })
  );
  const values = body?.issueTypes ?? body?.values ?? [];
  return {
    issueTypes: (Array.isArray(values) ? values : [])
      .filter((type) => type && type.id !== undefined && !type.subtask)
      .map((type) => ({ id: String(type.id), name: String(type.name || type.id), description: String(type.description || '').slice(0, 300) })),
  };
}

async function loadRawFields(projectKey, issueTypeId) {
  const fields = [];
  let startAt = 0;
  // Paginated; a create screen rarely has more than a few dozen fields.
  for (let page = 0; page < 5; page += 1) {
    const { body } = await jiraApi(
      `/rest/api/3/issue/createmeta/${encodeURIComponent(projectKey)}/issuetypes/${encodeURIComponent(issueTypeId)}`,
      { query: { maxResults: 100, startAt } }
    );
    const values = body?.fields ?? body?.results ?? body?.values ?? [];
    if (!Array.isArray(values)) throw new JiraError('invalid-response', 'createmeta fields is not a list');
    fields.push(...values);
    const total = Number(body?.total);
    startAt += values.length;
    if (values.length === 0 || !Number.isFinite(total) || startAt >= total) break;
  }
  return fields;
}

async function loadPermissions(projectKey) {
  const { body } = await jiraApi('/rest/api/3/mypermissions', {
    query: { projectKey, permissions: 'CREATE_ISSUES,CREATE_ATTACHMENTS' },
  });
  const has = (name) => body?.permissions?.[name]?.havePermission === true;
  return { createIssues: has('CREATE_ISSUES'), createAttachments: has('CREATE_ATTACHMENTS') };
}

async function loadAttachmentSettings() {
  try {
    const { body } = await jiraApi('/rest/api/3/attachment/meta');
    return { enabled: body?.enabled === true, uploadLimit: Number(body?.uploadLimit) || null };
  } catch (error) {
    // Only Jira admins can always read this; unknown settings are checked on upload instead.
    if (error instanceof JiraError && ['forbidden', 'not-found'].includes(error.kind)) return { enabled: null, uploadLimit: null };
    throw error;
  }
}

/** Create metadata for one project + issue type, plus permissions and the attachment settings. */
export async function getFieldMetadata(projectKey, issueTypeId) {
  assertProjectKey(projectKey);
  assertIssueTypeId(issueTypeId);
  return callJira('Load Jira field metadata', async () => {
    const [rawFields, permissions, attachments] = await Promise.all([
      loadRawFields(projectKey, issueTypeId),
      loadPermissions(projectKey),
      loadAttachmentSettings(),
    ]);
    return { ...describeFields(rawFields, { captureIdField: config.jira.captureIdField }), permissions, attachments };
  });
}

// ---- report → Jira draft -------------------------------------------------------------------

function publicSubmission(submission) {
  if (!submission) return null;
  const { cloudId, ...rest } = submission;
  return rest;
}

/**
 * GET /api/captures/:id/jira — the draft for the form, plus any existing Jira issue.
 * Works for reports that are not approved yet (the UI explains), but only approved reports get a draft.
 */
export async function getCaptureJira(captureId) {
  assertValidCaptureId(captureId);
  const report = await getLatestReport(captureId);
  const submissions = (await jiraRepository.listSubmissionsByCapture(captureId)).map(publicSubmission);
  const current = submissions.find((s) => s.reportId === report.id) || null;
  const base = {
    report: { id: report.id, version: report.version, status: report.status, revision: report.revision },
    submission: current,
    previousSubmissions: submissions.filter((s) => s !== current && s.status === 'created'),
  };
  if (report.status !== REPORT_STATUS.APPROVED) return { ...base, draft: null };

  const { capture } = await getApprovedReportWithCapture(captureId);
  const doc = buildReportDocument(report, capture);
  const severity = report.review.severity;
  return {
    ...base,
    draft: {
      ...buildJiraDraft(doc),
      trackingLabel: trackingLabelFor(report.id),
      severity,
      reportPriority: report.review.priority,
      // The configured mapping; the actual Jira priority ID depends on the chosen project.
      suggestedPriorityName: config.jira.severityPriorityMap[severity] || null,
      screenshot: {
        mimeType: capture.screenshot.mimeType,
        sizeBytes: capture.screenshot.sizeBytes,
        attachable: Boolean(ALLOWED_ATTACHMENT_TYPES[capture.screenshot.mimeType]) && capture.screenshot.sizeBytes <= config.maxScreenshotBytes,
      },
    },
  };
}

// ---- submission ------------------------------------------------------------------------------

const browseUrl = (siteUrl, key) => `${siteUrl}/browse/${encodeURIComponent(key)}`;

function readCreatedIssue(body) {
  if (typeof body?.key !== 'string' || !/^[A-Z][A-Z0-9_]*-\d+$/.test(body.key) || body.id === undefined) {
    throw new JiraError('invalid-response', 'Create issue answer without id/key');
  }
  return { issueId: String(body.id), issueKey: body.key };
}

/** Finds an issue created earlier for this submission (its tracking label). */
async function findTrackedIssue(projectKey, trackingLabel) {
  const { body } = await jiraApi('/rest/api/3/search/jql', {
    method: 'POST',
    json: { jql: `project = "${projectKey}" AND labels = "${trackingLabel}" ORDER BY created ASC`, fields: ['summary'], maxResults: 2 },
  });
  const issue = Array.isArray(body?.issues) ? body.issues[0] : undefined;
  return issue ? readCreatedIssue(issue) : null;
}

async function readScreenshot(capture) {
  const extension = ALLOWED_ATTACHMENT_TYPES[capture.screenshot.mimeType];
  if (!extension) return { skip: 'The screenshot type is not allowed (PNG or JPEG only).' };
  let buffer;
  try {
    buffer = await fs.readFile(screenshotStore.resolvePath(capture.screenshot.fileName));
  } catch {
    return { skip: 'The screenshot file is missing on the BugSnap AI server.' };
  }
  const magic = extension === 'png' ? PNG_MAGIC : JPEG_MAGIC;
  if (!buffer.subarray(0, magic.length).equals(magic)) return { skip: 'The screenshot file is not a valid image.' };
  if (buffer.length === 0 || buffer.length > config.maxScreenshotBytes) return { skip: `The screenshot is larger than ${config.maxScreenshotMb} MB.` };
  return { buffer, extension };
}

async function attachScreenshot(submission, issueKey, capture, { permissions, attachments }) {
  if (!permissions.createAttachments) return ['skipped', 'Your Jira account has no permission to add attachments in this project.'];
  if (attachments.enabled === false) return ['skipped', 'Attachments are turned off on this Jira site.'];

  const file = await readScreenshot(capture);
  if (file.skip) return ['skipped', file.skip];
  if (attachments.uploadLimit && file.buffer.length > attachments.uploadLimit) {
    return ['skipped', 'The screenshot is larger than the Jira attachment limit.'];
  }

  const form = new FormData();
  form.append('file', new Blob([file.buffer], { type: capture.screenshot.mimeType }), `bugsnap-screenshot-${capture.id.split('-')[0]}.${file.extension}`);
  try {
    // Jira requires this header on attachment uploads (XSRF protection).
    await jiraApi(`/rest/api/3/issue/${encodeURIComponent(issueKey)}/attachments`, {
      method: 'POST',
      formData: form,
      headers: { 'X-Atlassian-Token': 'no-check' },
    });
    return ['attached', ''];
  } catch (error) {
    const appError = toJiraAppError(error, `Attach screenshot to ${issueKey}`);
    console.error(`[BugSnap AI] Screenshot upload to Jira ${issueKey} failed: ${appError.logMessage || appError.message}`);
    return ['failed', appError.message];
  }
}

const ERRORS = {
  notApproved: () =>
    new AppError(409, 'Only approved reports can be sent to Jira. Review and approve the report first.', undefined, {
      code: 'REPORT_NOT_APPROVED',
    }),
  conflict: () =>
    new AppError(409, 'This report was changed somewhere else. Reload it before sending it to Jira.', undefined, { code: 'REPORT_CONFLICT' }),
  inProgress: () =>
    new AppError(409, 'This report is being sent to Jira right now. Please wait for it to finish.', undefined, {
      code: 'JIRA_SUBMISSION_IN_PROGRESS',
    }),
};

/**
 * Reserves the submission row; returns { submission, uncertain } or throws.
 * The report row is locked too, so approval changes and submissions can't interleave.
 */
async function reserve(captureId, input, { trackingLabel, cloudId }) {
  return withTransaction(async (client) => {
    const report = await reportRepository.findLatestByCaptureForUpdate(client, captureId);
    if (!report || report.status !== REPORT_STATUS.APPROVED) throw ERRORS.notApproved();
    if (report.revision !== input.revision) throw ERRORS.conflict();

    const existing = await jiraRepository.findSubmissionByReportForUpdate(client, report.id);
    if (existing?.status === 'created') {
      throw new AppError(409, `This report was already sent to Jira as ${existing.issue.key}.`, undefined, {
        code: 'JIRA_ALREADY_SUBMITTED',
      });
    }
    if (existing?.status === 'pending' && !existing.stale) throw ERRORS.inProgress();

    const uncertain = existing?.status === 'unknown' || existing?.status === 'pending';
    const submission = await jiraRepository.reserveSubmission(client, {
      captureId,
      reportId: report.id,
      reportVersion: report.version,
      trackingLabel,
      cloudId,
      projectKey: input.projectKey,
      issueTypeId: input.issueTypeId,
    });
    return { submission, uncertain, previousProjectKey: existing?.projectKey, report };
  });
}

/** POST /api/captures/:id/jira */
export async function submitIssue(captureId, body) {
  assertValidCaptureId(captureId);
  const input = validateSubmissionInput(body);

  // Fail early (before any Jira call) when not connected.
  const { connection } = await getAccessToken();
  const { report, capture } = await getApprovedReportWithCapture(captureId).catch((error) => {
    if (error.code === 'REPORT_NOT_APPROVED') throw ERRORS.notApproved();
    throw error;
  });
  if (report.revision !== input.revision) throw ERRORS.conflict();

  // Fresh metadata: never trust the browser's idea of the project's fields.
  const meta = await getFieldMetadata(input.projectKey, input.issueTypeId);
  if (!meta.permissions.createIssues) {
    throw new AppError(403, `Your Jira account cannot create issues in project ${input.projectKey}.`, undefined, {
      code: 'JIRA_PERMISSION_DENIED',
    });
  }
  const trackingLabel = trackingLabelFor(report.id);
  const { fields, problems, labelsSent } = buildIssueFields(meta, input, { captureId, trackingLabel });
  if (problems.length > 0) throw new ValidationError(problems);

  const { submission, uncertain, previousProjectKey } = await reserve(captureId, input, { trackingLabel, cloudId: connection.cloudId });

  const finishCreated = async ({ issueId, issueKey }, how) => {
    const created = await jiraRepository.markCreated(submission.id, { issueId, issueKey, issueUrl: browseUrl(connection.siteUrl, issueKey) });
    console.log(`[BugSnap AI] Capture ${captureId} report v${report.version} ${how} Jira issue ${issueKey}.`);
    return created;
  };

  // A previous attempt may have created the issue without us hearing back: look for it first.
  if (uncertain) {
    let found = null;
    try {
      if (labelsSent) found = await findTrackedIssue(previousProjectKey || input.projectKey, trackingLabel);
    } catch (error) {
      await jiraRepository.markFailed(submission.id, 'unknown', { code: 'JIRA_CHECK_FAILED', message: 'Could not check Jira for an earlier attempt.' });
      throw toJiraAppError(error, 'Search Jira for an earlier attempt');
    }
    if (found) return { ...publicSubmission(await finishCreated(found, 'linked to existing')), linkedExisting: true };
    if (!labelsSent && !input.confirmNotCreated) {
      await jiraRepository.markFailed(submission.id, 'unknown', {
        code: 'JIRA_RESULT_UNKNOWN',
        message: 'The last attempt may have created an issue. Check Jira, then confirm to try again.',
      });
      throw new AppError(409, 'The last attempt may already have created this issue in Jira. Check Jira first; if it is not there, confirm and try again.', undefined, {
        code: 'JIRA_CONFIRM_RETRY',
      });
    }
  }

  let created;
  try {
    const { body: answer } = await jiraApi('/rest/api/3/issue', { method: 'POST', json: { fields } });
    created = readCreatedIssue(answer);
  } catch (error) {
    const appError = toJiraAppError(error, `Create Jira issue for capture ${captureId}`);
    const unknown = error instanceof JiraError && error.outcomeUnknown;
    await jiraRepository
      .markFailed(submission.id, unknown ? 'unknown' : 'failed', { code: appError.code || 'JIRA_FAILED', message: appError.message })
      .catch(() => {});
    if (unknown) {
      throw new AppError(
        appError.statusCode,
        `${appError.message} Jira may still have created the issue; retrying is safe because BugSnap AI checks Jira for it first.`,
        appError.details,
        { code: 'JIRA_RESULT_UNKNOWN', logMessage: appError.logMessage }
      );
    }
    throw appError;
  }

  let result = await finishCreated(created, 'created');
  if (input.attachScreenshot) {
    const [status, note] = await attachScreenshot(result, created.issueKey, capture, meta);
    result = await jiraRepository.setAttachmentResult(submission.id, status, note);
  }
  return { ...publicSubmission(result), linkedExisting: false };
}
