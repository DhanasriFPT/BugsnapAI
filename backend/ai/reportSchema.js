// The structure the AI must answer with, and a strict check of its answer.
//
// RESPONSE_SCHEMA is sent to Gemini (structured output), but we never trust the
// AI to follow it: validateAiReport() checks every field again before anything
// is saved. If the answer is wrong, nothing is saved.
import { Type } from '@google/genai';
import { EVIDENCE_SOURCES } from './evidence.js';
import { stripNulReviver } from '../utils/json.js';

export const SEVERITIES = ['low', 'medium', 'high', 'critical'];
export const CONFIDENCE_LEVELS = ['low', 'medium', 'high'];
export const SUFFICIENCY_LEVELS = ['sufficient', 'limited', 'insufficient'];

const LIMITS = {
  title: 150,
  summary: 1500,
  fact: 500,
  hypothesis: 500,
  basedOn: 300,
  step: 300,
  result: 1000,
  severityReason: 500,
  missing: 300,
  maxFacts: 20,
  maxCauses: 8,
  maxSteps: 15,
  maxMissing: 10,
};

const text = (description, maxLength) => ({ type: Type.STRING, description, maxLength: String(maxLength) });
const list = (items, maxItems, description) => ({ type: Type.ARRAY, items, maxItems: String(maxItems), description });
const choice = (values, description) => ({ type: Type.STRING, enum: values, format: 'enum', description });

export const RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    title: text('Short, specific bug title.', LIMITS.title),
    summary: text('2-4 sentences: what is wrong, where, and how sure we are.', LIMITS.summary),
    evidenceSufficiency: choice(SUFFICIENCY_LEVELS, 'Is the evidence enough to understand the bug?'),
    observedEvidence: list(
      {
        type: Type.OBJECT,
        properties: {
          fact: text('A fact that is literally present in the evidence.', LIMITS.fact),
          source: choice(EVIDENCE_SOURCES, 'Where in the evidence the fact comes from.'),
        },
        required: ['fact', 'source'],
        propertyOrdering: ['fact', 'source'],
      },
      LIMITS.maxFacts,
      'Observed facts only. No guesses.'
    ),
    possibleCauses: list(
      {
        type: Type.OBJECT,
        properties: {
          hypothesis: text('A possible cause, worded as a possibility. Not a confirmed root cause.', LIMITS.hypothesis),
          confidence: choice(CONFIDENCE_LEVELS, 'How likely this hypothesis is, given the evidence.'),
          basedOn: text('Which evidence supports this hypothesis.', LIMITS.basedOn),
        },
        required: ['hypothesis', 'confidence', 'basedOn'],
        propertyOrdering: ['hypothesis', 'confidence', 'basedOn'],
      },
      LIMITS.maxCauses,
      'Hypotheses only. Empty if the evidence does not suggest a cause.'
    ),
    reproductionSteps: list(text('One step.', LIMITS.step), LIMITS.maxSteps, 'Suggested steps to reproduce.'),
    expectedResult: text('Expected result, or "Not provided in the evidence."', LIMITS.result),
    actualResult: text('Actual result, or "Not provided in the evidence."', LIMITS.result),
    severitySuggestion: choice(SEVERITIES, 'Suggested severity for the human reviewer.'),
    severityReason: text('Why this severity, based on the evidence.', LIMITS.severityReason),
    missingInformation: list(text('Information that would help.', LIMITS.missing), LIMITS.maxMissing, 'What is missing.'),
  },
  required: [
    'title', 'summary', 'evidenceSufficiency', 'observedEvidence', 'possibleCauses', 'reproductionSteps',
    'expectedResult', 'actualResult', 'severitySuggestion', 'severityReason', 'missingInformation',
  ],
  propertyOrdering: [
    'title', 'summary', 'evidenceSufficiency', 'observedEvidence', 'possibleCauses', 'reproductionSteps',
    'expectedResult', 'actualResult', 'severitySuggestion', 'severityReason', 'missingInformation',
  ],
};

export class AiOutputError extends Error {
  constructor(problems) {
    super(`AI output failed validation: ${problems.slice(0, 5).join('; ')}`);
    this.name = 'AiOutputError';
    this.problems = problems;
  }
}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * Parses and validates the AI's JSON answer.
 * Facts citing evidence that was NOT sent (e.g. the screenshot) are removed, because
 * the AI cannot have observed them.
 *
 * @param {string} rawText - The AI response text.
 * @param {{ sources: string[] }} context - Evidence sources that were actually sent.
 * @returns {{ report: object, removedFacts: number }}
 * @throws {AiOutputError}
 */
export function validateAiReport(rawText, { sources }) {
  let data;
  try {
    data = JSON.parse(rawText, stripNulReviver);
  } catch {
    throw new AiOutputError(['response is not valid JSON']);
  }
  if (!isObject(data)) throw new AiOutputError(['response is not a JSON object']);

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
    return value;
  };

  const report = {
    title: str(data.title, 'title', LIMITS.title),
    summary: str(data.summary, 'summary', LIMITS.summary),
    evidenceSufficiency: oneOf(data.evidenceSufficiency, 'evidenceSufficiency', SUFFICIENCY_LEVELS),
    observedEvidence: arr(data.observedEvidence, 'observedEvidence', LIMITS.maxFacts).map((item, i) => ({
      fact: str(item?.fact, `observedEvidence[${i}].fact`, LIMITS.fact),
      source: oneOf(item?.source, `observedEvidence[${i}].source`, EVIDENCE_SOURCES),
    })),
    possibleCauses: arr(data.possibleCauses, 'possibleCauses', LIMITS.maxCauses).map((item, i) => ({
      hypothesis: str(item?.hypothesis, `possibleCauses[${i}].hypothesis`, LIMITS.hypothesis),
      confidence: oneOf(item?.confidence, `possibleCauses[${i}].confidence`, CONFIDENCE_LEVELS),
      basedOn: str(item?.basedOn, `possibleCauses[${i}].basedOn`, LIMITS.basedOn),
    })),
    reproductionSteps: arr(data.reproductionSteps, 'reproductionSteps', LIMITS.maxSteps).map((step, i) =>
      str(step, `reproductionSteps[${i}]`, LIMITS.step)
    ),
    expectedResult: str(data.expectedResult, 'expectedResult', LIMITS.result),
    actualResult: str(data.actualResult, 'actualResult', LIMITS.result),
    severitySuggestion: oneOf(data.severitySuggestion, 'severitySuggestion', SEVERITIES),
    severityReason: str(data.severityReason, 'severityReason', LIMITS.severityReason),
    missingInformation: arr(data.missingInformation, 'missingInformation', LIMITS.maxMissing).map((item, i) =>
      str(item, `missingInformation[${i}]`, LIMITS.missing)
    ),
  };

  if (problems.length > 0) throw new AiOutputError(problems);

  // Grounding check: drop "observed" facts from evidence the AI never received.
  const grounded = report.observedEvidence.filter((item) => sources.includes(item.source));
  const removedFacts = report.observedEvidence.length - grounded.length;
  report.observedEvidence = grounded;

  return { report, removedFacts };
}
