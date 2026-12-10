// Validates QA Agent feature input (create, update, detect).
//
// Security: results are built field by field from a whitelist. Detected facts (changed files,
// modules, APIs, tests, risk estimate) are never accepted from clients: the server works them
// out from the repository itself.
import { ValidationError } from '../utils/errors.js';

export const FEATURE_LIMITS = Object.freeze({
  name: 150,
  description: 10_000,
  requirements: 20_000,
  testingScope: 5000,
  acceptanceCriteria: 50,
  acceptanceCriterion: 1000,
  files: 200,
  filePath: 300,
});

export const RISK_LEVELS = ['low', 'medium', 'high', 'critical'];
export const DETECTION_SOURCES = ['git_commit', 'git_branch', 'git_working_tree', 'changed_files'];

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function createChecker() {
  const errors = [];
  const add = (field, message) => errors.push({ field, message });

  function text(value, field, label, max, { required = false } = {}) {
    if (value === undefined || value === null) {
      if (required) add(field, `${label} is required.`);
      return '';
    }
    if (typeof value !== 'string') {
      add(field, `${label} must be text.`);
      return '';
    }
    const trimmed = value.trim();
    if (required && trimmed === '') add(field, `${label} is required.`);
    if (trimmed.length > max) add(field, `${label} must be ${max} characters or fewer.`);
    return trimmed;
  }

  return { errors, add, text };
}

/** ["Users can…", { text: "…" }] → [{ id: "AC-1", text: "Users can…" }, …] (blank lines dropped). */
function acceptanceCriteria(value, check) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    check.add('acceptanceCriteria', 'Acceptance criteria must be a list.');
    return [];
  }
  if (value.length > FEATURE_LIMITS.acceptanceCriteria) {
    check.add('acceptanceCriteria', `Enter at most ${FEATURE_LIMITS.acceptanceCriteria} acceptance criteria.`);
    return [];
  }
  const items = [];
  value.forEach((item, index) => {
    const raw = isPlainObject(item) ? item.text : item;
    const textValue = check.text(raw, `acceptanceCriteria[${index}]`, `Acceptance criterion ${index + 1}`, FEATURE_LIMITS.acceptanceCriterion);
    if (textValue) items.push(textValue);
  });
  return items.map((textValue, index) => ({ id: `AC-${index + 1}`, text: textValue }));
}

function riskLevel(value, check) {
  if (value === undefined || value === null || value === '') return undefined;
  if (!RISK_LEVELS.includes(value)) {
    check.add('riskLevel', `Risk level must be one of: ${RISK_LEVELS.join(', ')}.`);
    return undefined;
  }
  return value;
}

/** A repository-relative file path: no absolute paths, no "..", no drive letters. */
function filePath(value, field, check) {
  if (typeof value !== 'string' || value.trim() === '') {
    check.add(field, 'File path must be text.');
    return null;
  }
  const normalized = value.trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (
    normalized.length > FEATURE_LIMITS.filePath ||
    normalized.startsWith('/') ||
    /^[A-Za-z]:/.test(normalized) ||
    normalized.split('/').includes('..') ||
    normalized.includes('\0')
  ) {
    check.add(field, `"${value.slice(0, 80)}" is not a path inside the repository.`);
    return null;
  }
  return normalized;
}

/**
 * How to detect a feature's changes.
 * @returns {{ source: string, commit?: string, base?: string, head?: string, files?: string[] } | null}
 */
export function validateDetection(body) {
  if (!isPlainObject(body)) {
    throw new ValidationError([{ field: 'detection', message: 'Detection settings must be a JSON object.' }]);
  }
  const check = createChecker();
  const source = body.source;
  if (!DETECTION_SOURCES.includes(source)) {
    check.add('detection.source', `Detection source must be one of: ${DETECTION_SOURCES.join(', ')}.`);
    throw new ValidationError(check.errors);
  }
  const detection = { source };
  if (source === 'git_commit') {
    detection.commit = check.text(body.commit, 'detection.commit', 'Commit', 200, { required: true });
  } else if (source === 'git_branch') {
    detection.base = check.text(body.base, 'detection.base', 'Base branch', 200, { required: true });
    detection.head = check.text(body.head, 'detection.head', 'Compare branch', 200, { required: true });
  } else if (source === 'changed_files') {
    if (!Array.isArray(body.files) || body.files.length === 0) {
      check.add('detection.files', 'List at least one changed file.');
    } else if (body.files.length > FEATURE_LIMITS.files) {
      check.add('detection.files', `List at most ${FEATURE_LIMITS.files} files.`);
    } else {
      detection.files = [...new Set(body.files.map((file, i) => filePath(file, `detection.files[${i}]`, check)).filter(Boolean))];
    }
  }
  if (check.errors.length) throw new ValidationError(check.errors);
  return detection;
}

/** POST /api/qa-agent/features */
export function validateFeatureCreate(body) {
  if (!isPlainObject(body)) {
    throw new ValidationError([{ field: 'body', message: 'Request body must be a JSON object.' }]);
  }
  const check = createChecker();
  const data = {
    name: check.text(body.name, 'name', 'Feature name', FEATURE_LIMITS.name, { required: true }),
    description: check.text(body.description, 'description', 'Description', FEATURE_LIMITS.description),
    requirements: check.text(body.requirements, 'requirements', 'Requirements', FEATURE_LIMITS.requirements),
    acceptanceCriteria: acceptanceCriteria(body.acceptanceCriteria, check),
    testingScope: check.text(body.testingScope, 'testingScope', 'Testing scope', FEATURE_LIMITS.testingScope),
    riskLevel: riskLevel(body.riskLevel, check),
  };
  let detection = null;
  if (body.detection !== undefined && body.detection !== null) {
    try {
      detection = validateDetection(body.detection);
    } catch (error) {
      if (error instanceof ValidationError) check.errors.push(...error.details);
      else throw error;
    }
  }
  if (check.errors.length) throw new ValidationError(check.errors);
  return { data, detection };
}

const EDITABLE = ['name', 'description', 'requirements', 'acceptanceCriteria', 'testingScope', 'riskLevel'];

/** PUT /api/qa-agent/features/:id — only what people wrote, and the risk level. */
export function validateFeatureUpdate(body) {
  if (!isPlainObject(body)) {
    throw new ValidationError([{ field: 'body', message: 'Request body must be a JSON object.' }]);
  }
  const check = createChecker();
  const changes = {};
  if ('name' in body) changes.name = check.text(body.name, 'name', 'Feature name', FEATURE_LIMITS.name, { required: true });
  if ('description' in body) changes.description = check.text(body.description, 'description', 'Description', FEATURE_LIMITS.description);
  if ('requirements' in body) changes.requirements = check.text(body.requirements, 'requirements', 'Requirements', FEATURE_LIMITS.requirements);
  if ('acceptanceCriteria' in body) changes.acceptanceCriteria = acceptanceCriteria(body.acceptanceCriteria, check);
  if ('testingScope' in body) changes.testingScope = check.text(body.testingScope, 'testingScope', 'Testing scope', FEATURE_LIMITS.testingScope);
  if ('riskLevel' in body) {
    if (body.riskLevel === null || body.riskLevel === '') changes.riskLevel = null; // back to the estimate
    else changes.riskLevel = riskLevel(body.riskLevel, check);
  }
  if (check.errors.length === 0 && Object.keys(changes).length === 0) {
    check.add('body', `Send at least one field to update: ${EDITABLE.join(', ')}.`);
  }
  if (check.errors.length) throw new ValidationError(check.errors);
  return changes;
}
