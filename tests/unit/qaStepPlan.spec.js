// AI QA Agent, phase 3: step plans are the only way the AI describes automation. Every step is
// checked, and plan values reach the compiled TypeScript only as string literals.
import { test, expect } from '@playwright/test';
import { PLAN_SCHEMA, compilePlan, parsePlanAnswer, validatePlan } from '../../backend/qa-agent/automation/stepPlan.js';
import { AiOutputError } from '../../backend/ai/reportSchema.js';

const step = (o) => ({ caseStep: 1, description: 'A step', action: '', targetBy: '', targetRole: '', targetName: '', value: '', key: '', path: '', method: '', body: '', expectedStatus: 0, ...o });
const open = step({ description: 'Open', action: 'goto', path: '/' });
const heading = step({ description: 'Heading', action: 'expectVisible', targetBy: 'role', targetRole: 'heading', targetName: 'Dashboard' });
const TEST_CASE = { caseKey: 'TC_LOGIN_001', title: 'Login works', version: 3, feature: { featureKey: 'FEAT-001' }, requirementRefs: ['AC-1'] };
const NEWLINE = String.fromCharCode(10);
const LINE_SEPARATOR = String.fromCharCode(0x2028);

test.describe('QA Agent step plans', () => {
  test('QP-U01: a valid plan passes and compiles to a Playwright test', () => {
    const { steps, problems, mutating } = validatePlan({ steps: [open, heading] }, 2);
    expect(problems).toEqual([]);
    expect(mutating).toBe(false);
    const code = compilePlan(TEST_CASE, steps);
    expect(code).toContain("import { test, expect, type APIResponse } from '@playwright/test';");
    expect(code).toContain('test("TC_LOGIN_001: Login works", async ({ page, request }) => {');
    expect(code).toContain(`await test.step("1. Open", async () => {${NEWLINE}    await page.goto("/");`);
    expect(code).toContain('await expect(page.getByRole("heading", { name: "Dashboard", exact: true })).toBeVisible();');
    expect(code).toContain('// Test case TC_LOGIN_001 (version 3) of FEAT-001: Login works');
  });

  test('QP-U02: plans cannot leave the application or use unknown actions', () => {
    const { problems } = validatePlan(
      {
        steps: [
          step({ action: 'goto', path: 'https://attacker.example/' }),
          step({ action: 'goto', path: '//attacker.example/' }),
          step({ action: 'eval', value: 'require("child_process")' }),
          step({ action: 'apiRequest', method: 'GET', path: '/etc/passwd', expectedStatus: 200 }),
          step({ action: 'apiRequest', method: 'TRACE', path: '/api/health', expectedStatus: 200 }),
          step({ action: 'click', targetBy: 'css', targetName: '#x' }),
          step({ action: 'click', targetBy: 'role', targetRole: 'script', targetName: 'x' }),
          step({ action: 'press', targetBy: 'label', targetName: 'Name', key: 'Control+W' }),
        ],
      },
      2
    );
    expect(problems).toEqual(
      expect.arrayContaining([
        'step 1.path must be a path on the application, such as "/qa-agent"',
        'step 2.path must be a path on the application, such as "/qa-agent"',
        'step 3: unknown action "eval"',
        'step 4.path must start with "/api/"',
        'step 5.method must be one of GET, POST, PUT, PATCH, DELETE',
        'step 6: targetBy must be one of role, label, text, testId, placeholder',
        'step 7: targetRole must be a supported ARIA role',
        'step 8.key must be one of Enter, Escape, Tab, Space, ArrowDown, ArrowUp',
      ])
    );
  });

  test('QP-U03: a plan must check something, start correctly and reference real test case steps', () => {
    expect(validatePlan({ steps: [open] }, 2).problems).toContain('the plan checks nothing: add at least one expect step');
    expect(validatePlan({ steps: [heading, open] }, 2).problems).toContain('the first step must open a page (goto) or call an API (apiRequest)');
    expect(validatePlan({ steps: [open, { ...heading, caseStep: 9 }] }, 2).problems).toContain('step 2.caseStep must be between 0 and 2');
    expect(validatePlan({ steps: [] }, 2).problems).toContain('the plan has no steps');
    expect(validatePlan({ steps: [open, step({ action: 'expectResponseText', value: 'ok' })] }, 2).problems).toContain(
      'step 2: expectResponseText needs an apiRequest before it'
    );
  });

  test('QP-U04: data-changing API calls mark the plan as mutating; bodies must be JSON objects', () => {
    const post = step({ action: 'apiRequest', method: 'POST', path: '/api/qa-agent/features', body: '{"name":"x"}', expectedStatus: 201 });
    const ok = validatePlan({ steps: [post] }, 2);
    expect(ok.problems).toEqual([]);
    expect(ok.mutating).toBe(true);
    expect(compilePlan(TEST_CASE, ok.steps)).toContain('response = await request.fetch(API + "/api/qa-agent/features", { method: "POST", data: {"name":"x"} });');
    expect(validatePlan({ steps: [{ ...post, body: 'not json' }] }, 2).problems).toContain('step 1.body must be a JSON object');
    expect(validatePlan({ steps: [{ ...post, method: 'GET' }] }, 2).problems).toContain('step 1: GET requests have no body');
    expect(validatePlan({ steps: [{ ...post, body: '', method: 'GET', expectedStatus: 999 }] }, 2).problems).toContain(
      'step 1.expectedStatus must be an HTTP status (100-599)'
    );
  });

  test('QP-U05: values cannot break out of their string literals or comments', () => {
    const attack = '"); require("child_process").execSync("calc"); ("';
    const { steps, problems } = validatePlan(
      { steps: [open, step({ description: attack, action: 'fill', targetBy: 'label', targetName: `${attack} \${x}`, value: attack }), heading] },
      2
    );
    expect(problems).toEqual([]);
    const title = ['Evil */ require("fs")', '// next line', 'more'].join(NEWLINE + LINE_SEPARATOR);
    const code = compilePlan({ ...TEST_CASE, title }, steps);
    // The payload appears only JSON-escaped, never as runnable code.
    expect(code).toContain(JSON.stringify(attack));
    expect(code).not.toContain('execSync("calc")');
    // The title stays inside its one-line comment: the header is still four comment lines.
    const header = code.split(NEWLINE).slice(0, 4);
    expect(header.every((line) => line.startsWith('// '))).toBe(true);
    expect(header[1]).toBe('// Test case TC_LOGIN_001 (version 3) of FEAT-001: Evil * / require("fs") // next line more');
    expect(code).not.toContain(LINE_SEPARATOR);
  });

  test('QP-U07: "none" (what Gemini returns for not-applicable choices) means the same as empty', () => {
    const none = { targetBy: 'none', targetRole: 'none', key: 'none', method: 'none' };
    const withNone = validatePlan({ steps: [{ ...open, ...none }, heading] }, 2);
    const withEmpty = validatePlan({ steps: [open, heading] }, 2);
    expect(withNone.problems).toEqual([]);
    expect(compilePlan(TEST_CASE, withNone.steps)).toBe(compilePlan(TEST_CASE, withEmpty.steps));
    // The schema sent to Gemini has no empty enum values (Gemini rejects them) and no size limits.
    const json = JSON.stringify(PLAN_SCHEMA);
    expect(json).not.toContain('""');
    expect(json).not.toMatch(/maxItems|maxLength/);
  });

  test('QP-U06: the answer must contain exactly one plan per requested test case', () => {
    const plan = (caseKey) => ({ caseKey, automatable: true, reason: '', steps: [open, heading] });
    expect([...parsePlanAnswer(JSON.stringify({ testCases: [plan('TC_A_001')] }), ['TC_A_001']).keys()]).toEqual(['TC_A_001']);
    expect(() => parsePlanAnswer('nope', ['TC_A_001'])).toThrow(AiOutputError);
    expect(() => parsePlanAnswer(JSON.stringify({ testCases: [plan('TC_B_001')] }), ['TC_A_001'])).toThrow(/was not requested/);
    expect(() => parsePlanAnswer(JSON.stringify({ testCases: [plan('TC_A_001'), plan('TC_A_001')] }), ['TC_A_001'])).toThrow(/returned twice/);
    expect(() => parsePlanAnswer(JSON.stringify({ testCases: [] }), ['TC_A_001'])).toThrow(/no plan returned for TC_A_001/);
  });
});
