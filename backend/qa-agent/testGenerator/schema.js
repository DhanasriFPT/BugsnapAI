// What the AI test designer must answer with, and a strict check of every answer.
//
// The schemas are sent to Gemini (structured output), but the answer is never trusted:
// validateGeneration() / validateRegeneration() check every field again. Wrong structure → the
// whole answer is rejected and nothing is saved. Traceability is enforced here, not by the AI:
// references to requirements that don't exist are removed and the case is flagged for review.
import { Type } from '@google/genai';
import { stripNulReviver } from '../../utils/json.js';
import { AiOutputError } from '../../ai/reportSchema.js';

export const SCENARIO_TYPES = [
  'functional', 'negative', 'boundary', 'ui_validation', 'api_validation', 'integration',
  'regression', 'security', 'accessibility', 'error_handling',
];
export const PRIORITIES = ['low', 'medium', 'high', 'critical'];
export const SEVERITY_CHOICES = ['low', 'medium', 'high', 'critical', 'not_applicable'];
export const TEST_TYPES = ['ui', 'api', 'integration'];
export const FEASIBILITY = ['automatable', 'manual_required'];
export const TAGS = ['smoke', 'regression'];

export const LIMITS = Object.freeze({
  summary: 1500,
  analysisItem: 400,
  analysisItems: 15,
  maxScenarios: 30,
  maxCases: 40,
  scenarioTitle: 200,
  reason: 400,
  module: 60,
  title: 200,
  description: 2000,
  precondition: 400,
  preconditions: 10,
  dataName: 100,
  dataValue: 500,
  testData: 15,
  step: 500,
  steps: 20,
  expected: 2000,
  refs: 15,
});

// Size limits are stated in the description, not as maxLength/maxItems: Gemini compiles those into
// its decoder, and this many nested limits is rejected with 400 "too many states for serving".
// validateGeneration()/validateRegeneration() still enforce every limit.
const text = (description, maxLength) => ({ type: Type.STRING, description: `${description} At most ${maxLength} characters.` });
const list = (items, maxItems, description) => ({ type: Type.ARRAY, items, description: `${description} At most ${maxItems} items.` });
const choice = (values, description) => ({ type: Type.STRING, enum: values, format: 'enum', description });
const object = (properties, description) => ({
  type: Type.OBJECT,
  properties,
  required: Object.keys(properties),
  propertyOrdering: Object.keys(properties),
  ...(description && { description }),
});

const TEST_CASE_PROPERTIES = {
  module: text('Short module name, e.g. "Login" or "Capture API".', LIMITS.module),
  title: text('Specific test case title.', LIMITS.title),
  description: text('What this test case checks and why.', LIMITS.description),
  preconditions: list(text('One precondition.', LIMITS.precondition), LIMITS.preconditions, 'State needed before step 1.'),
  testData: list(
    object({ name: text('Field or parameter.', LIMITS.dataName), value: text('Fake value to use.', LIMITS.dataValue) }),
    LIMITS.testData,
    'Concrete, clearly fake test data.'
  ),
  steps: list(text('One observable step.', LIMITS.step), LIMITS.steps, 'Execution steps in order.'),
  expectedResult: text('The one precise expected result.', LIMITS.expected),
  priority: choice(PRIORITIES, 'Business priority of this test.'),
  severity: choice(SEVERITY_CHOICES, 'Severity if this test fails, or not_applicable.'),
  testType: choice(TEST_TYPES, 'ui, api or integration.'),
  tags: list(choice(TAGS, 'smoke or regression.'), 2, 'Optional tags.'),
  automationFeasibility: choice(FEASIBILITY, 'Can a browser/HTTP test perform and check every step?'),
  manualReason: text('Why automation is not possible; empty when automatable.', LIMITS.reason),
  requirementRefs: list(text('AC-n, RISK-n, REQUIREMENTS or DESCRIPTION.', 20), LIMITS.refs, 'What this case verifies.'),
  destructive: { type: Type.BOOLEAN, description: 'Deletes or changes shared data, or could harm the environment.' },
};

const ANALYSIS = object(
  {
    summary: text('2-5 sentences: what the feature does and what matters most to test.', LIMITS.summary),
    businessRules: list(text('A business rule stated in the requirements.', LIMITS.analysisItem), LIMITS.analysisItems, 'From the requirements only.'),
    validationRules: list(text('A validation rule (limits, formats, required fields).', LIMITS.analysisItem), LIMITS.analysisItems, 'From the requirements only.'),
    apiBehaviour: list(text('Expected API behaviour (requests, responses, errors).', LIMITS.analysisItem), LIMITS.analysisItems, 'From the requirements only.'),
    uiBehaviour: list(text('Expected user interface behaviour.', LIMITS.analysisItem), LIMITS.analysisItems, 'From the requirements only.'),
    openQuestions: list(text('A behaviour the requirements do not specify.', LIMITS.analysisItem), LIMITS.analysisItems, 'Questions for the reviewer.'),
    suggestedEdgeCases: list(text('An edge case worth testing.', LIMITS.analysisItem), LIMITS.analysisItems, 'Edge cases and risks.'),
  },
  'Requirement analysis.'
);

export const GENERATE_SCHEMA = object({
  analysis: ANALYSIS,
  scenarios: list(
    object({
      ref: text('Scenario id: S-1, S-2, …', 10),
      type: choice(SCENARIO_TYPES, 'Scenario type.'),
      title: text('What the scenario covers.', LIMITS.scenarioTitle),
      traceTo: list(text('AC-n, RISK-n, REQUIREMENTS or DESCRIPTION.', 20), LIMITS.refs, 'Requirements or risks this scenario comes from.'),
      requiresReview: { type: Type.BOOLEAN, description: 'True when the requirements do not specify the expected behaviour.' },
      reviewReason: text('Why it needs review; empty otherwise.', LIMITS.reason),
    }),
    LIMITS.maxScenarios,
    'Test scenarios.'
  ),
  testCases: list(
    object({ scenarioRef: text('The scenario id this case belongs to.', 10), ...TEST_CASE_PROPERTIES }),
    LIMITS.maxCases,
    'Detailed test cases.'
  ),
});

export const REGENERATE_SCHEMA = object({
  testCases: list(
    object({ caseKey: text('The caseKey of the test case being rewritten.', 40), ...TEST_CASE_PROPERTIES }),
    LIMITS.maxCases,
    'One rewritten test case per caseKey.'
  ),
});

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function parse(rawText) {
  let data;
  try {
    data = JSON.parse(rawText, stripNulReviver);
  } catch {
    throw new AiOutputError(['response is not valid JSON']);
  }
  if (!isObject(data)) throw new AiOutputError(['response is not a JSON object']);
  return data;
}

function createChecker() {
  const problems = [];
  const str = (value, field, max, { allowEmpty = false } = {}) => {
    if (typeof value !== 'string') {
      problems.push(`${field} must be text`);
      return '';
    }
    const trimmed = value.trim();
    if (!allowEmpty && trimmed === '') problems.push(`${field} is empty`);
    if (trimmed.length > max) problems.push(`${field} is longer than ${max} characters`);
    return trimmed;
  };
  const oneOf = (value, field, allowed) => {
    if (!allowed.includes(value)) problems.push(`${field} must be one of ${allowed.join(', ')}`);
    return value;
  };
  const arr = (value, field, max) => {
    if (!Array.isArray(value)) {
      problems.push(`${field} must be a list`);
      return [];
    }
    if (value.length > max) problems.push(`${field} has more than ${max} items`);
    return value.slice(0, max);
  };
  const bool = (value, field) => {
    if (typeof value !== 'boolean') problems.push(`${field} must be true or false`);
    return value === true;
  };
  const strList = (value, field, maxItems, maxLength) =>
    arr(value, field, maxItems).map((item, i) => str(item, `${field}[${i}]`, maxLength)).filter(Boolean);
  return { problems, str, oneOf, arr, bool, strList };
}

/**
 * Splits references into ones that exist and ones the AI made up.
 * @returns {{ valid: string[], unknown: string[] }}
 */
function splitRefs(refs, allowedRefs) {
  const valid = [];
  const unknown = [];
  for (const ref of refs) {
    const normalized = ref.trim().toUpperCase();
    if (allowedRefs.has(normalized)) {
      if (!valid.includes(normalized)) valid.push(normalized);
    } else if (!unknown.includes(ref)) {
      unknown.push(ref);
    }
  }
  return { valid, unknown };
}

/** Validates one test case's common fields. Adds review reasons for traceability problems. */
function validateCase(raw, field, check, allowedRefs) {
  if (!isObject(raw)) {
    check.problems.push(`${field} must be an object`);
    return null;
  }
  const reviewReasons = [];
  const refs = splitRefs(check.strList(raw.requirementRefs, `${field}.requirementRefs`, LIMITS.refs, 20), allowedRefs);
  if (refs.unknown.length) {
    reviewReasons.push(`The AI referenced ${refs.unknown.join(', ')}, which ${refs.unknown.length === 1 ? 'does' : 'do'} not exist; removed.`);
  }
  if (refs.valid.length === 0) reviewReasons.push('Not traceable to a requirement, acceptance criterion or identified risk.');

  const feasibility = check.oneOf(raw.automationFeasibility, `${field}.automationFeasibility`, FEASIBILITY);
  let manualReason = check.str(raw.manualReason, `${field}.manualReason`, LIMITS.reason, { allowEmpty: true });
  if (feasibility === 'manual_required' && !manualReason) {
    manualReason = 'The AI gave no reason. Check whether this test can be automated.';
    reviewReasons.push('Marked as manual without a reason.');
  }
  if (feasibility === 'automatable') manualReason = '';

  const severity = check.oneOf(raw.severity, `${field}.severity`, SEVERITY_CHOICES);
  const steps = check.strList(raw.steps, `${field}.steps`, LIMITS.steps, LIMITS.step);
  if (Array.isArray(raw.steps) && steps.length === 0) check.problems.push(`${field}.steps is empty`);

  return {
    module: check.str(raw.module, `${field}.module`, LIMITS.module),
    title: check.str(raw.title, `${field}.title`, LIMITS.title),
    description: check.str(raw.description, `${field}.description`, LIMITS.description, { allowEmpty: true }),
    preconditions: check.strList(raw.preconditions, `${field}.preconditions`, LIMITS.preconditions, LIMITS.precondition),
    testData: check
      .arr(raw.testData, `${field}.testData`, LIMITS.testData)
      .map((item, i) =>
        isObject(item)
          ? {
              name: check.str(item.name, `${field}.testData[${i}].name`, LIMITS.dataName),
              value: check.str(item.value, `${field}.testData[${i}].value`, LIMITS.dataValue, { allowEmpty: true }),
            }
          : (check.problems.push(`${field}.testData[${i}] must be an object`), null)
      )
      .filter(Boolean),
    steps,
    expectedResult: check.str(raw.expectedResult, `${field}.expectedResult`, LIMITS.expected),
    priority: check.oneOf(raw.priority, `${field}.priority`, PRIORITIES),
    severity: severity === 'not_applicable' ? null : severity,
    testType: check.oneOf(raw.testType, `${field}.testType`, TEST_TYPES),
    tags: [...new Set(check.arr(raw.tags, `${field}.tags`, 2).filter((tag) => TAGS.includes(tag)))],
    automationFeasibility: feasibility,
    manualReason,
    requirementRefs: refs.valid,
    destructive: check.bool(raw.destructive, `${field}.destructive`),
    reviewReasons,
  };
}

/**
 * Parses and validates a full generation answer.
 * @param {string} rawText
 * @param {{ allowedRefs: Set<string> }} context
 * @returns {{ analysis: object, scenarios: object[], testCases: object[] }}
 * @throws {AiOutputError}
 */
export function validateGeneration(rawText, { allowedRefs }) {
  const data = parse(rawText);
  const check = createChecker();

  const rawAnalysis = isObject(data.analysis) ? data.analysis : (check.problems.push('analysis must be an object'), {});
  const analysisList = (key) => check.strList(rawAnalysis[key], `analysis.${key}`, LIMITS.analysisItems, LIMITS.analysisItem);
  const analysis = {
    summary: check.str(rawAnalysis.summary, 'analysis.summary', LIMITS.summary),
    businessRules: analysisList('businessRules'),
    validationRules: analysisList('validationRules'),
    apiBehaviour: analysisList('apiBehaviour'),
    uiBehaviour: analysisList('uiBehaviour'),
    openQuestions: analysisList('openQuestions'),
    suggestedEdgeCases: analysisList('suggestedEdgeCases'),
  };

  const scenarios = [];
  check.arr(data.scenarios, 'scenarios', LIMITS.maxScenarios).forEach((raw, i) => {
    const field = `scenarios[${i}]`;
    if (!isObject(raw)) return check.problems.push(`${field} must be an object`);
    const refs = splitRefs(check.strList(raw.traceTo, `${field}.traceTo`, LIMITS.refs, 20), allowedRefs);
    const reasons = [];
    const aiReason = check.str(raw.reviewReason, `${field}.reviewReason`, LIMITS.reason, { allowEmpty: true });
    if (check.bool(raw.requiresReview, `${field}.requiresReview`)) reasons.push(aiReason || 'The AI flagged this scenario for review.');
    if (refs.unknown.length) reasons.push(`The AI referenced ${refs.unknown.join(', ')}, which do not exist; removed.`);
    if (refs.valid.length === 0) reasons.push('Not traceable to a requirement, acceptance criterion or identified risk.');
    const ref = check.str(raw.ref, `${field}.ref`, 10);
    if (scenarios.some((s) => s.ref === ref)) check.problems.push(`${field}.ref ${ref} is used twice`);
    scenarios.push({
      ref,
      type: check.oneOf(raw.type, `${field}.type`, SCENARIO_TYPES),
      title: check.str(raw.title, `${field}.title`, LIMITS.scenarioTitle),
      traceTo: refs.valid,
      requiresReview: reasons.length > 0,
      reviewReasons: reasons,
    });
  });

  const testCases = [];
  check.arr(data.testCases, 'testCases', LIMITS.maxCases).forEach((raw, i) => {
    const field = `testCases[${i}]`;
    const testCase = validateCase(raw, field, check, allowedRefs);
    if (!testCase) return;
    const scenarioRef = check.str(raw.scenarioRef, `${field}.scenarioRef`, 10);
    const scenario = scenarios.find((s) => s.ref === scenarioRef);
    if (!scenario) {
      testCase.reviewReasons.push(`Belongs to scenario ${scenarioRef}, which the AI did not describe.`);
    } else if (scenario.requiresReview) {
      testCase.reviewReasons.push(`Its scenario needs review: ${scenario.reviewReasons[0]}`);
    }
    testCases.push({
      ...testCase,
      scenario: scenario ? { ref: scenario.ref, type: scenario.type, title: scenario.title } : { ref: scenarioRef, type: 'functional', title: '' },
      scenarioType: scenario?.type ?? 'functional',
    });
  });
  if (Array.isArray(data.testCases) && data.testCases.length === 0) check.problems.push('testCases is empty');

  if (check.problems.length) throw new AiOutputError(check.problems);
  return { analysis, scenarios, testCases };
}

/**
 * Parses and validates a regeneration answer: exactly one case per requested caseKey.
 * @param {string} rawText
 * @param {{ allowedRefs: Set<string>, caseKeys: string[] }} context
 * @returns {Map<string, object>} caseKey → validated test case fields
 * @throws {AiOutputError}
 */
export function validateRegeneration(rawText, { allowedRefs, caseKeys }) {
  const data = parse(rawText);
  const check = createChecker();
  const result = new Map();
  check.arr(data.testCases, 'testCases', LIMITS.maxCases).forEach((raw, i) => {
    const field = `testCases[${i}]`;
    const caseKey = isObject(raw) ? check.str(raw.caseKey, `${field}.caseKey`, 40) : '';
    if (caseKey && !caseKeys.includes(caseKey)) return check.problems.push(`${field}.caseKey ${caseKey} was not requested`);
    if (result.has(caseKey)) return check.problems.push(`${field}.caseKey ${caseKey} is returned twice`);
    const testCase = validateCase(raw, field, check, allowedRefs);
    if (testCase && caseKey) result.set(caseKey, testCase);
  });
  const missing = caseKeys.filter((key) => !result.has(key));
  if (missing.length) check.problems.push(`no rewrite returned for ${missing.join(', ')}`);
  if (check.problems.length) throw new AiOutputError(check.problems);
  return result;
}
