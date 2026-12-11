// Validates and cleans a capture sent by the extension.
//
// Security: the result is built field by field from a whitelist, so unknown
// fields in the request (cookies, tokens, form values, anything else) are
// never stored.
import config from '../config/env.js';
import { ValidationError } from '../utils/errors.js';

export const CAPTURE_LIMITS = Object.freeze({
  title: 150,
  description: 5000,
  expectedResult: 2000,
  actualResult: 2000,
  pageUrl: 2048,
  pageTitle: 500,
  module: 100,
  maxJsErrors: 100,
  errorMessage: 2000,
  errorSource: 2048,
  errorStack: 5000,
  note: 500,
  envText: 200,
  userAgent: 1000,
});

const DATA_URL_PREFIX = /^data:(image\/(?:png|jpeg));base64,/;
const BASE64_BODY = /^[A-Za-z0-9+/]+={0,2}$/;
const IMAGE_SIGNATURES = {
  'image/png': { bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], extension: 'png' },
  'image/jpeg': { bytes: [0xff, 0xd8, 0xff], extension: 'jpg' },
};
const JS_ERROR_TYPES = ['error', 'unhandledrejection'];
const JS_ERROR_STATUSES = ['collected', 'unavailable'];
const MAX_FUTURE_SKEW_MS = 5 * 60 * 1000;

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

// Silently shortens machine-generated text (error messages, environment values).
const clip = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '');
const toNonNegativeInt = (value) => (Number.isInteger(value) && value >= 0 ? value : 0);
const toPositiveIntOrNull = (value) => (Number.isInteger(value) && value > 0 ? value : null);

// Collects every problem instead of stopping at the first, so the user sees them all at once.
function createChecker() {
  const errors = [];
  const add = (field, message) => errors.push({ field, message });

  function optionalText(value, field, label, max) {
    if (value === undefined || value === null) return '';
    if (typeof value !== 'string') {
      add(field, `${label} must be text.`);
      return '';
    }
    const trimmed = value.trim();
    if (trimmed.length > max) add(field, `${label} must be ${max} characters or fewer.`);
    return trimmed;
  }

  function requiredText(value, field, label, max) {
    if (typeof value !== 'string' || value.trim() === '') {
      add(field, `${label} is required.`);
      return '';
    }
    return optionalText(value, field, label, max);
  }

  return { errors, add, optionalText, requiredText };
}

function validatePage(page, check) {
  if (!isPlainObject(page)) {
    check.add('page.url', 'Page URL is required.');
    return { url: '', title: '' };
  }
  const url = check.requiredText(page.url, 'page.url', 'Page URL', CAPTURE_LIMITS.pageUrl);
  if (url) {
    let protocol = null;
    try {
      protocol = new URL(url).protocol;
    } catch {
      // handled below
    }
    if (protocol !== 'http:' && protocol !== 'https:') {
      check.add('page.url', 'Page URL must be a valid http:// or https:// address.');
    }
  }
  const title = check.optionalText(page.title, 'page.title', 'Page title', CAPTURE_LIMITS.pageTitle);
  return { url, title };
}

function validateCapturedAt(value, check) {
  const time = typeof value === 'string' ? Date.parse(value) : NaN;
  if (Number.isNaN(time)) {
    check.add('capturedAt', 'Capture time must be a valid date.');
    return null;
  }
  if (time > Date.now() + MAX_FUTURE_SKEW_MS) {
    check.add('capturedAt', 'Capture time cannot be in the future.');
    return null;
  }
  return new Date(time).toISOString();
}

function validateScreenshot(value, check) {
  if (typeof value !== 'string' || value === '') {
    check.add('screenshot', 'A screenshot is required.');
    return null;
  }

  const prefix = DATA_URL_PREFIX.exec(value.slice(0, 40));
  if (!prefix) {
    check.add('screenshot', 'Screenshot must be a PNG or JPEG image sent as a base64 data URL.');
    return null;
  }

  const base64 = value.slice(prefix[0].length);
  if (!BASE64_BODY.test(base64)) {
    check.add('screenshot', 'Screenshot data is not valid base64.');
    return null;
  }

  const buffer = Buffer.from(base64, 'base64');
  if (buffer.length > config.maxScreenshotBytes) {
    check.add('screenshot', `Screenshot must be smaller than ${config.maxScreenshotMb} MB.`);
    return null;
  }

  // Check the file's real content, not just the type it claims to be.
  const mimeType = prefix[1];
  const signature = IMAGE_SIGNATURES[mimeType];
  if (!signature.bytes.every((byte, index) => buffer[index] === byte)) {
    check.add('screenshot', 'Screenshot data is not a valid PNG or JPEG image.');
    return null;
  }

  return { buffer, mimeType, extension: signature.extension };
}

function sanitizeSize(value) {
  if (!isPlainObject(value)) return null;
  const width = toPositiveIntOrNull(value.width);
  const height = toPositiveIntOrNull(value.height);
  return width && height ? { width, height } : null;
}

function sanitizeEnvironment(env) {
  if (!isPlainObject(env)) return {};
  const ratio = Number(env.devicePixelRatio);
  return {
    browserName: clip(env.browserName, CAPTURE_LIMITS.envText),
    browserVersion: clip(env.browserVersion, CAPTURE_LIMITS.envText),
    os: clip(env.os, CAPTURE_LIMITS.envText),
    osVersion: clip(env.osVersion, CAPTURE_LIMITS.envText),
    language: clip(env.language, CAPTURE_LIMITS.envText),
    timezone: clip(env.timezone, CAPTURE_LIMITS.envText),
    userAgent: clip(env.userAgent, CAPTURE_LIMITS.userAgent),
    viewport: sanitizeSize(env.viewport),
    screen: sanitizeSize(env.screen),
    devicePixelRatio: Number.isFinite(ratio) && ratio > 0 && ratio < 20 ? ratio : null,
  };
}

function sanitizeJsErrorItem(item) {
  const source = isPlainObject(item) ? item : {};
  const timestamp = typeof source.timestamp === 'string' ? Date.parse(source.timestamp) : NaN;
  return {
    type: JS_ERROR_TYPES.includes(source.type) ? source.type : 'error',
    message: clip(source.message, CAPTURE_LIMITS.errorMessage) || 'Unknown error',
    source: clip(source.source, CAPTURE_LIMITS.errorSource),
    line: toNonNegativeInt(source.line),
    column: toNonNegativeInt(source.column),
    stack: clip(source.stack, CAPTURE_LIMITS.errorStack),
    timestamp: Number.isNaN(timestamp) ? null : new Date(timestamp).toISOString(),
  };
}

const NOT_INCLUDED = Object.freeze({
  included: false,
  status: 'not-included',
  note: '',
  droppedCount: 0,
  items: [],
});

function validateJsErrors(value, check) {
  if (value === undefined || value === null) return { ...NOT_INCLUDED, items: [] };
  if (!isPlainObject(value)) {
    check.add('jsErrors', 'JavaScript errors must be an object.');
    return { ...NOT_INCLUDED, items: [] };
  }
  // The user unticked "Include JavaScript errors": drop anything that was sent.
  if (value.included !== true) return { ...NOT_INCLUDED, items: [] };

  if (!JS_ERROR_STATUSES.includes(value.status)) {
    check.add('jsErrors.status', 'JavaScript error status must be "collected" or "unavailable".');
  }

  const items = value.items ?? [];
  if (!Array.isArray(items)) {
    check.add('jsErrors.items', 'JavaScript errors must be a list.');
  } else if (items.length > CAPTURE_LIMITS.maxJsErrors) {
    check.add('jsErrors.items', `At most ${CAPTURE_LIMITS.maxJsErrors} JavaScript errors can be saved.`);
  }

  const status = value.status === 'unavailable' ? 'unavailable' : 'collected';
  return {
    included: true,
    status,
    note: clip(value.note, CAPTURE_LIMITS.note),
    droppedCount: toNonNegativeInt(value.droppedCount),
    items:
      status === 'collected' && Array.isArray(items)
        ? items.slice(0, CAPTURE_LIMITS.maxJsErrors).map(sanitizeJsErrorItem)
        : [],
  };
}

/**
 * @returns {{ data: object, screenshot: { buffer: Buffer, mimeType: string, extension: string } }}
 * @throws {ValidationError}
 */
export function validateCaptureInput(body) {
  if (!isPlainObject(body)) {
    throw new ValidationError([{ field: 'body', message: 'Request body must be a JSON object.' }]);
  }

  const check = createChecker();
  const data = {
    title: check.requiredText(body.title, 'title', 'Bug title', CAPTURE_LIMITS.title),
    description: check.requiredText(body.description, 'description', 'Bug description', CAPTURE_LIMITS.description),
    expectedResult: check.optionalText(body.expectedResult, 'expectedResult', 'Expected result', CAPTURE_LIMITS.expectedResult),
    actualResult: check.optionalText(body.actualResult, 'actualResult', 'Actual result', CAPTURE_LIMITS.actualResult),
    page: validatePage(body.page, check),
    capturedAt: validateCapturedAt(body.capturedAt, check),
    environment: sanitizeEnvironment(body.environment),
    jsErrors: validateJsErrors(body.jsErrors, check),
  };
  const screenshot = validateScreenshot(body.screenshot, check);

  if (check.errors.length > 0) throw new ValidationError(check.errors);
  return { data, screenshot };
}

// ---------------------------------------------------------------------------
// PUT /api/captures/:id
// Only the bug description fields can change. The evidence (page, screenshot,
// environment, JavaScript errors, capture time) is a record of what happened, so
// it is read-only. The status is read-only too: it follows the report workflow
// (analyze -> review -> approve), so setting it here would let a bug show as
// approved without an approved report, or hide an approved one.
// ---------------------------------------------------------------------------
const EDITABLE_FIELDS = ['title', 'description', 'expectedResult', 'actualResult', 'module'];
const READ_ONLY_FIELDS = [
  'id', 'status', 'page', 'capturedAt', 'screenshot', 'environment', 'jsErrors', 'createdAt', 'updatedAt',
];

/**
 * @returns {Partial<{ title, description, expectedResult, actualResult, module }>}
 * @throws {ValidationError}
 */
export function validateCaptureUpdate(body) {
  if (!isPlainObject(body)) {
    throw new ValidationError([{ field: 'body', message: 'Request body must be a JSON object.' }]);
  }

  const check = createChecker();
  const readOnly = READ_ONLY_FIELDS.filter((field) => field in body);
  if (readOnly.length > 0) {
    check.add('body', `These fields cannot be changed: ${readOnly.join(', ')}.`);
  }
  const unknown = Object.keys(body).filter((key) => !EDITABLE_FIELDS.includes(key) && !READ_ONLY_FIELDS.includes(key));
  if (unknown.length > 0) {
    check.add('body', `Unknown fields: ${unknown.join(', ')}.`);
  }

  const changes = {};
  if ('title' in body) changes.title = check.requiredText(body.title, 'title', 'Bug title', CAPTURE_LIMITS.title);
  if ('description' in body) {
    changes.description = check.requiredText(body.description, 'description', 'Bug description', CAPTURE_LIMITS.description);
  }
  if ('expectedResult' in body) {
    changes.expectedResult = check.optionalText(body.expectedResult, 'expectedResult', 'Expected result', CAPTURE_LIMITS.expectedResult);
  }
  if ('actualResult' in body) {
    changes.actualResult = check.optionalText(body.actualResult, 'actualResult', 'Actual result', CAPTURE_LIMITS.actualResult);
  }

  // The application module (Quality Analytics). Empty or null = unassigned.
  if ('module' in body) {
    if (body.module === null) {
      changes.module = null;
    } else {
      const module = check.optionalText(body.module, 'module', 'Module', CAPTURE_LIMITS.module).replace(/\s+/g, ' ');
      changes.module = module === '' ? null : module;
    }
  }

  if (check.errors.length === 0 && Object.keys(changes).length === 0) {
    check.add('body', `Send at least one field to update: ${EDITABLE_FIELDS.join(', ')}.`);
  }
  if (check.errors.length > 0) throw new ValidationError(check.errors);
  return changes;
}
