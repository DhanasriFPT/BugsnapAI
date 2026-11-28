// Validation of Jira requests from the dashboard.
// The checks against the Jira project itself (allowed priorities, required fields)
// happen later, against fresh create metadata (backend/jira/fieldMapping.js).
import { AppError, ValidationError } from '../utils/errors.js';
import { DESCRIPTION_MAX, MAX_LABELS, SUMMARY_MAX, isValidLabel } from '../jira/fieldMapping.js';

export const PROJECT_KEY_PATTERN = /^[A-Z][A-Z0-9_]{0,254}$/;
export const NUMERIC_ID_PATTERN = /^\d{1,18}$/;
const FIELD_ID_PATTERN = /^customfield_\d{1,10}$/;

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

export function assertProjectKey(value) {
  if (typeof value !== 'string' || !PROJECT_KEY_PATTERN.test(value)) {
    throw new AppError(400, 'Invalid Jira project key.', undefined, { code: 'VALIDATION_FAILED' });
  }
}

export function assertIssueTypeId(value) {
  if (typeof value !== 'string' || !NUMERIC_ID_PATTERN.test(value)) {
    throw new AppError(400, 'Invalid Jira issue type ID.', undefined, { code: 'VALIDATION_FAILED' });
  }
}

/** "/captures/<id>/jira" style paths inside the dashboard only (no open redirects). */
export function safeReturnTo(value) {
  if (typeof value !== 'string' || value.length > 300) return '/settings';
  return /^\/(settings|captures\/[0-9a-f-]{36}\/jira)$/.test(value) ? value : '/settings';
}

/**
 * POST /api/captures/:id/jira
 * Body: { confirm: true, revision, projectKey, issueTypeId, summary, description,
 *         priorityId?, labels?, attachScreenshot?, extraFields?, confirmNotCreated? }
 */
export function validateSubmissionInput(body) {
  if (!isObject(body)) throw new ValidationError([{ field: 'body', message: 'Send a JSON object.' }]);
  if (body.confirm !== true) {
    throw new AppError(400, 'Sending to Jira must be confirmed explicitly ("confirm": true).', undefined, {
      code: 'JIRA_NOT_CONFIRMED',
    });
  }

  const problems = [];
  const add = (field, message) => problems.push({ field, message });

  if (!Number.isInteger(body.revision) || body.revision < 0) add('revision', 'The report revision you reviewed is required.');
  if (typeof body.projectKey !== 'string' || !PROJECT_KEY_PATTERN.test(body.projectKey)) add('projectKey', 'Choose a Jira project.');
  if (typeof body.issueTypeId !== 'string' || !NUMERIC_ID_PATTERN.test(body.issueTypeId)) add('issueTypeId', 'Choose an issue type.');

  const summary = typeof body.summary === 'string' ? body.summary.trim() : '';
  if (typeof body.summary !== 'string') add('summary', 'Summary must be text.');
  else if (summary === '') add('summary', 'Summary is required.');
  else if (summary.length > SUMMARY_MAX) add('summary', `Summary must be ${SUMMARY_MAX} characters or fewer.`);
  else if (/[\r\n]/.test(summary)) add('summary', 'Summary must be a single line.');

  const description = body.description ?? '';
  if (typeof description !== 'string') add('description', 'Description must be text.');
  else if (description.length > DESCRIPTION_MAX) add('description', `Description must be ${DESCRIPTION_MAX} characters or fewer.`);

  const priorityId = body.priorityId ?? '';
  if (priorityId !== '' && (typeof priorityId !== 'string' || !NUMERIC_ID_PATTERN.test(priorityId))) add('priorityId', 'Invalid priority.');

  const labels = body.labels ?? [];
  if (!Array.isArray(labels)) add('labels', 'Labels must be a list.');
  else {
    if (labels.length > MAX_LABELS) add('labels', `At most ${MAX_LABELS} labels.`);
    labels.forEach((label, i) => {
      if (!isValidLabel(label)) add(`labels[${i}]`, `Label ${i + 1} must be 1-255 characters without spaces.`);
    });
  }

  if (body.attachScreenshot !== undefined && typeof body.attachScreenshot !== 'boolean') add('attachScreenshot', 'Must be true or false.');

  const extraFields = body.extraFields ?? {};
  if (!isObject(extraFields)) add('extraFields', 'Must be an object.');
  else {
    for (const [fieldId, value] of Object.entries(extraFields)) {
      if (!FIELD_ID_PATTERN.test(fieldId)) add(`extraFields.${fieldId.slice(0, 40)}`, 'Unknown field.');
      else if (!['string', 'number'].includes(typeof value) || String(value).length > 2000) add(`extraFields.${fieldId}`, 'Must be short text or a number.');
    }
  }

  if (problems.length > 0) throw new ValidationError(problems);

  return {
    revision: body.revision,
    projectKey: body.projectKey,
    issueTypeId: body.issueTypeId,
    summary,
    description: description.trim(),
    priorityId,
    labels: [...new Set(labels)],
    attachScreenshot: body.attachScreenshot === true,
    extraFields,
    confirmNotCreated: body.confirmNotCreated === true,
  };
}
