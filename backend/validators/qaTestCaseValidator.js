// Validates QA Agent test case input: edits, list filters, bulk actions and generation options.
// Results are built field by field from a whitelist.
import { ValidationError } from '../utils/errors.js';
import {
  FEASIBILITY,
  LIMITS,
  PRIORITIES,
  SCENARIO_TYPES,
  TAGS,
  TEST_TYPES,
} from '../qa-agent/testGenerator/schema.js';

export const TEST_CASE_STATUSES = ['draft', 'approved'];
const SEVERITIES = ['low', 'medium', 'high', 'critical'];
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_INSTRUCTIONS = 2000;
export const MAX_BULK = 200;
export const MAX_REGENERATE = 20;

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function createChecker() {
  const errors = [];
  const add = (field, message) => errors.push({ field, message });
  const text = (value, field, label, max, { required = false } = {}) => {
    if (value === undefined || value === null) {
      if (required) add(field, `${label} is required.`);
      return '';
    }
    if (typeof value !== 'string') {
      add(field, `${label} must be text.`);
      return '';
    }
    const trimmed = value.trim();
    if (required && !trimmed) add(field, `${label} is required.`);
    if (trimmed.length > max) add(field, `${label} must be ${max} characters or fewer.`);
    return trimmed;
  };
  const oneOf = (value, field, label, allowed) => {
    if (!allowed.includes(value)) add(field, `${label} must be one of: ${allowed.join(', ')}.`);
    return value;
  };
  const textList = (value, field, label, maxItems, maxLength) => {
    if (!Array.isArray(value)) {
      add(field, `${label} must be a list.`);
      return [];
    }
    if (value.length > maxItems) add(field, `${label}: at most ${maxItems} items.`);
    return value
      .slice(0, maxItems)
      .map((item, i) => text(item, `${field}[${i}]`, `${label} ${i + 1}`, maxLength))
      .filter(Boolean);
  };
  return { errors, add, text, oneOf, textList };
}

/** PUT /api/qa-agent/test-cases/:id — needs the version the editor started from. */
export function validateTestCaseUpdate(body) {
  if (!isPlainObject(body)) throw new ValidationError([{ field: 'body', message: 'Request body must be a JSON object.' }]);
  const check = createChecker();
  if (!Number.isInteger(body.version) || body.version < 1) {
    check.add('version', 'Send the version of the test case you edited.');
  }
  const changes = {};
  if ('module' in body) changes.module = check.text(body.module, 'module', 'Module', LIMITS.module, { required: true });
  if ('title' in body) changes.title = check.text(body.title, 'title', 'Title', LIMITS.title, { required: true });
  if ('description' in body) changes.description = check.text(body.description, 'description', 'Description', LIMITS.description);
  if ('preconditions' in body) changes.preconditions = check.textList(body.preconditions, 'preconditions', 'Precondition', LIMITS.preconditions, LIMITS.precondition);
  if ('steps' in body) {
    changes.steps = check.textList(body.steps, 'steps', 'Step', LIMITS.steps, LIMITS.step);
    if (Array.isArray(body.steps) && changes.steps.length === 0) check.add('steps', 'Add at least one step.');
  }
  if ('testData' in body) {
    if (!Array.isArray(body.testData)) check.add('testData', 'Test data must be a list.');
    else if (body.testData.length > LIMITS.testData) check.add('testData', `Test data: at most ${LIMITS.testData} items.`);
    else {
      changes.testData = body.testData
        .map((item, i) => {
          if (!isPlainObject(item)) return check.add(`testData[${i}]`, 'Each test data item needs a name and a value.');
          const name = check.text(item.name, `testData[${i}].name`, `Test data ${i + 1} name`, LIMITS.dataName);
          const value = check.text(item.value, `testData[${i}].value`, `Test data ${i + 1} value`, LIMITS.dataValue);
          return name || value ? { name, value } : null;
        })
        .filter(Boolean);
    }
  }
  if ('expectedResult' in body) changes.expectedResult = check.text(body.expectedResult, 'expectedResult', 'Expected result', LIMITS.expected, { required: true });
  if ('priority' in body) changes.priority = check.oneOf(body.priority, 'priority', 'Priority', PRIORITIES);
  if ('severity' in body) changes.severity = body.severity === null || body.severity === '' ? null : check.oneOf(body.severity, 'severity', 'Severity', SEVERITIES);
  if ('testType' in body) changes.testType = check.oneOf(body.testType, 'testType', 'Test type', TEST_TYPES);
  if ('scenarioType' in body) changes.scenarioType = check.oneOf(body.scenarioType, 'scenarioType', 'Scenario type', SCENARIO_TYPES);
  if ('tags' in body) {
    if (!Array.isArray(body.tags) || body.tags.some((tag) => !TAGS.includes(tag))) check.add('tags', `Tags must be from: ${TAGS.join(', ')}.`);
    else changes.tags = [...new Set(body.tags)];
  }
  if ('automationFeasibility' in body) changes.automationFeasibility = check.oneOf(body.automationFeasibility, 'automationFeasibility', 'Automation feasibility', FEASIBILITY);
  if ('manualReason' in body) changes.manualReason = check.text(body.manualReason, 'manualReason', 'Reason automation is not possible', LIMITS.reason);
  if ('requirementRefs' in body) {
    changes.requirementRefs = check.textList(body.requirementRefs, 'requirementRefs', 'Requirement reference', LIMITS.refs, 20).map((ref) => ref.toUpperCase());
  }
  if ('destructive' in body) {
    if (typeof body.destructive !== 'boolean') check.add('destructive', 'Destructive must be true or false.');
    else changes.destructive = body.destructive;
  }
  if (check.errors.length === 0 && Object.keys(changes).length === 0) check.add('body', 'Send at least one field to change.');
  if (check.errors.length) throw new ValidationError(check.errors);
  return { version: body.version, changes };
}

/** { ids: [...] } for bulk approve / delete / regenerate. */
export function validateIds(body, { max = MAX_BULK } = {}) {
  if (!isPlainObject(body) || !Array.isArray(body.ids) || body.ids.length === 0) {
    throw new ValidationError([{ field: 'ids', message: 'Select at least one test case.' }]);
  }
  if (body.ids.length > max) throw new ValidationError([{ field: 'ids', message: `Select at most ${max} test cases at a time.` }]);
  const bad = body.ids.filter((id) => typeof id !== 'string' || !UUID_PATTERN.test(id));
  if (bad.length) throw new ValidationError([{ field: 'ids', message: 'Some test case IDs are invalid.' }]);
  return [...new Set(body.ids)];
}

/** Optional reviewer guidance for the AI. */
export function validateInstructions(body) {
  if (body === undefined || body === null) return '';
  if (!isPlainObject(body)) throw new ValidationError([{ field: 'body', message: 'Request body must be a JSON object.' }]);
  const check = createChecker();
  const instructions = check.text(body.instructions, 'instructions', 'Instructions', MAX_INSTRUCTIONS);
  if (check.errors.length) throw new ValidationError(check.errors);
  return instructions;
}

/** GET /api/qa-agent/test-cases filters (query string). */
export function validateListFilters(query) {
  const check = createChecker();
  const filters = {};
  if (query.featureId) {
    if (!UUID_PATTERN.test(query.featureId)) check.add('featureId', 'Invalid feature ID.');
    else filters.featureId = query.featureId;
  }
  if (query.status) filters.status = check.oneOf(query.status, 'status', 'Status', TEST_CASE_STATUSES);
  if (query.testType) filters.testType = check.oneOf(query.testType, 'testType', 'Test type', TEST_TYPES);
  if (query.priority) filters.priority = check.oneOf(query.priority, 'priority', 'Priority', PRIORITIES);
  if (query.scenarioType) filters.scenarioType = check.oneOf(query.scenarioType, 'scenarioType', 'Scenario type', SCENARIO_TYPES);
  if (query.review === 'true') filters.reviewOnly = true;
  if (check.errors.length) throw new ValidationError(check.errors);
  return filters;
}
