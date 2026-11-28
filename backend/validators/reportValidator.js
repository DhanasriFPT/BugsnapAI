// Validation of the QA engineer's edited report.
//
// Two levels:
//   validateReviewInput()      – what may be SAVED: correct types, lengths and choices.
//                                Work in progress is allowed (e.g. no priority yet),
//                                but a report always needs a title.
//   checkApprovalReadiness()   – what must be filled in before a report can be APPROVED.
//
// The dashboard mirrors these rules for instant feedback
// (frontend/src/constants/reportRules.js); this file is the authority.
import { ValidationError } from '../utils/errors.js';
import { EVIDENCE_SOURCES } from '../ai/evidence.js';
import { SEVERITIES, CONFIDENCE_LEVELS } from '../ai/reportSchema.js';
import { PRIORITIES } from '../constants/reportStatus.js';

// Facts a reviewer adds themselves are tagged "reviewer".
export const REVIEW_FACT_SOURCES = [...EVIDENCE_SOURCES, 'reviewer'];

export const REVIEW_LIMITS = Object.freeze({
  title: 150,
  description: 5000,
  step: 500,
  maxSteps: 30,
  result: 2000,
  fact: 500,
  maxFacts: 30,
  hypothesis: 500,
  basedOn: 300,
  maxCauses: 10,
});

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isBlank = (value) => typeof value !== 'string' || value.trim() === '';

/** The editable starting point for a report that has never been reviewed: the AI draft. */
export function reviewFromAiDraft(content, severity) {
  return {
    title: content.title || '',
    description: content.summary || '',
    reproductionSteps: [...(content.reproductionSteps || [])],
    expectedResult: content.expectedResult || '',
    actualResult: content.actualResult || '',
    severity: severity || content.severitySuggestion || '',
    priority: '',
    observedEvidence: (content.observedEvidence || []).map(({ fact, source }) => ({ fact, source })),
    possibleCauses: (content.possibleCauses || []).map(({ hypothesis, confidence, basedOn }) => ({ hypothesis, confidence, basedOn })),
  };
}

/**
 * Validates PUT /api/captures/:id/report.
 * Body: { revision: number, report: { title, description, reproductionSteps, expectedResult,
 *         actualResult, severity, priority, observedEvidence, possibleCauses } }
 * Fully empty list rows are dropped (the reviewer cleared them). Unknown keys are ignored.
 *
 * @returns {{ revision: number, review: object }}
 * @throws {ValidationError}
 */
export function validateReviewInput(body) {
  const problems = [];
  const add = (field, message) => problems.push({ field, message });

  if (!isObject(body)) throw new ValidationError([{ field: 'body', message: 'Send a JSON object.' }]);
  if (!Number.isInteger(body.revision) || body.revision < 0) {
    add('revision', 'The report revision you edited is required.');
  }
  const input = body.report;
  if (!isObject(input)) throw new ValidationError([...problems, { field: 'report', message: 'The edited report is required.' }]);

  const text = (field, max, { required = false, label }) => {
    const value = input[field] ?? '';
    if (typeof value !== 'string') {
      add(field, `${label} must be text.`);
      return '';
    }
    const trimmed = value.trim();
    if (required && trimmed === '') add(field, `${label} is required.`);
    if (trimmed.length > max) add(field, `${label} must be ${max} characters or fewer.`);
    return trimmed;
  };
  const choice = (field, allowed, label) => {
    const value = input[field] ?? '';
    if (value === '') return '';
    if (!allowed.includes(value)) add(field, `${label} must be one of: ${allowed.join(', ')}.`);
    return value;
  };
  const list = (field, label) => {
    const value = input[field] ?? [];
    if (!Array.isArray(value)) {
      add(field, `${label} must be a list.`);
      return [];
    }
    return value;
  };
  const tooMany = (field, items, max, label) => {
    if (items.length > max) add(field, `${label}: at most ${max} items.`);
  };

  const steps = list('reproductionSteps', 'Reproduction steps')
    .map((step, i) => {
      if (typeof step !== 'string') {
        add(`reproductionSteps[${i}]`, `Step ${i + 1} must be text.`);
        return '';
      }
      const trimmed = step.trim();
      if (trimmed.length > REVIEW_LIMITS.step) add(`reproductionSteps[${i}]`, `Step ${i + 1} must be ${REVIEW_LIMITS.step} characters or fewer.`);
      return trimmed;
    })
    .filter((step) => step !== '');
  tooMany('reproductionSteps', steps, REVIEW_LIMITS.maxSteps, 'Reproduction steps');

  const facts = list('observedEvidence', 'Observed evidence')
    .map((item, i) => {
      const field = `observedEvidence[${i}]`;
      if (!isObject(item) || (item.fact !== undefined && typeof item.fact !== 'string')) {
        add(field, `Evidence item ${i + 1} must have a text "fact".`);
        return null;
      }
      const fact = (item.fact ?? '').trim();
      if (fact === '') return null; // cleared row
      if (fact.length > REVIEW_LIMITS.fact) add(`${field}.fact`, `Evidence item ${i + 1} must be ${REVIEW_LIMITS.fact} characters or fewer.`);
      const source = item.source || 'reviewer';
      if (!REVIEW_FACT_SOURCES.includes(source)) add(`${field}.source`, `Evidence item ${i + 1} has an unknown source.`);
      return { fact, source };
    })
    .filter(Boolean);
  tooMany('observedEvidence', facts, REVIEW_LIMITS.maxFacts, 'Observed evidence');

  const causes = list('possibleCauses', 'Possible causes')
    .map((item, i) => {
      const field = `possibleCauses[${i}]`;
      if (!isObject(item) || [item.hypothesis, item.basedOn].some((v) => v !== undefined && typeof v !== 'string')) {
        add(field, `Possible cause ${i + 1} must have a text "hypothesis".`);
        return null;
      }
      const hypothesis = (item.hypothesis ?? '').trim();
      const basedOn = (item.basedOn ?? '').trim();
      if (hypothesis === '' && basedOn === '') return null; // cleared row
      if (hypothesis === '') add(`${field}.hypothesis`, `Possible cause ${i + 1} needs a hypothesis.`);
      if (hypothesis.length > REVIEW_LIMITS.hypothesis) add(`${field}.hypothesis`, `Possible cause ${i + 1} must be ${REVIEW_LIMITS.hypothesis} characters or fewer.`);
      if (basedOn.length > REVIEW_LIMITS.basedOn) add(`${field}.basedOn`, `"Based on" of cause ${i + 1} must be ${REVIEW_LIMITS.basedOn} characters or fewer.`);
      const confidence = item.confidence || 'low';
      if (!CONFIDENCE_LEVELS.includes(confidence)) add(`${field}.confidence`, `Possible cause ${i + 1} has an unknown confidence.`);
      return { hypothesis, confidence, basedOn };
    })
    .filter(Boolean);
  tooMany('possibleCauses', causes, REVIEW_LIMITS.maxCauses, 'Possible causes');

  const review = {
    title: text('title', REVIEW_LIMITS.title, { required: true, label: 'Bug title' }),
    description: text('description', REVIEW_LIMITS.description, { label: 'Description' }),
    reproductionSteps: steps,
    expectedResult: text('expectedResult', REVIEW_LIMITS.result, { label: 'Expected result' }),
    actualResult: text('actualResult', REVIEW_LIMITS.result, { label: 'Actual result' }),
    severity: choice('severity', SEVERITIES, 'Severity'),
    priority: choice('priority', PRIORITIES, 'Priority'),
    observedEvidence: facts,
    possibleCauses: causes,
  };

  if (problems.length > 0) throw new ValidationError(problems);
  return { revision: body.revision, review };
}

/**
 * What is still missing before a (valid, saved) review can be approved.
 * @returns {Array<{ field: string, message: string }>} empty when ready
 */
export function checkApprovalReadiness(review) {
  const problems = [];
  const need = (ok, field, message) => {
    if (!ok) problems.push({ field, message });
  };
  if (!isObject(review)) return [{ field: 'report', message: 'Save the report before approving it.' }];

  need(!isBlank(review.title), 'title', 'Add a bug title.');
  need(!isBlank(review.description), 'description', 'Add a description.');
  need(Array.isArray(review.reproductionSteps) && review.reproductionSteps.length > 0, 'reproductionSteps', 'Add at least one reproduction step.');
  need(!isBlank(review.expectedResult), 'expectedResult', 'Add the expected result.');
  need(!isBlank(review.actualResult), 'actualResult', 'Add the actual result.');
  need(SEVERITIES.includes(review.severity), 'severity', 'Choose a severity.');
  need(PRIORITIES.includes(review.priority), 'priority', 'Choose a priority.');
  need(Array.isArray(review.observedEvidence) && review.observedEvidence.length > 0, 'observedEvidence', 'Add at least one observed evidence item.');
  return problems;
}
