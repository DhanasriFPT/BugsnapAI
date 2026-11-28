// Validation of "Create Bug in FlowPilot" requests from the dashboard.
// FlowPilot checks everything again; this gives clear messages before anything is sent.
import { AppError, ValidationError } from '../utils/errors.js';
import { DESCRIPTION_MAX, FLOWPILOT_PRIORITIES, MAX_LABELS, TITLE_MAX, isValidLabel } from '../flowpilot/mapping.js';

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * POST /api/captures/:id/flowpilot
 * Body: { confirm: true, revision, title, description, priority, labels?, attachScreenshot? }
 * (Labels: the tracking label is added on the server, so at most MAX_LABELS - 1 here.)
 */
export function validateFlowPilotSubmission(body) {
  if (!isObject(body)) throw new ValidationError([{ field: 'body', message: 'Send a JSON object.' }]);
  if (body.confirm !== true) {
    throw new AppError(400, 'Creating the FlowPilot Bug must be confirmed explicitly ("confirm": true).', undefined, {
      code: 'FLOWPILOT_NOT_CONFIRMED',
    });
  }

  const problems = [];
  const add = (field, message) => problems.push({ field, message });

  if (!Number.isInteger(body.revision) || body.revision < 0) add('revision', 'The report revision you reviewed is required.');

  const title = typeof body.title === 'string' ? body.title.trim() : '';
  if (typeof body.title !== 'string') add('title', 'Title must be text.');
  else if (title === '') add('title', 'Title is required.');
  else if (title.length > TITLE_MAX) add('title', `Title must be ${TITLE_MAX} characters or fewer.`);
  else if (/[\r\n]/.test(title)) add('title', 'Title must be a single line.');

  const description = body.description ?? '';
  if (typeof description !== 'string') add('description', 'Description must be text.');
  else if (description.length > DESCRIPTION_MAX) add('description', `Description must be ${DESCRIPTION_MAX} characters or fewer.`);

  if (!FLOWPILOT_PRIORITIES.includes(body.priority)) add('priority', `Choose a priority: ${FLOWPILOT_PRIORITIES.join(', ')}.`);

  const labels = body.labels ?? [];
  if (!Array.isArray(labels)) add('labels', 'Labels must be a list.');
  else {
    if (labels.length > MAX_LABELS - 1) add('labels', `At most ${MAX_LABELS - 1} labels.`);
    labels.forEach((label, i) => {
      if (!isValidLabel(label)) add(`labels[${i}]`, `Label ${i + 1} must be 1-50 characters.`);
    });
  }

  if (body.attachScreenshot !== undefined && typeof body.attachScreenshot !== 'boolean') add('attachScreenshot', 'Must be true or false.');

  if (problems.length > 0) throw new ValidationError(problems);
  return {
    revision: body.revision,
    title,
    description: typeof description === 'string' ? description.trim() : '',
    priority: body.priority,
    labels: [...new Set(labels.map((label) => label.trim()))],
    attachScreenshot: body.attachScreenshot === true,
  };
}
