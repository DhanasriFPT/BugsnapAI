// Maps an approved BugSnap AI report to Jira issue fields.
//
//   Bug title                         → Summary
//   Description, reproduction steps,
//   expected/actual result, observed
//   evidence, possible causes,
//   environment, capture ID           → Description (sections, converted to ADF)
//   Severity                          → Priority, through JIRA_SEVERITY_PRIORITY_MAP
//   Screenshot                        → attachment (uploaded after the issue exists)
//   Capture ID                        → optional custom field (JIRA_CAPTURE_ID_FIELD)
//
// Rules:
//   - Everything comes from the sanitized export document (the same redaction as the
//     PDF/JSON exports), so secrets and personal data are not sent to Jira.
//   - Observed evidence and AI-generated possible causes stay in separate sections; the
//     causes are labelled as unconfirmed AI hypotheses.
//   - Nothing is invented: empty values are left out, not filled with guesses.
//   - Jira projects differ: which fields exist, which are required and which priorities
//     are allowed always come from the project's own create metadata.
//
// Pure functions (no I/O), unit-tested in tests/unit/jira.spec.js.
import { textToAdf } from './adf.js';

export const SUMMARY_MAX = 255;
export const DESCRIPTION_MAX = 30_000; // Jira's text field limit is 32,767 characters
export const LABEL_MAX = 255;
export const MAX_LABELS = 10;
export const DEFAULT_LABELS = ['bugsnap-ai'];
const MAX_ERRORS_IN_DESCRIPTION = 5;

const SOURCE_LABELS = {
  description: 'tester description',
  expected_result: 'expected result',
  actual_result: 'actual result',
  page: 'page',
  environment: 'environment',
  javascript_errors: 'JavaScript errors',
  screenshot: 'screenshot',
  reviewer: 'QA reviewer',
};

const capitalize = (text) => (text ? text[0].toUpperCase() + text.slice(1) : text);
const oneLine = (text) => String(text ?? '').replace(/\s*\n\s*/g, ' ').trim();

/** A label that identifies the issue created from this report (duplicate protection). */
export function trackingLabelFor(reportId) {
  return `bugsnap-${String(reportId).replace(/-/g, '').slice(0, 12)}`;
}

/** Jira labels can't contain spaces. */
export const isValidLabel = (label) => typeof label === 'string' && label.length > 0 && label.length <= LABEL_MAX && !/\s/.test(label);

/**
 * The editable description text, built from the sanitized export document
 * (backend/export/reportDocument.js).
 */
export function buildDescriptionText(doc) {
  const { report, evidence, traceability } = doc;
  const sections = [];
  const section = (title, body) => {
    if (body && body.trim()) sections.push(`## ${title}\n${body.trim()}`);
  };

  section('Description', report.description);
  section('Steps to reproduce', report.reproductionSteps.map((step, i) => `${i + 1}. ${oneLine(step)}`).join('\n'));
  section('Expected result', report.expectedResult);
  section('Actual result', report.actualResult);

  section(
    'Observed evidence (from the captured data)',
    report.observedEvidence.map((item) => `- ${oneLine(item.fact)} (source: ${SOURCE_LABELS[item.source] || item.source})`).join('\n')
  );
  section(
    'Possible causes (AI-generated hypotheses, not confirmed)',
    report.possibleCauses
      .map((cause) => {
        const basedOn = cause.basedOn ? ` Based on: ${oneLine(cause.basedOn)}` : '';
        return `- ${oneLine(cause.hypothesis)} (confidence: ${cause.confidence}).${basedOn}`;
      })
      .join('\n')
  );

  const errors = evidence.javascriptErrors;
  if (errors.count > 0) {
    const listed = errors.items.slice(0, MAX_ERRORS_IN_DESCRIPTION).map((item) => {
      const where = item.source ? ` at ${item.source}` : '';
      return `- ${oneLine(item.message).slice(0, 300)}${where}`;
    });
    const more = errors.count > listed.length ? `\n- …and ${errors.count - listed.length} more (see the BugSnap AI capture)` : '';
    section(`JavaScript errors (${errors.count} recorded)`, `${listed.join('\n')}${more}`);
  }

  const env = evidence.environment;
  section(
    'Environment',
    [
      ['Page URL', evidence.page.url],
      ['Page title', evidence.page.title],
      ['Browser', env.browser],
      ['Operating system', env.operatingSystem],
      ['Viewport', env.viewport],
      ['Screen', env.screen],
      ['Language', env.language],
      ['Timezone', env.timezone],
      ['Captured at', evidence.capturedAt],
    ]
      .filter(([, value]) => value)
      .map(([label, value]) => `- ${label}: ${oneLine(value)}`)
      .join('\n')
  );

  const severityLine = report.severity
    ? `- Severity: ${capitalize(report.severity)}${
        traceability.aiSuggestedSeverity && traceability.aiSuggestedSeverity !== report.severity
          ? ` (AI suggested ${capitalize(traceability.aiSuggestedSeverity)})`
          : ''
      }`
    : '';
  section(
    'BugSnap AI',
    [
      `- Capture ID: ${report.captureId}`,
      `- Report: version ${report.version}, approved ${report.approvedAt}`,
      severityLine,
      report.priority ? `- Priority chosen in BugSnap AI: ${capitalize(report.priority)}` : '',
      '- Text was sanitized by BugSnap AI: passwords, tokens, API keys, emails and card numbers are shown as [REDACTED…].',
    ]
      .filter(Boolean)
      .join('\n')
  );

  return sections.join('\n\n');
}

/**
 * Severity → a priority the project really has, using the configured name mapping.
 * @param {string} severity
 * @param {Array<{ id: string, name: string }> | null} priorities - the project's allowed priorities
 * @param {Record<string, string>} map - e.g. { critical: 'Highest' }
 * @returns {{ priority: { id: string, name: string } | null, mappedName: string | null }}
 */
export function suggestPriority(severity, priorities, map) {
  const mappedName = map[String(severity || '').toLowerCase()] || null;
  if (!mappedName || !Array.isArray(priorities)) return { priority: null, mappedName };
  const priority = priorities.find((p) => p.name.toLowerCase() === mappedName.toLowerCase()) || null;
  return { priority, mappedName };
}

/**
 * The Jira draft shown in the submission form.
 * @param {object} doc - buildReportDocument(report, capture)
 */
export function buildJiraDraft(doc) {
  return {
    summary: oneLine(doc.report.title).slice(0, SUMMARY_MAX),
    description: buildDescriptionText(doc).slice(0, DESCRIPTION_MAX),
    labels: [...DEFAULT_LABELS],
  };
}

// ---- create metadata --------------------------------------------------------------

const HANDLED_SYSTEM_FIELDS = new Set(['project', 'issuetype', 'summary', 'description', 'priority', 'labels', 'attachment']);

function classifyField(field) {
  const id = field.fieldId || field.key;
  const system = field.schema?.system;
  if (HANDLED_SYSTEM_FIELDS.has(id)) return id;
  if (HANDLED_SYSTEM_FIELDS.has(system)) return system;
  const custom = String(field.schema?.custom || '');
  const type = field.schema?.type;
  if (type === 'string' && custom.endsWith(':textfield')) return 'string';
  if (type === 'string' && custom.endsWith(':textarea')) return 'text';
  if (type === 'number') return 'number';
  if (type === 'option' && Array.isArray(field.allowedValues) && field.allowedValues.length > 0) return 'option';
  return 'unsupported';
}

const toOption = (value) => ({ id: String(value.id), name: String(value.name ?? value.value ?? value.id) });

/**
 * Normalizes Jira's create metadata for one project + issue type.
 * @param {Array<object>} rawFields - "fields" of GET /rest/api/3/issue/createmeta/{project}/issuetypes/{id}
 * @param {{ captureIdField?: string }} [options]
 */
export function describeFields(rawFields, { captureIdField = '' } = {}) {
  const fields = (Array.isArray(rawFields) ? rawFields : []).map((field) => ({
    fieldId: String(field.fieldId || field.key || ''),
    name: String(field.name || field.fieldId || field.key || ''),
    required: Boolean(field.required),
    hasDefaultValue: Boolean(field.hasDefaultValue),
    kind: classifyField(field),
    allowedValues: Array.isArray(field.allowedValues) ? field.allowedValues.filter((v) => v && v.id !== undefined).map(toOption) : [],
  }));
  const byId = new Map(fields.map((field) => [field.fieldId, field]));
  const priorityField = byId.get('priority');

  const captureField = captureIdField ? byId.get(captureIdField) : undefined;
  const captureFieldUsable = captureField && ['string', 'text'].includes(captureField.kind);

  const needsUser = (field) => field.required && !field.hasDefaultValue && !HANDLED_SYSTEM_FIELDS.has(field.kind) && field !== captureField;

  return {
    priorities: priorityField ? priorityField.allowedValues : null,
    priorityRequired: Boolean(priorityField?.required && !priorityField.hasDefaultValue),
    supports: {
      description: byId.has('description'),
      labels: byId.has('labels'),
      priority: Boolean(priorityField),
    },
    descriptionRequired: Boolean(byId.get('description')?.required && !byId.get('description').hasDefaultValue),
    captureIdField: captureFieldUsable ? { fieldId: captureField.fieldId, name: captureField.name, kind: captureField.kind } : null,
    // Required fields BugSnap AI can't fill itself but the user can (text, number, single choice).
    inputFields: fields
      .filter((field) => needsUser(field) && field.kind !== 'unsupported')
      .map(({ fieldId, name, kind, allowedValues }) => ({ fieldId, name, kind, required: true, allowedValues })),
    // Required fields BugSnap AI can't fill at all: this issue type can't be used.
    blockingFields: fields
      .filter((field) => needsUser(field) && field.kind === 'unsupported')
      .map(({ fieldId, name }) => ({ fieldId, name })),
  };
}

/**
 * Builds the "fields" object of POST /rest/api/3/issue and checks it against the metadata.
 * @returns {{ fields: object, problems: Array<{ field: string, message: string }>, labelsSent: boolean }}
 */
export function buildIssueFields(meta, input, { captureId, trackingLabel }) {
  const problems = [];
  const add = (field, message) => problems.push({ field, message });

  if (meta.blockingFields.length > 0) {
    add(
      'issueTypeId',
      `This issue type requires fields BugSnap AI can't fill: ${meta.blockingFields.map((f) => f.name).join(', ')}. Choose another issue type.`
    );
  }

  const fields = {
    project: { key: input.projectKey },
    issuetype: { id: input.issueTypeId },
    summary: input.summary,
  };

  if (input.description) {
    if (meta.supports.description) fields.description = textToAdf(input.description);
    else add('description', 'This issue type has no Description field in Jira. Clear the description or choose another issue type.');
  } else if (meta.descriptionRequired) {
    add('description', 'Jira requires a description for this issue type.');
  }

  if (input.priorityId) {
    if (!meta.priorities) add('priorityId', 'This issue type has no Priority field in Jira.');
    else if (!meta.priorities.some((p) => p.id === input.priorityId)) add('priorityId', 'Choose one of the priorities of this Jira project.');
    else fields.priority = { id: input.priorityId };
  } else if (meta.priorityRequired) {
    add('priorityId', 'Jira requires a priority for this issue type.');
  }

  let labelsSent = false;
  if (meta.supports.labels) {
    fields.labels = [...new Set([...input.labels, trackingLabel])];
    labelsSent = true;
  } else if (input.labels.length > 0) {
    add('labels', 'This issue type has no Labels field in Jira. Remove the labels or choose another issue type.');
  }

  if (meta.captureIdField) {
    fields[meta.captureIdField.fieldId] = meta.captureIdField.kind === 'text' ? textToAdf(captureId) : captureId;
  }

  const extra = input.extraFields || {};
  for (const field of meta.inputFields) {
    const value = extra[field.fieldId];
    const empty = value === undefined || value === null || String(value).trim() === '';
    if (empty) {
      add(`extraFields.${field.fieldId}`, `${field.name} is required by Jira.`);
      continue;
    }
    if (field.kind === 'string' || field.kind === 'text') {
      const text = String(value).trim();
      if (field.kind === 'string' && text.length > 255) add(`extraFields.${field.fieldId}`, `${field.name} must be 255 characters or fewer.`);
      else fields[field.fieldId] = field.kind === 'text' ? textToAdf(text) : text;
    } else if (field.kind === 'number') {
      const number = Number(value);
      if (!Number.isFinite(number)) add(`extraFields.${field.fieldId}`, `${field.name} must be a number.`);
      else fields[field.fieldId] = number;
    } else if (field.kind === 'option') {
      if (!field.allowedValues.some((option) => option.id === String(value))) add(`extraFields.${field.fieldId}`, `Choose a value for ${field.name}.`);
      else fields[field.fieldId] = { id: String(value) };
    }
  }

  return { fields, problems, labelsSent };
}
