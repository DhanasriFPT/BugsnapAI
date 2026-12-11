// What the AI must answer with when it infers a commit's requirements, and a strict check of the
// answer. The schema is sent to Gemini (structured output), but the answer is never trusted: every
// field is checked again here, and a wrong answer is rejected as a whole.
import { Type } from '@google/genai';
import { stripNulReviver } from '../../utils/json.js';
import { AiOutputError } from '../../ai/reportSchema.js';

export const LIMITS = Object.freeze({
  summary: 2000,
  requirements: 4000,
  criteria: 10,
  criterion: 400,
  scope: 1000,
  questions: 10,
  question: 300,
  reason: 500,
});
export const CONFIDENCE = ['low', 'medium', 'high'];

export const INFERENCE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    summary: { type: Type.STRING, description: 'What the change does for a user, in two or three sentences.' },
    requirements: { type: Type.STRING, description: 'The behaviour the change introduces or modifies, as plain requirements.' },
    acceptanceCriteria: { type: Type.ARRAY, items: { type: Type.STRING }, description: 'Testable statements, 0 to 10.' },
    testingScope: { type: Type.STRING, description: 'What should be tested, and what is out of scope.' },
    openQuestions: { type: Type.ARRAY, items: { type: Type.STRING } },
    noBehaviourReason: { type: Type.STRING, description: 'Empty unless acceptanceCriteria is empty.' },
    confidence: { type: Type.STRING, enum: CONFIDENCE },
  },
  required: ['summary', 'requirements', 'acceptanceCriteria', 'testingScope', 'openQuestions', 'noBehaviourReason', 'confidence'],
  propertyOrdering: ['summary', 'requirements', 'acceptanceCriteria', 'testingScope', 'openQuestions', 'noBehaviourReason', 'confidence'],
};

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * @param {string} rawText - the AI's answer
 * @returns {{ summary: string, requirements: string, acceptanceCriteria: string[], testingScope: string,
 *             openQuestions: string[], noBehaviourReason: string, confidence: string }}
 * @throws {AiOutputError}
 */
export function validateInference(rawText) {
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
    const text = value.trim();
    if (!allowEmpty && !text) problems.push(`${field} is empty`);
    if (text.length > max) problems.push(`${field} is longer than ${max} characters`);
    return text;
  };
  const list = (value, field, maxItems, maxLength) => {
    if (!Array.isArray(value)) {
      problems.push(`${field} must be a list`);
      return [];
    }
    if (value.length > maxItems) problems.push(`${field} has more than ${maxItems} items`);
    return value.map((item, i) => str(item, `${field}[${i}]`, maxLength)).filter(Boolean);
  };

  const result = {
    summary: str(data.summary, 'summary', LIMITS.summary),
    requirements: str(data.requirements, 'requirements', LIMITS.requirements, { allowEmpty: true }),
    acceptanceCriteria: [...new Set(list(data.acceptanceCriteria, 'acceptanceCriteria', LIMITS.criteria, LIMITS.criterion))],
    testingScope: str(data.testingScope, 'testingScope', LIMITS.scope, { allowEmpty: true }),
    openQuestions: list(data.openQuestions, 'openQuestions', LIMITS.questions, LIMITS.question),
    noBehaviourReason: str(data.noBehaviourReason ?? '', 'noBehaviourReason', LIMITS.reason, { allowEmpty: true }),
    confidence: data.confidence,
  };
  if (!CONFIDENCE.includes(result.confidence)) problems.push(`confidence must be one of ${CONFIDENCE.join(', ')}`);
  if (result.acceptanceCriteria.length === 0 && !result.noBehaviourReason) {
    problems.push('acceptanceCriteria is empty without a noBehaviourReason');
  }
  if (problems.length) throw new AiOutputError(problems);
  return result;
}
