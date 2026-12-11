// Requirements a person still has to provide for a feature. Flagged for review, never guessed:
// changed code alone does not describe the expected business behaviour.

const API_WORDS = /\b(api|endpoint|request|response|status code|http|json|payload|4\d\d|5\d\d)\b/i;

/**
 * @param {{ source: string, description: string, requirements: string, testingScope: string,
 *           acceptanceCriteria: Array<{ text: string }>, relatedApis: string[] }} feature
 * @returns {string[]}
 */
export function findMissingRequirements(feature) {
  const missing = [];
  const written = [feature.description, feature.requirements, ...feature.acceptanceCriteria.map((item) => item.text)].join('\n');
  if (!feature.description) missing.push('Describe what the feature should do (the expected behaviour).');
  if (!feature.requirements) missing.push('Add the requirements or user stories for this feature.');
  if (feature.acceptanceCriteria.length === 0) {
    missing.push('Add acceptance criteria: test cases cannot be traced to requirements without them.');
  }
  if (feature.source !== 'manual' && !feature.description && !feature.requirements) {
    missing.push('Detected from code changes only: changed code does not say what the business behaviour should be. Confirm it.');
  }
  if (feature.relatedApis.length > 0 && !API_WORDS.test(written)) {
    const count = feature.relatedApis.length;
    missing.push(`${count} API endpoint${count === 1 ? ' is' : 's are'} affected, but no API behaviour (requests, responses, errors) is described.`);
  }
  if (!feature.testingScope) missing.push('Say what is in and out of the testing scope.');
  if (feature.requirementsSource === 'ai_inferred') {
    missing.push('These requirements were inferred by the AI from the code change and are unverified: confirm or correct them.');
  }
  return missing;
}
