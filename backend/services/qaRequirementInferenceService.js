// AI QA Agent, fully automatic mode: infers a commit's requirements when nobody wrote them.
//
// Used only by the commit trigger when QA_AGENT_AUTONOMOUS is on and the commit message has no
// "Acceptance:" section. The AI reads the commit message and the code diff (redacted, size-limited,
// without secret-looking files) and writes requirements and acceptance criteria. They are stored on
// the feature with requirementsSource "ai_inferred" and flagged as unverified everywhere.
//
// Note: this sends changed source code to the configured AI provider (Gemini).
import config from '../config/env.js';
import { generateJson } from '../ai/geminiClient.js';
import { redactDeep } from '../ai/redact.js';
import { commitPatch } from '../qa-agent/git/gitClient.js';
import { CHANGE_END, CHANGE_START, PROMPT_VERSION, SYSTEM_INSTRUCTION, buildInferencePrompt } from '../qa-agent/requirementInference/prompt.js';
import { INFERENCE_SCHEMA, validateInference } from '../qa-agent/requirementInference/schema.js';
import { toAiError } from './qaTestCaseService.js';
import { updateFeature } from './qaFeatureService.js';

const sum = (counts) => Object.values(counts).reduce((a, b) => a + b, 0);
// The data markers must never appear inside the data (they would end the data block early).
const unmark = (text) => String(text ?? '').replaceAll(CHANGE_START, '').replaceAll(CHANGE_END, '');

/**
 * @param {object} feature - the commit's feature (changed files, modules, APIs, pages)
 * @param {{ commit: string, shortSha: string, subject: string, body: string }} commit
 * @returns {Promise<{ feature: object, criteria: number, confidence: string, noBehaviourReason: string, redactions: number }>}
 */
export async function inferRequirements(feature, commit) {
  const patch = await commitPatch(commit.commit);
  const { value: context, counts } = redactDeep({
    commit: { subject: unmark(commit.subject), message: unmark(commit.body) },
    changedFiles: feature.changedFiles.map((file) => ({ path: file.path, status: file.status })),
    impactedModules: feature.impactedModules.filter((m) => m.kind === 'changed').map((m) => m.name),
    relatedApis: feature.relatedApis,
    uiPages: feature.uiPages.map((page) => page.path),
    diff: patch.files.map((file) => ({ path: file.path, patch: unmark(file.patch) })),
    filesNotShown: patch.omitted,
    diffIncomplete: patch.truncated,
  });

  let answer;
  let inferred;
  try {
    answer = await generateJson({ systemInstruction: SYSTEM_INSTRUCTION, prompt: buildInferencePrompt(context), responseSchema: INFERENCE_SCHEMA, timeoutMs: config.qaAgent.aiTimeoutMs });
    inferred = validateInference(answer.text);
  } catch (error) {
    throw toAiError(error, feature.id, {
      task: 'Requirement inference',
      invalid: 'The AI returned invalid requirements for this commit. Nothing was saved.',
      subject: `commit ${commit.shortSha}`,
    });
  }
  console.log(
    `[BugSnap AI] QA requirement inference for ${feature.featureKey} (commit ${commit.shortSha}, ${config.gemini.model}, ${PROMPT_VERSION}): ` +
      `${inferred.acceptanceCriteria.length} criteria, ${inferred.confidence} confidence, ${patch.files.length} file diff(s) sent, ` +
      `${patch.omitted.length} left out, ${sum(counts)} value(s) redacted.`
  );

  if (inferred.acceptanceCriteria.length === 0) {
    return { feature, criteria: 0, confidence: inferred.confidence, noBehaviourReason: inferred.noBehaviourReason, redactions: sum(counts) };
  }

  const label = `AI-inferred from commit ${commit.shortSha}, not verified by a person (${inferred.confidence} confidence).`;
  const questions = inferred.openQuestions.length ? `\n\nOpen questions:\n${inferred.openQuestions.map((q) => `- ${q}`).join('\n')}` : '';
  const updated = await updateFeature(
    feature.id,
    {
      description: [feature.description, inferred.summary].filter(Boolean).join('\n\n').slice(0, 10_000),
      requirements: `${label}\n\n${inferred.requirements || inferred.summary}${questions}`.slice(0, 20_000),
      acceptanceCriteria: inferred.acceptanceCriteria,
      ...(inferred.testingScope ? { testingScope: inferred.testingScope } : {}),
    },
    { requirementsSource: 'ai_inferred' }
  );
  return { feature: updated, criteria: inferred.acceptanceCriteria.length, confidence: inferred.confidence, noBehaviourReason: '', redactions: sum(counts) };
}
