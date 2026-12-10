// What the AI test designer is told about a feature, and how near-duplicate test cases are found.
//
// Only what is needed is shared: the requirements people wrote, the detected impact (file paths,
// module names, API routes, test file names — never file contents), and the titles of existing
// test cases so they are not repeated. Everything passes through the same redaction as bug
// evidence before it is sent.
import { redactDeep } from '../../ai/redact.js';

const MAX_FILES = 100;
const MAX_APIS = 60;
const MAX_TESTS = 50;
const MAX_EXISTING = 150;

/** Risk ids: RISK-1, RISK-2, … from the feature's risk reasons, in order. */
export function riskItems(feature) {
  return feature.risk.reasons.map((text, index) => ({ id: `RISK-${index + 1}`, text }));
}

/** Every reference a test case may use for traceability. */
export function allowedRefsOf(feature) {
  const refs = new Set(['REQUIREMENTS', 'DESCRIPTION']);
  feature.acceptanceCriteria.forEach((item) => refs.add(item.id));
  riskItems(feature).forEach((item) => refs.add(item.id));
  return refs;
}

/** Is there enough written down to design tests from? Changed code alone is not enough. */
export function assessFeatureForGeneration(feature) {
  const hasWritten = Boolean(feature.description || feature.requirements || feature.acceptanceCriteria.length);
  return hasWritten
    ? { sufficient: true, missing: [] }
    : {
        sufficient: false,
        missing: [
          'Add a description, requirements or acceptance criteria. The AI cannot know how the feature should behave from changed code alone.',
        ],
      };
}

/**
 * @param {object} feature
 * @param {object[]} existingCases - summaries of the feature's current test cases
 * @param {string} instructions - optional reviewer guidance
 * @param {{ results?: object[], bugs?: object[] }} [history] - earlier automated results and bugs of this feature's test cases
 * @returns {{ context: object, redactions: Record<string, number> }}
 */
export function buildFeatureContext(feature, existingCases, instructions = '', history = {}) {
  const context = {
    feature: {
      featureKey: feature.featureKey,
      name: feature.name,
      description: feature.description,
      requirements: feature.requirements,
      acceptanceCriteria: feature.acceptanceCriteria,
      testingScope: feature.testingScope,
      riskLevel: feature.risk.level,
      risks: riskItems(feature),
      missingRequirements: feature.missingRequirements,
    },
    codeImpact: {
      changedFiles: feature.changedFiles.slice(0, MAX_FILES).map((file) => `${file.status}: ${file.path}`),
      changedModules: feature.impactedModules.filter((m) => m.kind === 'changed').map((m) => m.name),
      dependentModuleCount: feature.impactedModules.filter((m) => m.kind === 'dependent').length,
      relatedApis: feature.relatedApis.slice(0, MAX_APIS),
      uiPages: feature.uiPages.map((page) => `${page.path} (${page.component})`),
      existingRegressionTests: feature.relatedTests.slice(0, MAX_TESTS),
    },
    existingTestCases: existingCases.slice(0, MAX_EXISTING).map((c) => ({ caseKey: c.caseKey, title: c.title, scenarioType: c.scenarioType })),
    // Unverified history: what happened when the existing cases ran, and the bugs people reported from them.
    history: {
      note: 'Earlier automated results and reported bugs. Use them to suggest regression and edge cases; they are not verified facts.',
      latestResults: (history.results || []).slice(0, MAX_EXISTING).map((r) => ({
        caseKey: r.caseKey,
        status: r.status,
        failedStep: r.failedStepTitle || '',
        run: r.runKey || '',
      })),
      reportedBugs: (history.bugs || []).slice(0, 30).map((b) => ({ title: b.captureTitle || '' })),
    },
    instructions,
  };
  const { value, counts } = redactDeep(context);
  return { context: value, redactions: counts };
}

// ---------- Near-duplicate detection ----------

const STOP_WORDS = new Set(['the', 'a', 'an', 'and', 'or', 'to', 'of', 'is', 'in', 'on', 'with', 'for', 'be', 'it', 'that', 'this', 'are', 'as', 'by', 'at']);

function tokens(testCase) {
  const textValue = [testCase.title, ...(testCase.steps || []), testCase.expectedResult].join(' ').toLowerCase();
  return new Set(textValue.split(/[^a-z0-9]+/).filter((word) => word.length > 1 && !STOP_WORDS.has(word)));
}

function similarity(a, b) {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const word of a) if (b.has(word)) shared += 1;
  return shared / (a.size + b.size - shared);
}

export const DUPLICATE_THRESHOLD = 0.8;

/**
 * Drops new cases that repeat an existing case (or an earlier new case).
 * @returns {{ kept: object[], duplicates: Array<{ title: string, duplicateOf: string }> }}
 */
export function removeDuplicates(newCases, existingCases) {
  const seen = existingCases.map((c) => ({ label: c.caseKey, title: c.title.trim().toLowerCase(), tokens: tokens(c) }));
  const kept = [];
  const duplicates = [];
  for (const testCase of newCases) {
    const own = tokens(testCase);
    const title = testCase.title.trim().toLowerCase();
    const match = seen.find((other) => other.title === title || similarity(own, other.tokens) >= DUPLICATE_THRESHOLD);
    if (match) {
      duplicates.push({ title: testCase.title, duplicateOf: match.label });
    } else {
      kept.push(testCase);
      seen.push({ label: `"${testCase.title}"`, title, tokens: own });
    }
  }
  return { kept, duplicates };
}

/** Short uppercase code for test case IDs: "Capture API" → "CAPTURE", "OTP login" → "OTP". */
export function moduleCode(module, fallback) {
  const words = String(module || '').toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);
  const code = (words[0] || '').slice(0, 12);
  return code || fallback;
}
