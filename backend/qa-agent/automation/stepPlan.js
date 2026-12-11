// Step plans: the only form in which the AI describes automation.
//
// The AI never writes code. It returns a list of steps from a small, fixed vocabulary (open a page,
// click an element found by its accessible role/label/text, fill a field, check text, call an API
// on the application under test, …). Every step is validated here, and BugSnap compiles the plan
// into a Playwright TypeScript file. Every value from the plan enters the code only as a JSON string
// literal, so a plan cannot inject code, reach the file system or the shell, or leave the QA instance:
// pages are paths on the QA frontend, API calls are paths under /api/ on the QA backend.
import { Type } from '@google/genai';
import { stripNulReviver } from '../../utils/json.js';
import { AiOutputError } from '../../ai/reportSchema.js';

export const ACTIONS = [
  'goto', 'click', 'fill', 'select', 'check', 'uncheck', 'press',
  'expectVisible', 'expectHidden', 'expectText', 'expectUrl',
  'apiRequest', 'expectResponseText',
];
export const TARGET_KINDS = ['role', 'label', 'text', 'testId', 'placeholder'];
export const ROLES = [
  'alert', 'banner', 'button', 'cell', 'checkbox', 'columnheader', 'combobox', 'dialog', 'form', 'heading',
  'img', 'link', 'list', 'listbox', 'listitem', 'main', 'menu', 'menuitem', 'navigation', 'option', 'radio',
  'region', 'row', 'rowheader', 'searchbox', 'spinbutton', 'status', 'switch', 'tab', 'table', 'tablist',
  'tabpanel', 'textbox',
];
export const KEYS = ['Enter', 'Escape', 'Tab', 'Space', 'ArrowDown', 'ArrowUp'];
export const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
const TARGET_ACTIONS = ['click', 'fill', 'select', 'check', 'uncheck', 'press', 'expectVisible', 'expectHidden', 'expectText'];

export const PLAN_LIMITS = Object.freeze({ steps: 40, description: 200, name: 200, value: 500, path: 300, body: 4000, reason: 400 });

// Limits are stated in descriptions rather than maxLength/maxItems (Gemini rejects schemas with many
// nested limits as "too many states for serving"); validatePlan() enforces them.
const text = (description, maxLength) => ({ type: Type.STRING, description: `${description} At most ${maxLength} characters.` });
const choice = (values, description) => ({ type: Type.STRING, enum: values, format: 'enum', description });
const object = (properties, description) => ({
  type: Type.OBJECT,
  properties,
  required: Object.keys(properties),
  propertyOrdering: Object.keys(properties),
  ...(description && { description }),
});

// Gemini rejects empty strings in an enum, so "not applicable" is the word NONE in the schema.
// normaliseStep() turns it back into '' before validation ('' is accepted too).
export const NONE = 'none';
const NONE_FIELDS = ['targetBy', 'targetRole', 'key', 'method'];
const normaliseStep = (step) =>
  isObject(step) ? { ...step, ...Object.fromEntries(NONE_FIELDS.filter((f) => step[f] === NONE).map((f) => [f, ''])) } : step;

const STEP = object({
  caseStep: { type: Type.INTEGER, description: 'The test case step (1-based) this implements; 0 for setup.' },
  description: text('What this step does, in plain words.', PLAN_LIMITS.description),
  action: choice(ACTIONS, 'The action.'),
  targetBy: choice([NONE, ...TARGET_KINDS], 'How to find the element; none for goto, expectUrl, apiRequest, expectResponseText.'),
  targetRole: choice([NONE, ...ROLES], 'ARIA role when targetBy is "role"; otherwise none.'),
  targetName: text('Accessible name, label, text, test id or placeholder, copied exactly from the page snapshot.', PLAN_LIMITS.name),
  value: text('fill/select: the value. expectText/expectResponseText: the text expected. press: empty.', PLAN_LIMITS.value),
  key: choice([NONE, ...KEYS], 'press: the key; otherwise none.'),
  path: text('goto/expectUrl: a path on the app such as "/qa-agent". apiRequest: a path starting with "/api/".', PLAN_LIMITS.path),
  method: choice([NONE, ...METHODS], 'apiRequest: the HTTP method; otherwise none.'),
  body: text('apiRequest: JSON object body as text, or empty.', PLAN_LIMITS.body),
  expectedStatus: { type: Type.INTEGER, description: 'apiRequest: the expected HTTP status; otherwise 0.' },
});

export const PLAN_SCHEMA = object({
  testCases: {
    type: Type.ARRAY,
    description: 'One plan per caseKey requested. At most 20 items.',
    items: object({
      caseKey: text('The caseKey of the test case.', 40),
      automatable: { type: Type.BOOLEAN, description: 'False when the supported steps cannot perform and check the test.' },
      reason: text('Why it cannot be automated; empty when automatable.', PLAN_LIMITS.reason),
      steps: { type: Type.ARRAY, items: STEP, description: `The steps, in order. At most ${PLAN_LIMITS.steps} items.` },
    }),
  },
});

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const SAFE_PATH = /^\/(?!\/)[^\s\\]*$/;

/**
 * Validates one plan. Returns the normalised steps and the problems found (empty when valid).
 * @param {object} raw
 * @param {number} caseStepCount number of steps in the test case
 */
export function validatePlan(raw, caseStepCount) {
  const problems = [];
  if (!isObject(raw)) return { steps: [], problems: ['plan must be an object'], mutating: false };
  if (!Array.isArray(raw.steps)) return { steps: [], problems: ['steps must be a list'], mutating: false };
  if (raw.steps.length === 0) problems.push('the plan has no steps');
  if (raw.steps.length > PLAN_LIMITS.steps) problems.push(`the plan has more than ${PLAN_LIMITS.steps} steps`);

  const str = (value, field, max) => {
    if (typeof value !== 'string') {
      problems.push(`${field} must be text`);
      return '';
    }
    if (value.length > max) problems.push(`${field} is longer than ${max} characters`);
    return value.trim();
  };

  let mutating = false;
  let hasCheck = false;
  const steps = raw.steps.slice(0, PLAN_LIMITS.steps).map(normaliseStep).map((step, i) => {
    const at = `step ${i + 1}`;
    if (!isObject(step)) {
      problems.push(`${at} must be an object`);
      return null;
    }
    const action = step.action;
    if (!ACTIONS.includes(action)) {
      problems.push(`${at}: unknown action "${String(action).slice(0, 40)}"`);
      return null;
    }
    const out = { caseStep: 0, description: str(step.description, `${at}.description`, PLAN_LIMITS.description), action };
    if (!out.description) problems.push(`${at}.description is empty`);
    if (Number.isInteger(step.caseStep) && step.caseStep >= 0 && step.caseStep <= caseStepCount) out.caseStep = step.caseStep;
    else problems.push(`${at}.caseStep must be between 0 and ${caseStepCount}`);

    if (TARGET_ACTIONS.includes(action)) {
      const by = step.targetBy;
      const name = str(step.targetName, `${at}.targetName`, PLAN_LIMITS.name);
      if (!TARGET_KINDS.includes(by)) problems.push(`${at}: targetBy must be one of ${TARGET_KINDS.join(', ')}`);
      else if (by === 'role') {
        if (!ROLES.includes(step.targetRole)) problems.push(`${at}: targetRole must be a supported ARIA role`);
        out.target = { by, role: step.targetRole, name };
      } else {
        if (!name) problems.push(`${at}.targetName is empty`);
        out.target = { by, name };
      }
    }
    if (['fill', 'select'].includes(action)) out.value = str(step.value, `${at}.value`, PLAN_LIMITS.value);
    if (['expectText', 'expectResponseText'].includes(action)) {
      out.value = str(step.value, `${at}.value`, PLAN_LIMITS.value);
      if (!out.value) problems.push(`${at}.value (the expected text) is empty`);
    }
    if (action === 'select' && !out.value) problems.push(`${at}.value (the option) is empty`);
    if (action === 'press') {
      if (!KEYS.includes(step.key)) problems.push(`${at}.key must be one of ${KEYS.join(', ')}`);
      out.key = step.key;
    }
    if (['goto', 'expectUrl'].includes(action)) {
      out.path = str(step.path, `${at}.path`, PLAN_LIMITS.path);
      if (!SAFE_PATH.test(out.path)) problems.push(`${at}.path must be a path on the application, such as "/qa-agent"`);
    }
    if (action === 'apiRequest') {
      out.path = str(step.path, `${at}.path`, PLAN_LIMITS.path);
      if (!SAFE_PATH.test(out.path) || !out.path.startsWith('/api/')) problems.push(`${at}.path must start with "/api/"`);
      if (!METHODS.includes(step.method)) problems.push(`${at}.method must be one of ${METHODS.join(', ')}`);
      out.method = step.method;
      if (out.method !== 'GET') mutating = true;
      const body = str(step.body, `${at}.body`, PLAN_LIMITS.body);
      if (body) {
        try {
          const parsed = JSON.parse(body, stripNulReviver);
          if (!isObject(parsed) && !Array.isArray(parsed)) throw new Error();
          if (out.method === 'GET' || out.method === 'DELETE') problems.push(`${at}: ${out.method} requests have no body`);
          out.body = parsed;
        } catch {
          problems.push(`${at}.body must be a JSON object`);
        }
      }
      if (!Number.isInteger(step.expectedStatus) || step.expectedStatus < 100 || step.expectedStatus > 599) {
        problems.push(`${at}.expectedStatus must be an HTTP status (100-599)`);
      }
      out.expectedStatus = step.expectedStatus;
      hasCheck = true; // the status is always checked
    }
    if (action === 'expectResponseText' && !hasRequestBefore(raw.steps, i)) {
      problems.push(`${at}: expectResponseText needs an apiRequest before it`);
    }
    if (action.startsWith('expect')) hasCheck = true;
    return out;
  });
  if (raw.steps.length > 0 && !hasCheck) problems.push('the plan checks nothing: add at least one expect step');
  if (raw.steps.length > 0 && raw.steps[0]?.action !== 'goto' && raw.steps[0]?.action !== 'apiRequest') {
    problems.push('the first step must open a page (goto) or call an API (apiRequest)');
  }
  return { steps: steps.filter(Boolean), problems, mutating };
}

function hasRequestBefore(steps, index) {
  return steps.slice(0, index).some((step) => isObject(step) && step.action === 'apiRequest');
}

/**
 * Parses the AI's answer: one plan per requested caseKey.
 * @returns {Map<string, { automatable: boolean, reason: string, raw: object }>}
 * @throws {AiOutputError} when the answer's structure is wrong
 */
export function parsePlanAnswer(rawText, caseKeys) {
  let data;
  try {
    data = JSON.parse(rawText, stripNulReviver);
  } catch {
    throw new AiOutputError(['response is not valid JSON']);
  }
  if (!isObject(data) || !Array.isArray(data.testCases)) throw new AiOutputError(['testCases must be a list']);
  const plans = new Map();
  const problems = [];
  for (const [i, item] of data.testCases.entries()) {
    if (!isObject(item) || typeof item.caseKey !== 'string') {
      problems.push(`testCases[${i}] has no caseKey`);
      continue;
    }
    if (!caseKeys.includes(item.caseKey)) problems.push(`testCases[${i}].caseKey ${item.caseKey.slice(0, 40)} was not requested`);
    else if (plans.has(item.caseKey)) problems.push(`${item.caseKey} is returned twice`);
    else if (typeof item.automatable !== 'boolean') problems.push(`${item.caseKey}.automatable must be true or false`);
    else plans.set(item.caseKey, { automatable: item.automatable, reason: typeof item.reason === 'string' ? item.reason.trim().slice(0, PLAN_LIMITS.reason) : '', raw: item });
  }
  const missing = caseKeys.filter((key) => !plans.has(key));
  if (missing.length) problems.push(`no plan returned for ${missing.join(', ')}`);
  if (problems.length) throw new AiOutputError(problems);
  return plans;
}

// ---------- Compiler: plan → Playwright TypeScript ----------

// JSON.stringify leaves U+2028 / U+2029 unescaped; generated files get plain escapes instead.
const BACKSLASH = String.fromCharCode(92);
const LINE_SEPARATOR = String.fromCharCode(0x2028);
const PARAGRAPH_SEPARATOR = String.fromCharCode(0x2029);
const lit = (value) =>
  JSON.stringify(value).split(LINE_SEPARATOR).join(`${BACKSLASH}u2028`).split(PARAGRAPH_SEPARATOR).join(`${BACKSLASH}u2029`);

function locator(target) {
  switch (target.by) {
    case 'role':
      return target.name ? `page.getByRole(${lit(target.role)}, { name: ${lit(target.name)}, exact: true })` : `page.getByRole(${lit(target.role)})`;
    case 'label':
      return `page.getByLabel(${lit(target.name)}, { exact: true })`;
    case 'text':
      return `page.getByText(${lit(target.name)}, { exact: true })`;
    case 'testId':
      return `page.getByTestId(${lit(target.name)})`;
    case 'placeholder':
      return `page.getByPlaceholder(${lit(target.name)}, { exact: true })`;
    default:
      throw new Error(`Unknown target kind ${target.by}`);
  }
}

function statement(step) {
  switch (step.action) {
    case 'goto':
      return `await page.goto(${lit(step.path)});`;
    case 'click':
      return `await ${locator(step.target)}.click();`;
    case 'fill':
      return `await ${locator(step.target)}.fill(${lit(step.value)});`;
    case 'select':
      return `await ${locator(step.target)}.selectOption({ label: ${lit(step.value)} });`;
    case 'check':
      return `await ${locator(step.target)}.check();`;
    case 'uncheck':
      return `await ${locator(step.target)}.uncheck();`;
    case 'press':
      return `await ${locator(step.target)}.press(${lit(step.key)});`;
    case 'expectVisible':
      return `await expect(${locator(step.target)}).toBeVisible();`;
    case 'expectHidden':
      return `await expect(${locator(step.target)}).toBeHidden();`;
    case 'expectText':
      return `await expect(${locator(step.target)}).toContainText(${lit(step.value)});`;
    case 'expectUrl':
      return `await expect(page).toHaveURL((url) => (url.pathname + url.search).startsWith(${lit(step.path)}));`;
    case 'apiRequest':
      return [
        `response = await request.fetch(API + ${lit(step.path)}, { method: ${lit(step.method)}${step.body !== undefined ? `, data: ${lit(step.body)}` : ''} });`,
        `expect(response.status(), ${lit(`${step.method} ${step.path} status`)}).toBe(${step.expectedStatus});`,
      ].join('\n    ');
    case 'expectResponseText':
      return `expect(await response!.text()).toContain(${lit(step.value)});`;
    default:
      throw new Error(`Unknown action ${step.action}`);
  }
}

/**
 * @param {object} testCase  { caseKey, title, version, feature: { featureKey }, requirementRefs }
 * @param {object[]} steps   validated plan steps
 * @returns {string} TypeScript source
 */
export function compilePlan(testCase, steps) {
  // Line breaks (CR, LF, U+2028, U+2029) and comment ends cannot leave the one-line comment.
  const lineBreaks = new RegExp(`[${String.fromCharCode(13, 10, 0x2028, 0x2029)}]+`, 'g');
  const comment = (value) => String(value).replace(lineBreaks, ' ').split('*/').join('* /');
  const body = steps
    .map((step, i) => `  await test.step(${lit(`${i + 1}. ${step.description}`)}, async () => {\n    ${statement(step)}\n  });`)
    .join('\n');
  return `// Generated by BugSnap AI QA Agent. Do not edit: change the test case and generate the automation again.
// Test case ${comment(testCase.caseKey)} (version ${Number(testCase.version)}) of ${comment(testCase.feature.featureKey)}: ${comment(testCase.title)}
// Requirement references: ${comment(testCase.requirementRefs.join(', ') || 'none')}
// Compiled by BugSnap from a validated step plan; the AI does not write this code.
import { test, expect, type APIResponse } from '@playwright/test';

const API = process.env.QA_API_BASE_URL ?? '';

// Evidence for failure analysis: JavaScript errors and failed network requests of the page.
const evidence: { consoleErrors: object[]; failedRequests: object[] } = { consoleErrors: [], failedRequests: [] };
const MAX_ITEMS = 50;

test.beforeEach(async ({ page }) => {
  page.on('pageerror', (error) => {
    if (evidence.consoleErrors.length < MAX_ITEMS) evidence.consoleErrors.push({ type: 'pageerror', message: String(error.message).slice(0, 2000) });
  });
  page.on('console', (message) => {
    if (message.type() === 'error' && evidence.consoleErrors.length < MAX_ITEMS) {
      evidence.consoleErrors.push({ type: 'console', message: message.text().slice(0, 2000) });
    }
  });
  page.on('requestfailed', (request) => {
    if (evidence.failedRequests.length < MAX_ITEMS) {
      evidence.failedRequests.push({ method: request.method(), url: request.url().slice(0, 500), status: 0, failure: (request.failure()?.errorText ?? '').slice(0, 300) });
    }
  });
  page.on('response', (response) => {
    if (response.status() >= 400 && evidence.failedRequests.length < MAX_ITEMS) {
      evidence.failedRequests.push({ method: response.request().method(), url: response.url().slice(0, 500), status: response.status(), failure: '' });
    }
  });
});

// On failure: the page address and evidence, and a full-page screenshot with passwords and fields
// marked data-sensitive masked.
test.afterEach(async ({ page }, testInfo) => {
  if (testInfo.status === testInfo.expectedStatus) return;
  const title = await page.title().catch(() => '');
  await testInfo.attach('evidence', { body: JSON.stringify({ url: page.url(), title, ...evidence }), contentType: 'application/json' });
  const file = testInfo.outputPath('failure.png');
  const saved = await page
    .screenshot({ path: file, fullPage: true, mask: [page.locator('input[type="password"], [data-sensitive], [autocomplete^="cc-"]')] })
    .then(() => true, () => false);
  if (saved) await testInfo.attach('screenshot', { path: file, contentType: 'image/png' });
});

test(${lit(`${testCase.caseKey}: ${testCase.title}`)}, async ({ page, request }) => {
  let response: APIResponse | undefined;
${body}
});
`;
}
