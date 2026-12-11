// CI/CD: which features a change affects, and which approved test cases a pipeline runs.
//
// Feature mapping, by strength of evidence (each mapping keeps its reasons):
//   high    the feature's own changed files are changed again
//   medium  the same API route, UI page or changed module
//   low     only a module that depends on the changed code (UNCERTAIN: shown as such)
// Scope by mode (docs/QA_AGENT.md, "CI/CD pipeline"):
//   impacted      tests of high/medium features + smoke tests              (push to a feature branch)
//   pull_request  + regression tests of low (uncertain) features            (pull request)
//   integration   + every regression test                                   (merge into develop)
//   release       every runnable approved test                              (merge into main)
//   full          every runnable approved test                              (nightly, manual)
// Smoke = tagged "smoke" or critical priority. Only approved test cases with validated automation of
// their current version run; drafts are never run. Data-changing tests run only when the policy says so.
// Pure: no database, no git.
import { findRelatedFeatures } from '../commitTrigger/relatedCases.js';

const CATCH_ALL_MODULES = new Set(['Database · migrations', 'Frontend · build configuration']);

export const isSmoke = (testCase) => (testCase.tags || []).includes('smoke') || testCase.priority === 'critical';
export const isRegression = (testCase) => (testCase.tags || []).includes('regression');

/**
 * @param {object} change - the change analysed as a feature (changedFiles, impactedModules, relatedApis, uiPages)
 * @param {object[]} features - catalog features with their stored analysis
 * @returns {Array<{ feature: object, confidence: 'high'|'medium'|'low', reasons: string[], uncertain: boolean }>}
 */
export function mapFeatures(change, features) {
  const strong = new Map(findRelatedFeatures(change, features).map((r) => [r.feature.id, r]));
  const changeModules = new Set((change.impactedModules || []).map((m) => m.name).filter((name) => !CATCH_ALL_MODULES.has(name)));
  const mapped = [];
  for (const feature of features) {
    const match = strong.get(feature.id);
    if (match) {
      const high = match.reasons.some((reason) => reason.startsWith('same changed file'));
      mapped.push({ feature, confidence: high ? 'high' : 'medium', reasons: match.reasons, uncertain: false });
      continue;
    }
    const modules = (feature.impactedModules || []).map((m) => m.name).filter((name) => changeModules.has(name));
    if (modules.length) {
      mapped.push({
        feature,
        confidence: 'low',
        reasons: [`depends on changed code through: ${[...new Set(modules)].slice(0, 3).join(', ')}`],
        uncertain: true,
      });
    }
  }
  const rank = { high: 0, medium: 1, low: 2 };
  return mapped.sort((a, b) => rank[a.confidence] - rank[b.confidence]);
}

/**
 * @param {{ mode: string, mapped: ReturnType<typeof mapFeatures>, cases: object[],
 *           readinessOf: (testCase: object) => { runnable: boolean, blocker: string, needsApproval: boolean },
 *           policy: { runDataChangingTests: boolean }, maxPerRun: number }} input
 * @returns {{ selected: object[], leftOut: object[], pendingApproval: object[], batches: string[][], reasons: object }}
 */
export function selectScope({ mode, mapped, cases, readinessOf, policy, maxPerRun = 50 }) {
  const strongIds = new Set(mapped.filter((m) => m.confidence !== 'low').map((m) => m.feature.id));
  const weakIds = new Set(mapped.filter((m) => m.confidence === 'low').map((m) => m.feature.id));
  const why = (testCase) => {
    if (mode === 'release' || mode === 'full') return mode === 'full' ? 'full regression' : 'release validation';
    if (strongIds.has(testCase.feature.id)) return 'impacted feature';
    if (isSmoke(testCase)) return 'smoke test';
    if (mode === 'pull_request' && weakIds.has(testCase.feature.id) && isRegression(testCase)) return 'regression test of a possibly impacted feature';
    if (mode === 'integration' && isRegression(testCase)) return 'regression test';
    return null;
  };

  const selected = [];
  const leftOut = [];
  const pendingApproval = [];
  for (const testCase of cases) {
    const reason = why(testCase);
    if (!reason) continue;
    const entry = { id: testCase.id, caseKey: testCase.caseKey, title: testCase.title, featureKey: testCase.feature.featureKey, priority: testCase.priority, reason };
    if (testCase.status !== 'approved') {
      pendingApproval.push({ ...entry, reason: 'Draft: waits for a person to approve it. Drafts never run in CI.' });
      continue;
    }
    const state = readinessOf(testCase);
    if (!state.runnable) leftOut.push({ ...entry, status: 'NOT_RUN', reason: state.blocker });
    else if (state.needsApproval && !policy.runDataChangingTests) {
      leftOut.push({ ...entry, status: 'NOT_RUN', reason: 'Changes data: not run in CI (policy runDataChangingTests is false).' });
    } else selected.push({ ...entry, needsApproval: state.needsApproval, smoke: isSmoke(testCase) });
  }
  const batches = [];
  for (let i = 0; i < selected.length; i += maxPerRun) batches.push(selected.slice(i, i + maxPerRun).map((c) => c.id));
  const reasons = {};
  for (const c of selected) reasons[c.reason] = (reasons[c.reason] || 0) + 1;
  return { selected, leftOut, pendingApproval, batches, reasons };
}
